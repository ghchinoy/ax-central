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

export interface CommandResult {
  status: number;
  stdout: string;
  stderr: string;
}

export interface RunRequest {
  program: string;
  args: string[];
  stdin?: string;
  cwd?: string;
  env?: Record<string, string>;
}

export interface PipeRequest {
  program?: string;
  fromProgram?: string;
  from: string[];
  fromEnv?: Record<string, string>;
  toProgram?: string;
  to: string[];
  toEnv?: Record<string, string>;
}

export interface StreamRequest {
  id: string;
  commandLine: string;
  cwd?: string;
  env?: Record<string, string>;
}

export interface StreamLine {
  id: string;
  line: string;
}

export interface StreamExit {
  id: string;
  status: number;
}

export interface SessionRequest {
  id: string;
  program: string;
  args: string[];
  env?: Record<string, string>;
}

export interface SessionData {
  id: string;
  data: string;
  stream: "stdout" | "stderr";
}

export interface PlatformInfo {
  os: "darwin" | "win32" | "linux" | string;
  home: string;
  pathSeparator: string;
  version: string;
}

export interface ContainerRuntime {
  runtime: "docker" | "podman" | null;
  env: Record<string, string>;
}

export interface TraySummary {
  scope: string;
  status: string;
  groups: {
    phase: string;
    tasks: { name: string; actions: ("resume" | "suspend")[] }[];
  }[];
}

export interface A2ASkill {
  id: string;
  name: string;
  description: string;
}

export interface AgentCardResult {
  available: boolean;
  name?: string;
  description?: string;
  version?: string;
  url?: string;
  skills?: A2ASkill[];
  rawJson?: string;
  error?: string;
}

export interface A2ATargetRequest {
  endpoint: string;
  targetActor?: string;
  axProgram?: string;
  scope?: string[];
  taskName?: string;
  env?: Record<string, string>;
}

export interface A2APromptRequest extends A2ATargetRequest {
  prompt: string;
  contextId?: string;
}

export interface A2APromptResult {
  ok: boolean;
  reply: string;
  traceId: string;
  contextId: string;
  rawJson: string;
  error?: string;
}

export interface AXTarget {
  serverUrl?: string;
  context?: string;
  namespace?: string;
  atespace?: string;
  kubeconfig?: string;
}

export interface AXEnvVar {
  name: string;
  value: string;
}

export interface AXCondition {
  type: string;
  status: string;
  reason: string;
  message: string;
  updateTime?: string;
}

export interface AXTaskItem {
  name: string;
  atespace: string;
  state: string;
  actor?: string;
  age: string;
  workspace?: string;
  image?: string;
  command?: string[];
  env?: AXEnvVar[];
  targets?: string[];
  cpu?: string;
  memory?: string;
  debug?: boolean;
  createTime?: string;
  actorUid?: string;
  ateActorTemplate?: string;
  resolvedArgv?: string[];
  goal?: string;
  gateway?: string;
  model?: string;
  conditions?: AXCondition[];
  manifest?: string;
}

export interface AXGitRepo {
  name: string;
  repo: string;
  branch: string;
}

export interface AXMCPServer {
  name: string;
  endpoint: string;
}

export interface AXWorkspaceItem {
  name: string;
  atespace: string;
  phase: string;
  gitRepos: number;
  mcpCount?: number;
  repos?: AXGitRepo[];
  mcpServers?: AXMCPServer[] | number;
  files?: string[];
  setupCommands?: string[];
  manifest?: string;
}

export interface AXModelItem {
  name: string;
  atespace: string;
  provider: string;
  modelId: string;
  secretName?: string;
  secretKey?: string;
  manifest?: string;
}

export interface AXGatewaySecretRef {
  namespace: string;
  name: string;
  key: string;
  uri: string;
}

export interface AXGatewayRule {
  kind: string;
  hosts: string[];
  headers?: string[];
  secretUri?: string;
}

export interface AXGatewayItem {
  name: string;
  atespace: string;
  hosts: string[];
  rules: AXGatewayRule[];
  secretRefs?: AXGatewaySecretRef[];
  manifest?: string;
}

export type AXResourceKind = "task" | "workspace" | "model" | "gateway";

