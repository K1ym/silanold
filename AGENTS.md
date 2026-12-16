# Silan

Silan is a local-first personal AI chief-of-staff workspace and desktop app ("她"). It combines one unified conversation stream, auditable space-scoped memory, block-editable notes, light model partners (`silan-model`), non-Git reversible file snapshots, and isolated coding-agent delegation (`SilanExecutionPort` wrapping provider CLIs and `OrchestratorV2`) behind a single Node WebSocket server serving desktop and web clients.

## Principles

### 1. Trust and honesty first

- **Never fabricate completion, capabilities, or scores.** If no model is configured, a reminder has no background push channel, a gate script did not run, or a branch is only accepted (not merged into `main`), say so plainly.
- **Reversible first, irreversible last-inch.** Reversible internal actions (block note edits with `base_revision`, read-only checks, authorized `file_snapshots` edits) execute and report with one-click undo; external, financial, or irreversible actions collect into a single confirmation card.
- **Plain human language.** Never leak raw UUIDs, internal error codes, hostnames, or counts like `"N 个工具报错"` into user-facing UI. Surface actionable, human-readable explanations.

### 2. Performance without compromise

Audit for performance regressions: avoid sending excessive data over WebSockets, avoid continuously repainting CSS animations that cause GPU spikes, keep long conversation streams virtualized and cheap to render, and minimize foreground tool-schema token overhead via lazy tool loading.

### 3. Local-first and remote-ready

All user data lives locally in SQLite (`statev2.sqlite`) and plain folders. The WebSocket server layer also enables remote access over LAN, Tailscale, and Silan Connect (`infra/relay`). New features must work cleanly across local and remote connections and store `(mount_id / root_id, rel_path)` rather than machine-local absolute paths as unique keys.

### 4. Multi-surface and stable boundaries

Silan ships **desktop** (Electron bundling the server runner, also usable as a host) and **web** (served locally by the `silan` CLI and wrapped by desktop).

- User-facing routes, UI copy, and runtime variables (`SILAN_*`) are 100% Silan.
- Internal workspace package names (`@t3tools/*`), `T3CODE_*` fallback env vars, and root `t3.json` remain temporarily for compatibility until the planned `v1.4` atomic rename (`@t3tools/* → @silan/*`) and outer dev-host retirement. Do not reintroduce user-facing T3 routes, branding, or direct engine coupling.

## Engineering mindset

Prefer simple systems and software that feels obvious. Do not preserve complexity just because it already exists, and do not introduce machinery just because it looks architecturally impressive. Understand the real constraint, then fight for the smallest model that makes the correct behavior unsurprising.

Channel both "measure twice, cut once" and "YAGNI". Fight scope creep. Standard is a mature, reliable product for real users: sturdy details, low friction, retention first.

Many Silan contributions are developed from inside a running desktop or remote host on this machine. Be careful about live state, dev servers, and anything else that could disrupt the running host.

## Glossary

- **you**: the agent reading this file and changing Silan.
- **we / maintainers**: the Silan maintainers you are working with.
- **user**: the person using Silan as their personal workspace.
- **space**: an isolated context (`SilanSpace`) with optional mounted folders, notes, rules, and space-scoped memory.
- **conversation**: a user-facing Silan conversation stream (main stream or space conversation).
- **memory**: unified white-box records in `silan_memory_entries` with DB-enforced provenance tiers (`stated / claimed / inferred`), audit logs, and retraction/supersession semantics.
- **note**: a structured block document (`SilanNotes`) with FTS5 search, `[[wikilinks]]`, database views, and history.
- **partner / bot**: a reusable specialist (`silan-model` light partner or CLI-backed bot) with a living `skillNoteId`, reachable via `@partner` in-stream or in groups.
- **work / delegation**: a tracked background execution unit (`SilanWork`), supporting `0`-mount chat, non-Git folder `file_snapshots`, or Git isolated worktree handoff.
- **execution engine**: the underlying coding-agent runtime (`orchestration-v2`, `provider`, `checkpointing`, `vcs`, `git`), accessed from `apps/server/src/silan/` **exclusively** through `execution/port/SilanExecutionPort.ts` and `ports/HostPort.ts`.
- **environment**: one running Silan server and the machine, filesystem, credentials, and state it owns.
- **home / data directory**: base runtime data directory (defaults to `~/.silan` in Silan desktop/CLI; developer host instances may use `~/.t3/userdata`).

## The four ways to hurt yourself

