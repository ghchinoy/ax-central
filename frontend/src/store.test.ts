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

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("yaml", async (importOriginal) => {
  const actual = await importOriginal<typeof import("yaml")>();
  return {
    ...actual,
    parse: vi.fn(actual.parse),
  };
});

import * as yaml from "yaml";
import {
  type AXListSnapshot,
  type AXTaskItem,
  type AXWorkspaceItem,
  createFallbackStudio,
} from "./bridge";
import { clusters } from "./model/clusters";
import { designer } from "./model/designer";
import { store } from "./model/store";
import { TOOLS } from "./tools";
import "./views/overview-view";
import type { AxOverview, AxTaskInspector } from "./views/overview-view";

function build70ResourceStructuredSnapshot(): AXListSnapshot {
  const tasks: AXTaskItem[] = Array.from({ length: 50 }, (_, i) => ({
    name: `task-${String(i).padStart(2, "0")}`,
    atespace: "default",
    state: "TASK_STATE_RUNNING",
    actor: `actor-${String(i).padStart(2, "0")}`,
    age: "5m",
    workspace: `ws-${String(i % 10).padStart(2, "0")}`,
    image: "ghcr.io/rakyll/ax-images/gemini@sha256:e3d8d95",
    command: ["/usr/local/bin/agent", "--mode", "serve"],
    env: [
      { name: "LOG_LEVEL", value: "info" },
      { name: "AX_ROLE", value: "worker" },
    ],
    targets: ["worker-a", "worker-b"],
    cpu: "2",
    memory: "4Gi",
    debug: i % 2 === 0,
    createTime: "2026-11-01T12:00:00Z",
    actorUid: `uid-actor-${String(i).padStart(2, "0")}`,
    ateActorTemplate: "ax-template-resolved",
    resolvedArgv: ["/usr/local/bin/agent", "--mode", "serve"],
    goal: `Analyze and remediate incident ${String(i).padStart(2, "0")} in /workspace`,
    gateway: `gw-${String(i % 5).padStart(2, "0")}`,
    model: `gemini-model-${i % 5}`,
    conditions: [
      {
        type: "WorkspaceReady",
        status: "True",
        reason: "SetupComplete",
        message: "Workspace mounted at /workspace",
        updateTime: "2026-11-01T12:00:00Z",
      },
      {
        type: "Ready",
        status: "True",
        reason: "TaskRunning",
        message: "Task sandbox is running",
        updateTime: "2026-11-01T12:00:00Z",
      },
    ],
  }));

  const workspaces: AXWorkspaceItem[] = Array.from({ length: 10 }, (_, i) => ({
    name: `ws-${String(i).padStart(2, "0")}`,
    atespace: "default",
    phase: "Ready",
    gitRepos: 1,
    mcpCount: 2,
    repos: [
      {
        name: "origin",
        repo: `https://github.com/example/repo-${String(i).padStart(2, "0")}.git`,
        branch: "main",
      },
    ],
    mcpServers: [
      { name: "docs", endpoint: "https://mcp.example.com/docs" },
      {
        name: "local-fs",
        endpoint: "npx -y @modelcontextprotocol/server-filesystem /workspace",
      },
    ],
    files: ["AGENTS.md", "README.md"],
    setupCommands: ["npm ci", "go mod download"],
  }));

  const models = Array.from({ length: 5 }, (_, i) => ({
    name: `gemini-model-${i}`,
    atespace: "default",
    provider: "google",
    modelId: `gemini-2.5-pro-${i}`,
    secretName: "gemini-key",
    secretKey: "api-key",
  }));

  const gateways = Array.from({ length: 5 }, (_, i) => ({
    name: `gw-${String(i).padStart(2, "0")}`,
    atespace: "default",
    hosts: [
      `api-${String(i).padStart(2, "0")}.example.com`,
      "generativelanguage.googleapis.com",
    ],
    rules: [
      {
        kind: "https",
        hosts: [
          "generativelanguage.googleapis.com",
          `api-${String(i).padStart(2, "0")}.example.com`,
        ],
        headers: ["x-goog-api-key"],
        secretUri: `ate-secret://k8s.io/default/ax-system/gemini-key-${i}/api-key`,
      },
    ],
    secretRefs: [
      {
        namespace: "ax-system",
        name: `gemini-key-${i}`,
        key: "api-key",
        uri: `ate-secret://k8s.io/default/ax-system/gemini-key-${i}/api-key`,
      },
    ],
  }));

  return { ok: true, tasks, workspaces, models, gateways };
}