export interface AXManifestResult {
  ok: boolean;
  manifest?: string;
  error?: string;
}

export interface AXListSnapshot {
  ok: boolean;
  error?: string;
  tasks: AXTaskItem[];
  workspaces: AXWorkspaceItem[];
  models: AXModelItem[];
  gateways: AXGatewayItem[];
}

export interface AXActionRequest {
  target: AXTarget;
  kind: "task" | "workspace" | "model" | "gateway";
  action: "resume" | "suspend" | "delete";
  name: string;
}

export interface AXActionResult {
  ok: boolean;
  error?: string;
}

export interface StudioAPI {
  platform(): Promise<PlatformInfo>;
  run(req: RunRequest): Promise<CommandResult>;
  pipe(req: PipeRequest): Promise<CommandResult>;
  axListScope?(target: AXTarget): Promise<AXListSnapshot>;
  axMutate?(req: AXActionRequest): Promise<AXActionResult>;
  axGetManifest?(
    target: AXTarget,
    kind: AXResourceKind,
    name: string,
  ): Promise<AXManifestResult>;
  probeAgentCard(req: A2ATargetRequest): Promise<AgentCardResult>;
  sendA2APrompt(req: A2APromptRequest): Promise<A2APromptResult>;
  stream(req: StreamRequest): Promise<void>;
  cancelStream(id: string): Promise<void>;
  onStreamLine(cb: (l: StreamLine) => void): () => void;
  onStreamExit(cb: (e: StreamExit) => void): () => void;
  startSession(req: SessionRequest): Promise<void>;
  writeSession(id: string, data: string): Promise<void>;
  interruptSession(id: string): Promise<void>;
  endSessionInput(id: string): Promise<void>;
  closeSession(id: string): Promise<void>;
  onSessionData(cb: (d: SessionData) => void): () => void;
  onSessionExit(cb: (e: StreamExit) => void): () => void;
  which(program: string): Promise<string | null>;
  updateTray(summary: TraySummary): void;
  kubeconfigFor(context: string): Promise<string>;
  fileExists(path: string): Promise<boolean>;
  containerRuntime(): Promise<ContainerRuntime>;
  openYAML(defaultDir?: string): Promise<{ path: string; text: string } | null>;
  saveYAML(name: string, text: string): Promise<string | null>;
  onMenu(cb: (action: string) => void): () => void;
}

interface WailsAppBindings {
  Platform(): Promise<PlatformInfo>;
  Run(req: RunRequest): Promise<CommandResult>;
  Pipe(req: PipeRequest): Promise<CommandResult>;
  AXListScope?(target: AXTarget): Promise<AXListSnapshot>;
  AXMutate?(req: AXActionRequest): Promise<AXActionResult>;
  AXGetManifest?(
    target: AXTarget,
    kind: AXResourceKind,
    name: string,
  ): Promise<AXManifestResult>;
  ProbeAgentCard(req: A2ATargetRequest): Promise<AgentCardResult>;
  SendA2APrompt(req: A2APromptRequest): Promise<A2APromptResult>;
  Stream(req: StreamRequest): Promise<void>;
  CancelStream(id: string): Promise<void>;
  StartSession(req: SessionRequest): Promise<void>;
  WriteSession(id: string, data: string): Promise<void>;
  InterruptSession(id: string): Promise<void>;
  EndSessionInput(id: string): Promise<void>;
  CloseSession(id: string): Promise<void>;
  Which(program: string): Promise<string>;
  UpdateTray(summary: TraySummary): Promise<void>;
  KubeconfigFor(context: string): Promise<string>;
  FileExists(path: string): Promise<boolean>;
  ContainerRuntime(): Promise<{
    runtime: string;
    env: Record<string, string>;
  }>;
  OpenYAML(defaultDir: string): Promise<{ path: string; text: string } | null>;
  SaveYAML(name: string, text: string): Promise<string>;
}

interface WailsRuntime {
  EventsOn(
    eventName: string,
    callback: (...data: unknown[]) => void,
  ): () => void;
  WindowToggleMaximise?(): void;
}

declare global {
  interface Window {
    studio: StudioAPI;
    go?: {
      main?: {
        App?: WailsAppBindings;
      };
    };
    runtime?: WailsRuntime;
  }
}