1. **Killing by pattern.** Never `pkill -f`, `pgrep | kill`, or `kill` a PID matched by name, path, or worktree string. Your own process contains this worktree path in argv. Kill only a PID you captured at spawn, or the port owner from `ss -H -ltnp` after confirming `/proc/<pid>/cwd` is your worktree.
2. **Writing to live userdata.** Never write to `~/.silan/userdata` or the running agent host's userdata (`~/.t3/userdata`). Reading and copying into an isolated sandbox is fine; never start a server against live userdata, open it read-write, or clean it up.
3. **Baking in origins.** Never set `VITE_HTTP_URL` or `VITE_WS_URL` for dev. Dev is single-origin and Vite proxies `/api`, `/ws`, `/oauth`, and `/.well-known`. Setting them bakes localhost into the bundle and silently breaks remote browsers.
4. **Hanging commands.** Wrap remote or potentially long-running shell commands with `timeout <secs>` and redirect stdin (`< /dev/null`) so non-TTY invocations never block in `stopped` state.

## Architecture and hard invariants

### Single database and single driver

- `apps/server/src/silan/` reads and writes `statev2.sqlite` exclusively via Effect `SqlClient`. Never open a second `node:sqlite` (`DatabaseSync`) connection against `statev2.sqlite`.
- Migrations (`apps/server/src/persistence/Migrations/14x_Silan*.ts`, registered in `silanMigrations.ts`) must be allocated sequentially without gaps by one merge window at a time. Every new migration must update `SILAN_BUILD_MIGRATION_HEAD` in `SilanService.persistence.test.ts` and `reconcileV2PreviewMigration.test.ts`.
- Store file paths in new tables as `(mount_id / root_id, rel_path)` with revision watermarks, never raw machine-local absolute paths as primary/unique keys.

### Strict product-vs-engine boundary

- Silan business code under `apps/server/src/silan/` must never import directly from `orchestration-v2/`, `checkpointing/`, `provider/`, `vcs/`, `git/`, or `project/ProjectService`. Route all engine/host calls through `execution/port/SilanExecutionPort.ts` and `ports/HostPort.ts`.
- Frontend Silan code under `apps/web/src/silan/` and `apps/web/src/components/silan/` must never call legacy T3 thread/project hooks directly.
- Enforced automatically by `apps/server/src/silan/execution/port/SilanExecutionBoundary.test.ts` (zero bypasses).

### Memory and runtime discipline

- Provenance tiers (`stated / claimed / inferred`) are enforced by SQLite `CHECK` constraints and triggers (`M141`): runtime/model writes stay `inferred` (`confirmed = 0`) and never overwrite `stated` or `claimed` entries; source retraction cascades downstream to `invalidated`.
- Never add unbounded background LLM loops over BYOK keys. Idle maintenance defaults to zero-cost local FTS5 indexing and deterministic dedupe/supersession.
- Memory writes in foreground tool loops must enforce idempotent dedupe, supersede prior active versions of revised facts, and bound tool/write retries so a single turn cannot enter an amnesia retry storm.
- In-stream `@partner` handoffs inject only the partner's `skillNote` + current prompt + explicit citations/retrieved context — never dump full conversation history blindly.

### V12 monochrome UI and `@silan/stream`

- Inline interactive blocks in `SilanTimeline` go exclusively through `@silan/stream/headless` (`OPENUI_TELEMETRY_DISABLED=1`, no `@openuidev/react-ui` skin) mapped to the 5 V12 monochrome primitives: `PromptCard` (with `$variables` 0ms local switching and inline collapsed receipt), `CompareTable` (borderless `1px` horizontal rules, paired with D6 `vagueIntentGuidance.ts`), `InlineActionRow`, `ArtifactCard`, and `ReentryBriefCard`.
- V12 visual rules: neutral monochrome surfaces, `640px` centered stream column, font weights `400/500` only, no sliders/gauges/amber left bars inside the stream, max 1 card per turn, heavy artifacts (>12 lines) open in `SilanWorkSurfacePanel`, zero idle animations.
- `apps/web/src/components/ui` exports own their look. Pick a `variant` or `size`; do not restyle with `className` (`shadcn/no-restyle`). Layout classes belong on the parent. See [Web UI](docs/internals/web-ui.md).

## Where code lives

