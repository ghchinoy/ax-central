# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)
and [Common Changelog](https://common-changelog.org/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.7.0](https://github.com/ghchinoy/ax-central/compare/v0.6.1...v0.7.0) (2026-12-13)


### Features

* **clusters:** install and uninstall AX on existing clusters with ax install preflight ([67bd6d7](https://github.com/ghchinoy/ax-central/commit/67bd6d77417258d90668cb6ed6f19ce177b55c87))
* **clusters:** switch active cluster focus on card click and rename (ate-local) labels to (substrate-local) (ax-central-xdk) ([18256c4](https://github.com/ghchinoy/ax-central/commit/18256c4766f9ad86bca11e06d4325c068aaa22f1))
* **designer:** add inline Gateway builder, host allowlist presets & paired Secrets (ax-central-0xy) ([258b85c](https://github.com/ghchinoy/ax-central/commit/258b85cb62396d211f1b395eff7e655798b03fc8))
* **gateways:** add Gateways table, inspector with live Secret checks, and WebMCP tools (ax-central-kmy) ([846def7](https://github.com/ghchinoy/ax-central/commit/846def7be1cd9776bdf09d253f2d7286e0abb9af))
* **grpc:** adopt google/ax/client direct gRPC for Tasks/Workspaces/Models/Gateways (ax-central-68s) ([f7333b0](https://github.com/ghchinoy/ax-central/commit/f7333b0e925f95373264fdc16db08522263580b2))
* **grpc:** pool per-target gRPC connections with singleflight dialing ([#5](https://github.com/ghchinoy/ax-central/issues/5)) ([9ead140](https://github.com/ghchinoy/ax-central/commit/9ead140ce299879969d737d188a06d117bcbcadb))
* **inspector,map:** add Copy ax CLI commands & inline Map/DVR Workspace Snapshot correlation (ax-central-4hp, ax-central-mg3) ([aa41325](https://github.com/ghchinoy/ax-central/commit/aa41325e51092f10bf9df4a6e40c1fb389160ad3))
* **logs,alerts:** add opt-in crash/HITL desktop notifications & log error/exit highlights (ax-central-6n3) ([057e41d](https://github.com/ghchinoy/ax-central/commit/057e41d88f45e8ab8d278f65c6a62a2d4a2033fc))
* **map,overview:** add cluster-scoped Trace Library + Save DVR, Models/task cross-refs & local Gateway boundary badge (ax-central-of4, ax-central-nec) ([7820f48](https://github.com/ghchinoy/ax-central/commit/7820f48ca29e8c4894f62ac3ebc4c4642841fc70))
* **secrets:** add stdin-piped Kubernetes Gateway Credential Secret management (ax-central-g26) ([14c1188](https://github.com/ghchinoy/ax-central/commit/14c118837e349c07a057cc395620980dc667e0e3))
* **substrate-local:** integrate standalone ~/projects/substrate-local into AX Central (ax-central-170) ([50bef05](https://github.com/ghchinoy/ax-central/commit/50bef052b4d2d0845d38544bdbdfe9a86ecab4e8))
* **terminal:** add xterm.js focus escape handler, footer hint, and focus ring ([#6](https://github.com/ghchinoy/ax-central/issues/6)) ([4ba6abb](https://github.com/ghchinoy/ax-central/commit/4ba6abbb5fb7da31801a9310582e72078737a4c2))
* **v0.4:** align AX Central to google/ax [#731](https://github.com/ghchinoy/ax-central/issues/731), [#756](https://github.com/ghchinoy/ax-central/issues/756), [#734](https://github.com/ghchinoy/ax-central/issues/734), and [#678](https://github.com/ghchinoy/ax-central/issues/678) ([8cb1272](https://github.com/ghchinoy/ax-central/commit/8cb1272ebb62def19d5f57ebb290c434888b45cc))


### Bug Fixes

* **a11y:** upgrade shared control tokens, focus rings, and forced-colors styles ([#8](https://github.com/ghchinoy/ax-central/issues/8)) ([a4e6b6b](https://github.com/ghchinoy/ax-central/commit/a4e6b6b616bf61e49257b57b22669d5afc8a7325))
* **lint,security:** remove dead sentPort assignment in port-forward reader and patch ws CVE ([704e213](https://github.com/ghchinoy/ax-central/commit/704e213eb0b2c5d4476038bc3361fdec06683231))
* **move,designer,clusters:** align with AX v0.4 ax-runner ([#677](https://github.com/ghchinoy/ax-central/issues/677)), required profile.image ([#647](https://github.com/ghchinoy/ax-central/issues/647)), and Profile.ateTemplate ([#593](https://github.com/ghchinoy/ax-central/issues/593)) ([a0391a9](https://github.com/ghchinoy/ax-central/commit/a0391a924b3e6689b3261b898d24c38e2f9f1cd2))
* **schema,clusters:** align Goal.text, status.ateTemplate, ax-local context, and ~/.ax/bin with google/ax[#603](https://github.com/ghchinoy/ax-central/issues/603)-[#642](https://github.com/ghchinoy/ax-central/issues/642) ([37988c9](https://github.com/ghchinoy/ax-central/commit/37988c92340bef93fed4747191fa3144a25c695b))


### Performance Improvements

* **grpc:** parallelize paginated list loops in listAXScope ([#4](https://github.com/ghchinoy/ax-central/issues/4)) ([8ecc621](https://github.com/ghchinoy/ax-central/commit/8ecc621afa0117c1b7f8df3ba075a667ac50132c))
* return structured Go DTOs from AXListScope and fetch manifests lazily ([#9](https://github.com/ghchinoy/ax-central/issues/9)) ([9c928a1](https://github.com/ghchinoy/ax-central/commit/9c928a1691af8bb2eb4adad94c680d2d3aee1869))

## [0.6.1] - 2026-11-15

### Fixed
- **Stale Container Pre-Clean & Post-Run Refresh for Live Hero Demo (`clusters.ts`):** Remove orphaned `ate-*-default-hero-demo-*` Apple `container` and Podman containers before launching `hero-demo/run-live.sh --attach --keep-stack` and auto-refresh `store.ts` upon completion so all 5 steps pass cleanly and remain visible in Activity and Map.

## [0.6.0] - 2026-11-15

### Added
- **Native A2A Agent Card Discovery, Interactive Prompt Console & Autonomic Wake-on-Request (`a2a.go`, `<ax-task-inspector>`, `store.ts`, WebMCP `prompt_agent`):** Probe `/.well-known/agent-card.json` via Go HTTP (`ate-target-actor` / `ATENET_ROUTER_ADDR`) or `ax ssh` fallback, display agent skills and version in `<ax-task-inspector>`, and dispatch JSON-RPC `message/send` turns with W3C `traceparent` correlation, multi-turn `contextId` sessions, automatic **Wake & Prompt** for `Suspended` tasks, and optional **Suspend on idle after reply** (`[ax-central-60o]`, `[ax-central-60o.1]`, `[ax-central-60o.2]`).
- **Live 5/5 AX v0.1 Hero Demo Scoreboard Card & `run_hero_demo` WebMCP Tool (`clusters.ts`, `<ax-clusters>`, `tools.ts`):** Added an **AX v0.1 Hero Demo** card in `<ax-clusters>` and `run_hero_demo` WebMCP tool wrapping `~/projects/ax-experiments/hero-demo/run-live.sh --attach` and streaming the 5-step `PASS`/`STUB`/`FAIL` scoreboard live (`[ax-central-ybr]`, `[ax-central-ybr.2]`).
- **Interactive Hero Demo Presenter Script & Walkthrough (`hack/demo-hero-central.sh`, `make demo-hero`, `docs/hero-demo.md`):** Added `--interactive` step-by-step presenter script and visual guide mapping all 5 Hero Demo steps across AX Central views and WebMCP tools (`[ax-central-ybr.3]`).

## [0.5.3] - 2026-11-15

### Added
- **AX v0.1 Hero Demo Presets & `ghchinoy/ax-images` `v0.2.0` Digests (`designer.ts`, `tools.ts`):** Updated `GHCHINOY_IMAGE_DIGESTS` (`agy-agent`, `dgem-agent`, `genkit-runner`, `swarm-agent`) to `ghchinoy/ax-images` `v0.2.0` (post-`#587` `Profile` / `Workspace.setup` / `goal` / `commands` multi-arch digests) and added `hero-demo-starter` (Step 2 `hero-demo-ws` + Step 3 starter agent) and `hero-demo-custom` (Step 4 stock `python:3.12-slim` unittest runner) templates in `<ax-designer>` and `load_template` (`[ax-central-ybr.1]`).

## [0.5.2] - 2026-11-15

### Added
- **Universal Kubeconfig Cluster Discovery & 3-Layer Readiness Probing (`clusters.ts`, `<ax-clusters>`):** Discover and probe all Kubernetes contexts from `kubectl config get-contexts` (`orbstack`, `rancher-desktop`, `colima`, `gke_*`, `tailscale-*`, and `kind-*`) even when `kind` is not installed on the host, rendering 3-layer readiness cards (`Kubernetes Nodes`, `Agent Substrate`, `AX + WorkerPool`) and **Open in Central** actions (`[ax-central-00k.1]`).

## [0.5.1] - 2026-11-15

### Added
- **Full `v1alpha1` Epic #563 Task & Workspace Field Support (`resources.ts`, `designer.ts`, `<ax-designer>`, `<ax-overview>`):** Added visual form inputs and YAML generation for `Task.spec.goal.spec`, `Task.spec.gateway.name` (`#585`), and `Workspace.spec.setup.commands` (`#580`), replaced the deprecated `Worker IP` table column with `Actor` (`actor` / `actorUid`), and surfaced `Actor UID`, `Template`, `Resolved Argv`, `Status Detail`, and `Outcome` (`result`, `exitCode`, `output`) in `<ax-task-inspector>` (`[ax-central-j0f]`).

## [0.5.0] - 2026-11-15

### Added
- **Map Session DVR & `.jsonl` Swarm Trace Replay (`<ax-topology>`, `store.ts`):** Added a bottom timeline scrubber bar to Map (`⌘2`) that records up to 120 live session topology frames (persisting across container teardown) and replays `~/projects/ax-experiments/viz/traces/*.jsonl` recordings (`[ax-central-5rr.1]`).
- **Post-Mortem Workspace Snapshot Inspector (`<ax-overview>`, `store.ts`):** Lists persisted `.ax-local/snapshots/<atespace>/*.tar.gz` archives in Activity (`⌘1`) even after task containers are removed, with an archive file browser and text/markdown preview modal (`[ax-central-5rr.2]`).
- **Configurable Image Artifact Registry Catalog & `@sha256:` Resolver (`designer.ts`, `<ax-designer>`, `app.ts`, `tools.ts`):** Pre-populated `ghcr.io/ghchinoy/ax-images` (`agy-agent`, `dgem-agent`, `genkit-runner`, `swarm-agent` at `v0.1.1`) and `ghcr.io/rakyll/ax-images` (`v0.5.0`), added a catalog picker and 1-click **`Resolve @sha256:`** button in Deploy, added custom registry management in Settings (`⌘,`), and exposed `list_image_registries`, `save_image_registry`, `remove_image_registry`, and `resolve_image_digest` WebMCP tools (`[ax-central-f90.3]`).
- **Antigravity + `dgem` Safety Gate Template & Inline HITL Approval (`designer.ts`, `<ax-task-logs>`):** Added the `antigravity-dgem-gate` template (`ghcr.io/ghchinoy/ax-images/agy-agent@sha256:904b3b71...` with `safetyGate: true`) and inline **Approve / Deny** buttons in `<ax-task-logs>` for `[AGY-HITL-REQUIRED]` / `hitl=pending` events (`[ax-central-f90.2]`).

### Changed
- **Upstream `v1alpha1` `Profile` / `Workspace.spec.setup` / `TaskState` & Embedded `atenet-router` Alignment (`resources.ts`, `designer.ts`, `store.ts`, `move.ts`, `hack/smoke-local.sh`):** Updated manifest generation and parsing for `Task.spec.profile.{image,resources}`, `Task.spec.commands`, `Workspace.spec.setup.{git(ref),files,skills}`, `STATE` / `TASK_STATE_WORKING`, and `status.actorUid`, and exported `ATENET_ROUTER_ADDR=127.0.0.1:50051` (`local`) / `127.0.0.1:50052` (`local-podman`) so `ax ssh` routes through `ate-local`'s embedded `atenet-router` (`[ax-central-paw]`, `[ax-central-7b1]`).

## [0.4.3] - 2026-11-08

### Added
- **Proactive Destination Collision Check & Replace Existing Task Option (`<ax-move-task-modal>`, `move.ts`, WebMCP `move_task`):** Proactively probe whether the task already exists in the chosen destination cluster/atespace (`taskExistsAt`), highlight a `"Replace existing <task> in <cluster> / <atespace>"` checkbox with an `"already exists there"` badge, and support `overwriteExisting` / `overwrite_existing: true` to delete and replace the destination copy in one click (`[ax-central-ggb]`).

## [0.4.2] - 2026-11-08

### Added
- **Dual `ate-local` Cluster Discovery & Management (`Cluster A :8090` & `Cluster B :8091`):** Auto-discover and manage both Apple `container` (`local` · `:8090` / `:50051`) and Podman (`local-podman` · `:8091` / `:50052`) local stacks (`local-stack.sh multi-up` / `multi-down`), render the Podman Cluster B card in `<ax-clusters>`, and preserve unpinned task images when migrating tasks between Cluster A and Cluster B (`[ax-central-77l]`).
- **Expandable & Draggable Task Inspector (`<ax-task-inspector>`):** Added a 1-click Wide toggle button (`380px` $\leftrightarrow$ `640px`) in the inspector header and a draggable left-edge resize handle (`340px`–`780px`, persisted in `localStorage` under `ax-central.inspector.width`) with proportional OpenTelemetry Trace Waterfall column scaling (`[ax-central-bg5]`).
- **Cluster Context in Task Inspector & `From -> To` Route Banner in Move Modal (`<ax-task-inspector>`, `<ax-move-task-modal>`):** Display the active cluster in `<ax-task-inspector>` and a `Current cluster -> Destination cluster` route summary card in `<ax-move-task-modal>` (`[ax-central-6uz]`).

### Fixed
- **Local Container Log Resolution Across `ate-apple-*`, `ate-podman-*`, and 48-Char Truncated Names (`<ax-task-logs>`):** Match `ate-apple-<atespace>-<task>`, `ate-podman-<atespace>-<task>`, `ate-cluster-b-<atespace>-<task>`, and 48-character hash-truncated container names across both Apple `container` and `podman` (`[ax-central-pvz]`).
- **Single-Window `Open in Ghostty` Launch (`<ax-terminal-session>`):** Pass `--window-save-state=never` and `--quit-after-last-window-closed=true` when launching `/Applications/Ghostty.app/Contents/MacOS/ghostty` so only a single window/tab opens for the task's `ax ssh` session (`[ax-central-s83]`).
- **Move Task Modal Input Overflow (`<ax-move-task-modal>`):** Use `minmax(0, ...)` grid tracks and `min-width: 0` / `box-sizing: border-box` on `.move-form` fields so long context names never push the destination atespace input past the modal edge (`[ax-central-6uz]`).

## [0.4.1] - 2026-11-08

### Changed
- **Delta-Cached `fetchDetails()` & Adaptive 1.5s Polling (`store.ts`, `shell.go`):** Memoized `Shell.Which()` binary resolution in `shell.go` and cached `TaskDetail` by `(id, phase, workerIP, actor)` and `AXWorkspace` by `(id, gitCount, mcpCount)` in `store.ts` so steady-state polling skips redundant `ax get task` / `ax get workspace` subprocesses while scaling the refresh cadence to 1.5s whenever any task is `running`, `pending`, or `terminating` (`[ax-central-dt0.1]`).
- **Bounded Kubernetes Log Tail & Scale-to-Zero Log Preservation (`<ax-task-logs>`):** Preserved captured guest log lines across `Running` $\leftrightarrow$ `Suspended` scale-to-zero transitions for the same task with fingerprint deduplication, switched stopped local container inspection to non-following `container logs`, and bounded Kubernetes worker-pool log streaming to `--since=1h --tail=500` (`[ax-central-dt0.2]`).

## [0.4.0] - 2026-11-08

### Added
- **Cross-Context & Cross-Atespace Move Task (`<ax-move-task-modal>`, `move.ts`, `Shell.Pipe`, WebMCP `move_task`):** Recreate any task with `spec.debug: true` in another context or atespace and stream `/workspace` files directly between source and destination sandboxes over `ax ssh` (`tar cf - | tar xf -`) via a Go OS pipe (`[ax-central-n0a.1]`, `[ax-central-n0a.5]`).
- **`ax-images` v0.5.0 Presets & `antigravity` Template (`designer.ts`):** Added the `Antigravity Agent` (`antigravity`) template, updated `claude-managed-agents` and `github-actions` to `v0.5.0` digests and nested `agent: { model, system }` config, and updated the sample Python workspace to `tkem/cachetools` (`[ax-central-n0a.3]`).
- **Task-to-Task Router Edges (`AX_TARGETS`) & Inline Workspace Files in Map (`<ax-topology>`):** Render Bezier routing edges from multi-agent routers (such as `dgem-router` in `dgem-03`) to target specialist tasks and display inline workspace files in Column 0 (`[ax-central-a5z]`, `[ax-central-97s]`).
- **Context Persistence & `store.showTask` (`store.ts`):** Persist the active context in `localStorage` (`ax-central.context`) and support deferred task selection in Activity (`[ax-central-n0a.4]`).

### Fixed
- **Podman `buildx --metadata-file` Support (`docker-shim.sh`):** Write `{"image.name","containerimage.digest"}` JSON when `docker buildx build --push --metadata-file <path>` is invoked (`[ax-central-n0a.2]`).
- **Activity Session Sparkline SVG Namespace (`<ax-overview>`):** Render `<g>` and `<path>` elements inside `.digest-spark` using Lit `svg\`...\`` so the stacked phase area chart renders in the SVG namespace (`[ax-central-oc8]`).
- **Atomic `fetchDetails` & Scale-to-Zero OTel Span Retention (`store.ts`, `<ax-task-logs>`):** Fetch task and workspace YAML details before committing `store.refresh()` state (eliminating the transient `empty /workspace` flash in Map) and retain captured Genkit OpenTelemetry spans across `Running` $\leftrightarrow$ `Suspended` scale-to-zero transitions (`[ax-central-97s]`, `[ax-central-88y]`).

## [0.3.0] - 2026-11-06

### Added
- **Multi-Layer Task Log Filters (`<ax-task-logs>`):** Added `All`, `Guest`, `Substrate`, and `OTel` segmented filter controls (plus a `runsc` toggle for low-level gVisor boot logs) so operators can inspect container output alongside Substrate actor lifecycle, RPC, and checkpoint events (`[ax_central-qbp.2]`).
- **Live Sandbox Telemetry Strip:** `<ax-task-logs>` extracts real-time cgroup memory working set and peak MiB, CPU time, RustFS volume snapshot checkpoint latency, and captured OpenTelemetry trace counts from Substrate worker records (`[ax_central-qbp.2]`).
- **Interactive OpenTelemetry Trace Waterfall (`<ax-task-logs>` & `<ax-task-inspector>`):** Log lines carrying an OpenTelemetry `trace_id` render a compact inline `trace:<shortId>` badge that opens an inline span waterfall merging in-sandbox Genkit spans (`genkit otel span`) with in-cluster Jaeger v2 distributed traces (`otel-system/deploy/jaeger` `/api/v3/traces/<id>`) across `ateapi`, `atelet`, and `ateworker-gvisor` (`[ax_central-qbp.1]`, `[ax_central-qbp.3]`).
- **Linux WebKit2GTK 4.1 Auto-Configuration & Crostini Walkthrough:** `Makefile` and `hack/doctor.sh` (`--install wails`) detect Debian 13 (`trixie`) `webkit2gtk-4.1` and pass `-tags webkit2_41` automatically during `make dev`, `make build`, and `make wails-build`, accompanied by Walkthrough B in `docs/tutorials/quickstart-local-stack.md` (`[ax_central-xkx]`, `[ax_central-7bg]`).

### Fixed
- **Compact Inline Trace Badges:** Styled `.trace-pill` with `white-space: nowrap`, `height: 15px`, and `line-height: 1` so inline trace badges do not inherit multi-line `pre-wrap` expansion from `.task-log-line` (`[ax_central-qbp.3]`).

## [0.2.0] - 2026-11-06

### Added
- **Chromebook / Crostini & Kind (`v1.0.0-rc.1`) Auto-Discovery:** `store.ts` and `shell.go` automatically discover `~/projects/ax/.tmp/bin/ax`, `~/projects/ax/bin/ax`, and running `kind-*` clusters with `~/projects/ax/.tmp/kubeconfig-<cluster>` without requiring manual `kind export kubeconfig`, and propagate `KUBECONFIG` across `ax` commands, `<ax-task-logs>` streams, and interactive `<ax-terminal>` (`ax ssh`) sessions (`[ax_central-l85.1]`, `[ax_central-l85.2]`).
- **Live Crostini E2E Smoke Suite (`make smoke-crostini`):** Added `hack/smoke-crostini.sh` and `TestLiveCrostiniKindClusterE2E` in `shell_test.go` to verify Workspace and Task creation, `gVisor` (`runsc`) sandbox resume, `ax ssh` interactive execution over `atenet-router` mTLS, and RustFS snapshot suspend on `kind-ax-e2e` (`[ax_central-l85.4]`).
- **OS-Aware Prerequisite Doctor & Substrate Image Caching:** `hack/doctor.sh` and `clusters.ts` detect Linux/Crostini environments (`hack/setup-e2e-kind.sh` and `crostini/setup-crostini.sh`), and `clusters.ts` sets `SUBSTRATE_IMAGE_CACHE_DIR` during cluster provisioning to reuse cached Agent Substrate images (`[ax_central-l85.3]`).
- **Bulk Task Lifecycle Actions & 3-OS Release Matrix:** Added `Resume All (N)` and `Suspend All (N)` bulk controls in `<ax-overview>`, cross-OS process-group helpers (`proc_unix.go`, `proc_windows.go`), and 3-OS GitHub Actions release builds (`darwin-universal`, `linux-amd64`, `windows-amd64`) (`[ax-central-4dd]`).

### Changed
- **Toolchain & Dependency Refresh:** Upgraded Go to `1.26.0`, `github.com/wailsapp/wails/v2` to `v2.17.1`, `typescript` to `~7.0.2`, `@xterm/xterm` to `^6.0.0`, `@xterm/addon-fit` to `^0.11.0`, `yaml` to `^2.9.1`, `vite` to `^8.3.6`, `vitest` and `@vitest/browser-playwright` to `^5.1.0`, and `playwright` to `^1.65.0` (`[ax_central-fqz.3]`).
- **Session Process Groups & Bounded Tool Log:** Interactive sessions in `shell.go` now run in dedicated process groups terminated cleanly on `CloseSession()`, and `<ax-central>` caps `toolLog` history to 200 entries (`[ax_central-fqz.4]`).

### Fixed
- **Cross-Platform Headless Chromium Discovery:** `frontend/vitest.config.ts` and `hack/screenshots.mjs` now discover Playwright's headless Chromium cache across both macOS (`~/Library/Caches/ms-playwright`) and Linux (`~/.cache/ms-playwright`) (`[ax_central-fqz.4]`).
- **Guest Log Actor Matching on Agent Substrate 1.0:** `<ax-task-logs>` matches guest container log records by `ate.actor.name` (`t.name` or `t.actor`) and `ate.template.name` (`${t.name}-tmpl-*`) and styles `runsc` glog lines (`[ax_central-l85.2]`).

### Security
- **Shell & CLI Boundary Hardening:** Replaced double-quoted `t.phase` interpolation in `<ax-task-logs>` with single-quoted `printf` arguments, enforced `NAME_RE` and shell-quoted temporary kubeconfig paths in `clusters.ts`, and validated resource/context identifiers with `isSafeResourceName()` in `store.ts` before invoking `ax` (`[ax_central-fqz.1]`).
- **User-Scoped Runtime Directories & Webview CSP:** Moved `Shell.KubeconfigFor()` files and `docker-shim.sh` buildx digests out of shared `/tmp` into `0700` user-scoped directories, added a `<meta http-equiv="Content-Security-Policy">` policy to `frontend/index.html`, and added path-traversal containment to `hack/screenshots.mjs` (`[ax_central-fqz.2]`).

## [0.1.0] - 2026-11-01

_Initial release._

### Added
- **Desktop Control Plane:** Wails v2 + Lit 3 WebComponents (`<ax-central>`) macOS desktop shell with Luminous 0.15–0.19 light and dark design tokens, WCAG 2.1 AA accessibility verified by `axe-core`, and BiDi prose token isolation.
- **Apple Container (`ate-local`) Stack Management:** First-class 3-layer health probe (`ax-server :8090`, `ate-local :50051`, `ax-local-postgres :5432` + active `ate-*` microVMs on `vmnet` `192.168.64.x`) and streaming `Start` / `Stop` / `Reset` lifecycle controls in `<ax-clusters>` (`[ax-central-was.1]`).
- **Deploy Designer & `ax-experiments` Templates:** Split-pane visual task designer (`<ax-designer>`) with live SVG Composition Diagram, `.env` paste parser, STDIO MCP (`command` + `args`) and `skills.path` workspace generation, and built-in templates for `ate-local`, `genkit-apple-container`, and `swarm-reviewer` (`[ax-central-was.2]`).
- **Standalone Prerequisite Doctor & Bootstrap (`hack/doctor.sh`):** CLI and in-app Environment Doctor (`make doctor`, `make bootstrap`) that audits and installs `go`, `/usr/local/bin/container`, `~/projects/ax` (`feat/ate-local-apple-container`), `.ax-local/bin/{ax,ate-local,ax-server,linux_arm64/ax-task-runner}`, `~/projects/ax-experiments`, `ax-agent-local:latest`, and `kind`/`kubectl`/`docker`/`podman` (`[ax-central-mhe]`).
- **Live Guest Log Streaming (`<ax-task-logs>`):** Real-time log streaming in the Activity Task Inspector for both local Apple `container` microVMs (`container logs -f ate-<atespace>-<actor>`) and Kubernetes worker pools (`kubectl logs -l ate.dev/worker-pool`), plus a `make smoke-local` E2E verification script (`[ax-central-dso]`, `[ax-central-ojo]`).
- **Interactive Terminal (`<ax-terminal>`):** Multi-tab `ax ssh` sessions built on the `TerminalBackend` interface with `script(1)` PTY negotiation, `AXS-LINE-MODE` fallback, and one-click external launch in `/Applications/Ghostty.app`.
- **WebMCP Integration (`document.modelContext`):** `ToolHost` registry and `<ax-webmcp-drawer>` exposing 16 AX tools across `Tasks`, `Workspaces & Scope`, and `Deploy & Clusters`, including `manage_local_stack` and `check_prerequisites` (`[ax-central-was.3]`).
- **Documentation, Luminous Diagrams & Screenshots:** Four-quadrant Diátaxis documentation under `docs/`, semantic Luminous Graphviz diagrams (`make diagrams`), automated retina light/dark WebP screenshot generator (`make screenshots`), and `release-please` macOS release packaging (`make release-darwin`) (`[ax-central-iyy]`, `[ax-central-yr8]`).

### Fixed
- **Designer YAML Alignment:** Unified line-number gutter, padding, and scroll synchronization between read-only YAML preview and raw YAML edit mode while preventing Prettier template whitespace injection inside `.yaml-line` (`[ax-central-zkx]`).
- **macOS Window Dragging in Shadow DOM:** Added capture-phase `mousedown` reflection of `--wails-draggable: drag | no-drag` onto the `<ax-central>` shadow host so grabbing the titlebar or sidebar header smoothly drags the native Wails window (`[ax-central-nip]`).

### Security
- **WebMCP Argument-Injection & STDIO MCP Guards:** Enforced `reqSafeName` validation across all WebMCP tool inputs to reject leading `-` CLI flags, added `mcp-auditor` warnings for shell wrappers in Workspace STDIO MCP servers, and added `make security` (`npm audit` + Go readability checks) (`[ax-central-hw9]`).

[0.6.1]: https://github.com/ghchinoy/ax-central/compare/v0.6.0...v0.6.1
[0.6.0]: https://github.com/ghchinoy/ax-central/compare/v0.5.3...v0.6.0
[0.5.3]: https://github.com/ghchinoy/ax-central/compare/v0.5.2...v0.5.3
[0.5.2]: https://github.com/ghchinoy/ax-central/compare/v0.5.1...v0.5.2
[0.5.1]: https://github.com/ghchinoy/ax-central/compare/v0.5.0...v0.5.1
[0.5.0]: https://github.com/ghchinoy/ax-central/compare/v0.4.3...v0.5.0
[0.4.3]: https://github.com/ghchinoy/ax-central/compare/v0.4.2...v0.4.3
[0.4.2]: https://github.com/ghchinoy/ax-central/compare/v0.4.1...v0.4.2
[0.4.1]: https://github.com/ghchinoy/ax-central/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/ghchinoy/ax-central/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/ghchinoy/ax-central/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/ghchinoy/ax-central/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/ghchinoy/ax-central/releases/tag/v0.1.0