function createWailsStudio(
  goApp: WailsAppBindings,
  rt?: WailsRuntime,
): StudioAPI {
  const onEvent = <T>(name: string, cb: (val: T) => void): (() => void) => {
    if (!rt?.EventsOn) return () => {};
    return rt.EventsOn(name, (data: unknown) => cb(data as T));
  };
  return {
    platform: () => goApp.Platform(),
    run: (req) => goApp.Run(req),
    pipe: (req) => goApp.Pipe(req),
    axListScope: goApp.AXListScope
      ? (target) => goApp.AXListScope!(target)
      : undefined,
    axMutate: goApp.AXMutate ? (req) => goApp.AXMutate!(req) : undefined,
    axGetManifest: goApp.AXGetManifest
      ? (target, kind, name) => goApp.AXGetManifest!(target, kind, name)
      : undefined,
    probeAgentCard: (req) => goApp.ProbeAgentCard(req),
    sendA2APrompt: (req) => goApp.SendA2APrompt(req),
    stream: (req) => goApp.Stream(req),
    cancelStream: (id) => goApp.CancelStream(id),
    onStreamLine: (cb) => onEvent<StreamLine>("stream:line", cb),
    onStreamExit: (cb) => onEvent<StreamExit>("stream:exit", cb),
    startSession: (req) => goApp.StartSession(req),
    writeSession: (id, data) => goApp.WriteSession(id, data),
    interruptSession: (id) => goApp.InterruptSession(id),
    endSessionInput: (id) => goApp.EndSessionInput(id),
    closeSession: (id) => goApp.CloseSession(id),
    onSessionData: (cb) => onEvent<SessionData>("session:data", cb),
    onSessionExit: (cb) => onEvent<StreamExit>("session:exit", cb),
    which: async (prog) => {
      const p = await goApp.Which(prog);
      return p || null;
    },
    updateTray: (summary) => {
      void goApp.UpdateTray(summary);
    },
    kubeconfigFor: (ctx) => goApp.KubeconfigFor(ctx),
    fileExists: (p) => goApp.FileExists(p),
    containerRuntime: async () => {
      const r = await goApp.ContainerRuntime();
      const rtName =
        r.runtime === "docker" || r.runtime === "podman" ? r.runtime : null;
      return { runtime: rtName, env: r.env ?? {} };
    },
    openYAML: (dir) => goApp.OpenYAML(dir ?? ""),
    saveYAML: async (name, text) => {
      const p = await goApp.SaveYAML(name, text);
      return p || null;
    },
    onMenu: (cb) => onEvent<string>("menu", cb),
  };
}

/**
 * Fallback/mock StudioAPI used when running in a standalone browser or Vitest.
 */
