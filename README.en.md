# GlowOS · GoalOS MCP

[简体中文](README.md)　**1.6.0-local.5** · Local source preview

Pick up a project in a new conversation. GlowOS keeps decisions, revisions and feedback in a local journal. Browse the work and compare editions in the gallery. An MCP client can retrieve the same sources when it needs them.

## Quick start

Use Node.js 24 and Git from a committed checkout. The commands below build a separate directory next to the repository. Choose a workspace when the application opens.

```sh
node scripts/glow-build.mjs --out ../GlowOS
node ../GlowOS/launch.mjs doctor
node ../GlowOS/launch.mjs ui
```

- Browse [editions and feedback](docs/glow-portfolio.md) or [read the source](docs/glow-reader.md). See [desktop builds and rollback](docs/glow-release.md) for the optional Windows launcher.
- Preview [workspace integration](docs/glow-connect.md) before configuring `node launch.mjs mcp` and optional host events. The conversation model interprets a handoff, and the application [checks ownership and revisions](docs/glow-continuity.md).
- [Decision prompts](docs/glow-preferences.md) can surface a short question before a choice. [Study rounds](docs/glow-rounds.md) track sources and coverage. Scheduling requires a separate host.
- [Local data](docs/glow-local.md) stays separate from program versions. Try an empty workspace first. On Windows run `python -I -B -X utf8 scripts/test-offline.py` for isolated tests.

## Original GoalOS collaboration board

The commands and runtime requirements below apply to the original workbench. For GlowOS, use the quick start above.

A local Markdown workbench for MCP clients and human readers. Workers acknowledge assignments and submit files on the original board. The overview links each delivery to its receipts and review. The collaboration graph follows actual addressed messages.

For a fresh first attempt, use the separate [delivery trial](docs/trial.md). Only the source export and original goal are provided. No controller, lesson history or workspace settings are loaded.

## Controller handoff

**1.0 draft**　Use `workspace_map` for discovery, `handoff` for current work and outstanding evidence, `source_read` for originals and `skill_read` for optional methods. `record_decision` keeps versioned assessments separate from validated deliveries. Use `delivery_update` to switch a reviewed set together. [Operations and evaluation guide (Chinese)](docs/integrated-handoff.md).

Use the Resources tab or `resource_read` to find known resources by name, category or operation. Open an `id` for usage, cost, access notes and task reports. The list is open-ended. Configuration, observed events (input sent or skill opened) and self-reported outcomes are distinct.

The current disk task controller can `register` an operation with `resource_update`. Entries default to task visibility. Only metadata is shared with `visibility=project`. The originating task controller can `retire` an entry. Controllers and active signed workers can `report` short evidence. Workers see reports for their own run only. Set `GOALOS_RESOURCE_ENV` to distinguish environments or rely on the short hash of the MCP hostname. Keep credentials out of the local SQLite records. No operations, network requests, grants or payments are triggered by registration.

Use a separate copy of the runtime. The automatic backup before schema migration covers SQLite only. Keep the original runtime for rollback. Never share a writable database between versions. [Migration notes](docs/lesson-replay.md).

During discovery the controller checks original sources, compares viable alternatives and runs authorized prototypes. It surfaces decisions that change the outcome. Once scope and acceptance criteria are agreed, it works and reviews within that authority. A promising alternative can stay in the existing progress notes with a reason to revisit it. Worker access to skills and lessons is scoped to the assignment.

The packaged controller uses a [short entry and versioned feedback](docs/controller-focus.md). Existing commands using only `--controller` keep the full brief. Open `handoff(scope, view="full")` to see pending lessons. New drafts still reach `board_wait` and configured chat notifications. Routine board, document and receipt reads omit repeated drafts. Defer ordinary suggestions to review and wait for explicit Owner approval of the lesson and its scope.

For complex work, agree on the use case, constraints and observable outcome. Try the criteria on samples that look complete but fail in use, and on valid alternative solutions. Within the approved scope, controllers can document and add necessary checks to protect the agreed outcome and arrange rework. Optional improvements do not block delivery. Changes to the goal or scale of investment require explicit authority. The controller reports what the evidence supports, gaps and next steps.

For disk tasks, the overview links to the original brief, early instructions, changes and prior feedback. Expand project rules as needed. [Run the isolated workspace comparison](docs/workspace-lab.md).

## Start

Requires Node.js 22.5 or newer. No external npm dependencies. Choose either initialization path to create `~/.goalos/config.json` (both support `--dry-run` preview):

```sh
# Option 1: scaffold default workspace folders, starter task, and auto-detect local engines
node --experimental-sqlite bin/goalos-mcp.mjs init --dir ./GoalOS-Workspace --lang en

# Option 2: bind an existing workspace directory without creating starter folders
node --experimental-sqlite bin/goalos-mcp.mjs init --bind /path/to/your/workspace --lang en --task-dir docs/tasks

# Scaffold a new task following your configured layout
node --experimental-sqlite bin/goalos-mcp.mjs new-task starter-project next-task --authorize
```

Directory conventions (`layout.taskDirs`, `layout.files`, `layout.ignoreDirs`), external project mounts (`extraProjects`), three-tier Skills (`skills`), and async auto-learning (`autoLearn`) are all JSON-configurable in `~/.goalos/config.json`. [Example config](templates/goalos.config.example.json)