- `apps/server/src/silan/` — Silan domain services: `foundation/` (spaces, conversations, credentials), `memory/` (store, consolidation, disclosure, temporal), `workspace/` (notes, FTS5), `execution/` (bots, groups, delegation, `file_snapshots`, MCP, Git handoff, `port/SilanExecutionPort.ts`), `context/`, `model/` (native Anthropic / OpenAI-compatible drivers), `runtime/` (foreground runner, tools, service), `ports/HostPort.ts`.
- `apps/server/src/{orchestration-v2,provider,checkpointing,vcs,git}/` — underlying coding-agent engine wrapped by `SilanExecutionPort`.
- `apps/web/src/silan/` & `apps/web/src/components/silan/` — Silan UI (stream, spaces, memory `/her`, notes `/notes`, inbox `/inbox`, settings, right workbench).
- `apps/desktop` — Electron shell wrapping web + server runner + `safeStorage`.
- `packages/contracts/src/silan/` — Effect/Schema wire contracts shared across server, web, desktop, and future mobile clients.
- `packages/silan-stream/` — cross-surface headless OpenUI compiler & V12 stream schema.
- `packages/client-runtime/` — shared client state, connection, and RPC runtime.
- `packages/shared/` — shared runtime utils, subpath exports, no barrel.
- `.repos/` — gitignored read-only reference checkouts (`vpr sync:repos`, e.g., `.repos/effect/LLMS.md`). Never edit or import from them.

### Generated files and monolith rules

- **Generated files are isolated and never manually split or edited**: `**/_generated/**`, `**/*.gen.ts`, `**/*.generated.ts`, `**/*.graphql.ts`, and GraphQL schemas (`packages/source-control-github/schema/**`, `packages/issue-tracker-linear/schema/**`, `apps/server/schema/**`). Marked `linguist-generated` in `.gitattributes`.
- **Source monoliths**: Silan source files stay `≤ 1,000` lines (enforced by `SilanExecutionBoundary.test.ts` ratchet). Split oversized files alongside the active module you are modifying rather than growing them.
- **Test monoliths**: When editing or adding coverage around large test suites (e.g., `SilanBotService.test.ts`), split by domain into focused test files (see `SilanService.*.test.ts` + `SilanService.testkit.ts`) rather than appending endlessly to a multi-thousand-line file.

## Hit every surface

Before calling user-facing work done, check which surfaces apply:

- **Entry points**: main stream, space page, `/her` memory & drawer, `/notes`, `/inbox`, settings, command palette (`Cmd+K`), keybindings.
- **Clients**: Web and Desktop (Electron shell/IPC); shared logic in `packages/client-runtime`.
- **Execution modes**: `0`-mount chat, non-Git local folder (`file_snapshots`), Git worktree handoff, and `silan-model` light partners vs CLI-backed bots.
- **Agents & MCP**: expose capabilities through service methods (not transport handlers) so RPC, HTTP, MCP tools, and scheduled work share one path.
- **Contracts**: wire types live in `packages/contracts`; update schema first.
- **Reverse states**: every way in needs a way out and a way to inspect it (pause ↔ resume, block ↔ unblock, accept ↔ merge/undo, hide ↔ restore).
- **Connection modes**: local, LAN/Tailscale, and Silan Connect relay.
- **Languages**: Silan 1 ships English (`en`) and Simplified Chinese (`zh`) only. Run `vp run i18n:generate`, translate new keys in `apps/web/src/i18n/translations/{en,zh}.json`, and verify `vp run i18n:check` (zero English UI residue in `zh` mode). Keep the other 8 locale files in place.
- **Docs**: update `docs/` only when existing guidance becomes inaccurate.

## Dev servers and test data

- `vp i` installs dependencies. Worktrees run setup in the background; if `.t3/setup-running` names a live PID, wait for `.t3/setup-done` (or `.t3/setup-failed`). Run `vp i` only if no marker exists.
- `vp run dev` starts server and web. In a worktree, state defaults to that worktree's gitignored `.t3` (outranking ambient `T3CODE_HOME`; explicit `--home-dir` still wins). For a plain `git clone`, isolate with `vp run migrate-dev-db --base-dir <clone>/.t3` then `vp run dev --home-dir <clone>/.t3`.
- Read actual ports from the `[dev-runner]` output line.
- Share over tailnet via `vp run dev --share`, wait for `pairingUrl:`, and hand that URL to an unpaired browser without consuming it yourself. Mint extra standard-scope tokens with `node apps/server/src/bin.ts pair`.
- Stop background dev servers with your harness's task stop (killing `vp` alone orphans Vite/server). Never detach dev servers with `nohup`, `setsid`, `tmux`, or `systemd-run` unless explicitly asked.
- Seed test data from a read-only snapshot via `vp run migrate-dev-db` (with dev server stopped); it refreshes `<worktree>/.t3/userdata/statev2.sqlite` (not `state.sqlite`) while stripping scheduled tasks, pending work, auth sessions, and environment links. Copy in, never symlink.

