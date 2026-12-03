# GoalOS MCP

[简体中文](README.md)

A local Markdown workbench for MCP clients and human readers. Workers acknowledge assignments and submit files on the original board. The overview links each delivery to its receipts and review. The collaboration graph follows actual addressed messages.

## Start

Requires Node.js 22.5 or newer. No external npm dependencies. From the repository root:

```sh
node --experimental-sqlite bin/goalos-mcp.mjs init-config
```

Edit `~/.goalos/config.json`. Set `workspaceRoot` to your workspace, set `lang` to `en` for English, and keep `runtimeRoot` outside the source checkout. The workbench discovers top-level projects and task directories under `docs/tasks/<task>/` or `文档/任务记录/<task>/`. An English task can contain `brief.md`, `process.md`, `board.md`, and its deliverables. [Example config](templates/goalos.config.example.json)

Register this command with your MCP client, replacing the executable path with the actual absolute path:

```json
{
  "mcpServers": {
    "goalos-mcp": {
      "command": "node",
      "args": ["--experimental-sqlite", "/absolute/path/to/goalos-mcp/bin/goalos-mcp.mjs", "--controller", "--ui", "--port", "0"]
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

A brief may declare `Deliverable | editor | draft.md | review | First draft`. A signed `Review | accepted | draft.md` and the file on disk establish acceptance. Filter the overview by member or select **Show overview** on the graph to watch progress and messages together.

Configured legacy projects also support document editing, galleries, lessons, and cleanup; run `npm run demo-ui` for an isolated preview of that mode. [Controller skill](skills/goalos-controller/SKILL.md) · [Workbench skill](skills/goalos-workbench/SKILL.md)

## Optional GitHub transport

Disabled by default until a binding file is placed beside `~/.goalos/config.json`. To sync external messages or signed review increments into a local task, bring your own private GitHub repository as a message hub, sign in locally with `gh auth login`, and add `github-messaging.json` (allowlisted message inbox + immutable receipts) or `github-review.json` (Ed25519-signed append-only review log).

The local watcher only polls, verifies, indexes into SQLite (surfaced in `handoff`), and publishes receipts back to GitHub; remote messages never trigger dispatches or shell commands. The remote producer (an external agent with GitHub access, reviewer script, or CI workflow) is configured separately by the operator. [Setup & protocol guide](docs/github-messaging.md) · [Message binding template](templates/github-messaging.example.json) · [Review log template](templates/github-review.example.json)

## Verify

```sh
npm test
npm run demo-ui -- --smoke
```

[MIT license](LICENSE)