export function createFallbackStudio(
  runHandler?: (req: RunRequest) => CommandResult | Promise<CommandResult>,
): StudioAPI {
  const defaultRun = (req: RunRequest): CommandResult => {
    const joined = [req.program, ...(req.args ?? [])].join(" ");
    if (req.args?.includes("version")) {
      return { status: 0, stdout: "ax version 0.3.1\n", stderr: "" };
    }
    if (joined.includes("config get-contexts") && !req.args?.includes("-o")) {
      return {
        status: 0,
        stdout:
          "CURRENT   NAME      DESCRIPTION\n*         local     Local control plane\n          kind-ax   Kind cluster\n",
        stderr: "",
      };
    }
    if (req.args?.includes("tasks")) {
      return {
        status: 0,
        stdout:
          "NAME            ATESPACE   STATE       ACTOR     AGE\ngemini-a1b2c3   default    Running     actor-1   4m\nshell-task-01   default    Suspended   <none>    18m\n",
        stderr: "",
      };
    }
    if (req.args?.includes("workspaces")) {
      return {
        status: 0,
        stdout:
          "NAME              ATESPACE   GIT-REPOS   MCP-SERVERS\nhumanize-gemini   default    1           0\n",
        stderr: "",
      };
    }
    if (req.args?.includes("models")) {
      return {
        status: 0,
        stdout:
          "NAME            ATESPACE   PROVIDER   MODEL\ndefault-model   default    google     gemini-3.8-flash\n",
        stderr: "",
      };
    }
    if (req.args?.includes("gateways")) {
      return {
        status: 0,
        stdout:
          "NAME        ATESPACE   HOSTS\ngemini-gw   default    generativelanguage.googleapis.com\n",
        stderr: "",
      };
    }
    if (req.args?.includes("gateway")) {
      const name = req.args[req.args.length - 1] ?? "gemini-gw";
      return {
        status: 0,
        stdout: `apiVersion: ax.io/v1alpha1\nkind: Gateway\nmetadata:\n  name: ${name}\n  atespace: default\nspec:\n  egress:\n    - https:\n        hostnames:\n          - generativelanguage.googleapis.com\n        effects:\n          replaceHeaders:\n            - header: x-goog-api-key\n              credentialUri: ate-secret://k8s.io/default/ax-system/gemini-api-key/api-key\n`,
        stderr: "",
      };
    }
    if (req.args?.includes("task")) {
      const name = req.args[req.args.length - 1] ?? "task";
      return {
        status: 0,
        stdout: `apiVersion: ax.io/v1alpha1\nkind: Task\nmetadata:\n  name: ${name}\n  createTime: "2026-11-01T12:00:00Z"\nspec:\n  profile:\n    image: ghcr.io/rakyll/ax-images/gemini@sha256:e3d8d95\n    resources:\n      limits:\n        cpu: "2"\n        memory: "4Gi"\n  workspace:\n    name: humanize-gemini\n  debug: true\nstatus:\n  state: TASK_STATE_RUNNING\n  actorUid: "uid-actor-1"\n  conditions:\n    - type: WorkspaceReady\n      status: "True"\n      reason: SetupComplete\n      message: Workspace mounted at /workspace\n    - type: Ready\n      status: "True"\n      reason: TaskRunning\n      message: Task sandbox is running\n`,
        stderr: "",
      };
    }
    if (req.args?.includes("workspace")) {
      return {
        status: 0,
        stdout: `apiVersion: ax.io/v1alpha1\nkind: Workspace\nmetadata:\n  name: humanize-gemini\nspec:\n  setup:\n    git:\n      - name: origin\n        repo: https://github.com/python-humanize/humanize.git\n        ref: main\n    files:\n      - path: AGENTS.md\n`,
        stderr: "",
      };
    }
    if (req.program === "kind" && req.args?.includes("clusters")) {
      return { status: 0, stdout: "ax-dev\n", stderr: "" };
    }
    if (
      req.program === "kubectl" &&
      req.args?.includes("get-contexts") &&
      req.args?.includes("name")
    ) {
      return {
        status: 0,
        stdout: "kind-ax-dev\norbstack\ngke_demo_us-central1_ax-prod\n",
        stderr: "",
      };
    }
    if (req.program === "/bin/sh" && req.args?.[2] === "probe-ate-local") {
      return {
        status: 0,
        stdout:
          "postgres=1\natelocal=1\naxserver=1\natelocalb=1\naxserverb=1\npodman=1\ndaemon=1\nagentimg=1\nactors=ate-default-gemini-a1b2c3|running|192.168.64.81\npactors=ate-podman-default-shell-task-01|running|127.0.0.1\n",
        stderr: "",
      };
    }
    if (req.program === "/bin/sh" && req.args?.[2] === "probe") {
      return {
        status: 0,
        stdout:
          "reachable=1\nnodes=1/1\nversion=v1.32.0\nsubstrate=1/1\ncommit=a1b2c3d\nax=1/1\nworkers=2/2\n",
        stderr: "",
      };
    }
    if (req.program === "kubectl") {
      const args = req.args ?? [];
      if (args.includes("get") && args.includes("secret")) {
        return {
          status: 0,
          stdout: "found\napi-key\n",
          stderr: "",
        };
      }
      if (args.includes("apply") && args.includes("-f")) {
        return {
          status: 0,
          stdout: "secret/mock-secret configured\n",
          stderr: "",
        };
      }
    }
    if (req.program === "/bin/sh" && req.args?.[2] === "probe-snapshots") {
      return {
        status: 0,
        stdout:
          "/Users/dev/projects/ax/.ax-local/snapshots/default/dgem-mcp-triage.tar.gz|2048|2026-11-08 15:00:00\n",
        stderr: "",
      };
    }
    if (req.program === "python3" && req.args?.[0] === "-c") {
      return {
        status: 0,
        stdout: JSON.stringify({
          files: ["README.md", "TRIAGE_DECISION.md"],
          previews: {
            "README.md": "# Payment Service (payd)\n",
            "TRIAGE_DECISION.md":
              "## Decision\nApproved zero-jitter guard fix (`hes=2.1%`).\n",
          },
        }),
        stderr: "",
      };
    }
    if (req.program === "/bin/sh" && req.args?.[2] === "list-traces") {
      return {
        status: 0,
        stdout:
          "/Users/dev/projects/ax-experiments/viz/traces/09-dgem-specialist-router.jsonl\n",
        stderr: "",
      };
    }
    if (req.program === "/bin/sh" && req.args?.[2] === "read-trace") {
      return {
        status: 0,
        stdout: [
          '{"t":1794086220.0,"src":"recipe","kind":"run.start","id":"09-dgem-specialist-router","label":"09-dgem-specialist-router"}',
          '{"t":1794086220.2,"src":"recipe","kind":"node.add","id":"dgem-router","role":"coordinator","label":"dgem-router"}',
          '{"t":1794086220.3,"src":"recipe","kind":"node.add","id":"specialist-billing","role":"worker","label":"specialist-billing"}',
          '{"t":1794086232.4,"src":"recipe","kind":"edge.msg","from":"dgem-router","to":"specialist-billing","label":"A2A dispatch (billing_ops, hes=0%)"}',
          '{"t":1794086245.6,"src":"recipe","kind":"edge.msg","from":"specialist-billing","to":"dgem-router","label":"A2A reply"}',
          '{"t":1794086324.1,"src":"recipe","kind":"run.end","id":"09-dgem-specialist-router","label":"09-dgem-specialist-router"}',
        ].join("\n"),
        stderr: "",
      };
    }
    return { status: 0, stdout: "ok\n", stderr: "" };
  };

  const lineListeners = new Set<(l: StreamLine) => void>();
  const exitListeners = new Set<(e: StreamExit) => void>();

  return {
    platform: async () => ({
      os: "darwin",
      home: "/Users/dev",
      pathSeparator: ":",
      version: "0.6.1",
    }),
    run: async (req) => (runHandler ? runHandler(req) : defaultRun(req)),
    pipe: async () => ({ status: 0, stdout: "", stderr: "" }),
    probeAgentCard: async (req) => ({
      available: true,
      name: req.taskName || "triage_agent",
      description: "Declarative Genkit / A2A coding agent",
      version: "0.2.0",
      skills: [
        {
          id: "workspace_coder",
          name: "Workspace Engineer",
          description: "Inspects and updates files in /workspace",
        },
      ],
    }),
    sendA2APrompt: async (req) => ({
      ok: true,
      reply: `Completed turn for "${req.prompt}"`,
      traceId: "4ff8c58f13d6b4dff65b657638b245bb",
      contextId: req.contextId || "ax-central-session",
      rawJson: '{"jsonrpc":"2.0","result":{"role":"agent"}}',
    }),
    stream: async (req) => {
      queueMicrotask(() => {
        if (req.commandLine.includes("container logs")) {
          for (const cb of lineListeners) {
            cb({
              id: req.id,
              line: 'time=2026-11-01T12:00:01Z level=INFO msg="starting guest runner"',
            });
            cb({
              id: req.id,
              line: 'time=2026-11-01T12:00:02Z level=INFO msg="genkit otel span" agent=triage_agent span=triage_agent type=action subtype=flow status=success duration_ms=42.50 start_unix_nano=1794022923000000000 end_unix_nano=1794022923042500000 trace_id=4ff8c58f13d6b4dff65b657638b245bb span_id=848dd100f712d9e4',
            });
            cb({
              id: req.id,
              line: '[AGY-HITL-REQUIRED] --id req-01 tool=run_shell cmd="git clean -fd"',
            });
            cb({ id: req.id, line: "Linux aarch64" });
          }
        } else if (req.commandLine.includes("ate.dev/worker-pool")) {
          for (const cb of lineListeners) {
            cb({
              id: req.id,
              line: JSON.stringify({
                labels: {
                  "ate.actor.name": "gemini-a1b2c3",
                  "ate.atespace": "default",
                },
                message: "Actor started",
                time: "2026-11-01T12:00:01Z",
                trace_id: "4ff8c58f13d6b4dff65b657638b245bb",
                span_id: "848dd100f712d9e4",
              }),
            });
            cb({
              id: req.id,
              line: JSON.stringify({
                msg: "Actor usage sampled",
                "ate.atespace": "default",
                "ate.actor.name": "gemini-a1b2c3",
                "ate.stats.kind": "initial",
                "ate.stats.memory.working_set": 25165824,
                "ate.stats.memory.peak": 31457280,
                "ate.stats.cpu.time": 0.42,
                trace_id: "4ff8c58f13d6b4dff65b657638b245bb",
              }),
            });
            cb({
              id: req.id,
              line: JSON.stringify({
                labels: {
                  "ate.actor.container.name": "guest",
                  "ate.actor.name": "gemini-a1b2c3",
                  "ate.atespace": "default",
                },
                message:
                  'time=2026-11-01T12:00:02Z level=INFO msg="genkit otel span" agent=triage_agent span=read_file type=action subtype=tool status=success duration_ms=12.40 start_unix_nano=1794022923010000000 end_unix_nano=1794022923022400000 trace_id=4ff8c58f13d6b4dff65b657638b245bb span_id=1122334455667788',
                time: "2026-11-01T12:00:02Z",
              }),
            });
          }
        } else if (req.commandLine.includes("hero-demo")) {
          const heroLines = [
            "==> [Step 1] Local Up & Studio",
            "==> [Step 2] Warm Workspace Snapshot",
            "==> [Step 3] Starter Task, Session & Resume",
            "==> [Step 4] Custom Image Task",
            "==> [Step 5] Remote Cluster Promotion",
            "  1. Local Up & Studio               | 🟢 PASS | Cluster A + atenet-router up",
            "  2. Warm Workspace Snapshot         | 🟢 PASS | Tag hero-demo-ws-warm COMPLETED",
            "  3. Starter Task, Session & Resume  | 🟢 PASS | Session Turn 1 & Turn 2 verified",
            "  4. Custom Image Task               | 🟢 PASS | python:3.12-slim passed 2/2 unit tests",
            "  5. Remote Cluster Promotion        | 🟢 PASS | Promoted to Cluster B & passed 2/2 unit tests",
          ];
          for (const line of heroLines) {
            for (const cb of lineListeners) {
              cb({ id: req.id, line });
            }
          }
          for (const cb of exitListeners) {
            cb({ id: req.id, status: 0 });
          }
        } else {
          for (const cb of lineListeners) {
            cb({ id: req.id, line: "==> Completed stream command" });
          }
          for (const cb of exitListeners) {
            cb({ id: req.id, status: 0 });
          }
        }
      });
    },
    cancelStream: async () => {},
    onStreamLine: (cb) => {
      lineListeners.add(cb);
      return () => lineListeners.delete(cb);
    },
    onStreamExit: (cb) => {
      exitListeners.add(cb);
      return () => exitListeners.delete(cb);
    },
    startSession: async () => {},
    writeSession: async () => {},
    interruptSession: async () => {},
    endSessionInput: async () => {},
    closeSession: async () => {},
    onSessionData: () => () => {},
    onSessionExit: () => () => {},
    which: async (prog) => `/usr/local/bin/${prog}`,
    updateTray: () => {},
    kubeconfigFor: async (ctx) => `/tmp/kubeconfig-${ctx}`,
    fileExists: async () => true,
    containerRuntime: async () => ({ runtime: "docker", env: {} }),
    openYAML: async () => null,
    saveYAML: async () => null,
    onMenu: () => () => {},
  };
}

export function ensureStudioBridge(): StudioAPI {
  if (window.go?.main?.App) {
    window.studio = createWailsStudio(window.go.main.App, window.runtime);
  } else if (!window.studio) {
    window.studio = createFallbackStudio();
  }
  return window.studio;
}