function build70ResourceLegacyYAMLSnapshot(): AXListSnapshot {
  const structured = build70ResourceStructuredSnapshot();
  const tasks: AXTaskItem[] = structured.tasks.map((t) => ({
    name: t.name,
    atespace: t.atespace,
    state: t.state,
    actor: t.actor,
    age: t.age,
    manifest: [
      "apiVersion: ax.io/v1alpha1",
      "kind: Task",
      "metadata:",
      `  name: ${t.name}`,
      `  atespace: ${t.atespace}`,
      `  createTime: "${t.createTime}"`,
      "spec:",
      "  profile:",
      `    image: ${t.image}`,
      "    resources:",
      "      limits:",
      `        cpu: "${t.cpu}"`,
      `        memory: "${t.memory}"`,
      "  commands:",
      "    - /usr/local/bin/agent",
      "    - --mode",
      "    - serve",
      "  env:",
      "    - name: LOG_LEVEL",
      "      value: info",
      "    - name: AX_ROLE",
      "      value: worker",
      "  workspace:",
      `    name: ${t.workspace}`,
      "  gateway:",
      `    name: ${t.gateway}`,
      "  goal:",
      `    text: "${t.goal}"`,
      "  config:",
      `    model: ${t.model}`,
      "    targets:",
      "      - worker-a",
      "      - worker-b",
      `  debug: ${t.debug ? "true" : "false"}`,
      "status:",
      `  state: ${t.state}`,
      `  actor: ${t.actor}`,
      `  actorUid: ${t.actorUid}`,
      "  ateTemplate:",
      `    name: ${t.ateActorTemplate}`,
      "  resolvedArgv:",
      "    - /usr/local/bin/agent",
      "    - --mode",
      "    - serve",
      "  conditions:",
      "    - type: WorkspaceReady",
      '      status: "True"',
      "      reason: SetupComplete",
      "      message: Workspace mounted at /workspace",
      `      updateTime: "${t.createTime}"`,
      "    - type: Ready",
      '      status: "True"',
      "      reason: TaskRunning",
      "      message: Task sandbox is running",
      `      updateTime: "${t.createTime}"`,
    ].join("\n"),
  }));

  const workspaces: AXWorkspaceItem[] = structured.workspaces.map((w, i) => ({
    name: w.name,
    atespace: w.atespace,
    phase: w.phase,
    gitRepos: w.gitRepos,
    mcpCount: w.mcpCount,
    manifest: [
      "apiVersion: ax.io/v1alpha1",
      "kind: Workspace",
      "metadata:",
      `  name: ${w.name}`,
      `  atespace: ${w.atespace}`,
      "spec:",
      "  setup:",
      "    git:",
      "      - name: origin",
      `        repo: https://github.com/example/repo-${String(i).padStart(2, "0")}.git`,
      "        ref: main",
      "    files:",
      "      - path: AGENTS.md",
      "      - path: README.md",
      "    commands:",
      "      - npm ci",
      "      - go mod download",
      "  mcp:",
      "    servers:",
      "      - name: docs",
      "        endpoint: https://mcp.example.com/docs",
      "      - name: local-fs",
      "        command: npx",
      "        args:",
      "          - -y",
      "          - '@modelcontextprotocol/server-filesystem'",
      "          - /workspace",
    ].join("\n"),
  }));

  return {
    ok: true,
    tasks,
    workspaces,
    models: structured.models,
    gateways: structured.gateways,
  };
}

