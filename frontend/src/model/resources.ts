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

import { parse as parseYAML } from "yaml";

// MARK: Phase

/** A task's `status.phase`. Unknown phases are kept verbatim so a newer server never breaks the UI. */
export type Phase =
  | "pending"
  | "running"
  | "suspended"
  | "completed"
  | "failed"
  | "terminating"
  | (string & {});

export const PHASES: Phase[] = [
  "pending",
  "running",
  "suspended",
  "completed",
  "failed",
  "terminating",
];

export function toPhase(raw: string | undefined): Phase {
  const s = (raw ?? "").toLowerCase().replace(/^task_state_/, "");
  if (
    s === "" ||
    s === "<none>" ||
    s === "unspecified" ||
    s === "queued" ||
    s === "resuming" ||
    s === "reverting"
  )
    return "pending";
  if (
    s === "running" ||
    s === "working" ||
    s === "idle" ||
    s === "requiresaction" ||
    s === "requires_action"
  )
    return "running";
  if (s === "suspending") return "suspended";
  if (s === "crashed") return "failed";
  if (s === "deleting") return "terminating";
  if (s === "succeeded" || s === "cancelled") return "completed";
  return s;
}

export const phaseLabel = (p: Phase) => p.charAt(0).toUpperCase() + p.slice(1);

/**
 * Phase colors carry state, so they come from the reserved status palette and
 * always ship with an icon and label, never color alone.
 */
export const PHASE_COLOR: Record<string, string> = {
  pending: "var(--warn)",
  running: "var(--green)",
  suspended: "var(--primary)",
  completed: "var(--text-3)",
  failed: "var(--danger)",
  terminating: "var(--orange)",
};

export const phaseColor = (p: Phase) => PHASE_COLOR[p] ?? "var(--text-3)";

const order = (p: Phase) => {
  const i = PHASES.indexOf(p);
  return i < 0 ? PHASES.length : i;
};

export const comparePhase = (a: Phase, b: Phase) => order(a) - order(b);

// MARK: Resources

export interface AXTask {
  id: string;
  name: string;
  atespace: string;
  phase: Phase;
  actor?: string;
  workerIP?: string;
  age: string;
}

export interface Condition {
  type: string;
  status: string;
  reason: string;
  message: string;
  updateTime?: string;
}

/** What `ax get task <name>` adds on top of the list view. */
export interface TaskDetail {
  workspace?: string;
  image?: string;
  command: string[];
  env: { name: string; value: string }[];
  targets?: string[];
  cpu?: string;
  memory?: string;
  debug: boolean;
  createTime?: string;
  actorUid?: string;
  ateActorTemplate?: string;
  resolvedArgv?: string[];
  goal?: string;
  gateway?: string;
  model?: string;
  conditions: Condition[];
  manifest: string;
}

export interface GitRepo {
  name: string;
  repo: string;
  branch: string;
}

export interface AXWorkspace {
  id: string;
  name: string;
  atespace: string;
  gitCount: number;
  mcpCount: number;
  repos: GitRepo[];
  mcpServers: { name: string; endpoint: string }[];
  files: string[];
  setupCommands?: string[];
}

