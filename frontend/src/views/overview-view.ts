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
import { customElement, property, state } from "lit/decorators.js";
import type { A2APromptResult, AgentCardResult } from "../bridge";
import {
  type IconName,
  icon,
  renderPhaseBadge,
  renderPhaseIcon,
  since,
} from "../icons";
import {
  type AXGateway,
  type AXModel,
  type AXTask,
  type AXWorkspace,
  type Condition,
  PHASES,
  type Phase,
  type TaskDetail,
  buildTaskCLICommands,
  comparePhase,
  isLocalContext,
  phaseColor,
  phaseLabel,
  repoName,
  shortImage,
  shortName,
  validateLabel,
} from "../model/resources";
import {
  type CredentialSecretStatus,
  probeCredentialSecret,
} from "../model/secrets";
import { loadRegistries, resolveImageDigest } from "../model/designer";
import {
  type MoveStep,
  moveSteps,
  moveTask,
  needsPinning,
  taskExistsAt,
} from "../model/move";
import {
  type WorkspaceSnapshot,
  matchSnapshotForTask,
  store,
} from "../model/store";
import { sharedStyles } from "../shared-styles";
import "./task-logs";

const STATE_ORDER: Phase[] = [
  "running",
  "pending",
  "suspended",
  "failed",
  "terminating",
  "completed",
];
const stateRank = (p: Phase) => {
  const i = STATE_ORDER.indexOf(p);
  return i < 0 ? STATE_ORDER.length : i;
};

type SortKey = "name" | "state" | "workspace" | "image" | "worker" | "age";
type Sort = { key: SortKey; dir: 1 | -1 };

const COLUMNS: { key: SortKey; title: string }[] = [
  { key: "name", title: "Name" },
  { key: "state", title: "State" },
  { key: "workspace", title: "Workspace" },
  { key: "image", title: "Image" },
  { key: "worker", title: "Actor" },
  { key: "age", title: "Age" },
];

interface TaskAction {
  label: string;
  iconName: IconName;
  run: () => void;
  danger?: boolean;
}

export function actionsForTask(
  t: AXTask,
  onDelete: () => void,
  onMove?: () => void,
): TaskAction[] {
  const a: TaskAction[] = [];
  if (
    t.phase === "suspended" ||
    t.phase === "failed" ||
    t.phase === "completed"
  ) {
    a.push({
      label: "Resume",
      iconName: "play",
      run: () => void store.resume(t),
    });
  }
  if (t.phase === "running" || t.phase === "pending") {
    a.push({
      label: "Suspend",
      iconName: "pause",
      run: () => void store.suspend(t),
    });
  }
  if (t.phase === "running") {
    a.push({
      label: "Terminal",
      iconName: "terminal",
      run: () => store.openTerminal(t),
    });
  }
  if (onMove) {
    a.push({
      label: "Move…",
      iconName: "arrow-right-left",
      run: onMove,
    });
  }
  a.push({
    label: "Delete…",
    iconName: "trash",
    run: onDelete,
    danger: true,
  });
  return a;
}

const INSPECTOR_WIDTH_KEY = "ax-central.inspector.width";
const INSPECTOR_DEFAULT_WIDTH = 380;
const INSPECTOR_WIDE_WIDTH = 640;
const INSPECTOR_MIN_WIDTH = 340;
const INSPECTOR_MAX_WIDTH = 780;

function formatClusterName(ctx: string): string {
  if (ctx === "local") {
    return `local (Apple container · ${store.state.settings.localServer || "localhost:8090"})`;
  }
  if (ctx === "local-podman" || ctx === "local-b") {
    return `local-podman (Podman Cluster B · ${store.state.settings.localServerB || "localhost:8091"})`;
  }
  return shortName(ctx || "local");
}

function loadInspectorWidth(): number {
  const raw = Number(localStorage.getItem(INSPECTOR_WIDTH_KEY));
  if (!Number.isFinite(raw) || raw < INSPECTOR_MIN_WIDTH) {
    return INSPECTOR_DEFAULT_WIDTH;
  }
  return Math.min(INSPECTOR_MAX_WIDTH, Math.round(raw));
}

@customElement("ax-task-inspector")
export class AxTaskInspector extends LitElement {
  @property({ attribute: false }) task: AXTask | null = null;
  @property({ attribute: false }) replayDetail: TaskDetail | null = null;
  @property({ attribute: false }) replaySnapshot: WorkspaceSnapshot | null =
    null;
  @property({ attribute: false }) isReplay = false;
  @state() private showManifest = false;
  @state() private manifestLoading = false;
  @state() private manifestError: string | null = null;
  @state() private copied = false;
  @state() private copiedCLI: string | null = null;
  @state() private confirmDelete: AXTask | null = null;
  @state() private movingTask: AXTask | null = null;
  @state() private inspectorWidth = loadInspectorWidth();
  @state() private dragging = false;
  @state() private agentCard: AgentCardResult | null = null;
  @state() private cardProbedKey = "";
  @state() private a2aPrompt = "";
  @state() private a2aContextID = "hero-demo-session";
  @state() private a2aSuspendAfter = false;
  @state() private a2aSending = false;
  @state() private a2aLastResult: A2APromptResult | null = null;
  @state() private snapOpenPath: string | null = null;
  @state() private snapLoading = false;
  @state() private snapFiles: string[] = [];
  @state() private snapPreviews: Record<string, string> = {};
  @state() private snapSelectedFile: string | null = null;
  private offStore: (() => void) | null = null;
  private lastInspectedTaskID = "";

  override connectedCallback(): void {
    super.connectedCallback();
    this.inspectorWidth = loadInspectorWidth();
    this.offStore = store.subscribe(() => this.requestUpdate());
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.offStore?.();
  }

  private resolveActiveTask(): AXTask | null {
    return (
      this.task ??
      store.state.tasks.find((x) => x.id === store.state.selectedTaskID) ??
      null
    );
  }

  override willUpdate(): void {
    const active = this.resolveActiveTask();
    const nextID = active?.id ?? "";
    if (nextID !== this.lastInspectedTaskID) {
      this.lastInspectedTaskID = nextID;
      this.manifestError = null;
      this.manifestLoading = false;
      if (this.showManifest && active && !this.isReplay) {
        const existing = store.state.details[active.id]?.manifest;
        if (!existing) {
          void this.ensureTaskManifest(active);
        }
      }
    }
  }

  private setInspectorWidth(w: number): void {
    const clamped = Math.max(
      INSPECTOR_MIN_WIDTH,
      Math.min(INSPECTOR_MAX_WIDTH, Math.round(w)),
    );
    this.inspectorWidth = clamped;
    localStorage.setItem(INSPECTOR_WIDTH_KEY, String(clamped));
  }

  private toggleInspectorWidth(): void {
    const next =
      this.inspectorWidth > INSPECTOR_DEFAULT_WIDTH
        ? INSPECTOR_DEFAULT_WIDTH
        : INSPECTOR_WIDE_WIDTH;
    this.setInspectorWidth(next);
  }

  private resetInspectorWidth = (): void => {
    this.setInspectorWidth(INSPECTOR_DEFAULT_WIDTH);
  };

  private startResize = (e: MouseEvent): void => {
    e.preventDefault();
    const rightEdge = this.getBoundingClientRect().right;
    this.dragging = true;
    const move = (ev: MouseEvent) => {
      this.setInspectorWidth(rightEdge - ev.clientX);
    };
    const up = () => {
      this.dragging = false;
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      document.body.style.cursor = "";
    };
    document.body.style.cursor = "col-resize";
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };

  private async ensureTaskManifest(t: AXTask): Promise<string | null> {
    const existing = store.state.details[t.id]?.manifest;
    if (existing) {
      this.manifestError = null;
      return existing;
    }
    this.manifestLoading = true;
    this.manifestError = null;
    try {
      const yaml = await store.loadManifest("task", t.name);
      if (this.resolveActiveTask()?.id === t.id) {
        this.manifestLoading = false;
      }
      return yaml;
    } catch (err) {
      if (this.resolveActiveTask()?.id === t.id) {
        this.manifestError = err instanceof Error ? err.message : String(err);
        this.manifestLoading = false;
      }
      return null;
    }
  }

  private toggleManifest(t: AXTask, detail?: TaskDetail): void {
    this.showManifest = !this.showManifest;
    if (this.showManifest && !this.isReplay && !detail?.manifest) {
      void this.ensureTaskManifest(t);
    }
  }

  private async copyManifest(t: AXTask, manifest?: string): Promise<void> {
    let text = manifest;
    if (!text && !this.isReplay) {
      text = (await this.ensureTaskManifest(t)) ?? undefined;
    }
    if (!text) return;
    await navigator.clipboard.writeText(text);
    this.copied = true;
    setTimeout(() => (this.copied = false), 1400);
  }

  private async copyCLI(id: string, cmd: string): Promise<void> {
    await navigator.clipboard.writeText(cmd);
    this.copiedCLI = id;
    setTimeout(() => {
      if (this.copiedCLI === id) this.copiedCLI = null;
    }, 1400);
  }

  private async toggleInlineSnapshot(snap: WorkspaceSnapshot): Promise<void> {
    if (this.snapOpenPath === snap.path) {
      this.snapOpenPath = null;
      return;
    }
    this.snapOpenPath = snap.path;
    this.snapLoading = true;
    this.snapFiles = [];
    this.snapPreviews = {};
    this.snapSelectedFile = null;
    const res = await store.inspectSnapshot(snap);
    if (this.snapOpenPath === snap.path) {
      this.snapFiles = res.files;
      this.snapPreviews = res.previews;
      this.snapSelectedFile =
        res.files.find((f) =>
          /DECISION|REPORT|review|output|audit|migrated/i.test(f),
        ) ??
        res.files[0] ??
        null;
      this.snapLoading = false;
    }
  }

  private renderInlineSnapshot(snap: WorkspaceSnapshot | null) {
    if (!snap) return nothing;
    const isOpen = this.snapOpenPath === snap.path;
    const formatBytes = (b: number) =>
      b >= 1024 * 1024
        ? `${(b / (1024 * 1024)).toFixed(1)} MB`
        : b >= 1024
          ? `${(b / 1024).toFixed(1)} KB`
          : `${b} B`;
    const content = this.snapSelectedFile
      ? this.snapPreviews[this.snapSelectedFile]
      : undefined;

    return html`
      <section
        class="inspector-section"
        aria-label="Correlated workspace snapshot"
      >
        <div class="row" style="margin-bottom:6px">
          <h4 style="margin:0">Workspace Snapshot</h4>
          <span class="spacer"></span>
          <button
            type="button"
            class="btn small"
            @click=${() => void this.toggleInlineSnapshot(snap)}
          >
            ${icon("save", 12, { color: "var(--teal)" })}
            ${isOpen ? "Hide Files" : "Inspect Files"}
          </button>
        </div>
        <div class="caption faint mono ellipsis" title=${snap.path}>
          <bdi dir="ltr">${snap.name}.tar.gz</bdi> ·
          ${formatBytes(snap.sizeBytes)}
          ${snap.updatedAt ? ` · ${snap.updatedAt}` : ""}
        </div>
        ${
          isOpen
            ? this.snapLoading
              ? html`<div class="caption faint" style="margin-top:8px">
                  Reading archive contents…
                </div>`
              : this.snapFiles.length === 0
                ? html`<div class="caption faint" style="margin-top:8px">
                    No readable files in snapshot archive.
                  </div>`
                : html`
                    <div class="inline-snap-box">
                      <div
                        class="inline-snap-files"
                        role="listbox"
                        aria-label="Snapshot files"
                      >
                        ${this.snapFiles.map(
                          (f) => html`
                            <button
                              type="button"
                              class="inline-snap-file ${
                                f === this.snapSelectedFile ? "active" : ""
                              }"
                              role="option"
                              aria-selected=${
                                f === this.snapSelectedFile ? "true" : "false"
                              }
                              @click=${() => (this.snapSelectedFile = f)}
                            >
                              <bdi dir="ltr">${f}</bdi>
                            </button>
                          `,
                        )}
                      </div>
                      ${
                        this.snapSelectedFile
                          ? html`
                              <pre
                                class="inline-snap-preview mono selectable"
                                tabindex="0"
                                aria-label="Snapshot file preview"
                              >
${content ?? "(binary or > 32 KB file)"}</pre>
                            `
                          : nothing
                      }
                    </div>
                  `
            : nothing
        }
      </section>
    `;
  }

  private maybeProbeAgentCard(t: AXTask | null): void {
    if (!t) {
      this.agentCard = null;
      this.cardProbedKey = "";
      return;
    }
    const key = `${store.state.context}:${t.id}:${t.phase}`;
    if (key === this.cardProbedKey) return;
    this.cardProbedKey = key;
    if (t.phase !== "running") {
      return;
    }
    void store.probeAgentCard(t).then((card) => {
      if (this.cardProbedKey === key) {
        this.agentCard = card;
      }
    });
  }

  private async submitA2APrompt(t: AXTask): Promise<void> {
    const prompt = this.a2aPrompt.trim();
    if (!prompt || this.a2aSending) return;
    this.a2aSending = true;
    try {
      const res = await store.promptAgent(t, prompt, {
        contextId: this.a2aContextID.trim() || "ax-central-session",
        wakeIfSuspended: true,
        suspendAfter: this.a2aSuspendAfter,
      });
      this.a2aLastResult = res;
      if (res.ok) {
        this.a2aPrompt = "";
      }
    } finally {
      this.a2aSending = false;
    }
  }