## Verifying and Definition of Done

"Code written" is not done. Done means: committed on a clean branch/worktree + checks/tests/evals passing + verified in real preview/browser when user-facing.

- Before pushing or merging, run `vp run check:changed` (format, lint, knip, affected typecheck, related tests, cross-file checks).
- While iterating, run `vp test run <files>` (with `-t "<name>"` for large files) and `vp run typecheck` (`effect-tsgo tsrs --noEmit`).
- Run `node -e` snippets from `apps/server` or the owning package (`effect` does not resolve from repo root).
- **Do not run repo-wide checks** (`vp check`, `vp run -r test`, `vp run -r typecheck`) unless explicitly requested; CI owns the full suite.
- Test behavior that can break (orchestration/event-sourcing, memory invariants, auth/permission guards, persistence/migrations, provider protocol translation, race/retry fixes). Extend existing test tables before adding new `it` blocks; test at the lowest layer that fails on `main`.
- Prefer unit tests (`*.logic.test.ts`) over browser tests (`*.browser.test.tsx`) unless real browser layout, focus, pointer input, or mounted hooks are required. Keep [Testing](docs/internals/testing.md) in sync.
- Deterministic async tests only: drain effect workers or await persisted events/`Deferred`/`Queue`; `it.effect` uses `TestClock` (`it.live` only for subprocess/network fixtures). No sleeps, polling loops, wall-clock deltas, per-test timeouts, or `retry`. Unreasoned `it.skip` requires `// quarantine: #1234 <why>`.
- Web browser tests render with `await using screen = await render(...)` from `apps/web/test/render.tsx` (`require-disposable-render`). No lifecycle hooks or module-level mutable state; reset shared mock state via `setup()` at top of test.
- User-visible frontend changes get one integrated pass in a real client via `test-t3-app` by the primary coordinator (subagents do not launch dev servers). Use the free `Replay (dev)` provider unless real provider behavior is under test.
- **Evals**: before changing model-facing prompts, tool schemas/descriptions, or title generation, read [evals/README.md](evals/README.md) and run the relevant evals (`silan-continuity`, `mcp-tool-use`, `inline-ui-restraint`, `secrets-safety`, etc.). Add a failing case when fixing a model behavior bug.

## Coding taste

- Complexity belongs at the adapter/port boundary. Orchestration and domain stores stay pure; UI stays thin.
- Client mutations use `createEnvironmentRpcCommand`, declare protected methods in `CLIENT_GUARDED_RPC_SCOPES`, and gate UI with `permissionAtom`. Keep raw RPC clients inside `rpc/`.
- Server features are Effect services; transports (`ws.ts`, HTTP routes, MCP tools) decode input, call one service method, and map errors. See [Effect services](docs/internals/effect-services.md).
- Reusable Effect functions use `Effect.fn("Service.operation")` with a stable span name (not a wrapper around `Effect.gen`). Use `Effect.fnUntraced` only for high-frequency loops/chunks/projections with a brief nearby reason.
- Prefer inferred types over redundant annotations; avoid `any`.
- Default to no comment. Write short comments (1–4 lines max) only for constraints, external quirks, or non-obvious invariants (`no-low-value-comments`).
- React `useEffect` is only for external synchronization; derive in render and act in handlers. Any remaining effect explains why with `// oxlint-disable-next-line t3code/no-unreasoned-state-sync -- <why>`.
- If a rule here conflicts with the task, call it out explicitly and get sign-off before breaking it.

## Branches, PRs, and documentation

- **Delete merged branches immediately** once merged to `main`; keep only active unmerged worktree branches.
- Never open a PR, push, or cut a release tag unless explicitly instructed.
- Check `git remote get-url origin` before forge commands. Use conventional commit titles (`fix(silan): ...`, `feat(web): ...`), upload PR media to GitHub (never commit `.github/pr-assets/`), and keep temporary plans/scratch outside the public repo (never commit `.plans/` or internal roadmaps).
- `docs/internals/` records cross-boundary architectural decisions and traps (not code narration or file catalogs); `docs/user/` helps users accomplish tasks in Silan's voice; `docs/operations/` holds maintainer procedures.
- Before triaging a security report, read [SECURITY.md](SECURITY.md).
