/**
 * Copyright 2026 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { css, html, LitElement, nothing, svg } from "lit";
import { customElement, state } from "lit/decorators.js";
import { type IconName, icon, renderPhaseIcon } from "../icons";
import {
  type AXTask,
  type AXWorkspace,
  type GitRepo,
  type Phase,
  phaseColor,
  phaseLabel,
  repoName,
  shortName,
} from "../model/resources";
import {
  type DVRFrame,
  type State,
  type TraceFileEntry,
  matchSnapshotForTask,
  store,
} from "../model/store";
import { sharedStyles } from "../shared-styles";
import "./overview-view";

type Kind =
  | { type: "repo"; repo: GitRepo }
  | { type: "file"; path: string }
  | { type: "mcp"; name: string; endpoint: string }
  | { type: "workspace"; ws: AXWorkspace | null }
  | { type: "task"; task: AXTask; isRouter?: boolean };

interface GraphNode {
  id: string;
  kind: Kind;
  x: number;
  y: number;
}

interface GraphEdge {
  id: string;
  from: string;
  to: string;
  d: string;
  color: string;
  flowing: boolean;
  dashed?: boolean;
}

const NODE_W = 200;
const NODE_H = 56;
const ROW_H = 76;
const GROUP_GAP = 26;
const TOP = 40;
const COLUMN_X = [130, 420, 720];
const MIN_ZOOM = 0.4;
const MAX_ZOOM = 2;

function curve(ax: number, ay: number, bx: number, by: number): string {
  const dx = Math.max(40, (bx - ax) / 2);
  return `M${ax},${ay} C${ax + dx},${ay} ${bx - dx},${by} ${bx},${by}`;
}

function rightArc(ax: number, ay: number, bx: number, by: number): string {
  const spread = Math.max(70, Math.min(140, Math.abs(by - ay) * 0.45));
  return `M${ax},${ay} C${ax + spread},${ay} ${bx + spread},${by} ${bx},${by}`;
}

function layoutGraph(s: Pick<State, "tasks" | "workspaces" | "details">) {
  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  let y = TOP;

  const taskByName = new Map(s.tasks.map((t) => [t.name, t]));
  const targetsFor = (t: AXTask): AXTask[] =>
    (s.details[t.id]?.targets ?? [])
      .map((name) => taskByName.get(name))
      .filter((x): x is AXTask => Boolean(x));
  const isRouter = (t: AXTask) => targetsFor(t).length > 0;

  const tasksUsing = (ws: string) =>
    s.tasks.filter((t) => s.details[t.id]?.workspace === ws);
  const groups: { ws: AXWorkspace | null; tasks: AXTask[] }[] =
    s.workspaces.map((ws) => ({ ws, tasks: tasksUsing(ws.name) }));

  const unbound = s.tasks.filter((t) => {
    const w = s.details[t.id]?.workspace;
    return !w || !s.workspaces.some((ws) => ws.name === w);
  });
  const unboundRouters = unbound.filter((t) => isRouter(t));
  const unboundPlain = unbound.filter((t) => !isRouter(t));
  if (unboundPlain.length) groups.push({ ws: null, tasks: unboundPlain });

  const taskNodeByName = new Map<string, GraphNode>();

  for (const g of groups) {
    const sources: Kind[] = [
      ...(g.ws?.repos.map((repo): Kind => ({ type: "repo", repo })) ?? []),
      ...(g.ws?.files.map((path): Kind => ({ type: "file", path })) ?? []),
      ...(g.ws?.mcpServers.map((m): Kind => ({
        type: "mcp",
        name: m.name,
        endpoint: m.endpoint,
      })) ?? []),
    ];
    const rows = Math.max(sources.length, g.tasks.length, 1);
    const height = rows * ROW_H;
    const wsID = `ws:${g.ws?.name ?? "-"}`;
    const wsY = y + height / 2;
    nodes.push({
      id: wsID,
      kind: { type: "workspace", ws: g.ws },
      x: COLUMN_X[1],
      y: wsY,
    });
    const stackY = (i: number, n: number) =>
      y + height / 2 + (i - (n - 1) / 2) * ROW_H;

    sources.forEach((src, i) => {
      const id =
        src.type === "repo"
          ? `repo:${wsID}:${src.repo.name}:${src.repo.repo}`
          : src.type === "file"
            ? `file:${wsID}:${src.path}`
            : `mcp:${wsID}:${src.type === "mcp" ? src.name : i}`;
      const cy = stackY(i, sources.length);
      nodes.push({ id, kind: src, x: COLUMN_X[0], y: cy });
      edges.push({
        id: `${id}->${wsID}`,
        from: id,
        to: wsID,
        d: curve(COLUMN_X[0] + NODE_W / 2, cy, COLUMN_X[1] - NODE_W / 2, wsY),
        color: "var(--purple)",
        flowing: false,
      });
    });
    g.tasks.forEach((t, i) => {
      const id = `task:${t.id}`;
      const cy = stackY(i, g.tasks.length);
      const node: GraphNode = {
        id,
        kind: { type: "task", task: t, isRouter: isRouter(t) },
        x: COLUMN_X[2],
        y: cy,
      };
      nodes.push(node);
      taskNodeByName.set(t.name, node);
      edges.push({
        id: `${wsID}->${id}`,
        from: wsID,
        to: id,
        d: curve(COLUMN_X[1] + NODE_W / 2, wsY, COLUMN_X[2] - NODE_W / 2, cy),
        color: phaseColor(t.phase),
        flowing: t.phase === "running",
      });
    });
    y += height + GROUP_GAP;
  }

  // Place unbound router tasks (e.g. dgem-router) at COLUMN_X[1] so they fan out
  // cleanly left-to-right into their specialist target tasks in COLUMN_X[2].
  for (const r of unboundRouters) {
    const id = `task:${r.id}`;
    const targets = targetsFor(r)
      .map((t) => taskNodeByName.get(t.name))
      .filter((n): n is GraphNode => Boolean(n));
    let ry: number;
    if (targets.length > 0 && groups.length === 0) {
      ry =
        targets.reduce((sum, n) => sum + n.y, 0) / Math.max(1, targets.length);
    } else {
      const height = ROW_H;
      ry = y + height / 2;
      y += height + GROUP_GAP;
    }
    const node: GraphNode = {
      id,
      kind: { type: "task", task: r, isRouter: true },
      x: COLUMN_X[1],
      y: ry,
    };
    nodes.push(node);
    taskNodeByName.set(r.name, node);
  }

  // Emit task-to-task routing edges for all router tasks
  let hasRightArc = false;
  for (const r of s.tasks) {
    const fromNode = taskNodeByName.get(r.name);
    if (!fromNode) continue;
    for (const targetTask of targetsFor(r)) {
      const toNode = taskNodeByName.get(targetTask.name);
      if (!toNode || toNode.id === fromNode.id) continue;
      const sameCol = fromNode.x === toNode.x;
      if (sameCol) hasRightArc = true;
      const d = sameCol
        ? rightArc(
            fromNode.x + NODE_W / 2,
            fromNode.y,
            toNode.x + NODE_W / 2,
            toNode.y,
          )
        : curve(
            fromNode.x + NODE_W / 2,
            fromNode.y,
            toNode.x - NODE_W / 2,
            toNode.y,
          );
      edges.push({
        id: `${fromNode.id}->${toNode.id}`,
        from: fromNode.id,
        to: toNode.id,
        d,
        color: phaseColor(targetTask.phase),
        flowing: targetTask.phase === "running",
        dashed: targetTask.phase !== "running",
      });
    }
  }

  const left = nodes.length
    ? Math.min(...nodes.map((n) => n.x)) - NODE_W / 2 - 30
    : 0;
  const rightPad = hasRightArc ? 150 : 30;
  const maxRight = nodes.length
    ? Math.max(...nodes.map((n) => n.x))
    : COLUMN_X[COLUMN_X.length - 1];
  const width = maxRight + NODE_W / 2 + rightPad - left;
  return { nodes, edges, left, width, height: y + 20 };
}

function describeNode(k: Kind): {
  iconName: IconName;
  tint: string;
  title: string;
  subtitle: string;
  tooltip: string;
} {
  switch (k.type) {
    case "repo":
      return {
        iconName: "git-branch",
        tint: "var(--orange)",
        title: repoName(k.repo.repo),
        subtitle: `${k.repo.branch} · ${k.repo.name}`,
        tooltip: k.repo.repo,
      };
    case "file":
      return {
        iconName: "file-text",
        tint: "var(--teal)",
        title: k.path.split("/").pop() || k.path,
        subtitle: k.path,
        tooltip: k.path,
      };
    case "mcp":
      return {
        iconName: "plug",
        tint: "var(--danger)",
        title: k.name,
        subtitle: "MCP server",
        tooltip: k.endpoint,
      };
    case "workspace": {
      if (!k.ws)
        return {
          iconName: "folder-open",
          tint: "var(--text-3)",
          title: "empty /workspace",
          subtitle: "tasks without a workspace",
          tooltip: "Tasks with no Workspace start in an empty /workspace",
        };
      const n = k.ws.repos.length || k.ws.gitCount;
      const f = k.ws.files.length;
      const m = k.ws.mcpServers.length || k.ws.mcpCount;
      const parts = [
        `${n} repo${n === 1 ? "" : "s"}`,
        ...(f > 0 ? [`${f} file${f === 1 ? "" : "s"}`] : []),
        `${m} MCP`,
      ];
      return {
        iconName: "folder-git",
        tint: "var(--purple)",
        title: k.ws.name,
        subtitle: parts.join(" · "),
        tooltip: k.ws.name,
      };
    }
    case "task":
      return {
        iconName: k.isRouter ? "network" : "box",
        tint: phaseColor(k.task.phase),
        title: k.task.name,
        subtitle: `${k.isRouter ? "Router · " : ""}${phaseLabel(k.task.phase)} · ${k.task.age}`,
        tooltip: `${k.task.name} — click for details`,
      };
  }
}

const LEGEND: Phase[] = ["running", "pending", "suspended", "failed"];

@customElement("ax-topology")
export class AxTopology extends LitElement {
  @state() private hover: string | null = null;
  @state() private zoom = 1;
  @state() private dvrSource = "live";
  @state() private traceFiles: TraceFileEntry[] = [];
  @state() private traceFrames: DVRFrame[] = [];
  @state() private scrubIndex: number | null = null;
  @state() private playing = false;
  @state() private savingDVR = false;
  @state() private saveNotice = "";
  private lastScopeKey = "";
  private offStore: (() => void) | null = null;
  private playTimer: ReturnType<typeof setInterval> | null = null;

  override connectedCallback(): void {
    super.connectedCallback();
    this.lastScopeKey = `${store.state.context}|${store.state.atespace}`;
    this.offStore = store.subscribe(() => {
      const nextKey = `${store.state.context}|${store.state.atespace}`;
      if (nextKey !== this.lastScopeKey) {
        this.lastScopeKey = nextKey;
        const activeEntry = this.traceFiles.find(
          (tf) => tf.path === this.dvrSource,
        );
        if (activeEntry?.scope === "saved") {
          this.returnToLive();
        }
        void this.discoverTraces();
      }
      this.requestUpdate();
    });
    void this.discoverTraces();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.offStore?.();
    this.stopPlay();
  }

  private async discoverTraces(): Promise<void> {
    this.traceFiles = await store.listTraceFiles();
  }

  private async saveCurrentDVR(): Promise<void> {
    if (this.savingDVR || store.state.dvrFrames.length === 0) return;
    this.savingDVR = true;
    this.saveNotice = "";
    try {
      const res = await store.saveDVRSession();
      if (res.ok && res.path) {
        await this.discoverTraces();
        const fileName = res.path.split("/").pop() ?? "saved";
        this.saveNotice = `Saved ${fileName}`;
        setTimeout(() => {
          if (this.saveNotice === `Saved ${fileName}`) {
            this.saveNotice = "";
          }
        }, 3500);
      } else {
        this.saveNotice = res.error ?? "Save failed";
      }
    } finally {
      this.savingDVR = false;
    }
  }

  private async selectSource(src: string): Promise<void> {
    this.stopPlay();
    this.dvrSource = src;
    if (src === "live") {
      this.traceFrames = [];
      this.scrubIndex = null;
      return;
    }
    const frames = await store.loadTraceFile(src);
    this.traceFrames = frames;
    this.scrubIndex = frames.length > 0 ? 0 : null;
  }

  private togglePlay(frames: DVRFrame[]): void {
    if (this.playing) {
      this.stopPlay();
      return;
    }
    if (frames.length === 0) return;
    if (this.scrubIndex === null || this.scrubIndex >= frames.length - 1) {
      this.scrubIndex = 0;
    }
    this.playing = true;
    this.playTimer = setInterval(() => {
      const curFrames =
        this.dvrSource === "live" ? store.state.dvrFrames : this.traceFrames;
      const next = (this.scrubIndex ?? 0) + 1;
      if (next >= curFrames.length) {
        this.scrubIndex = Math.max(0, curFrames.length - 1);
        this.stopPlay();
      } else {
        this.scrubIndex = next;
      }
    }, 900);
  }

  private stopPlay(): void {
    if (this.playTimer) {
      clearInterval(this.playTimer);
      this.playTimer = null;
    }
    this.playing = false;
  }

  private returnToLive(): void {
    this.stopPlay();
    this.dvrSource = "live";
    this.traceFrames = [];
    this.scrubIndex = null;
  }

  private onWheel = (e: WheelEvent): void => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    this.zoom = Math.min(
      MAX_ZOOM,
      Math.max(MIN_ZOOM, this.zoom * Math.exp(-e.deltaY * 0.01)),
    );
  };

  private computeLit(edges: GraphEdge[]): Set<string> | null {
    if (!this.hover) return null;
    const set = new Set([this.hover]);
    for (const e of edges) {
      if (e.from === this.hover) set.add(e.to);
      if (e.to === this.hover) set.add(e.from);
    }
    if (
      this.hover.startsWith("repo:") ||
      this.hover.startsWith("file:") ||
      this.hover.startsWith("mcp:")
    ) {
      for (const e of edges)
        if (e.from.startsWith("ws:") && set.has(e.from)) set.add(e.to);
    } else if (this.hover.startsWith("task:")) {
      for (const e of edges) {
        if (e.to.startsWith("ws:") && set.has(e.to)) set.add(e.from);
        if (e.to.startsWith("task:") && set.has(e.to)) {
          for (const we of edges) {
            if (we.to === e.to && we.from.startsWith("ws:")) {
              set.add(we.from);
              for (const se of edges) {
                if (se.to === we.from) set.add(se.from);
              }
            }
          }
        }
      }
    }
    return set;
  }

  private renderDVRBar(frames: DVRFrame[], activeFrame: DVRFrame | null) {
    const s = store.state;
    const isLiveFollowing =
      this.dvrSource === "live" && this.scrubIndex === null;
    const maxIdx = Math.max(0, frames.length - 1);
    const curIdx =
      this.scrubIndex !== null ? Math.min(this.scrubIndex, maxIdx) : maxIdx;
    const ctxLabel = shortName(s.context || "local");
    const savedTraces = this.traceFiles.filter((tf) => tf.scope === "saved");
    const sampleTraces = this.traceFiles.filter((tf) => tf.scope === "sample");
    const activeEntry = this.traceFiles.find(
      (tf) => tf.path === this.dvrSource,
    );

    return html`
      <div
        class="topo-dvr"
        role="region"
        aria-label="Timeline DVR and trace replay"
      >
        <select
          class="input small topo-dvr-select"
          aria-label="Replay source"
          .value=${this.dvrSource}
          @change=${(e: Event) =>
            void this.selectSource((e.target as HTMLSelectElement).value)}
        >
          <optgroup label="Live (${ctxLabel} · ${s.atespace})">
            <option value="live" ?selected=${this.dvrSource === "live"}>
              Session DVR (${s.dvrFrames.length} frames · ${ctxLabel})
            </option>
          </optgroup>
          ${
            savedTraces.length > 0
              ? html`
                  <optgroup label="Saved Traces (${ctxLabel} · ${s.atespace})">
                    ${savedTraces.map(
                      (tf) => html`
                        <option
                          value=${tf.path}
                          ?selected=${this.dvrSource === tf.path}
                        >
                          Saved: ${tf.name}.jsonl
                        </option>
                      `,
                    )}
                  </optgroup>
                `
              : nothing
          }
          ${
            sampleTraces.length > 0
              ? html`
                  <optgroup
                    label="Offline Sample Library (ax-experiments/viz/traces)"
                  >
                    ${sampleTraces.map(
                      (tf) => html`
                        <option
                          value=${tf.path}
                          ?selected=${this.dvrSource === tf.path}
                        >
                          Sample: ${tf.name}.jsonl
                        </option>
                      `,
                    )}
                  </optgroup>
                `
              : nothing
          }
        </select>

        ${
          activeEntry?.scope === "sample"
            ? html`<span
                class="caption faint"
                title="Pre-recorded trace from ax-experiments/viz/traces (independent of active cluster)"
                >Offline sample</span
              >`
            : nothing
        }

        <button
          class="btn small icon"
          ?disabled=${frames.length <= 1}
          title=${this.playing ? "Pause replay" : "Play timeline"}
          aria-label=${this.playing ? "Pause replay" : "Play replay"}
          @click=${() => this.togglePlay(frames)}
        >
          ${icon(this.playing ? "pause" : "play", 12)}
        </button>

        <input
          type="range"
          class="topo-dvr-slider"
          aria-label="Timeline scrubber"
          min="0"
          max=${String(maxIdx)}
          step="1"
          ?disabled=${frames.length <= 1}
          .value=${String(curIdx)}
          @input=${(e: Event) => {
            this.stopPlay();
            this.scrubIndex = Number((e.target as HTMLInputElement).value);
          }}
        />

        <span class="caption mono num topo-dvr-pos">
          ${
            frames.length > 0
              ? `${curIdx + 1}/${frames.length} · ${activeFrame?.label ?? ""}`
              : "0/0"
          }
        </span>

        ${
          activeFrame?.note
            ? html`<span
                class="caption ellipsis topo-dvr-note"
                title=${activeFrame.note}
                ><bdi dir="ltr">${activeFrame.note}</bdi></span
              >`
            : nothing
        }

        <span class="spacer"></span>

        ${
          this.saveNotice
            ? html`<span class="caption" style="color:var(--green)"
                >${this.saveNotice}</span
              >`
            : nothing
        }

        <button
          class="btn small"
          ?disabled=${this.savingDVR || s.dvrFrames.length === 0}
          title="Save live Session DVR frames to ~/.ax/traces/${ctxLabel}/${s.atespace}/"
          @click=${() => void this.saveCurrentDVR()}
        >
          ${icon("save", 12)} Save DVR
        </button>

        <button
          class="btn small ${isLiveFollowing ? "primary" : ""}"
          title="Return to live real-time topology"
          @click=${() => this.returnToLive()}
        >
          ${icon("circle", 8, {
            color: isLiveFollowing ? "currentColor" : "var(--green)",
          })}
          Live
        </button>
      </div>
    `;
  }

  override render() {
    const s = store.state;
    const frames = this.dvrSource === "live" ? s.dvrFrames : this.traceFrames;
    const isLiveFollowing =
      this.dvrSource === "live" && this.scrubIndex === null;
    const activeFrame =
      !isLiveFollowing && frames.length > 0
        ? (frames[
            Math.min(this.scrubIndex ?? frames.length - 1, frames.length - 1)
          ] ?? null)
        : (frames[frames.length - 1] ?? null);
    const viewState: Pick<State, "tasks" | "workspaces" | "details"> =
      !isLiveFollowing && activeFrame ? activeFrame : s;
    const graph = layoutGraph(viewState);
    const lit = this.computeLit(graph.edges);
    const edgeLit = (e: GraphEdge) =>
      !lit || (lit.has(e.from) && lit.has(e.to));
    const empty =
      viewState.tasks.length === 0 && viewState.workspaces.length === 0;

    return html`
      <div class="topology-page">
        <div class="topology">
          <div class="topology-head">
            <div class="page-header">
              <div>
                <h1>Map</h1>
                <p>
                  How sources feed workspaces and workspaces feed tasks. Running
                  edges flow.
                </p>
              </div>
              <div class="spacer"></div>
              <div class="row topo-legend">
                ${LEGEND.map(
                  (p) => html`
                    <span class="row" style="gap:4px">
                      ${renderPhaseIcon(p, 12)}
                      <span class="caption muted">${phaseLabel(p)}</span>
                    </span>
                  `,
                )}
                <input
                  type="range"
                  min=${MIN_ZOOM}
                  max=${MAX_ZOOM}
                  step="0.05"
                  .value=${String(this.zoom)}
                  aria-label="Zoom"
                  title="Zoom ${Math.round(this.zoom * 100)}% (pinch to zoom, double-click to reset)"
                  style="width:120px;margin-left:8px"
                  @input=${(e: Event) =>
                    (this.zoom = +(e.target as HTMLInputElement).value)}
                />
              </div>
            </div>
          </div>

          <div
            class="topo-scroll dotgrid"
            tabindex="0"
            role="region"
            aria-label="Topology map"
            @wheel=${this.onWheel}
            @dblclick=${(e: MouseEvent) => {
              if (!(e.target as HTMLElement).closest(".topo-node"))
                this.zoom = 1;
            }}
          >
            ${
              empty
                ? html`
                    <div class="empty">
                      ${icon("network", 28)}
                      <div
                        style="font-weight:600;color:var(--on-surface-variant)"
                      >
                        Nothing to draw yet
                      </div>
                      <div class="caption">
                        Create a Workspace or Task in Deploy to see it here.
                      </div>
                    </div>
                  `
                : html`
                    <div
                      class="topo-sizer"
                      style="width:${
                        graph.width * this.zoom
                      }px;height:${graph.height * this.zoom}px"
                    >
                      <div
                        class="topo-canvas"
                        style="width:${graph.width}px;height:${graph.height}px;transform:scale(${
                          this.zoom
                        }) translateX(${-graph.left}px)"
                      >
                        <svg
                          class="topo-edges"
                          width=${graph.width + graph.left}
                          height=${graph.height}
                          aria-hidden="true"
                        >
                          <g>
                            ${graph.edges.map(
                              (e) => svg`
                              <g class="topo-edge" style="opacity:${edgeLit(e) ? 1 : 0.15}">
                                <path
                                  d=${e.d}
                                  fill="none"
                                  stroke=${e.color}
                                  stroke-dasharray=${e.dashed ? "5 5" : "none"}
                                  stroke-opacity=${e.color === "var(--purple)" ? 0.55 : 0.8}
                                  stroke-width=${lit && edgeLit(e) ? 2.5 : 1.6}
                                />
                                ${
                                  e.flowing
                                    ? [0, 0.55, 1.1].map(
                                        (delay) => svg`
                                          <circle r="3.2" fill=${e.color}>
                                            <animateMotion
                                              dur="1.65s"
                                              begin="${delay}s"
                                              repeatCount="indefinite"
                                              path=${e.d}
                                            />
                                          </circle>
                                        `,
                                      )
                                    : nothing
                                }
                              </g>
                            `,
                            )}
                          </g>
                        </svg>

                        ${graph.nodes.map((n) => {
                          const d = describeNode(n.kind);
                          const task =
                            n.kind.type === "task" ? n.kind.task : null;
                          const nodeSnap = task
                            ? matchSnapshotForTask(
                                task,
                                s.snapshots,
                                activeFrame?.snapshots,
                              )
                            : null;
                          return html`
                            <div
                              class="topo-node card ${
                                task ? "clickable" : ""
                              } ${this.hover === n.id ? "hovered" : ""} ${
                                task && task.id === s.selectedTaskID
                                  ? "selected"
                                  : ""
                              }"
                              title=${
                                nodeSnap
                                  ? `${d.tooltip} · Snapshot ${nodeSnap.name}.tar.gz available`
                                  : d.tooltip
                              }
                              style="left:${n.x - NODE_W / 2}px;top:${
                                n.y - NODE_H / 2
                              }px;width:${NODE_W}px;height:${NODE_H}px;opacity:${
                                !lit || lit.has(n.id) ? 1 : 0.25
                              };--tint:${d.tint}"
                              @mouseenter=${() => (this.hover = n.id)}
                              @mouseleave=${() => {
                                if (this.hover === n.id) this.hover = null;
                              }}
                              @click=${() => {
                                if (task) {
                                  store.set({
                                    selectedTaskID:
                                      task.id === s.selectedTaskID
                                        ? null
                                        : task.id,
                                  });
                                }
                              }}
                            >
                              <div class="topo-icon">
                                ${icon(d.iconName, 16, { color: d.tint })}
                              </div>
                              <div class="col topo-text">
                                <div class="topo-title ellipsis">
                                  <bdi dir="ltr">${d.title}</bdi>
                                </div>
                                <div class="topo-sub ellipsis">
                                  ${d.subtitle}
                                </div>
                              </div>
                              ${
                                nodeSnap
                                  ? html`<span
                                      class="topo-snap-dot"
                                      title="Workspace snapshot: ${nodeSnap.name}.tar.gz"
                                      >${icon("save", 11, {
                                        color: "var(--teal)",
                                      })}</span
                                    >`
                                  : nothing
                              }
                              ${task ? renderPhaseIcon(task.phase, 13) : nothing}
                            </div>
                          `;
                        })}
                      </div>
                    </div>
                  `
            }
          </div>
          ${this.renderDVRBar(frames, activeFrame)}
        </div>
        ${(() => {
          const replayTask =
            !isLiveFollowing && s.selectedTaskID
              ? (viewState.tasks.find((x) => x.id === s.selectedTaskID) ?? null)
              : null;
          const inspTask =
            replayTask ??
            s.tasks.find((x) => x.id === s.selectedTaskID) ??
            null;
          const inspDetail = replayTask
            ? (viewState.details[replayTask.id] ?? null)
            : null;
          const inspSnap = inspTask
            ? matchSnapshotForTask(
                inspTask,
                s.snapshots,
                activeFrame?.snapshots,
              )
            : null;
          return html`<ax-task-inspector
            .task=${replayTask}
            .replayDetail=${inspDetail}
            .replaySnapshot=${inspSnap}
            .isReplay=${!isLiveFollowing}
          ></ax-task-inspector>`;
        })()}
      </div>
    `;
  }

  static override styles = [
    sharedStyles,
    css`
      :host {
        display: block;
        height: 100%;
      }
      .topology-page {
        display: flex;
        height: 100%;
        min-width: 0;
      }
      .topology {
        flex: 1;
        min-width: 0;
        height: 100%;
        display: flex;
        flex-direction: column;
      }
      .topology-head {
        padding: 24px 28px 0;
        flex: none;
      }
      .topology-head .page-header {
        margin-bottom: 12px;
      }
      .topo-legend {
        gap: 12px;
      }
      .topo-scroll {
        flex: 1;
        min-height: 0;
        overflow: auto;
        border-top: 1px solid var(--border);
        position: relative;
      }
      .topo-dvr {
        flex: none;
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 8px 18px;
        border-top: 1px solid var(--border);
        background: var(--surface-bright);
        min-width: 0;
      }
      .topo-dvr-select {
        height: 26px;
        font-size: 12px;
        max-width: 240px;
      }
      .topo-dvr-slider {
        width: 160px;
        flex: none;
      }
      .topo-dvr-pos {
        color: var(--on-surface-variant);
        white-space: nowrap;
      }
      .topo-dvr-note {
        padding: 2px 8px;
        border-radius: 999px;
        background: var(--surface-container);
        border: 1px solid var(--border);
        color: var(--on-surface);
        max-width: 340px;
      }
      .topo-sizer {
        position: relative;
        margin: 8px auto 24px;
      }
      .topo-canvas {
        position: absolute;
        left: 0;
        top: 0;
        transform-origin: 0 0;
      }
      .topo-edges {
        position: absolute;
        left: 0;
        top: 0;
        pointer-events: none;
        overflow: visible;
      }
      .topo-edge {
        transition: opacity var(--duration-fast) var(--easing-standard);
      }
      .topo-node {
        position: absolute;
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 0 12px 0 10px;
        transition:
          opacity var(--duration-fast) var(--easing-standard),
          box-shadow var(--duration-fast) var(--easing-standard),
          transform var(--duration-fast) var(--easing-standard);
      }
      .topo-node.hovered {
        box-shadow:
          0 0 0 3px color-mix(in srgb, var(--tint) 18%, transparent),
          var(--shadow-2);
        transform: translateY(-1px);
      }
      .topo-node.clickable {
        cursor: pointer;
      }
      .topo-node.selected {
        box-shadow:
          0 0 0 2px var(--tint),
          var(--shadow-2);
      }
      .topo-icon {
        width: 32px;
        height: 32px;
        border-radius: var(--radius-s);
        flex: none;
        display: flex;
        align-items: center;
        justify-content: center;
        background: color-mix(in srgb, var(--tint) 14%, transparent);
      }
      .topo-text {
        min-width: 0;
        flex: 1;
        gap: 1px;
      }
      .topo-title {
        font-weight: 600;
        font-size: 13px;
      }
      .topo-sub {
        font-size: 11px;
        color: var(--on-surface-variant);
      }
      .topo-snap-dot {
        display: inline-flex;
        align-items: center;
        flex: none;
      }
    `,
  ];
}