  private renderA2AConsole(t: AXTask) {
    const card = this.agentCard;
    return html`
      <section class="inspector-section">
        <div class="row" style="margin-bottom:8px">
          <h4 style="margin:0">A2A Agent &amp; Prompt Console</h4>
          <span class="spacer"></span>
          <button
            class="btn small ghost"
            title="Probe /.well-known/agent-card.json"
            @click=${() => {
              this.cardProbedKey = "";
              this.maybeProbeAgentCard(t);
            }}
          >
            ${icon("refresh", 11)} Probe Card
          </button>
        </div>

        ${
          card?.available
            ? html`
                <div class="a2a-card">
                  <div class="row">
                    ${icon("sparkles", 13, { color: "var(--primary)" })}
                    <strong class="mono"
                      ><bdi dir="ltr">${card.name || t.name}</bdi></strong
                    >
                    ${
                      card.version
                        ? html`<span class="caption faint mono"
                            >v${card.version}</span
                          >`
                        : nothing
                    }
                  </div>
                  ${
                    card.description
                      ? html`<div class="caption muted">
                          ${card.description}
                        </div>`
                      : nothing
                  }
                  ${
                    card.skills?.length
                      ? html`
                          <div class="row" style="gap:4px;flex-wrap:wrap">
                            ${card.skills.map(
                              (sk) => html`
                                <span
                                  class="a2a-skill-pill"
                                  title=${sk.description}
                                  ><bdi dir="ltr"
                                    >${sk.name || sk.id}</bdi
                                  ></span
                                >
                              `,
                            )}
                          </div>
                        `
                      : nothing
                  }
                </div>
              `
            : nothing
        }

        <div class="col" style="gap:6px">
          <div class="row" style="gap:6px">
            <label class="caption faint" for="a2a-ctx-id">Session</label>
            <input
              id="a2a-ctx-id"
              class="input mono"
              style="flex:1;height:26px;font-size:11.5px"
              aria-label="A2A Session Context ID"
              .value=${this.a2aContextID}
              placeholder="hero-demo-session"
              @input=${(e: Event) =>
                (this.a2aContextID = (e.target as HTMLInputElement).value)}
            />
          </div>
          <textarea
            class="textarea"
            rows="2"
            aria-label="A2A prompt message"
            placeholder=${
              t.phase === "running"
                ? "Send an A2A message/send turn to this agent…"
                : "Task is suspended — sending a prompt will wake it automatically…"
            }
            .value=${this.a2aPrompt}
            @input=${(e: Event) =>
              (this.a2aPrompt = (e.target as HTMLTextAreaElement).value)}
          ></textarea>
          <div class="row" style="gap:8px;flex-wrap:wrap">
            <label
              class="row caption muted"
              style="gap:5px;cursor:pointer"
              title="Automatically suspend the sandbox back to scale-to-zero once the A2A turn finishes"
            >
              <input
                type="checkbox"
                .checked=${this.a2aSuspendAfter}
                @change=${(e: Event) =>
                  (this.a2aSuspendAfter = (
                    e.target as HTMLInputElement
                  ).checked)}
              />
              Suspend on idle after reply
            </label>
            <span class="spacer"></span>
            <button
              class="btn small primary"
              ?disabled=${!this.a2aPrompt.trim() || this.a2aSending}
              @click=${() => void this.submitA2APrompt(t)}
            >
              ${icon(this.a2aSending ? "loader" : "play", 12, {
                className: this.a2aSending ? "spin" : "",
              })}
              ${
                this.a2aSending
                  ? "Sending…"
                  : t.phase === "running"
                    ? "Send Prompt"
                    : "Wake & Prompt"
              }
            </button>
          </div>
          ${
            this.a2aLastResult
              ? html`
                  <div
                    class="a2a-reply selectable ${
                      this.a2aLastResult.ok ? "" : "err"
                    }"
                  >
                    <div class="row" style="margin-bottom:4px">
                      <strong style="font-size:11px">
                        ${this.a2aLastResult.ok ? "Agent Reply" : "A2A Error"}
                      </strong>
                      ${
                        this.a2aLastResult.traceId
                          ? html`<span class="caption faint mono"
                              >trace:${this.a2aLastResult.traceId.slice(
                                0,
                                8,
                              )}</span
                            >`
                          : nothing
                      }
                    </div>
                    <div style="font-size:12px;white-space:pre-wrap">
                      ${
                        this.a2aLastResult.ok
                          ? this.a2aLastResult.reply
                          : this.a2aLastResult.error
                      }
                    </div>
                  </div>
                `
              : nothing
          }
        </div>
      </section>
    `;
  }

  private renderLifecycle(phase: Phase, conditions: Condition[]) {
    const find = (type: string) => conditions.find((c) => c.type === type);
    const isTrue = (c?: Condition) => c?.status.toLowerCase() === "true";
    const ready = find("Ready");
    const ws = find("WorkspaceReady");
    const green = "var(--green)";
    const stages: {
      id: string;
      iconName: IconName | null;
      done: boolean;
      tint: string;
      hint?: string;
    }[] = [
      { id: "Created", iconName: "plus", done: true, tint: green },
      {
        id: "Workspace",
        iconName: "folder-git",
        done: isTrue(ws) || isTrue(ready),
        tint: green,
        hint: ws?.reason || ws?.message,
      },
      {
        id: "Ready",
        iconName: "bolt",
        done: isTrue(ready),
        tint: green,
        hint: ready?.reason || ready?.message,
      },
    ];
    if (phase !== "running" && phase !== "pending") {
      stages.push({
        id: phaseLabel(phase),
        iconName: null,
        done: true,
        tint: phaseColor(phase),
      });
    }

    return html`
      <div class="lifecycle">
        ${stages.map(
          (st, i) => html`
            <div
              class="stage ${st.done ? "done" : ""}"
              style="--c:${st.tint}"
              title=${st.hint ?? ""}
            >
              ${
                i > 0
                  ? html`<span
                      class="stage-line ${st.done ? "done" : ""}"
                    ></span>`
                  : nothing
              }
              <span class="stage-dot">
                ${
                  st.iconName
                    ? icon(st.iconName, 13)
                    : renderPhaseIcon(phase, 14)
                }
              </span>
              <span class="stage-label">${st.id}</span>
            </div>
          `,
        )}
      </div>
    `;
  }

  override render() {
    const s = store.state;
    const liveTask = s.tasks.find((x) => x.id === s.selectedTaskID) ?? null;
    const t = this.task ?? liveTask;
    const isHistoricalReplay = Boolean(
      this.isReplay &&
      this.task &&
      !s.tasks.some((x) => x.id === this.task!.id),
    );
    this.maybeProbeAgentCard(isHistoricalReplay ? null : t);
    const detail = t
      ? (s.details[t.id] ?? this.replayDetail ?? undefined)
      : undefined;
    const matchedSnapshot = t
      ? (this.replaySnapshot ?? matchSnapshotForTask(t, s.snapshots))
      : null;
    const cliCommands = t
      ? buildTaskCLICommands(
          t,
          store.scopeFor(s.context, t.atespace),
          store.envFor(s.context),
        )
      : [];

    const fields: [string, string | undefined][] = t
      ? [
          ["Cluster", formatClusterName(s.context || "local")],
          ["Image", detail?.image],
          [
            "Command",
            detail?.command.length
              ? detail.command.join(" ")
              : detail?.resolvedArgv?.length
                ? detail.resolvedArgv.join(" ")
                : undefined,
          ],
          ["Goal", detail?.goal],
          [
            "Workspace",
            detail?.workspace
              ? `${detail.workspace} → /workspace`
              : "empty /workspace",
          ],
          ["Gateway", detail?.gateway],
          [
            "Resources",
            detail?.cpu || detail?.memory
              ? `${detail?.cpu ?? "–"} CPU · ${detail?.memory ?? "–"}`
              : undefined,
          ],
          ["Actor", t.actor],
          ["Actor UID", detail?.actorUid],
          ["Template", detail?.ateActorTemplate],
          ["Worker IP", t.workerIP],
          [
            "Debug",
            detail
              ? detail.debug
                ? "on (guest services for ax ssh)"
                : "off"
              : undefined,
          ],
        ]
      : [];

    const isWide = this.inspectorWidth > INSPECTOR_DEFAULT_WIDTH;

    return html`
      <aside
        class="inspector ${t ? "open" : ""} ${this.dragging ? "dragging" : ""}"
        style=${t ? `--inspector-w:${this.inspectorWidth}px` : ""}
        aria-label="Task inspector"
      >
        ${
          t
            ? html`
                <div
                  class="inspector-resizer"
                  title="Drag to resize · Double-click to reset width"
                  @mousedown=${this.startResize}
                  @dblclick=${this.resetInspectorWidth}
                ></div>
                <div class="inspector-inner fade-in">
                  <header class="inspector-head">
                    <div class="col" style="gap:6px;min-width:0">
                      <strong
                        class="inspector-title ellipsis selectable"
                        title=${t.name}
                        ><bdi dir="ltr">${t.name}</bdi></strong
                      >
                      <div class="row">
                        ${renderPhaseBadge(t.phase)}
                        <span class="caption faint"
                          ><bdi dir="ltr"
                            >${shortName(s.context || "local")} /
                            ${t.atespace}</bdi
                          >
                          · ${t.age}</span
                        >
                      </div>
                    </div>
                    <span class="spacer"></span>
                    <button
                      class="btn ghost icon small"
                      title=${
                        isWide
                          ? "Restore default inspector width (380px)"
                          : "Expand inspector width (640px)"
                      }
                      aria-label=${
                        isWide
                          ? "Restore inspector width"
                          : "Expand inspector width"
                      }
                      @click=${() => this.toggleInspectorWidth()}
                    >
                      ${icon(isWide ? "minimize" : "maximize", 14)}
                    </button>
                    <button
                      class="btn ghost icon small"
                      title="Close"
                      aria-label="Close inspector"
                      @click=${() => store.set({ selectedTaskID: null })}
                    >
                      ${icon("x", 15)}
                    </button>
                  </header>

                  <div class="inspector-body">
                    ${this.renderLifecycle(t.phase, detail?.conditions ?? [])}

                    <div class="row" style="flex-wrap:wrap">
                      ${
                        !isHistoricalReplay
                          ? actionsForTask(
                              t,
                              () => (this.confirmDelete = t),
                              () => (this.movingTask = t),
                            ).map(
                              (a) => html`
                                <button
                                  class="btn small ${a.danger ? "danger" : ""}"
                                  @click=${a.run}
                                >
                                  ${icon(a.iconName, 12)}
                                  ${a.label.replace("…", "")}
                                </button>
                              `,
                            )
                          : html`<span class="caption faint"
                              >Recorded trace node (task no longer live on
                              cluster)</span
                            >`
                      }
                    </div>

                    ${
                      cliCommands.length > 0
                        ? html`
                            <section
                              class="inspector-section"
                              aria-label="Copy ax CLI commands"
                            >
                              <h4>CLI</h4>
                              <div class="row cli-copy-row">
                                ${cliCommands.map(
                                  (c) => html`
                                    <button
                                      type="button"
                                      class="btn small ghost mono"
                                      title="Copy: ${c.command}"
                                      aria-label="Copy ${c.label} command"
                                      @click=${() =>
                                        void this.copyCLI(c.id, c.command)}
                                    >
                                      ${icon(
                                        this.copiedCLI === c.id
                                          ? "check"
                                          : "copy",
                                        11,
                                      )}
                                      ${
                                        this.copiedCLI === c.id
                                          ? "Copied"
                                          : c.label
                                      }
                                    </button>
                                  `,
                                )}
                              </div>
                            </section>
                          `
                        : nothing
                    }
                    ${this.renderInlineSnapshot(matchedSnapshot)}

                    <section class="inspector-section">
                      <h4>Sandbox</h4>
                      <dl class="fields">
                        ${fields
                          .filter(([, v]) => v)
                          .map(
                            ([k, v]) => html`
                              <div class="field">
                                <dt>${k}</dt>
                                <dd
                                  class=${
                                    k === "Image" ||
                                    k === "Command" ||
                                    k === "Worker IP" ||
                                    k === "Actor" ||
                                    k === "Actor UID" ||
                                    k === "Template" ||
                                    k === "Gateway"
                                      ? "mono selectable"
                                      : "selectable"
                                  }
                                >
                                  <bdi dir="ltr">${v}</bdi>
                                </dd>
                              </div>
                            `,
                          )}
                      </dl>
                    </section>

                    ${
                      detail?.conditions.length
                        ? html`
                            <section class="inspector-section">
                              <h4>Conditions</h4>
                              <div class="conditions">
                                ${detail.conditions.map((c) => {
                                  const ok = c.status.toLowerCase() === "true";
                                  return html`
                                    <div class="condition">
                                      ${icon(
                                        ok ? "circle-check" : "circle-x",
                                        15,
                                        {
                                          color: ok
                                            ? "var(--green)"
                                            : "var(--orange)",
                                        },
                                      )}
                                      <div
                                        class="col"
                                        style="gap:2px;min-width:0;flex:1"
                                      >
                                        <div class="row">
                                          <strong>${c.type}</strong>
                                          <span class="caption faint"
                                            >${ok ? "True" : c.status}</span
                                          >
                                          <span class="spacer"></span>
                                          ${
                                            c.updateTime
                                              ? html`<span
                                                  class="caption faint"
                                                  title=${c.updateTime}
                                                  >${since(c.updateTime)}
                                                  ago</span
                                                >`
                                              : nothing
                                          }
                                        </div>
                                        ${
                                          c.reason
                                            ? html`<span class="caption"
                                                >${c.reason}</span
                                              >`
                                            : nothing
                                        }
                                        ${
                                          c.message
                                            ? html`<span
                                                class="caption muted selectable"
                                                >${c.message}</span
                                              >`
                                            : nothing
                                        }
                                      </div>
                                    </div>
                                  `;
                                })}
                              </div>
                            </section>
                          `
                        : nothing
                    }
                    ${this.renderA2AConsole(t)}

                    <section class="inspector-section">
                      <h4>Logs &amp; Telemetry</h4>
                      <ax-task-logs .task=${t}></ax-task-logs>
                    </section>

                    <section class="inspector-section">
                      <div class="row">
                        <button
                          class="section-toggle"
                          @click=${() => this.toggleManifest(t, detail)}
                        >
                          ${icon("chevron-right", 13, {
                            className: this.showManifest ? "rot" : "",
                          })}
                          Manifest
                        </button>
                        <span class="spacer"></span>
                        <button
                          class="btn small ghost"
                          ?disabled=${this.manifestLoading || (this.isReplay && !detail?.manifest)}
                          title="Copy the manifest as YAML"
                          @click=${() =>
                            void this.copyManifest(t, detail?.manifest)}
                        >
                          ${icon(this.copied ? "check" : "copy", 12)}
                          ${this.copied ? "Copied" : "Copy"}
                        </button>
                      </div>
                      ${
                        this.showManifest
                          ? html`<div class="manifest selectable">
                              <span class="manifest-text"
                                >${(this.manifestError
                                  ? `Failed to load manifest: ${this.manifestError}`
                                  : detail?.manifest || "loading…"
                                ).replace(/\r/g, "")}</span
                              >
                            </div>`
                          : nothing
                      }
                    </section>
                  </div>
                </div>
              `
            : nothing
        }
      </aside>

      ${
        this.confirmDelete
          ? renderDeleteTaskModal(this.confirmDelete, () => {
              this.confirmDelete = null;
            })
          : nothing
      }
      ${
        this.movingTask
          ? html`<ax-move-task-modal
              .task=${this.movingTask}
              .onClose=${() => {
                this.movingTask = null;
              }}
            ></ax-move-task-modal>`
          : nothing
      }
    `;
  }

  static override styles = [
    sharedStyles,
    css`
      :host {
        display: flex;
        height: 100%;
      }
      .inspector {
        position: relative;
        width: 0;
        flex: none;
        overflow: hidden;
        transition: width var(--duration-medium) var(--easing-standard);
        border-left: 1px solid transparent;
        background: var(--surface-bright);
      }
      .inspector.open {
        width: min(var(--inspector-w, 380px), 65vw);
        border-left-color: var(--border);
        box-shadow: var(--shadow-1);
      }
      .inspector.dragging {
        transition: none;
        user-select: none;
      }
      .inspector-resizer {
        position: absolute;
        top: 0;
        bottom: 0;
        left: 0;
        width: 5px;
        cursor: col-resize;
        z-index: 3;
      }
      .inspector-resizer:hover,
      .inspector.dragging .inspector-resizer {
        background: color-mix(in srgb, var(--primary) 45%, transparent);
      }
      .inspector-inner {
        width: 100%;
        min-width: 340px;
        height: 100%;
        display: flex;
        flex-direction: column;
      }
      .inspector-head {
        display: flex;
        align-items: flex-start;
        gap: 8px;
        padding: 18px 16px 14px 20px;
        border-bottom: 1px solid var(--border);
      }
      .inspector-title {
        font-size: 16px;
      }
      .inspector-body {
        flex: 1;
        overflow-y: auto;
        padding: 16px 20px 24px;
        display: flex;
        flex-direction: column;
        gap: 18px;
      }
      .inspector-section h4 {
        margin: 0 0 8px;
        font-size: 11px;
        font-weight: 600;
        text-transform: uppercase;
        letter-spacing: 0.05em;
        color: var(--text-3);
      }
      .fields {
        margin: 0;
        display: flex;
        flex-direction: column;
        gap: 7px;
      }
      .field {
        display: grid;
        grid-template-columns: 82px 1fr;
        gap: 10px;
        align-items: baseline;
      }
      .field dt {
        color: var(--text-3);
        font-size: 12px;
      }
      .field dd {
        margin: 0;
        word-break: break-all;
        font-size: 12px;
      }
      .conditions {
        display: flex;
        flex-direction: column;
        gap: 10px;
      }
      .condition {
        display: flex;
        gap: 9px;
        align-items: flex-start;
      }
      .cli-copy-row {
        flex-wrap: wrap;
        gap: 6px;
      }
      .inline-snap-box {
        margin-top: 8px;
        display: flex;
        flex-direction: column;
        gap: 6px;
      }
      .inline-snap-files {
        display: flex;
        flex-wrap: wrap;
        gap: 4px;
      }
      .inline-snap-file {
        border: 1px solid var(--border);
        background: var(--surface-container-low);
        color: var(--on-surface);
        border-radius: var(--radius-s);
        padding: 2px 7px;
        font-size: 11px;
        font-family: var(--font-mono);
        cursor: pointer;
      }
      .inline-snap-file.active {
        border-color: var(--primary);
        background: var(--accent-soft);
      }
      .inline-snap-preview {
        margin: 0;
        padding: 8px 10px;
        border-radius: var(--radius-s);
        background: var(--surface-container);
        border: 1px solid var(--border);
        font-size: 11.5px;
        line-height: 1.45;
        max-height: 220px;
        overflow: auto;
        white-space: pre-wrap;
        word-break: break-word;
      }
      .section-toggle {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        border: 0;
        background: transparent;
        padding: 0;
        cursor: pointer;
        font-size: 11px;
        font-weight: 600;
        text-transform: uppercase;
        letter-spacing: 0.05em;
        color: var(--text-3);
      }
      .section-toggle svg {
        transition: transform var(--duration-fast) var(--easing-standard);
      }
      .section-toggle svg.rot {
        transform: rotate(90deg);
      }
      .manifest {
        display: flex;
        margin: 8px 0 0;
        padding: 10px 12px;
        border-radius: var(--radius-s);
        background: var(--surface-container);
        border: 1px solid var(--border);
        font-family: var(--font-mono);
        font-size: 11px;
        line-height: 1.5;
        overflow: auto;
        max-height: 360px;
      }
      .manifest-text {
        white-space: pre;
      }
      .a2a-card {
        display: flex;
        flex-direction: column;
        gap: 5px;
        padding: 8px 10px;
        margin-bottom: 8px;
        border-radius: var(--radius-s);
        background: var(--surface-container);
        border: 1px solid var(--border);
        font-size: 12px;
      }
      .a2a-skill-pill {
        padding: 1px 7px;
        border-radius: 999px;
        font-size: 10.5px;
        background: var(--accent-soft);
        color: var(--primary);
        font-weight: 500;
      }
      .a2a-reply {
        padding: 8px 10px;
        border-radius: var(--radius-s);
        background: var(--surface-container);
        border: 1px solid var(--border);
      }
      .a2a-reply.err {
        border-color: color-mix(in srgb, var(--danger) 45%, var(--border));
        color: var(--danger);
      }
      .lifecycle {
        display: flex;
        align-items: flex-start;
        padding: 4px 0 2px;
      }
      .stage {
        flex: 1;
        position: relative;
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 6px;
        min-width: 0;
      }
      .stage-line {
        position: absolute;
        top: 13px;
        right: 50%;
        width: 100%;
        height: 2px;
        background: var(--outline-variant);
        z-index: 0;
      }
      .stage-line.done {
        background: var(--c);
      }
      .stage-dot {
        position: relative;
        z-index: 1;
        width: 28px;
        height: 28px;
        border-radius: 50%;
        display: flex;
        align-items: center;
        justify-content: center;
        background: var(--surface-bright);
        border: 2px solid var(--outline-variant);
        color: var(--text-3);
      }
      .stage.done .stage-dot {
        border-color: var(--c);
        color: var(--c);
        background: color-mix(in srgb, var(--c) 12%, var(--surface-bright));
      }
      .stage-label {
        font-size: 11px;
        color: var(--text-3);
      }
      .stage.done .stage-label {
        color: var(--on-surface-variant);
        font-weight: 500;
      }
    `,
  ];
}