export interface AXModel {
  id: string;
  name: string;
  atespace: string;
  provider: string;
  model: string;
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

export interface AXGateway {
  id: string;
  name: string;
  atespace: string;
  hosts: string[];
  rules: AXGatewayRule[];
  secretRefs: AXGatewaySecretRef[];
  manifest?: string;
}

export interface AXContext {
  name: string;
  description: string;
  isCurrent: boolean;
}

export const isLocalContext = (ctx?: string) =>
  ctx === "local" || ctx === "local-podman" || ctx === "local-b";

export const isLocal = (c?: AXContext) => isLocalContext(c?.name);

/** GKE context names are long; show the cluster part. */
export function shortName(name: string): string {
  const parts = name.split("_");
  return name.startsWith("gke_") && parts.length >= 4
    ? parts.slice(3).join("_")
    : name;
}

// MARK: Parsing `ax` output

const none = (s?: string) => (s && s !== "<none>" ? s : undefined);

/**
 * Parses a tabwriter table into rows keyed by header. Every column `ax`
 * prints in list views is a single token, so whitespace splitting is exact.
 */
export function parseTable(text: string): Record<string, string>[] {
  const lines = text.split("\n").filter((l) => l.trim());
  if (!lines.length) return [];
  const keys = lines[0].trim().split(/\s+/);
  return lines.slice(1).map((line) => {
    const values = line.trim().split(/\s+/);
    return Object.fromEntries(keys.map((k, i) => [k, values[i] ?? ""]));
  });
}

export const parseTasks = (text: string): AXTask[] =>
  parseTable(text)
    .filter((r) => r.NAME)
    .map((r) => {
      const atespace = r.ATESPACE || "default";
      return {
        id: `${atespace}/${r.NAME}`,
        name: r.NAME,
        atespace,
        phase: toPhase(r.STATE ?? r.PHASE),
        actor: none(r.ACTOR),
        workerIP: none(r["WORKER-IP"]),
        age: r.AGE ?? "",
      };
    });

export const parseWorkspaces = (text: string): AXWorkspace[] =>
  parseTable(text)
    .filter((r) => r.NAME)
    .map((r) => {
      const atespace = r.ATESPACE || "default";
      return {
        id: `${atespace}/${r.NAME}`,
        name: r.NAME,
        atespace,
        gitCount: Number(r["GIT-REPOS"]) || 0,
        mcpCount: Number(r["MCP-SERVERS"]) || 0,
        repos: [],
        mcpServers: [],
        files: [],
      };
    });

export const parseModels = (text: string): AXModel[] =>
  parseTable(text)
    .filter((r) => r.NAME)
    .map((r) => {
      const atespace = r.ATESPACE || "default";
      return {
        id: `${atespace}/${r.NAME}`,
        name: r.NAME,
        atespace,
        provider: r.PROVIDER ?? "",
        model: r.MODEL ?? "",
      };
    });

export const parseGateways = (text: string): AXGateway[] =>
  parseTable(text)
    .filter((r) => r.NAME)
    .map((r) => {
      const atespace = r.ATESPACE || "default";
      const hosts = (r.HOSTS ?? r.EGRESS ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s && s !== "<none>" && s !== "-");
      return {
        id: `${atespace}/${r.NAME}`,
        name: r.NAME,
        atespace,
        hosts,
        rules: [],
        secretRefs: [],
      };
    });

const ATE_SECRET_URI_RE =
  /ate-secret:\/\/k8s\.io\/[^/\s"']+\/([^/\s"']+)\/([^/\s"']+)\/([^/\s"']+)/g;

/* eslint-disable @typescript-eslint/no-explicit-any */
export function parseGatewayYAML(text: string, gw: AXGateway): AXGateway {
  const doc: any = parseYAML(text) ?? {};
  const egress: any[] = Array.isArray(doc.spec?.egress) ? doc.spec.egress : [];
  const hostSet = new Set<string>(gw.hosts);
  const rules: AXGatewayRule[] = [];
  const secretMap = new Map<string, AXGatewaySecretRef>();

  for (const r of egress) {
    for (const kind of ["https", "http", "tlsPassthrough"] as const) {
      const sub = r?.[kind];
      if (!sub || typeof sub !== "object") continue;
      const hosts: string[] = Array.isArray(sub.hostnames)
        ? sub.hostnames.map(String).filter(Boolean)
        : Array.isArray(sub.hosts)
          ? sub.hosts.map(String).filter(Boolean)
          : [];
      for (const h of hosts) hostSet.add(h);
      const headers: string[] = [];
      let secretUri: string | undefined;
      const rh = sub.effects?.replaceHeaders;
      if (Array.isArray(rh)) {
        for (const item of rh) {
          if (item?.header) headers.push(String(item.header));
          const uri = String(item?.credentialUri ?? "");
          if (uri) {
            if (!secretUri) secretUri = uri;
            ATE_SECRET_URI_RE.lastIndex = 0;
            const m = ATE_SECRET_URI_RE.exec(uri);
            if (m && !secretMap.has(uri)) {
              secretMap.set(uri, {
                namespace: m[1],
                name: m[2],
                key: m[3],
                uri,
              });
            }
          }
        }
      }
      rules.push({
        kind,
        hosts,
        ...(headers.length ? { headers: headers.sort() } : {}),
        ...(secretUri ? { secretUri } : {}),
      });
    }
  }

  return {
    ...gw,
    hosts: [...hostSet].sort(),
    rules,
    secretRefs: [...secretMap.values()],
    manifest: text,
  };
}
/* eslint-enable @typescript-eslint/no-explicit-any */

/** `ax config get-contexts`: an optional `*` marker, the name, then a free-text description. */
export function parseContexts(text: string): AXContext[] {
  return text
    .split("\n")
    .slice(1)
    .map((raw) => {
      const isCurrent = raw.trim().startsWith("*");
      const line = raw.replace("*", " ").trim();
      if (!line) return null;
      const name = line.split(/\s+/)[0];
      return { name, description: line.slice(name.length).trim(), isCurrent };
    })
    .filter((c): c is AXContext => c !== null);
}

/* eslint-disable @typescript-eslint/no-explicit-any */
export function parseTaskYAML(text: string): TaskDetail {
  const doc: any = parseYAML(text) ?? {};
  const spec = doc.spec ?? {};
  const status = doc.status ?? {};
  const env: { name: string; value: string }[] = Array.isArray(spec.env)
    ? spec.env.map((e: any) => ({
        name: String(e.name ?? ""),
        value: String(e.value ?? ""),
      }))
    : [];
  const cfgTargets = spec.config?.targets ?? spec.config?.subAgents;
  let targets: string[] = Array.isArray(cfgTargets)
    ? cfgTargets.map((t: any) => String(t).trim()).filter(Boolean)
    : [];
  if (targets.length === 0) {
    const envTarget = env.find(
      (e) => e.name === "AX_TARGETS" || e.name === "DGEM_TARGETS",
    );
    if (envTarget?.value) {
      targets = envTarget.value
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    }
  }
  const profile = spec.profile ?? {};
  const rawCmd = Array.isArray(spec.commands)
    ? spec.commands
    : Array.isArray(spec.command)
      ? spec.command
      : [];
  const limits = profile.resources?.limits ?? spec.resources?.limits ?? {};
  const resolvedArgv = Array.isArray(status.resolvedArgv)
    ? status.resolvedArgv.map(String)
    : undefined;
  return {
    workspace: spec.workspace?.name,
    image: profile.image ?? spec.image,
    command: rawCmd.map(String),
    env,
    ...(targets.length > 0 ? { targets } : {}),
    cpu: limits.cpu,
    memory: limits.memory,
    debug: !!spec.debug,
    createTime: doc.metadata?.createTime,
    actorUid: status.actorUid,
    ateActorTemplate:
      status.ateTemplate?.name ||
      status.ateActorTemplate ||
      profile.ateTemplate?.name ||
      profile.ateActorTemplate,
    resolvedArgv,
    goal:
      typeof spec.goal?.text === "string"
        ? spec.goal.text
        : typeof spec.goal?.spec === "string"
          ? spec.goal.spec
          : typeof spec.goal === "string"
            ? spec.goal
            : undefined,
    gateway: spec.gateway?.name,
    model:
      typeof spec.model?.name === "string"
        ? spec.model.name
        : typeof spec.config?.model === "string"
          ? spec.config.model
          : undefined,
    conditions: Array.isArray(status.conditions)
      ? status.conditions.map((c: any) => ({
          type: String(c.type ?? ""),
          status: String(c.status ?? ""),
          reason: String(c.reason ?? ""),
          message: String(c.message ?? ""),
          updateTime: c.updateTime,
        }))
      : [],
    manifest: text,
  };
}

export function parseWorkspaceYAML(text: string, ws: AXWorkspace): AXWorkspace {
  const spec: any = (parseYAML(text) ?? {}).spec ?? {};
  const setup: any = spec.setup ?? spec;
  const setupCommands = Array.isArray(setup.commands)
    ? setup.commands.map(String)
    : undefined;
  return {
    ...ws,
    repos: (setup.git ?? spec.git ?? []).map((g: any) => ({
      name: String(g.name ?? ""),
      repo: String(g.repo ?? ""),
      branch: String(g.ref ?? g.branch ?? "main"),
    })),
    mcpServers: (spec.mcp?.servers ?? []).map((s: any) => ({
      name: String(s.name ?? ""),
      endpoint: String(
        s.endpoint ||
          (s.command
            ? [s.command, ...(Array.isArray(s.args) ? s.args : [])].join(" ")
            : ""),
      ),
    })),
    files: (setup.files ?? spec.files ?? []).map((f: any) =>
      String(f.path ?? ""),
    ),
    ...(setupCommands?.length ? { setupCommands } : {}),
  };
}
/* eslint-enable @typescript-eslint/no-explicit-any */

/** Last non-empty line of stderr (or stdout), without cobra's "Error: " prefix. */
export function errorSummary(stdout: string, stderr: string): string {
  const lines = (stderr || stdout)
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  const last = lines[lines.length - 1] ?? "command failed";
  return last.replace(/^Error:\s*/, "");
}

// MARK: Validation

/** `metadata.name` and `metadata.atespace` must be RFC 1123 labels. */
export function validateLabel(s: string): string | null {
  if (!s) return "required";
  if (s.length > 63) return "at most 63 characters";
  return /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/.test(s)
    ? null
    : "lowercase letters, digits and '-', starting and ending alphanumeric";
}

export const SAFE_RESOURCE_RE = /^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,127}$/;

/** Returns true if s is a safe CLI identifier (no leading '-' or shell metacharacters). */
export function isSafeResourceName(s: string): boolean {
  return !s.startsWith("-") && SAFE_RESOURCE_RE.test(s);
}

const VALID_IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const VALID_HOSTNAME_RE =
  /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;

function isValidPort(port: string): boolean {
  if (!/^\d{1,5}$/.test(port)) return false;
  const n = Number(port);
  return n >= 1 && n <= 65535;
}

function isValidIPv4(host: string): boolean {
  const m = VALID_IPV4_RE.exec(host);
  if (!m) return false;
  return m.slice(1).every((oct) => {
    const n = Number(oct);
    return n >= 0 && n <= 255;
  });
}

function isValidIPv6(host: string): boolean {
  if (!host.includes(":") || !/^[0-9a-fA-F:.]+$/.test(host)) return false;
  const dbl = host.split("::");
  if (dbl.length > 2) return false;
  const parts = host.split(":").filter((p) => p.length > 0);
  if (dbl.length === 1 && parts.length !== 8) return false;
  if (dbl.length === 2 && parts.length > 7) return false;
  return parts.every((p, idx) =>
    idx === parts.length - 1 && p.includes(".")
      ? isValidIPv4(p)
      : /^[0-9a-fA-F]{1,4}$/.test(p),
  );
}

/**
 * Returns true if value is a valid bare IPv4, bracketed/bare IPv6, or hostname
 * with optional numeric port, rejecting '/', '?', '#', '@', '\', and whitespace.
 */
export function isValidWorkerHost(value: string): boolean {
  if (!value || /[\s/?#@\\]/.test(value)) return false;

  // Bracketed IPv6 with optional :port
  if (value.startsWith("[")) {
    const m = /^\[([^\]]+)\](?::(\d{1,5}))?$/.exec(value);
    if (!m?.[1]) return false;
    if (m[2] !== undefined && !isValidPort(m[2])) return false;
    return isValidIPv6(m[1]);
  }

  // Bare IPv6 without port (contains multiple colons)
  const firstColon = value.indexOf(":");
  const lastColon = value.lastIndexOf(":");
  if (firstColon !== -1 && firstColon !== lastColon) {
    return isValidIPv6(value);
  }

  let host = value;
  if (firstColon !== -1) {
    host = value.slice(0, firstColon);
    const port = value.slice(firstColon + 1);
    if (!isValidPort(port)) return false;
  }

  if (!host || host.length > 253) return false;
  if (/^\d+(?:\.\d+)*$/.test(host)) return isValidIPv4(host);
  return VALID_HOSTNAME_RE.test(host);
}

export interface TaskCLICommand {
  id: "ssh" | "describe" | "toggle";
  label: string;
  command: string;
}

function shellQuote(s: string): string {
  return /^[a-zA-Z0-9._:/@=-]+$/.test(s) ? s : `'${s.replace(/'/g, "'\\''")}'`;
}

/**
 * Builds copy-ready `ax` CLI commands for an inspected task pre-filled with
 * the active --server / --context, -a atespace, and required env vars.
 */
export function buildTaskCLICommands(
  task: Pick<AXTask, "name" | "phase">,
  scopeArgs: string[],
  env?: Record<string, string>,
): TaskCLICommand[] {
  const scopeStr = scopeArgs.map(shellQuote).join(" ");
  const name = shellQuote(task.name);
  const envPrefix = (keys: string[]) => {
    if (!env) return "";
    const parts = keys
      .filter((k) => Boolean(env[k]))
      .map((k) => `${k}=${shellQuote(env[k]!)}`);
    return parts.length ? `${parts.join(" ")} ` : "";
  };
  const kubePrefix = envPrefix(["KUBECONFIG"]);
  const sshPrefix = envPrefix(["KUBECONFIG", "ATENET_ROUTER_ADDR"]);
  const base = `${kubePrefix}ax${scopeStr ? ` ${scopeStr}` : ""}`;
  const sshBase = `${sshPrefix}ax${scopeStr ? ` ${scopeStr}` : ""}`;
  const isRunning = task.phase === "running" || task.phase === "pending";
  return [
    {
      id: "ssh",
      label: "ax ssh",
      command: `${sshBase} ssh ${name}`,
    },
    {
      id: "describe",
      label: "ax describe",
      command: `${base} describe task ${name}`,
    },
    {
      id: "toggle",
      label: isRunning ? "ax suspend" : "ax resume",
      command: `${base} ${isRunning ? "suspend" : "resume"} task ${name}`,
    },
  ];
}

/** Substrate rejects images that aren't pinned by digest. */
export function validateImage(s: string): string | null {
  if (!s) return null;
  return s.includes("@sha256:")
    ? null
    : "pin by digest (image@sha256:…) or Substrate will reject it";
}

/** `registry/path/name@sha256:abcd…` -> `name@abcd123`. */
export function shortImage(s?: string): string {
  if (!s) return "";
  const [ref, digest] = s.split("@");
  const name = ref.split("/").pop() ?? ref;
  return digest ? `${name}@${digest.replace("sha256:", "").slice(0, 7)}` : name;
}

/** `https://github.com/org/repo.git` -> `repo`. */
export const repoName = (url: string) =>
  url
    .replace(/\.git$/, "")
    .split("/")
    .pop() || url;