describe("Structured Go DTOs & lazy manifest fetching", () => {
  beforeEach(async () => {
    localStorage.clear();
    window.studio = {
      ...createFallbackStudio(),
      axListScope: async () => ({
        ok: true,
        tasks: [],
        workspaces: [],
        models: [],
        gateways: [],
      }),
    };
    store.setScope({ context: "local", atespace: "default" });
    await store.refresh(true);
    vi.mocked(yaml.parse).mockClear();
  });

  afterEach(() => {
    store.stop();
    document.body.replaceChildren();
  });

  it("performs zero yaml.parse calls on gRPC Store.refresh with structured DTOs and preserves filters", async () => {
    const snap = build70ResourceStructuredSnapshot();
    window.studio = {
      ...createFallbackStudio(),
      axListScope: async () => snap,
    };

    vi.mocked(yaml.parse).mockClear();
    await store.refresh(true);

    expect(vi.mocked(yaml.parse)).not.toHaveBeenCalled();
    expect(store.state.transport).toBe("grpc");
    expect(store.state.tasks).toHaveLength(50);
    expect(store.state.workspaces).toHaveLength(10);
    expect(store.state.models).toHaveLength(5);
    expect(store.state.gateways).toHaveLength(5);

    const detail0 = store.state.details["default/task-00"];
    expect(detail0).toMatchObject({
      workspace: "ws-00",
      image: "ghcr.io/rakyll/ax-images/gemini@sha256:e3d8d95",
      cpu: "2",
      memory: "4Gi",
      debug: true,
      gateway: "gw-00",
      model: "gemini-model-0",
      targets: ["worker-a", "worker-b"],
      ateActorTemplate: "ax-template-resolved",
      manifest: "",
    });
    expect(store.tasksUsing("ws-00")).toHaveLength(5);
    expect(store.tasksUsingGateway("gw-00")).toHaveLength(10);
    expect(store.tasksUsingModel(store.state.models[0])).toHaveLength(10);

    const ws0 = store.state.workspaces[0];
    expect(ws0.repos).toHaveLength(1);
    expect(ws0.mcpServers).toHaveLength(2);
    expect(ws0.files).toEqual(["AGENTS.md", "README.md"]);
    expect(ws0.setupCommands).toEqual(["npm ci", "go mod download"]);
  });

  it("falls back to parseTaskYAML and parseWorkspaceYAML only when structured fields are omitted", async () => {
    const legacy = build70ResourceLegacyYAMLSnapshot();
    window.studio = {
      ...createFallbackStudio(),
      axListScope: async () => ({
        ok: true,
        tasks: legacy.tasks.slice(0, 1),
        workspaces: legacy.workspaces.slice(0, 1),
        models: [],
        gateways: [],
      }),
    };

    vi.mocked(yaml.parse).mockClear();
    await store.refresh(true);

    expect(vi.mocked(yaml.parse)).toHaveBeenCalledTimes(2);
    expect(store.state.details["default/task-00"]).toMatchObject({
      workspace: "ws-00",
      gateway: "gw-00",
      model: "gemini-model-0",
      targets: ["worker-a", "worker-b"],
    });
    expect(store.state.workspaces[0].setupCommands).toEqual([
      "npm ci",
      "go mod download",
    ]);
  });

  it("caches Store.loadManifest per resource, preserves across refresh, and clears on setScope", async () => {
    const snap = build70ResourceStructuredSnapshot();
    const axGetManifest = vi.fn(async (_target, kind, name) => ({
      ok: true,
      manifest: `apiVersion: ax.io/v1alpha1\nkind: ${kind}\nmetadata:\n  name: ${name}\n`,
    }));
    window.studio = {
      ...createFallbackStudio(),
      axListScope: async () => ({
        ok: true,
        tasks: snap.tasks.slice(0, 1),
        workspaces: [],
        models: [],
        gateways: snap.gateways.slice(0, 1),
      }),
      axGetManifest,
    };

    await store.refresh(true);
    expect(axGetManifest).not.toHaveBeenCalled();

    const first = await store.loadManifest("task", "task-00");
    expect(first).toContain("name: task-00");
    expect(axGetManifest).toHaveBeenCalledTimes(1);

    // Second call hits memory cache.
    const second = await store.loadManifest("task", "task-00");
    expect(second).toBe(first);
    expect(axGetManifest).toHaveBeenCalledTimes(1);

    // Background refresh preserves cached manifest without re-fetching.
    await store.refresh(true);
    expect(store.state.details["default/task-00"]?.manifest).toBe(first);
    expect(axGetManifest).toHaveBeenCalledTimes(1);

    // setScope clears the cache.
    store.setScope({ context: "local", atespace: "staging" });
    await store.loadManifest("task", "task-00");
    expect(axGetManifest).toHaveBeenCalledTimes(2);
  });

  it("lazily loads task manifest in get_task WebMCP tool", async () => {
    const snap = build70ResourceStructuredSnapshot();
    const axGetManifest = vi.fn(async (_target, _kind, name) => ({
      ok: true,
      manifest: `apiVersion: ax.io/v1alpha1\nkind: Task\nmetadata:\n  name: ${name}\n`,
    }));
    window.studio = {
      ...createFallbackStudio(),
      axListScope: async () => ({
        ok: true,
        tasks: snap.tasks.slice(0, 1),
        workspaces: [],
        models: [],
        gateways: [],
      }),
      axGetManifest,
    };

    await store.refresh(true);
    const getTaskTool = TOOLS.find((t) => t.name === "get_task");
    expect(getTaskTool).toBeDefined();

    const out = await getTaskTool!.execute(
      { name: "task-00" },
      { store, designer, clusters, signal: new AbortController().signal },
    );
    const res = out.result as { manifest: string; workspace: string };
    expect(axGetManifest).toHaveBeenCalledTimes(1);
    expect(res.workspace).toBe("ws-00");
    expect(res.manifest).toContain("name: task-00");
  });

  it("lazily loads Task Inspector and Gateway Modal manifests and handles errors gracefully", async () => {
    const snap = build70ResourceStructuredSnapshot();
    let failNext = false;
    const axGetManifest = vi.fn(async (_target, kind, name) => {
      if (failNext) {
        return { ok: false, error: `rpc failed for ${kind}/${name}` };
      }
      return {
        ok: true,
        manifest: `apiVersion: ax.io/v1alpha1\nkind: ${kind}\nmetadata:\n  name: ${name}\n`,
      };
    });
    window.studio = {
      ...createFallbackStudio(),
      axListScope: async () => ({
        ok: true,
        tasks: snap.tasks.slice(0, 2),
        workspaces: [],
        models: [],
        gateways: snap.gateways.slice(0, 1),
      }),
      axGetManifest,
    };

    await store.refresh(true);

    // 1. Task Inspector expand fetches manifest lazily.
    const inspector = document.createElement(
      "ax-task-inspector",
    ) as AxTaskInspector;
    inspector.task = store.state.tasks[0];
    document.body.appendChild(inspector);
    await inspector.updateComplete;

    expect(axGetManifest).not.toHaveBeenCalled();
    const toggleBtn = inspector.shadowRoot!.querySelector(
      "button.section-toggle",
    ) as HTMLButtonElement;
    toggleBtn.click();
    await vi.waitFor(() => {
      const text = inspector.shadowRoot!.querySelector(".manifest-text");
      expect(text?.textContent).toContain("name: task-00");
    });
    expect(axGetManifest).toHaveBeenCalledTimes(1);

    // 2. Task Inspector error handling on failure.
    failNext = true;
    inspector.task = store.state.tasks[1];
    await inspector.updateComplete;
    await vi.waitFor(() => {
      const text = inspector.shadowRoot!.querySelector(".manifest-text");
      expect(text?.textContent).toContain("rpc failed for task/task-01");
    });

    // 3. Gateway Modal lazy load.
    failNext = false;
    const overview = document.createElement("ax-overview") as AxOverview;
    document.body.appendChild(overview);
    await overview.updateComplete;

    // Open gateway modal by clicking the gateway inspect button.
    const gwBtn = overview.shadowRoot!.querySelector(
      'button[aria-label="Inspect gateway gw-00"]',
    ) as HTMLButtonElement | null;
    expect(gwBtn).not.toBeNull();
    gwBtn!.click();

    await vi.waitFor(() => {
      const pre = overview.shadowRoot!.querySelector("pre.gw-yaml");
      expect(pre?.textContent).toContain("name: gw-00");
    });
  });

  it("benchmarks Store.refresh on 70 resources: legacy YAML parsing vs structured DTOs", async () => {
    const legacySnap = build70ResourceLegacyYAMLSnapshot();
    const structuredSnap = build70ResourceStructuredSnapshot();
    const iterations = 15;

    // Warmup + measure legacy YAML-parsing path ("before").
    window.studio = {
      ...createFallbackStudio(),
      axListScope: async () => legacySnap,
    };
    await store.refresh(true);
    vi.mocked(yaml.parse).mockClear();
    const t0 = performance.now();
    for (let i = 0; i < iterations; i++) {
      await store.refresh(true);
    }
    const legacyMs = (performance.now() - t0) / iterations;
    const legacyParseCalls = vi.mocked(yaml.parse).mock.calls.length;

    // Warmup + measure structured DTO path ("after").
    window.studio = {
      ...createFallbackStudio(),
      axListScope: async () => structuredSnap,
    };
    await store.refresh(true);
    vi.mocked(yaml.parse).mockClear();
    const t1 = performance.now();
    for (let i = 0; i < iterations; i++) {
      await store.refresh(true);
    }
    const structuredMs = (performance.now() - t1) / iterations;
    const structuredParseCalls = vi.mocked(yaml.parse).mock.calls.length;

    const speedup = legacyMs / Math.max(structuredMs, 0.001);
    console.log(
      `[Store.refresh 70-resource benchmark] legacy=${legacyMs.toFixed(2)}ms/op (${legacyParseCalls} yaml.parse calls) vs structured=${structuredMs.toFixed(2)}ms/op (${structuredParseCalls} yaml.parse calls) -> ${speedup.toFixed(1)}x faster`,
    );

    expect(legacyParseCalls).toBe(iterations * 60); // 50 tasks + 10 workspaces per refresh
    expect(structuredParseCalls).toBe(0);
    expect(structuredMs).toBeLessThan(legacyMs);
  });

  it("loads and switches manifests via selectedTaskID when <ax-task-inspector> has no task prop and invalidates cache on mutation", async () => {
    let manifestVersion = 1;
    const snap = build70ResourceStructuredSnapshot();
    const fetchedNames: string[] = [];
    window.studio = {
      ...createFallbackStudio(),
      axListScope: async () => snap,
      axMutate: async () => {
        manifestVersion = 2;
        return { ok: true };
      },
      axGetManifest: async (_target, _kind, name) => {
        fetchedNames.push(`${name}@v${manifestVersion}`);
        return {
          ok: true,
          manifest: `apiVersion: ax.io/v1alpha1\nkind: Task\nmetadata:\n  name: ${name}\nstatus:\n  version: v${manifestVersion}\n`,
        };
      },
    };
    await store.refresh(true);
    store.set({ selectedTaskID: "default/task-00" });

    // Mount <ax-task-inspector> with task prop unset (Activity / live Map mode)
    const insp = document.createElement("ax-task-inspector") as HTMLElement & {
      updateComplete: Promise<boolean>;
    };
    document.body.append(insp);
    await insp.updateComplete;

    const toggleBtn = insp.shadowRoot!.querySelector(
      "button.section-toggle",
    ) as HTMLButtonElement;
    toggleBtn.click();

    await vi.waitFor(() => {
      const txt = insp.shadowRoot!.querySelector(".manifest-text")?.textContent;
      expect(txt).toContain("name: task-00");
      expect(txt).toContain("version: v1");
    });

    // Copy button must not remain stuck disabled after loading finishes
    const copyBtn = insp.shadowRoot!.querySelector(
      'button[title="Copy the manifest as YAML"]',
    ) as HTMLButtonElement;
    expect(copyBtn.disabled).toBe(false);

    // Switching selectedTaskID triggers lazy manifest load for the new task
    store.set({ selectedTaskID: "default/task-01" });
    await vi.waitFor(() => {
      const txt = insp.shadowRoot!.querySelector(".manifest-text")?.textContent;
      expect(txt).toContain("name: task-01");
    });

    // Suspending task-00 invalidates its manifest cache so subsequent load fetches v2
    await store.suspend(store.state.tasks.find((t) => t.name === "task-00")!);
    const fresh = await store.loadManifest("task", "task-00");
    expect(fresh).toContain("version: v2");
    expect(fetchedNames).toEqual(["task-00@v1", "task-01@v1", "task-00@v2"]);
  });
});