function renderDeleteTaskModal(task: AXTask, onClose: () => void) {
  return html`
    <div class="modal-backdrop" @mousedown=${onClose}>
      <div
        class="modal card fade-in"
        role="dialog"
        aria-label="Delete task"
        @mousedown=${(e: Event) => e.stopPropagation()}
      >
        <h3>Delete task “${task.name}”?</h3>
        <p class="muted" style="margin:0 0 18px;line-height:1.5">
          Its sandbox is torn down and the task is removed from
          <strong>${task.atespace}</strong>. This can't be undone.
        </p>
        <div class="row" style="justify-content:flex-end">
          <button class="btn" @click=${onClose}>Cancel</button>
          <button
            class="btn primary danger"
            @click=${() => {
              onClose();
              if (store.state.selectedTaskID === task.id)
                store.set({ selectedTaskID: null });
              void store.remove("task", task.name);
            }}
          >
            Delete
          </button>
        </div>
      </div>
    </div>
  `;
}

@customElement("ax-move-task-modal")
export class AxMoveTaskModal extends LitElement {
  @property({ attribute: false }) task!: AXTask;
  @property({ attribute: false }) onClose: () => void = () => {};

  @state() private context = "";
  @state() private atespace = "";
  @state() private deleteOriginal = false;
  @state() private overwriteExisting = false;
  @state() private destExists = false;
  @state() private pinStatus: "idle" | "resolving" | "resolved" | "failed" =
    "idle";
  @state() private pinnedRef = "";
  @state() private imageOverride = "";
  @state() private steps: MoveStep[] | null = null;
  @state() private done = false;
  @state() private initializedFor = "";
  private checkToken = 0;
  private pinToken = 0;
  private pinKey = "";

  override willUpdate(): void {
    if (this.task && this.initializedFor !== this.task.id) {
      this.initializedFor = this.task.id;
      const s = store.state;
      const otherCtx = s.contexts.find((c) => c.name !== s.context)?.name;
      this.context = otherCtx || s.context || "local";
      this.atespace = otherCtx
        ? s.atespace
        : s.atespace === "default"
          ? "staging"
          : "default";
      this.deleteOriginal = false;
      this.overwriteExisting = false;
      this.destExists = false;
      this.pinStatus = "idle";
      this.pinnedRef = "";
      this.imageOverride = "";
      this.pinKey = "";
      this.steps = null;
      this.done = false;
      void this.probeDestinationCollision();
    }
  }

  override updated(): void {
    const image = this.task ? store.state.details[this.task.id]?.image : "";
    const key = `${this.context}|${image ?? ""}`;
    if (this.task && key !== this.pinKey) {
      this.pinKey = key;
      void this.probePin(image);
    }
  }

  /**
   * AX v0.4 requires a digest-pinned image on Kubernetes destinations
   * (google/ax#647), so look up the pin before the move starts.
   */
  private async probePin(image: string | undefined): Promise<void> {
    const token = ++this.pinToken;
    if (
      !image ||
      !needsPinning(image, { context: this.context, atespace: "" })
    ) {
      this.pinStatus = "idle";
      this.pinnedRef = "";
      return;
    }
    this.pinStatus = "resolving";
    const res = await resolveImageDigest(image, undefined, {
      remoteOnly: true,
    });
    if (token !== this.pinToken) return;
    this.pinnedRef = res.digest ? res.resolved : "";
    this.pinStatus = res.digest ? "resolved" : "failed";
  }

  private async probeDestinationCollision(): Promise<void> {
    if (!this.task) return;
    const trimmedAtes = this.atespace.trim() || "default";
    const s = store.state;
    const samePlace =
      this.context === s.context && trimmedAtes === this.task.atespace;
    if (samePlace || validateLabel(trimmedAtes) !== null) {
      this.destExists = false;
      return;
    }
    const token = ++this.checkToken;
    const exists = await taskExistsAt(
      this.context,
      trimmedAtes,
      this.task.name,
    );
    if (token === this.checkToken) {
      this.destExists = exists;
    }
  }

  private async runMove(): Promise<void> {
    const image = store.state.details[this.task.id]?.image;
    const pin = this.imageOverride.trim() || this.pinnedRef;
    const target = {
      context: this.context,
      atespace: this.atespace.trim() || "default",
      pinnedImages: image && pin ? { [image]: pin } : {},
      overwriteExisting: this.overwriteExisting,
    };
    this.steps = moveSteps(target, this.deleteOriginal);
    this.done = await moveTask(
      this.task,
      target,
      this.deleteOriginal,
      (next) => {
        this.steps = [...next];
      },
    );
  }