The browser workbench includes a **Learnings** tab with live toggles (auto closed-loop learning, optional background idle delta scan, engine selection, and one-click manual review), a pending-review queue, verified lessons library, and recent run logs. Background learning runs asynchronously and surfaces candidates to the controller for non-interrupting user confirmation before activating by scope (`task` / `project` / `common`). [Controller skill](skills/goalos-controller/SKILL.md) · [Executor skill](skills/goalos-executor/SKILL.md) · [Verifier skill](skills/goalos-verifier/SKILL.md) · [Workbench skill](skills/goalos-workbench/SKILL.md)

[Contextual lesson selection and offline replay](docs/lesson-replay.md) (Chinese). Back up the runtime before opening an old database. The scope-key migration changes the write contract. Set `autoLearn.maxInject` to 0 to disable automatic inclusion.

Register this command with your MCP client, replacing the executable path with the actual absolute path:

```json
{
  "mcpServers": {
    "goalos-mcp": {
      "command": "node",
      "args": ["--experimental-sqlite", "/absolute/path/to/goalos-mcp/bin/goalos-mcp.mjs", "--controller", "--focus", "--ui", "--port", "0"]
    }
  }
}
```

Use `handoff` to find a task by keyword and call `workbench_url` with its returned `scope` to open it in the browser. The MCP session and browser server share a process, files, and runtime. Port 0 selects a free local port for each host. MCP uses stdout; the listening address is also printed on stderr. Pass `--config <path>` or set `GOALOS_CONFIG` for a different configuration.

Start MCP without flags for read-only tools. Run `npm run ui -- --read-only` for a standalone read-only preview.

## Dispatch and review

A task-directory-only grant also allows follow-ups to seats actually dispatched in that task. A follow-up waits for an active run and resumes its recorded Codex session when available. Running boards and watchers reload task grants and revocations.

Discovery reads files. To enable delivery, register an installed local engine under `engines` and authorize a task and seat under `boardRoutes`, for example:

```json
{"taskDirectory":"example/docs/tasks/review","seat":"editor","engine":"codex"}
```

A writable disk workbench starts the local watcher. Use `board_post` to post a single-line assignment beginning with `@editor`. Workers acknowledge and return their output on the original board. Record progress in the original process file with `record_progress`. The watcher baselines old lines on first start and deduplicates identical deliveries to a seat within a task. Inspect the original receipt when a dispatch outcome is uncertain. Engines run as the operating system user; configure the engine's own sandbox as needed.

A brief may declare `Deliverable | editor | draft.md | review | First draft`. Link the step in the active plan with `` Deliver `draft.md` ``. Filter the overview by member or select **Show overview** on the graph to watch progress and messages together.

For a disk worker submission, pass `submission_id` to `return_receipts` to check the current `artifact_status`. Before recording a linked acceptance, GoalOS checks the file's SHA-256 again. A match establishes file identity only. A missing, changed or unverifiable original blocks acceptance. Receipt, comments and returns remain available. The overview rechecks accepted steps linked to a file when read. Changed files require review and no longer count as complete. Resubmit the revision. Earlier decisions stay on the board.

Legacy Markdown supports a signed `Review | accepted | draft.md`. The overview preserves the historical step count and flags acceptances without a digest. Inspect the current file before delivery.

Configured legacy projects also support document editing, galleries, lessons, and cleanup; run `npm run demo-ui` for an isolated preview of that mode. [Controller skill](skills/goalos-controller/SKILL.md) · [Workbench skill](skills/goalos-workbench/SKILL.md)

### Optional Codex chat notifications

Enable `GOALOS_CODEX_QUEUE=1` for the controller MCP, allow the launcher to pass `CODEX_THREAD_ID` and `GOALOS_WORKER_RETURN_PROOF` through the Codex server's `env_vars`, and make the native `codex` executable available. GoalOS generates the worker proof per launch. Claim the task from the controller chat before dispatch. Complete the one-time pairing command returned by the interactive MCP in the claiming chat’s own shell. A nested MCP process may inherit an outer chat ID. A verified submission is routed to the task’s current registered controller, including after a takeover, and can arrive after its current turn finishes. A queue acknowledgment, a controller receipt, and a review decision are recorded separately.

With the board watcher running, new learning drafts use the same chat queue. The watcher looks up the current controller for the task, so a draft that completes after a handoff reaches the successor. A draft waits while the task has no valid chat binding. If the queue result is uncertain, check the target chat before retrying. Drafts created before the upgrade remain available in the Learning tab.

## Optional GitHub transport

Disabled by default until a binding file is placed beside `~/.goalos/config.json`. To sync external messages or signed review increments into a local task, bring your own private GitHub repository as a message hub, sign in locally with `gh auth login`, and add `github-messaging.json` (allowlisted message inbox + immutable receipts) or `github-review.json` (Ed25519-signed append-only review log).

The local watcher only polls, verifies, indexes into SQLite (surfaced in `handoff`), and publishes receipts back to GitHub; remote messages never trigger dispatches or shell commands. The remote producer (an external agent with GitHub access, reviewer script, or CI workflow) is configured separately by the operator. [Setup & protocol guide](docs/github-messaging.md) · [Message binding template](templates/github-messaging.example.json) · [Review log template](templates/github-review.example.json)

## Verify

```sh
npm test
npm run demo-ui -- --smoke
```

[MIT license](LICENSE)