  private renderPin(image: string, busy: boolean) {
    if (this.pinStatus === "resolving" || this.pinStatus === "idle") {
      return html`<div class="caption faint" style="margin-bottom:8px">
        Looking up an <code>@sha256:</code> digest for <code>${image}</code>…
      </div>`;
    }
    if (this.pinStatus === "resolved") {
      return html`<div class="caption" style="margin-bottom:8px">
        ${icon("circle-check", 13, { color: "var(--green)" })} Pins
        <code>${image}</code> to
        <code class="selectable" title=${this.pinnedRef}
          >${shortImage(this.pinnedRef)}</code
        >
        at the destination, which requires a digest-pinned image.
      </div>`;
    }
    const catalog = loadRegistries().flatMap((r) =>
      r.images
        .filter((img) => img.digest)
        .map((img) => `${r.prefix}/${img.name}@${img.digest}`),
    );
    return html`
      <div class="move-warn">
        ${icon("alert", 15, { color: "var(--orange)" })}
        <span
          ><code>${image}</code> isn't in a registry
          <strong>${shortName(this.context)}</strong> can pull from, and the
          destination needs an image pinned by digest. Choose a published
          image.</span
        >
      </div>
      <div class="move-field" style="margin-bottom:8px">
        <label class="move-label" for="move-image">Destination image</label>
        <input
          id="move-image"
          list="move-image-list"
          class="input mono"
          ?disabled=${busy || this.done}
          .value=${this.imageOverride}
          placeholder="registry/name@sha256:…"
          @input=${(e: Event) => {
            this.imageOverride = (e.target as HTMLInputElement).value;
          }}
        />
        <datalist id="move-image-list">
          ${catalog.map((ref) => html`<option value=${ref}></option>`)}
        </datalist>
      </div>
    `;
  }

  private showMoved(): void {
    const targetCtx = this.context;
    const targetAtes = this.atespace.trim() || "default";
    const taskName = this.task.name;
    this.onClose();
    store.setScope({ context: targetCtx, atespace: targetAtes });
    store.showTask(taskName);
  }

  override render() {
    const s = store.state;
    const detail = s.details[this.task.id];
    const busy =
      this.steps !== null &&
      !this.done &&
      !this.steps.some((st) => st.state === "failed");
    const trimmedAtes = this.atespace.trim() || "default";
    const atesErr = validateLabel(trimmedAtes);
    const samePlace =
      this.context === s.context && trimmedAtes === this.task.atespace;
    const noDebug = detail !== undefined && !detail.debug;
    const unpinnedToCluster = needsPinning(detail?.image, {
      context: this.context,
      atespace: trimmedAtes,
    });
    const override = this.imageOverride.trim();
    const overrideOK = /^[^\s@]+@sha256:[0-9a-f]{64}$/.test(override);
    const pinReady =
      !unpinnedToCluster || overrideOK || this.pinStatus === "resolved";
    const collisionBlocked = this.destExists && !this.overwriteExisting;
    const canStart =
      !busy &&
      !this.done &&
      !atesErr &&
      !samePlace &&
      !noDebug &&
      !collisionBlocked &&
      pinReady;

    return html`
      <div
        class="modal-backdrop"
        @mousedown=${() => {
          if (!busy) this.onClose();
        }}
      >
        <div
          class="modal card fade-in move-modal"
          role="dialog"
          aria-label="Move task"
          @mousedown=${(e: Event) => e.stopPropagation()}
        >
          <h3>Move task “${this.task.name}”</h3>
          <p class="muted" style="margin:0 0 12px;line-height:1.5">
            Recreates the task at the destination and copies
            <code>/workspace</code> over <code>ax ssh</code>. Processes restart
            against the copied files.
          </p>

          <div class="move-route" aria-label="Task migration route">
            <div class="move-endpoint">
              <span class="move-ep-tag">Current cluster</span>
              <strong
                class="ellipsis"
                title=${formatClusterName(s.context || "local")}
                ><bdi dir="ltr"
                  >${formatClusterName(s.context || "local")}</bdi
                ></strong
              >
              <span class="caption faint"
                >atespace <bdi dir="ltr">${this.task.atespace}</bdi></span
              >
            </div>
            <div class="move-route-arrow" aria-hidden="true">
              ${icon("arrow-right-left", 15, { color: "var(--primary)" })}
            </div>
            <div class="move-endpoint dest">
              <span class="move-ep-tag">Destination cluster</span>
              <strong
                class="ellipsis"
                title=${formatClusterName(this.context || "local")}
                ><bdi dir="ltr"
                  >${formatClusterName(this.context || "local")}</bdi
                ></strong
              >
              <span class="caption faint"
                >atespace <bdi dir="ltr">${trimmedAtes}</bdi></span
              >
            </div>
          </div>

          ${
            noDebug
              ? html`
                  <div class="move-warn">
                    ${icon("alert", 15, { color: "var(--orange)" })}
                    <span
                      >Moving copies files over <code>ax ssh</code>, which
                      requires <code>spec.debug: true</code> on this task.</span
                    >
                  </div>
                `
              : nothing
          }

          <div class="move-form">
            <div class="move-field">
              <label class="move-label" for="move-context"
                >Destination cluster</label
              >
              <select
                id="move-context"
                class="input"
                ?disabled=${busy || this.done}
                .value=${this.context}
                @change=${(e: Event) => {
                  this.context = (e.target as HTMLSelectElement).value;
                  void this.probeDestinationCollision();
                }}
              >
                ${s.contexts.map(
                  (c) => html`
                    <option
                      value=${c.name}
                      ?selected=${c.name === this.context}
                    >
                      ${
                        c.name === "local"
                          ? "local (Apple container · :8090)"
                          : c.name === "local-podman"
                            ? "local-podman (Podman Cluster B · :8091)"
                            : shortName(c.name)
                      }
                    </option>
                  `,
                )}
              </select>
            </div>

            <div class="move-field">
              <label class="move-label" for="move-atespace"
                >Destination atespace</label
              >
              <input
                id="move-atespace"
                list="move-atespace-list"
                class="input mono ${atesErr ? "invalid" : ""}"
                ?disabled=${busy || this.done}
                .value=${this.atespace}
                placeholder="default"
                @input=${(e: Event) => {
                  this.atespace = (e.target as HTMLInputElement).value;
                  void this.probeDestinationCollision();
                }}
              />
              <datalist id="move-atespace-list">
                <option value="default"></option>
                <option value="staging"></option>
                <option value="prod"></option>
              </datalist>
            </div>
          </div>

          ${
            atesErr
              ? html`<div
                  class="caption"
                  style="color:var(--danger);margin-bottom:8px"
                >
                  Atespace ${atesErr}
                </div>`
              : samePlace && !this.steps
                ? html`<div class="caption faint" style="margin-bottom:8px">
                    Choose a different context or atespace.
                  </div>`
                : nothing
          }
          ${unpinnedToCluster ? this.renderPin(detail?.image ?? "", busy) : nothing}

          <label class="move-check">
            <input
              type="checkbox"
              ?disabled=${busy || this.done}
              .checked=${this.deleteOriginal}
              @change=${(e: Event) => {
                this.deleteOriginal = (e.target as HTMLInputElement).checked;
              }}
            />
            <span>
              Delete original in
              <strong>${s.context} / ${this.task.atespace}</strong> after copy
              (otherwise suspend it)
            </span>
          </label>

          <label
            class="move-check ${
              this.destExists && !this.overwriteExisting ? "warn" : ""
            }"
          >
            <input
              type="checkbox"
              ?disabled=${busy || this.done}
              .checked=${this.overwriteExisting}
              @change=${(e: Event) => {
                this.overwriteExisting = (e.target as HTMLInputElement).checked;
              }}
            />
            <span>
              Replace existing
              <strong><bdi dir="ltr">${this.task.name}</bdi></strong> in
              <strong>${shortName(this.context)} / ${trimmedAtes}</strong>${
                this.destExists
                  ? html` <span class="move-exists-badge"
                      >already exists there</span
                    >`
                  : " if present"
              }
            </span>
          </label>

          ${
            this.steps
              ? html`
                  <div class="move-steps" aria-live="polite">
                    ${this.steps.map((st) => {
                      const ic: IconName =
                        st.state === "done"
                          ? "circle-check"
                          : st.state === "failed"
                            ? "circle-x"
                            : st.state === "running"
                              ? "loader"
                              : "circle-dashed";
                      const col =
                        st.state === "done"
                          ? "var(--green)"
                          : st.state === "failed"
                            ? "var(--danger)"
                            : st.state === "running"
                              ? "var(--primary)"
                              : "var(--text-3)";
                      return html`
                        <div class="move-step ${st.state}">
                          ${icon(ic, 14, {
                            color: col,
                            className: st.state === "running" ? "spin" : "",
                          })}
                          <div class="col" style="gap:2px;min-width:0;flex:1">
                            <span>${st.title}</span>
                            ${
                              st.detail
                                ? html`<span class="caption selectable"
                                    >${st.detail}</span
                                  >`
                                : nothing
                            }
                          </div>
                        </div>
                      `;
                    })}
                  </div>
                `
              : nothing
          }

          <div class="row" style="justify-content:flex-end;margin-top:16px">
            <button
              class="btn"
              ?disabled=${busy}
              @click=${() => this.onClose()}
            >
              ${this.done ? "Close" : "Cancel"}
            </button>
            ${
              this.done
                ? html`
                    <button
                      class="btn primary"
                      @click=${() => this.showMoved()}
                    >
                      Show in ${shortName(this.context)} / ${trimmedAtes}
                    </button>
                  `
                : html`
                    <button
                      class="btn primary"
                      ?disabled=${!canStart}
                      @click=${() => void this.runMove()}
                    >
                      ${icon("arrow-right-left", 13)}
                      ${this.steps ? "Retry" : "Move"}
                    </button>
                  `
            }
          </div>
        </div>
      </div>
    `;
  }

  static override styles = [
    sharedStyles,
    css`
      .move-modal {
        width: 520px;
        max-width: calc(100vw - 32px);
        box-sizing: border-box;
      }
      .move-route {
        display: grid;
        grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
        align-items: center;
        gap: 10px;
        padding: 10px 12px;
        margin-bottom: 12px;
        border-radius: var(--radius-s);
        background: var(--surface-container);
        border: 1px solid var(--border);
        font-size: 12px;
      }
      .move-endpoint {
        display: flex;
        flex-direction: column;
        gap: 2px;
        min-width: 0;
      }
      .move-endpoint.dest {
        border-left: 2px solid var(--primary);
        padding-left: 10px;
      }
      .move-ep-tag {
        font-size: 10px;
        font-weight: 600;
        text-transform: uppercase;
        letter-spacing: 0.04em;
        color: var(--text-3);
      }
      .move-route-arrow {
        display: flex;
        align-items: center;
        justify-content: center;
      }
      .move-warn {
        display: flex;
        align-items: flex-start;
        gap: 8px;
        padding: 10px 12px;
        margin-bottom: 12px;
        border-radius: var(--radius-s);
        background: color-mix(
          in srgb,
          var(--orange) 12%,
          var(--surface-bright)
        );
        border: 1px solid color-mix(in srgb, var(--orange) 35%, var(--border));
        font-size: 12.5px;
      }
      .move-form {
        display: grid;
        grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr);
        gap: 10px;
        margin-bottom: 10px;
      }
      .move-field {
        display: flex;
        flex-direction: column;
        gap: 4px;
        min-width: 0;
      }
      .move-field .input {
        width: 100%;
        box-sizing: border-box;
      }
      .move-label {
        font-size: 11px;
        font-weight: 600;
        text-transform: uppercase;
        letter-spacing: 0.04em;
        color: var(--text-3);
      }
      .move-check {
        display: flex;
        align-items: flex-start;
        gap: 8px;
        font-size: 12.5px;
        color: var(--on-surface-variant);
        margin: 6px 0;
        cursor: pointer;
      }
      .move-check input {
        margin-top: 2px;
      }
      .move-check.warn {
        padding: 7px 10px;
        border-radius: var(--radius-s);
        background: color-mix(
          in srgb,
          var(--orange) 12%,
          var(--surface-bright)
        );
        border: 1px solid color-mix(in srgb, var(--orange) 35%, var(--border));
        color: var(--on-surface);
      }
      .move-exists-badge {
        display: inline-block;
        margin-left: 4px;
        padding: 1px 6px;
        border-radius: 999px;
        font-size: 10.5px;
        font-weight: 600;
        background: color-mix(
          in srgb,
          var(--orange) 18%,
          var(--surface-bright)
        );
        color: var(--on-surface);
      }
      .move-steps {
        margin-top: 12px;
        padding: 10px 12px;
        border-radius: var(--radius-s);
        background: var(--surface-container);
        border: 1px solid var(--border);
        display: flex;
        flex-direction: column;
        gap: 8px;
        font-size: 12.5px;
      }
      .move-step {
        display: flex;
        align-items: flex-start;
        gap: 8px;
      }
      .move-step.pending {
        color: var(--text-3);
      }
      .move-step.failed .caption {
        color: var(--danger);
      }
    `,
  ];
}

@customElement("ax-overview")
export class AxOverview extends LitElement {
  @state() private sort: Sort = { key: "state", dir: 1 };
  @state() private menu: { task: AXTask; x: number; y: number } | null = null;
  @state() private confirmTask: AXTask | null = null;
  @state() private movingTask: AXTask | null = null;
  @state() private confirmWorkspace: AXWorkspace | null = null;
  @state() private confirmGateway: AXGateway | null = null;
  @state() private confirmModel: AXModel | null = null;
  @state() private activeGateway: AXGateway | null = null;
  @state() private gatewayManifestLoading = false;
  @state() private gatewayManifestError: string | null = null;
  @state() private gatewaySecretChecks: Record<string, CredentialSecretStatus> =
    {};
  @state() private probingGatewaySecrets = false;
  @state() private activeSnapshot: WorkspaceSnapshot | null = null;
  @state() private snapshotFiles: string[] = [];
  @state() private snapshotPreviews: Record<string, string> = {};
  @state() private selectedSnapshotFile: string | null = null;
  @state() private loadingSnapshot = false;

  private offStore: (() => void) | null = null;

  override connectedCallback(): void {
    super.connectedCallback();
    this.offStore = store.subscribe(() => this.requestUpdate());
    window.addEventListener("mousedown", this.closeMenu);
    window.addEventListener("keydown", this.onKey);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.offStore?.();
    window.removeEventListener("mousedown", this.closeMenu);
    window.removeEventListener("keydown", this.onKey);
  }

  private closeMenu = (): void => {
    if (this.menu) this.menu = null;
  };

  private onKey = (e: KeyboardEvent): void => {
    if (e.key === "Escape") {
      if (this.menu) this.menu = null;
      else if (this.activeGateway) this.activeGateway = null;
      else if (this.confirmGateway) this.confirmGateway = null;
      else if (this.confirmModel) this.confirmModel = null;
    }
  };

  private onSort(key: SortKey): void {
    this.sort = {
      key,
      dir: this.sort.key === key ? (-this.sort.dir as 1 | -1) : 1,
    };
  }

  private sortedTasks(): AXTask[] {
    const s = store.state;
    const created = (t: AXTask) =>
      Date.parse(s.details[t.id]?.createTime ?? "") || 0;
    const value = (t: AXTask): string | number => {
      const d = s.details[t.id];
      switch (this.sort.key) {
        case "name":
          return t.name;
        case "state":
          return stateRank(t.phase);
        case "workspace":
          return d?.workspace ?? "";
        case "image":
          return d?.image ? shortImage(d.image) : "";
        case "worker":
          return t.actor ?? d?.actorUid ?? t.workerIP ?? "";
        case "age":
          return -created(t);
      }
    };
    const cmp = (a: string | number, b: string | number) =>
      typeof a === "number" && typeof b === "number"
        ? a - b
        : String(a).localeCompare(String(b), undefined, { numeric: true });
    return [...s.tasks].sort(
      (a, b) =>
        cmp(value(a), value(b)) * this.sort.dir ||
        stateRank(a.phase) - stateRank(b.phase) ||
        a.name.localeCompare(b.name),
    );
  }

  private renderSparkline() {
    const history = store.state.history;
    const W = 180;
    const H = 40;
    let chart: { phase: Phase; d: string; line: string }[] | null = null;
    if (history.length >= 2) {
      const seen = PHASES.filter((p) =>
        history.some((h) => (h.counts[p] ?? 0) > 0),
      );
      const t0 = history[0].date;
      const t1 = history[history.length - 1].date;
      const max = Math.max(
        1,
        ...history.map((h) => seen.reduce((a, p) => a + (h.counts[p] ?? 0), 0)),
      );
      const x = (t: number) => ((t - t0) / Math.max(1, t1 - t0)) * W;
      const y = (v: number) => H - 1 - (v / max) * (H - 2);
      chart = seen.map((p, i) => {
        const lower = history.map((h) =>
          seen.slice(0, i).reduce((a, q) => a + (h.counts[q] ?? 0), 0),
        );
        const upper = history.map((h, j) => lower[j] + (h.counts[p] ?? 0));
        const top = history.map((h, j) => `${x(h.date)},${y(upper[j])}`);
        const bottom = history
          .map((h, j) => `${x(h.date)},${y(lower[j])}`)
          .reverse();
        return {
          phase: p,
          d: `M${top.join("L")}L${bottom.join("L")}Z`,
          line: `M${top.join("L")}`,
        };
      });
    }
    const last = history[history.length - 1];
    const summary = last
      ? PHASES.filter((p) => last.counts[p])
          .map((p) => `${phaseLabel(p)} ${last.counts[p]}`)
          .join(" · ")
      : "";

    return html`
      <div class="digest-spark" title=${summary}>
        <span class="caption faint">This session</span>
        ${
          chart
            ? html`<svg
                viewBox="0 0 ${W} ${H}"
                preserveAspectRatio="none"
                width=${W}
                height=${H}
                aria-hidden="true"
              >
                ${chart.map(
                  (b) => svg`
                    <g>
                      <path
                        d=${b.d}
                        fill=${phaseColor(b.phase)}
                        opacity="0.75"
                      />
                      <path
                        d=${b.line}
                        fill="none"
                        stroke=${phaseColor(b.phase)}
                        stroke-width="1.5"
                        vector-effect="non-scaling-stroke"
                      />
                    </g>
                  `,
                )}
              </svg>`
            : html`<div class="digest-spark-empty faint">collecting…</div>`
        }
      </div>
    `;
  }

  private renderDigest() {
    const s = store.state;
    const counts = new Map<Phase, number>();
    for (const t of s.tasks)
      counts.set(t.phase, (counts.get(t.phase) ?? 0) + 1);
    const phases = [...counts.keys()].sort(comparePhase);
    const latest = s.activity[0];

    return html`
      <section class="card digest" aria-label="Atespace digest">
        <div class="digest-tasks">
          <button
            class="digest-total"
            title="Jump to tasks"
            @click=${() =>
              this.renderRoot
                .querySelector("#task-board")
                ?.scrollIntoView({ behavior: "smooth" })}
          >
            <span class="digest-value num">${s.tasks.length}</span>
            <span class="muted"
              >${s.tasks.length === 1 ? "task" : "tasks"}</span
            >
          </button>
          <div class="digest-phases">
            <div class="row digest-chips">
              ${
                phases.length === 0
                  ? html`<span class="muted"
                      >No tasks in this atespace yet.</span
                    >`
                  : phases.map(
                      (p) => html`
                        <span
                          class="row digest-chip"
                          title="${phaseLabel(p)}: ${counts.get(p)}"
                        >
                          ${renderPhaseIcon(p, 13)}
                          <span class="muted">${phaseLabel(p)}</span>
                          <span class="num">${counts.get(p)}</span>
                        </span>
                      `,
                    )
              }
            </div>
            ${
              phases.length > 0
                ? html`
                    <div class="digest-bar">
                      ${phases.map(
                        (p) => html`
                          <div
                            title="${phaseLabel(p)}: ${counts.get(p)}"
                            style="flex-grow:${counts.get(
                              p,
                            )};background:${phaseColor(p)}"
                          ></div>
                        `,
                      )}
                    </div>
                  `
                : nothing
            }
          </div>
        </div>

        <div class="digest-divider"></div>
        ${this.renderSparkline()}
        <div class="digest-divider"></div>

        <div class="digest-side">
          <button
            class="row digest-link"
            title="Open Map"
            @click=${() => store.setSection("topology")}
          >
            ${icon("folder-git", 14, { color: "var(--purple)" })}
            <span class="num">${s.workspaces.length}</span>
            <span class="muted">workspaces</span>
            <span style="margin-left:8px"
              >${icon("lock", 14, { color: "var(--green)" })}</span
            >
            <span class="num">${s.gateways.length}</span>
            <span class="muted">gateways</span>
            <span style="margin-left:8px"
              >${icon("cpu", 14, { color: "var(--teal)" })}</span
            >
            <span class="num">${s.models.length}</span>
            <span class="muted">models</span>
          </button>
          <div class="row digest-activity" title=${latest?.detail ?? ""}>
            ${
              latest
                ? html`
                    ${icon(latest.ok ? "circle-check" : "alert", 13, {
                      color: latest.ok ? "var(--green)" : "var(--danger)",
                    })}
                    <span class="ellipsis">${latest.title}</span>
                    <span class="faint">${since(latest.date)}</span>
                  `
                : html`<span class="faint">No activity yet this session</span>`
            }
          </div>
        </div>
      </section>
    `;
  }

  private renderWorkspaces() {
    const s = store.state;
    const users = (w: AXWorkspace) =>
      s.tasks.filter((t) => s.details[t.id]?.workspace === w.name);
    const workspaces = [...s.workspaces].sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    return html`
      <div class="row board-head" style="margin-top:18px">
        <h2>Workspaces</h2>
        <span class="caption faint">What tasks mount at /workspace.</span>
      </div>
      ${
        workspaces.length === 0
          ? html`
              <div class="card board-empty">
                <div class="empty">
                  ${icon("folder-git", 28)}
                  <div style="font-weight:600;color:var(--on-surface-variant)">
                    No workspaces in this atespace
                  </div>
                </div>
              </div>
            `
          : html`
              <div class="card task-table-wrap">
                <table class="task-table" aria-label="Workspaces">
                  <thead>
                    <tr>
                      <th class="col-name">
                        <span class="th-label">Name</span>
                      </th>
                      <th class="col-repos">
                        <span class="th-label">Repos</span>
                      </th>
                      <th class="col-mcp">
                        <span class="th-label">MCP servers</span>
                      </th>
                      <th class="col-files">
                        <span class="th-label">Files</span>
                      </th>
                      <th class="col-used">
                        <span class="th-label">Tasks</span>
                      </th>
                      <th class="col-actions">
                        <span class="sr">Actions</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    ${workspaces.map(
                      (w) => html`
                        <tr class="task-row" style="--c:var(--purple)">
                          <td class="col-name">
                            <span class="row task-row-ws">
                              ${icon("folder-git", 13, { color: "var(--purple)" })}
                              <span
                                class="task-row-name ellipsis"
                                title=${w.name}
                                ><bdi dir="ltr">${w.name}</bdi></span
                              >
                            </span>
                          </td>
                          <td
                            class="col-repos ellipsis"
                            title=${w.repos
                              .map((r) => `${r.repo} (${r.branch})`)
                              .join("\n")}
                          >
                            ${
                              w.repos.length
                                ? w.repos
                                    .map((r) => repoName(r.repo))
                                    .join(", ")
                                : html`<span class="faint">–</span>`
                            }
                          </td>
                          <td
                            class="col-mcp ellipsis"
                            title=${w.mcpServers
                              .map((m) => `${m.name} · ${m.endpoint}`)
                              .join("\n")}
                          >
                            ${
                              w.mcpServers.length
                                ? w.mcpServers.map((m) => m.name).join(", ")
                                : html`<span class="faint">–</span>`
                            }
                          </td>
                          <td
                            class="col-files ellipsis"
                            title=${w.files.join("\n")}
                          >
                            ${
                              w.files.length
                                ? w.files.join(", ")
                                : html`<span class="faint">–</span>`
                            }
                          </td>
                          <td class="col-used">
                            ${this.renderTaskRefs(users(w))}
                          </td>
                          <td class="col-actions">
                            <div class="task-row-actions">
                              <button
                                class="btn ghost small icon danger"
                                title="Delete workspace"
                                aria-label="Delete workspace ${w.name}"
                                @click=${() => (this.confirmWorkspace = w)}
                              >
                                ${icon("trash", 12)}
                              </button>
                            </div>
                          </td>
                        </tr>
                      `,
                    )}
                  </tbody>
                </table>
              </div>
            `
      }
    `;
  }

  override render() {
    const s = store.state;
    const ctx = store.currentContext;
    const subtitle = `${ctx ? (ctx.name === "local" ? "local control plane (:8090)" : ctx.name === "local-podman" ? "local Podman Cluster B (:8091)" : shortName(ctx.name)) : "…"} · atespace ${s.atespace}`;
    const tasks = this.sortedTasks();
    const resumable = s.tasks.filter(
      (t) =>
        t.phase === "suspended" ||
        t.phase === "failed" ||
        t.phase === "completed",
    );
    const suspendable = s.tasks.filter(
      (t) => t.phase === "running" || t.phase === "pending",
    );

    return html`
      <div class="board-page">
        <div class="board-main">
          <div class="page-header">
            <div>
              <h1>Activity</h1>
              <p>${subtitle}</p>
            </div>
            <div class="spacer"></div>
          </div>

          ${
            s.connectionError && s.tasks.length === 0
              ? html`
                  <div
                    class="card highlight pad row problem"
                    style="--tint:var(--danger)"
                  >
                    ${icon("unplug", 26, { color: "var(--danger)" })}
                    <div class="col" style="flex:1;min-width:0">
                      <strong>Can't reach the AX control plane</strong>
                      <span class="muted selectable">${s.connectionError}</span>
                    </div>
                    <button
                      class="btn"
                      @click=${() => store.setSection("clusters")}
                    >
                      Open Clusters
                    </button>
                  </div>
                `
              : nothing
          }
          ${this.renderDigest()}

          <div class="row board-head" id="task-board">
            <h2>Tasks</h2>
            ${
              s.tasks.length > 0
                ? html`<span class="caption faint"
                    >Click a column to sort. Right-click a task for
                    actions.</span
                  >`
                : nothing
            }
            <span class="spacer"></span>
            ${
              resumable.length >= 2
                ? html`
                    <button
                      class="btn small primary"
                      @click=${() => void store.resumeAll(resumable)}
                    >
                      ${icon("play", 12)} Resume All (${resumable.length})
                    </button>
                  `
                : nothing
            }
            ${
              suspendable.length >= 2
                ? html`
                    <button
                      class="btn small"
                      @click=${() => void store.suspendAll(suspendable)}
                    >
                      ${icon("pause", 12)} Suspend All (${suspendable.length})
                    </button>
                  `
                : nothing
            }
          </div>

          ${
            s.tasks.length === 0
              ? html`
                  <div class="card board-empty">
                    <div class="empty">
                      ${icon("rows", 28)}
                      <div
                        style="font-weight:600;color:var(--on-surface-variant)"
                      >
                        No tasks in this atespace
                      </div>
                      <div class="caption">
                        <button
                          class="btn small"
                          style="margin-top:8px"
                          @click=${() => store.setSection("designer")}
                        >
                          ${icon("plus", 12)} Deploy a task
                        </button>
                      </div>
                    </div>
                  </div>
                `
              : html`
                  <div class="card task-table-wrap">
                    <table class="task-table" aria-label="Tasks">
                      <thead>
                        <tr>
                          ${COLUMNS.map(
                            (c) => html`
                              <th
                                class="col-${c.key} ${
                                  this.sort.key === c.key ? "sorted" : ""
                                }"
                                aria-sort=${
                                  this.sort.key === c.key
                                    ? this.sort.dir === 1
                                      ? "ascending"
                                      : "descending"
                                    : "none"
                                }
                              >
                                <button
                                  class="th-sort"
                                  @click=${() => this.onSort(c.key)}
                                >
                                  ${c.title}
                                  ${
                                    this.sort.key === c.key
                                      ? icon(
                                          this.sort.dir === 1
                                            ? "arrow-up"
                                            : "arrow-down",
                                          11,
                                        )
                                      : icon("arrow-up-down", 11, {
                                          className: "th-idle",
                                        })
                                  }
                                </button>
                              </th>
                            `,
                          )}
                          <th class="col-actions">
                            <span class="sr">Actions</span>
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        ${tasks.map((t) => {
                          const selected = t.id === s.selectedTaskID;
                          const detail = s.details[t.id];
                          return html`
                            <tr
                              class="task-row ${selected ? "selected" : ""}"
                              style="--c:${phaseColor(t.phase)}"
                              @click=${() =>
                                store.set({
                                  selectedTaskID: selected ? null : t.id,
                                })}
                              @contextmenu=${(e: MouseEvent) => {
                                e.preventDefault();
                                this.menu = {
                                  task: t,
                                  x: e.clientX,
                                  y: e.clientY,
                                };
                              }}
                            >
                              <td class="col-name">
                                <span
                                  class="task-row-name ellipsis"
                                  title=${t.name}
                                  ><bdi dir="ltr">${t.name}</bdi></span
                                >
                              </td>
                              <td class="col-state">
                                ${renderPhaseBadge(t.phase)}
                              </td>
                              <td class="col-workspace">
                                ${
                                  detail?.workspace
                                    ? html`<span class="row task-row-ws">
                                        ${icon("folder-git", 12, {
                                          color: "var(--purple)",
                                        })}
                                        <span class="ellipsis"
                                          ><bdi dir="ltr"
                                            >${detail.workspace}</bdi
                                          ></span
                                        >
                                      </span>`
                                    : html`<span class="faint"
                                        >empty /workspace</span
                                      >`
                                }
                              </td>
                              <td
                                class="col-image mono ellipsis"
                                title=${detail?.image ?? ""}
                              >
                                ${
                                  detail?.image
                                    ? html`<bdi dir="ltr"
                                        >${shortImage(detail.image)}</bdi
                                      >`
                                    : html`<span class="faint">–</span>`
                                }
                              </td>
                              <td
                                class="col-worker mono ellipsis"
                                title=${
                                  detail?.actorUid
                                    ? `${t.actor ?? ""} (${detail.actorUid})`
                                    : (t.actor ?? t.workerIP ?? "")
                                }
                              >
                                ${
                                  t.actor
                                    ? html`<bdi dir="ltr">${t.actor}</bdi>`
                                    : detail?.actorUid
                                      ? html`<bdi dir="ltr"
                                          >${detail.actorUid.slice(0, 8)}</bdi
                                        >`
                                      : t.workerIP
                                        ? html`<bdi dir="ltr"
                                            >${t.workerIP.split(":")[0]}</bdi
                                          >`
                                        : html`<span class="faint">–</span>`
                                }
                              </td>
                              <td
                                class="col-age num"
                                title=${detail?.createTime ?? ""}
                              >
                                ${t.age}
                              </td>
                              <td class="col-actions">
                                <div
                                  class="task-row-actions"
                                  @click=${(e: Event) => e.stopPropagation()}
                                >
                                  ${actionsForTask(
                                    t,
                                    () => {
                                      this.confirmTask = t;
                                    },
                                    () => {
                                      this.movingTask = t;
                                    },
                                  ).map(
                                    (a) => html`
                                      <button
                                        class="btn ghost small icon ${
                                          a.danger ? "danger" : ""
                                        }"
                                        title=${a.label.replace("…", "")}
                                        aria-label="${a.label.replace(
                                          "…",
                                          "",
                                        )} ${t.name}"
                                        @click=${a.run}
                                      >
                                        ${icon(a.iconName, 12)}
                                      </button>
                                    `,
                                  )}
                                </div>
                              </td>
                            </tr>
                          `;
                        })}
                      </tbody>
                    </table>
                  </div>
                `
          }
          ${this.renderWorkspaces()} ${this.renderGateways()}
          ${this.renderModels()} ${this.renderSnapshots()}
        </div>

        <ax-task-inspector></ax-task-inspector>

        ${
          this.menu
            ? html`
                <div
                  class="menu card fade-in board-menu"
                  style="left:${Math.min(
                    this.menu.x,
                    window.innerWidth - 220,
                  )}px;top:${Math.min(this.menu.y, window.innerHeight - 160)}px"
                  @mousedown=${(e: Event) => e.stopPropagation()}
                >
                  ${actionsForTask(
                    this.menu.task,
                    () => {
                      this.confirmTask = this.menu?.task ?? null;
                    },
                    () => {
                      this.movingTask = this.menu?.task ?? null;
                    },
                  ).map(
                    (a) => html`
                      <button
                        class="menu-item"
                        style=${a.danger ? "color:var(--danger)" : ""}
                        @click=${() => {
                          a.run();
                          this.menu = null;
                        }}
                      >
                        <span class="menu-check">${icon(a.iconName, 13)}</span>
                        ${a.label}
                      </button>
                    `,
                  )}
                </div>
              `
            : nothing
        }
        ${
          this.confirmTask
            ? renderDeleteTaskModal(this.confirmTask, () => {
                this.confirmTask = null;
              })
            : nothing
        }
        ${
          this.movingTask
            ? html`<ax-move-task-modal
                .task=${this.movingTask}
                .onClose=${() => {
                  this.movingTask = null;
                }}
              ></ax-move-task-modal>`
            : nothing
        }
        ${
          this.confirmWorkspace
            ? this.renderDeleteWorkspaceModal(this.confirmWorkspace)
            : nothing
        }
        ${
          this.activeGateway
            ? this.renderGatewayModal(this.activeGateway)
            : nothing
        }
        ${
          this.confirmGateway
            ? this.renderDeleteGatewayModal(this.confirmGateway)
            : nothing
        }
        ${
          this.confirmModel
            ? this.renderDeleteModelModal(this.confirmModel)
            : nothing
        }
        ${
          this.activeSnapshot
            ? this.renderSnapshotModal(this.activeSnapshot)
            : nothing
        }
      </div>
    `;
  }

  private async openSnapshot(snap: WorkspaceSnapshot): Promise<void> {
    this.activeSnapshot = snap;
    this.loadingSnapshot = true;
    this.snapshotFiles = [];
    this.snapshotPreviews = {};
    this.selectedSnapshotFile = null;
    const res = await store.inspectSnapshot(snap);
    if (this.activeSnapshot?.path === snap.path) {
      this.snapshotFiles = res.files;
      this.snapshotPreviews = res.previews;
      const preferred =
        res.files.find((f) =>
          /DECISION|REPORT|review|output|audit|migrated/i.test(f),
        ) ??
        res.files[0] ??
        null;
      this.selectedSnapshotFile = preferred;
      this.loadingSnapshot = false;
    }
  }

  private renderSnapshots() {
    const s = store.state;
    if (!isLocalContext(s.context) || s.snapshots.length === 0) {
      return nothing;
    }
    const formatBytes = (b: number) =>
      b >= 1024 * 1024
        ? `${(b / (1024 * 1024)).toFixed(1)} MB`
        : b >= 1024
          ? `${(b / 1024).toFixed(1)} KB`
          : `${b} B`;

    return html`
      <div class="row board-head" style="margin-top:18px" id="snapshot-board">
        <h2>Workspace Snapshots</h2>
        <span class="caption faint">
          Persisted
          <code>.substrate-local/snapshots/${s.atespace}/*.tar.gz</code>
          archives (preserved even after containers are deleted).
        </span>
      </div>
      <div class="card task-table-wrap">
        <table class="task-table" aria-label="Workspace snapshots">
          <thead>
            <tr>
              <th class="col-name">
                <span class="th-label">Task Archive</span>
              </th>
              <th class="col-repos">
                <span class="th-label">Status</span>
              </th>
              <th class="col-mcp">
                <span class="th-label">Size</span>
              </th>
              <th class="col-files">
                <span class="th-label">Saved At</span>
              </th>
              <th class="col-actions">
                <span class="sr">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            ${s.snapshots.map((snap) => {
              const liveTask = s.tasks.find((t) => t.name === snap.name);
              return html`
                <tr class="task-row" style="--c:var(--teal)">
                  <td class="col-name">
                    <span class="row task-row-ws">
                      ${icon("save", 13, { color: "var(--teal)" })}
                      <span class="task-row-name ellipsis" title=${snap.path}
                        ><bdi dir="ltr">${snap.name}.tar.gz</bdi></span
                      >
                    </span>
                  </td>
                  <td class="col-repos">
                    ${
                      liveTask
                        ? renderPhaseBadge(liveTask.phase)
                        : html`<span class="caption faint"
                            >Post-mortem archive (task deleted)</span
                          >`
                    }
                  </td>
                  <td class="col-mcp num">${formatBytes(snap.sizeBytes)}</td>
                  <td class="col-files mono">${snap.updatedAt}</td>
                  <td class="col-actions">
                    <div class="task-row-actions">
                      <button
                        class="btn small ghost"
                        title="Browse and read files inside ${snap.name}.tar.gz"
                        aria-label="Inspect snapshot ${snap.name}"
                        @click=${() => void this.openSnapshot(snap)}
                      >
                        ${icon("eye", 12)} Inspect
                      </button>
                      <button
                        class="btn ghost small icon danger"
                        title="Delete snapshot archive"
                        aria-label="Delete snapshot ${snap.name}"
                        @click=${() => void store.removeSnapshot(snap)}
                      >
                        ${icon("trash", 12)}
                      </button>
                    </div>
                  </td>
                </tr>
              `;
            })}
          </tbody>
        </table>
      </div>
    `;
  }

  private renderSnapshotModal(snap: WorkspaceSnapshot) {
    const close = () => {
      this.activeSnapshot = null;
    };
    const fileContent =
      (this.selectedSnapshotFile &&
        this.snapshotPreviews[this.selectedSnapshotFile]) ||
      "";
    return html`
      <div class="modal-backdrop" @mousedown=${close}>
        <div
          class="modal card fade-in snap-modal"
          role="dialog"
          aria-label="Inspect workspace snapshot"
          @mousedown=${(e: Event) => e.stopPropagation()}
        >
          <div class="row" style="margin-bottom:10px">
            ${icon("save", 16, { color: "var(--teal)" })}
            <h3 style="margin:0">
              Snapshot “<bdi dir="ltr">${snap.name}.tar.gz</bdi>”
            </h3>
            <span class="caption faint">${snap.updatedAt}</span>
            <span class="spacer"></span>
            <button
              class="btn small ghost icon"
              aria-label="Close snapshot inspector"
              @click=${close}
            >
              ${icon("x", 15)}
            </button>
          </div>
          <p class="caption faint mono" style="margin:0 0 12px">
            <bdi dir="ltr">${snap.path}</bdi>
          </p>
          ${
            this.loadingSnapshot
              ? html`<div class="empty" style="padding:24px">
                  <span class="faint">Reading archive contents…</span>
                </div>`
              : this.snapshotFiles.length === 0
                ? html`<div class="empty" style="padding:24px">
                    <span class="faint">No files found in archive.</span>
                  </div>`
                : html`
                    <div class="snap-grid">
                      <div
                        class="snap-files"
                        role="listbox"
                        aria-label="Snapshot files"
                      >
                        ${this.snapshotFiles.map(
                          (f) => html`
                            <button
                              class="snap-file-btn ${
                                f === this.selectedSnapshotFile ? "active" : ""
                              }"
                              role="option"
                              aria-selected=${
                                f === this.selectedSnapshotFile
                                  ? "true"
                                  : "false"
                              }
                              @click=${() => (this.selectedSnapshotFile = f)}
                            >
                              ${icon("file-text", 12, { color: "var(--teal)" })}
                              <span class="ellipsis"
                                ><bdi dir="ltr">${f}</bdi></span
                              >
                            </button>
                          `,
                        )}
                      </div>
                      <div class="snap-preview selectable">
                        <div class="row snap-preview-head">
                          <strong class="mono ellipsis"
                            ><bdi dir="ltr"
                              >${this.selectedSnapshotFile ?? ""}</bdi
                            ></strong
                          >
                          <span class="spacer"></span>
                          ${
                            fileContent
                              ? html`<button
                                  class="btn small ghost"
                                  @click=${() =>
                                    void navigator.clipboard.writeText(
                                      fileContent,
                                    )}
                                >
                                  ${icon("copy", 12)} Copy
                                </button>`
                              : nothing
                          }
                        </div>
                        <pre class="snap-code">
${
                            fileContent ||
                            "(Binary or >32 KiB file — inspect archive directly on disk)"
                          }</pre>
                      </div>
                    </div>
                  `
          }
        </div>
      </div>
    `;
  }

  private async openGateway(gw: AXGateway): Promise<void> {
    this.activeGateway = gw;
    this.gatewaySecretChecks = {};
    this.gatewayManifestError = null;
    if (!gw.manifest) {
      this.gatewayManifestLoading = true;
      void store
        .loadManifest("gateway", gw.name)
        .then((manifest) => {
          if (this.activeGateway?.id === gw.id) {
            this.activeGateway = { ...this.activeGateway, manifest };
            this.gatewayManifestLoading = false;
          }
        })
        .catch((err: unknown) => {
          if (this.activeGateway?.id === gw.id) {
            this.gatewayManifestError =
              err instanceof Error ? err.message : String(err);
            this.gatewayManifestLoading = false;
          }
        });
    } else {
      this.gatewayManifestLoading = false;
    }
    if (gw.secretRefs.length === 0) {
      this.probingGatewaySecrets = false;
      return;
    }
    this.probingGatewaySecrets = true;
    const ctx = store.state.context;
    const results = await Promise.all(
      gw.secretRefs.map(async (ref) => {
        const st = await probeCredentialSecret({
          context: ctx,
          namespace: ref.namespace,
          name: ref.name,
          key: ref.key,
        });
        return [ref.uri, st] as const;
      }),
    );
    if (this.activeGateway?.id === gw.id) {
      this.gatewaySecretChecks = Object.fromEntries(results);
      this.probingGatewaySecrets = false;
    }
  }

  private renderTaskRefs(tasks: AXTask[]) {
    if (tasks.length === 0) {
      return html`<span class="faint">0</span>`;
    }
    const first = tasks[0]!;
    return html`
      <span class="task-ref-wrap">
        <button
          type="button"
          class="task-ref-pill"
          title="Used by ${tasks.map((t) => t.name).join(", ")} — click to inspect ${first.name}"
          @click=${(e: Event) => {
            e.stopPropagation();
            store.set({ selectedTaskID: first.id });
          }}
        >
          ${
            tasks.length === 1
              ? html`<bdi dir="ltr">${first.name}</bdi>`
              : `${tasks.length} tasks`
          }
        </button>
      </span>
    `;
  }

  private renderGateways() {
    const s = store.state;
    const local = isLocalContext(s.context);
    const gateways = [...s.gateways].sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    return html`
      <div class="row board-head" style="margin-top:18px" id="gateway-board">
        <h2>Gateways</h2>
        <span class="caption faint"
          >Outbound egress allowlists &amp; credential header injection
          policies.</span
        >
        ${
          local
            ? html`<span
                class="gw-local-badge"
                title="substrate-local stores ActorEgressPolicy for API validation only; outbound egress allowlists and Kubernetes Secret injection are enforced on Kind (ax local) and GKE."
                >${icon("alert", 11, { color: "var(--warn)" })} Validation-only
                on substrate-local (enforced on Kind / GKE)</span
              >`
            : nothing
        }
      </div>
      ${
        gateways.length === 0
          ? html`
              <div class="card board-empty">
                <div class="empty">
                  ${icon("lock", 28)}
                  <div style="font-weight:600;color:var(--on-surface-variant)">
                    No gateways in this atespace
                  </div>
                </div>
              </div>
            `
          : html`
              <div class="card task-table-wrap">
                <table class="task-table" aria-label="Gateways">
                  <thead>
                    <tr>
                      <th class="col-name">
                        <span class="th-label">Name</span>
                      </th>
                      <th class="col-repos">
                        <span class="th-label">Allowed hosts</span>
                      </th>
                      <th class="col-mcp">
                        <span class="th-label">Rules</span>
                      </th>
                      <th class="col-files">
                        <span class="th-label">Credential secrets</span>
                      </th>
                      <th class="col-used">
                        <span class="th-label">Tasks</span>
                      </th>
                      <th class="col-actions">
                        <span class="sr">Actions</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    ${gateways.map((gw) => {
                      const boundTasks = store.tasksUsingGateway(gw.name);
                      return html`
                        <tr
                          class="task-row"
                          style="--c:var(--green)"
                          @click=${() => void this.openGateway(gw)}
                        >
                          <td class="col-name">
                            <span class="row task-row-ws">
                              ${icon("lock", 13, { color: "var(--green)" })}
                              <span
                                class="task-row-name ellipsis"
                                title=${gw.name}
                                ><bdi dir="ltr">${gw.name}</bdi></span
                              >
                            </span>
                          </td>
                          <td
                            class="col-repos mono ellipsis"
                            title=${gw.hosts.join("\n")}
                          >
                            ${
                              gw.hosts.length
                                ? html`<bdi dir="ltr"
                                    >${gw.hosts.join(", ")}</bdi
                                  >`
                                : html`<span class="faint">–</span>`
                            }
                          </td>
                          <td class="col-mcp ellipsis">
                            ${
                              gw.rules.length
                                ? `${gw.rules.length} ${gw.rules.length === 1 ? "rule" : "rules"} (${[...new Set(gw.rules.map((r) => r.kind))].join(", ")})`
                                : html`<span class="faint">–</span>`
                            }
                          </td>
                          <td
                            class="col-files mono ellipsis"
                            title=${gw.secretRefs
                              .map((sr) => sr.uri)
                              .join("\n")}
                          >
                            ${
                              gw.secretRefs.length
                                ? html`<bdi dir="ltr"
                                    >${gw.secretRefs
                                      .map((sr) => `${sr.name}/${sr.key}`)
                                      .join(", ")}</bdi
                                  >`
                                : html`<span class="faint">none</span>`
                            }
                          </td>
                          <td class="col-used">
                            ${this.renderTaskRefs(boundTasks)}
                          </td>
                          <td
                            class="col-actions"
                            @click=${(e: Event) => e.stopPropagation()}
                          >
                            <div class="task-row-actions">
                              <button
                                class="btn ghost small icon"
                                title="Inspect gateway"
                                aria-label="Inspect gateway ${gw.name}"
                                @click=${() => void this.openGateway(gw)}
                              >
                                ${icon("file-text", 12)}
                              </button>
                              <button
                                class="btn ghost small icon danger"
                                title="Delete gateway"
                                aria-label="Delete gateway ${gw.name}"
                                @click=${() => (this.confirmGateway = gw)}
                              >
                                ${icon("trash", 12)}
                              </button>
                            </div>
                          </td>
                        </tr>
                      `;
                    })}
                  </tbody>
                </table>
              </div>
            `
      }
    `;
  }

  private renderGatewayModal(gw: AXGateway) {
    const users = store.tasksUsingGateway(gw.name);
    const close = () => {
      this.activeGateway = null;
    };
    return html`
      <div class="modal-backdrop" @mousedown=${close}>
        <div
          class="modal card fade-in gw-modal"
          role="dialog"
          aria-label="Inspect gateway ${gw.name}"
          @mousedown=${(e: Event) => e.stopPropagation()}
        >
          <div class="row" style="margin-bottom:10px">
            ${icon("lock", 16, { color: "var(--green)" })}
            <h3 style="margin:0">Gateway “<bdi dir="ltr">${gw.name}</bdi>”</h3>
            <span class="caption faint">atespace ${gw.atespace}</span>
            <span class="spacer"></span>
            <button
              class="btn small ghost icon"
              aria-label="Close gateway inspector"
              @click=${close}
            >
              ${icon("x", 15)}
            </button>
          </div>

          <div class="gw-section">
            <div class="gw-section-head">
              <strong>Egress rules (${gw.rules.length})</strong>
              <span class="caption faint">
                ${
                  users.length > 0
                    ? `Bound by ${users.length} ${users.length === 1 ? "task" : "tasks"}: ${users.map((t) => t.name).join(", ")}`
                    : "Not referenced by any current tasks"
                }
              </span>
            </div>
            ${
              gw.rules.length === 0
                ? html`<div class="caption faint">
                    No egress rules parsed from manifest.
                  </div>`
                : html`
                    <div class="gw-rules">
                      ${gw.rules.map(
                        (r) => html`
                          <div class="gw-rule">
                            <span class="gw-proto mono">${r.kind}</span>
                            <span class="mono selectable"
                              ><bdi dir="ltr"
                                >${r.hosts.join(", ") || "*"}</bdi
                              ></span
                            >
                            ${
                              r.headers?.length
                                ? html`<span class="caption faint mono"
                                    >injects: ${r.headers.join(", ")}</span
                                  >`
                                : nothing
                            }
                          </div>
                        `,
                      )}
                    </div>
                  `
            }
          </div>

          ${
            gw.secretRefs.length > 0
              ? html`
                  <div class="gw-section">
                    <div class="gw-section-head">
                      <strong>Paired Credential Secrets</strong>
                      ${
                        this.probingGatewaySecrets
                          ? html`<span class="caption faint"
                              >Checking cluster Secrets…</span
                            >`
                          : nothing
                      }
                    </div>
                    <div class="gw-rules">
                      ${gw.secretRefs.map((ref) => {
                        const st = this.gatewaySecretChecks[ref.uri];
                        const ok = st?.exists && st?.hasKey;
                        const statusLabel = !st
                          ? "Checking…"
                          : st.isLocal
                            ? "Local runtime (direct env)"
                            : ok
                              ? "Secret key present"
                              : st.exists
                                ? `Secret exists, missing key "${ref.key}"`
                                : "Secret not found in cluster";
                        return html`
                          <div class="gw-rule">
                            ${icon(
                              ok || st?.isLocal ? "circle-check" : "alert",
                              13,
                              {
                                color:
                                  ok || st?.isLocal
                                    ? "var(--green)"
                                    : "var(--warn)",
                              },
                            )}
                            <span class="mono selectable"
                              ><bdi dir="ltr"
                                >${ref.namespace}/${ref.name}[${ref.key}]</bdi
                              ></span
                            >
                            <span class="caption faint">${statusLabel}</span>
                            ${
                              st && !st.isLocal && !ok
                                ? html`<button
                                    class="btn small ghost"
                                    @click=${() => {
                                      close();
                                      store.setSection("designer");
                                    }}
                                  >
                                    Configure in Deploy
                                  </button>`
                                : nothing
                            }
                          </div>
                        `;
                      })}
                    </div>
                  </div>
                `
              : nothing
          }
          ${
            gw.manifest ||
            this.gatewayManifestLoading ||
            this.gatewayManifestError
              ? html`
                  <div class="gw-section">
                    <div class="gw-section-head">
                      <strong>Manifest YAML</strong>
                      <button
                        class="btn small ghost"
                        ?disabled=${!gw.manifest}
                        @click=${() =>
                          void navigator.clipboard.writeText(gw.manifest ?? "")}
                      >
                        ${icon("copy", 12)} Copy YAML
                      </button>
                    </div>
                    <pre
                      class="gw-yaml mono selectable"
                      tabindex="0"
                      aria-label="Gateway YAML manifest"
                    >
${
                        this.gatewayManifestError
                          ? `Failed to load manifest: ${this.gatewayManifestError}`
                          : gw.manifest || "loading…"
                      }</pre>
                  </div>
                `
              : nothing
          }

          <div class="row" style="justify-content:flex-end;margin-top:14px">
            <button
              class="btn danger"
              @click=${() => {
                this.activeGateway = null;
                this.confirmGateway = gw;
              }}
            >
              ${icon("trash", 13)} Delete Gateway
            </button>
            <button class="btn" @click=${close}>Close</button>
          </div>
        </div>
      </div>
    `;
  }

  private renderDeleteGatewayModal(gw: AXGateway) {
    const users = store.tasksUsingGateway(gw.name);
    const close = () => {
      this.confirmGateway = null;
    };
    return html`
      <div class="modal-backdrop" @mousedown=${close}>
        <div
          class="modal card fade-in"
          role="dialog"
          aria-label="Delete gateway"
          @mousedown=${(e: Event) => e.stopPropagation()}
        >
          <h3>Delete gateway “${gw.name}”?</h3>
          <p class="muted" style="margin:0 0 18px;line-height:1.5">
            It's removed from <strong>${gw.atespace}</strong>. Existing tasks
            keep their copied egress policy, but new tasks referencing it will
            fail until recreated.
            ${
              users.length > 0
                ? html`
                    Currently bound by
                    <strong>${users.map((t) => t.name).join(", ")}</strong>.
                  `
                : nothing
            }
          </p>
          <div class="row" style="justify-content:flex-end">
            <button class="btn" @click=${close}>Cancel</button>
            <button
              class="btn primary danger"
              @click=${() => {
                close();
                void store.remove("gateway", gw.name);
              }}
            >
              Delete
            </button>
          </div>
        </div>
      </div>
    `;
  }

  private renderModels() {
    const s = store.state;
    const models = [...s.models].sort((a, b) => a.name.localeCompare(b.name));
    if (models.length === 0) return nothing;
    return html`
      <div class="row board-head" style="margin-top:18px" id="model-board">
        <h2>Models</h2>
        <span class="caption faint"
          >Registered LLM model profiles &amp; credential bindings.</span
        >
      </div>
      <div class="card task-table-wrap">
        <table class="task-table" aria-label="Models">
          <thead>
            <tr>
              <th class="col-name"><span class="th-label">Name</span></th>
              <th class="col-mcp"><span class="th-label">Provider</span></th>
              <th class="col-repos"><span class="th-label">Model ID</span></th>
              <th class="col-files"><span class="th-label">Secret</span></th>
              <th class="col-used"><span class="th-label">Tasks</span></th>
              <th class="col-actions"><span class="sr">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            ${models.map((m) => {
              const boundTasks = store.tasksUsingModel(m);
              return html`
                <tr class="task-row" style="--c:var(--teal)">
                  <td class="col-name">
                    <span class="row task-row-ws">
                      ${icon("cpu", 13, { color: "var(--teal)" })}
                      <span class="task-row-name ellipsis" title=${m.name}
                        ><bdi dir="ltr">${m.name}</bdi></span
                      >
                    </span>
                  </td>
                  <td class="col-mcp ellipsis">
                    ${m.provider || html`<span class="faint">–</span>`}
                  </td>
                  <td class="col-repos mono ellipsis" title=${m.model}>
                    ${
                      m.model
                        ? html`<bdi dir="ltr">${m.model}</bdi>`
                        : html`<span class="faint">–</span>`
                    }
                  </td>
                  <td class="col-files mono ellipsis">
                    ${
                      m.secretName
                        ? html`<bdi dir="ltr"
                            >${m.secretName}${
                              m.secretKey ? `/${m.secretKey}` : ""
                            }</bdi
                          >`
                        : html`<span class="faint">–</span>`
                    }
                  </td>
                  <td class="col-used">${this.renderTaskRefs(boundTasks)}</td>
                  <td class="col-actions">
                    <div class="task-row-actions">
                      <button
                        class="btn ghost small icon danger"
                        title="Delete model"
                        aria-label="Delete model ${m.name}"
                        @click=${() => (this.confirmModel = m)}
                      >
                        ${icon("trash", 12)}
                      </button>
                    </div>
                  </td>
                </tr>
              `;
            })}
          </tbody>
        </table>
      </div>
    `;
  }

  private renderDeleteModelModal(m: AXModel) {
    const users = store.tasksUsingModel(m);
    const close = () => {
      this.confirmModel = null;
    };
    return html`
      <div class="modal-backdrop" @mousedown=${close}>
        <div
          class="modal card fade-in"
          role="dialog"
          aria-label="Delete model"
          @mousedown=${(e: Event) => e.stopPropagation()}
        >
          <h3>Delete model “${m.name}”?</h3>
          <p class="muted" style="margin:0 0 18px;line-height:1.5">
            It's removed from <strong>${m.atespace}</strong>. This can't be
            undone.
            ${
              users.length > 0
                ? html`
                    Referenced by ${users.length === 1 ? "task" : "tasks"}
                    <strong>${users.map((t) => t.name).join(", ")}</strong>.
                  `
                : nothing
            }
          </p>
          <div class="row" style="justify-content:flex-end">
            <button class="btn" @click=${close}>Cancel</button>
            <button
              class="btn primary danger"
              @click=${() => {
                close();
                void store.remove("model", m.name);
              }}
            >
              Delete
            </button>
          </div>
        </div>
      </div>
    `;
  }

  private renderDeleteWorkspaceModal(ws: AXWorkspace) {
    const users = store.tasksUsing(ws.name);
    const close = () => {
      this.confirmWorkspace = null;
    };
    return html`
      <div class="modal-backdrop" @mousedown=${close}>
        <div
          class="modal card fade-in"
          role="dialog"
          aria-label="Delete workspace"
          @mousedown=${(e: Event) => e.stopPropagation()}
        >
          <h3>Delete workspace “${ws.name}”?</h3>
          <p class="muted" style="margin:0 0 18px;line-height:1.5">
            It's removed from <strong>${ws.atespace}</strong>. This can't be
            undone.
            ${
              users.length > 0
                ? html`
                    ${users.length === 1 ? "Task" : "Tasks"}
                    <strong>${users.map((t) => t.name).join(", ")}</strong>
                    ${users.length === 1 ? "uses" : "use"} it.
                  `
                : nothing
            }
          </p>
          <div class="row" style="justify-content:flex-end">
            <button class="btn" @click=${close}>Cancel</button>
            <button
              class="btn primary danger"
              @click=${() => {
                close();
                void store.remove("workspace", ws.name);
              }}
            >
              Delete
            </button>
          </div>
        </div>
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
      .pad {
        padding: 16px;
      }
      .problem {
        gap: 14px;
        margin-bottom: 16px;
      }
      .board-page {
        display: flex;
        height: 100%;
        min-width: 0;
        position: relative;
      }
      .board-main {
        flex: 1;
        min-width: 0;
        display: flex;
        flex-direction: column;
        overflow-y: auto;
        padding: 24px 28px 20px;
      }
      .board-head {
        gap: 12px;
        align-items: baseline;
        margin: 4px 0 10px;
      }
      .board-head h2 {
        margin: 0;
        font-family: var(--font-display);
        font-size: 17px;
        font-weight: 650;
      }
      .board-empty {
        padding: 16px;
        margin-bottom: 16px;
      }

      /* Digest */
      .digest {
        display: flex;
        align-items: center;
        gap: 20px;
        padding: 14px 18px;
        margin-bottom: 18px;
        flex: none;
        flex-wrap: wrap;
      }
      .digest button {
        font: inherit;
        color: inherit;
        background: none;
        border: 0;
        padding: 0;
        cursor: pointer;
      }
      .digest-divider {
        width: 1px;
        align-self: stretch;
        background: var(--border);
      }
      .digest-tasks {
        display: flex;
        align-items: center;
        gap: 18px;
        flex: 1;
        min-width: 240px;
      }
      .digest-total {
        display: flex;
        align-items: baseline;
        gap: 6px;
      }
      .digest-value {
        font-family: var(--font-display);
        font-size: 30px;
        font-weight: 700;
        letter-spacing: -0.02em;
      }
      .digest-phases {
        flex: 1;
        min-width: 0;
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      .digest-chips {
        gap: 14px;
        flex-wrap: wrap;
        font-size: 12.5px;
      }
      .digest-chip {
        gap: 5px;
      }
      .digest-bar {
        display: flex;
        gap: 2px;
        height: 6px;
      }
      .digest-bar > div {
        min-width: 4px;
        border-radius: 3px;
        transition: flex-grow var(--duration-slow) var(--easing-standard);
      }
      .digest-spark {
        display: flex;
        flex-direction: column;
        gap: 4px;
        flex: none;
      }
      .digest-spark svg {
        display: block;
      }
      .digest-spark-empty {
        width: 180px;
        height: 40px;
        display: flex;
        align-items: center;
        font-size: 12px;
      }
      .digest-side {
        display: flex;
        flex-direction: column;
        gap: 8px;
        width: 260px;
        flex: none;
        font-size: 12.5px;
      }
      .digest-link {
        gap: 5px;
      }
      .digest-link:hover .muted {
        color: var(--on-surface);
      }
      .digest-activity {
        gap: 6px;
        min-width: 0;
      }
      .digest-activity .ellipsis {
        flex: 1;
        min-width: 0;
      }

      /* Table */
      .task-table-wrap {
        padding: 0;
        overflow: auto;
        margin-bottom: 8px;
      }
      .task-table {
        width: 100%;
        border-collapse: separate;
        border-spacing: 0;
        table-layout: fixed;
        font-size: 12.5px;
      }
      .task-table th {
        position: sticky;
        top: 0;
        z-index: 1;
        text-align: left;
        font-weight: 600;
        font-size: 11px;
        color: var(--text-3);
        text-transform: uppercase;
        letter-spacing: 0.04em;
        background: var(--surface-bright);
        border-bottom: 1px solid var(--border);
        padding: 0;
      }
      .th-sort {
        all: unset;
        box-sizing: border-box;
        width: 100%;
        display: inline-flex;
        align-items: center;
        gap: 4px;
        padding: 9px 12px;
        cursor: pointer;
      }
      .th-sort:hover {
        color: var(--on-surface);
      }
      .task-table th.sorted {
        color: var(--on-surface);
      }
      .th-idle {
        opacity: 0;
        transition: opacity var(--duration-fast);
      }
      .th-sort:hover .th-idle {
        opacity: 0.6;
      }
      .task-table td {
        padding: 8px 12px;
        border-bottom: 1px solid var(--border);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        vertical-align: middle;
      }
      .task-table tr:last-child td {
        border-bottom: none;
      }
      .task-table .mono {
        font-size: 11.5px;
        color: var(--on-surface-variant);
      }
      .col-name {
        width: 28%;
      }
      .col-state {
        width: 120px;
      }
      .col-workspace {
        width: 18%;
      }
      .col-image {
        width: 18%;
      }
      .col-worker {
        width: 110px;
      }
      .col-age {
        width: 70px;
        color: var(--on-surface-variant);
      }
      .col-actions {
        width: 136px;
      }
      .snap-modal {
        width: 720px;
        max-width: calc(100vw - 32px);
      }
      .snap-grid {
        display: grid;
        grid-template-columns: 220px minmax(0, 1fr);
        gap: 12px;
        height: 360px;
      }
      .snap-files {
        border: 1px solid var(--border);
        border-radius: var(--radius-s);
        background: var(--surface-container);
        padding: 6px;
        overflow-y: auto;
        display: flex;
        flex-direction: column;
        gap: 2px;
      }
      .snap-file-btn {
        border: 0;
        background: transparent;
        color: var(--on-surface-variant);
        font: inherit;
        font-size: 12px;
        padding: 6px 8px;
        border-radius: var(--radius-xs);
        display: flex;
        align-items: center;
        gap: 6px;
        cursor: pointer;
        text-align: left;
      }
      .snap-file-btn:hover {
        background: var(--state-hover);
        color: var(--on-surface);
      }
      .snap-file-btn.active {
        background: var(--accent-soft);
        color: var(--on-surface);
        font-weight: 600;
      }
      .snap-preview {
        border: 1px solid var(--border);
        border-radius: var(--radius-s);
        background: var(--surface-container);
        display: flex;
        flex-direction: column;
        min-width: 0;
        overflow: hidden;
      }
      .snap-preview-head {
        padding: 6px 10px;
        border-bottom: 1px solid var(--border);
        font-size: 12px;
      }
      .snap-code {
        margin: 0;
        padding: 10px 12px;
        font-family: var(--font-mono);
        font-size: 11.5px;
        line-height: 1.45;
        overflow: auto;
        flex: 1;
        white-space: pre-wrap;
        word-break: break-word;
      }
      .col-repos {
        width: 24%;
      }
      .col-mcp {
        width: 18%;
      }
      .col-files {
        width: 16%;
      }
      .col-used {
        width: 70px;
        color: var(--on-surface-variant);
      }
      .th-label {
        display: inline-block;
        padding: 9px 12px;
      }
      .task-row {
        cursor: pointer;
        transition: background var(--duration-fast);
      }
      .task-row td:first-child {
        box-shadow: inset 3px 0 0 var(--c);
      }
      .task-row:hover td {
        background: var(--surface-container-low);
      }
      .task-row.selected td {
        background: var(--accent-soft);
      }
      .task-row-name {
        display: block;
        font-weight: 600;
      }
      .task-row-ws {
        gap: 5px;
        min-width: 0;
      }
      .task-row-actions {
        display: flex;
        justify-content: flex-end;
        gap: 2px;
        opacity: 0;
        transition: opacity var(--duration-fast);
      }
      .task-row:hover .task-row-actions,
      .task-row.selected .task-row-actions,
      .task-row:focus-within .task-row-actions {
        opacity: 1;
      }
      .board-menu {
        position: fixed;
        right: auto;
        top: 0;
        min-width: 180px;
        z-index: 60;
      }
      .gw-modal {
        width: min(680px, 92vw);
        max-height: 84vh;
        overflow-y: auto;
      }
      .gw-section {
        margin-top: 12px;
        padding-top: 10px;
        border-top: 1px solid var(--border);
      }
      .gw-section-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        margin-bottom: 8px;
      }
      .gw-rules {
        display: flex;
        flex-direction: column;
        gap: 6px;
      }
      .gw-rule {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 8px;
        padding: 6px 10px;
        border-radius: var(--radius-s);
        background: var(--surface-container-low);
        border: 1px solid var(--border);
        font-size: 12px;
      }
      .gw-proto {
        padding: 1px 6px;
        border-radius: 4px;
        background: var(--surface-container-high);
        font-size: 11px;
        font-weight: 600;
        color: var(--on-surface);
      }
      .gw-yaml {
        margin: 0;
        padding: 10px 12px;
        border-radius: var(--radius-s);
        background: var(--surface-container);
        border: 1px solid var(--border);
        font-size: 11.5px;
        line-height: 1.45;
        max-height: 220px;
        overflow: auto;
        white-space: pre-wrap;
        word-break: break-word;
      }
      .gw-local-badge {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        padding: 2px 8px;
        border-radius: 999px;
        font-size: 11px;
        font-weight: 500;
        background: var(--surface-container-high);
        border: 1px solid var(--border);
        color: var(--on-surface-variant);
      }
      .task-ref-wrap {
        display: inline-flex;
        align-items: center;
      }
      .task-ref-pill {
        border: 1px solid var(--border);
        background: var(--surface-container-high);
        color: var(--on-surface);
        border-radius: 999px;
        padding: 1px 8px;
        font-size: 11px;
        font-weight: 500;
        cursor: pointer;
        max-width: 110px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .task-ref-pill:hover {
        border-color: var(--primary);
        color: var(--primary);
      }
    `,
  ];
}
