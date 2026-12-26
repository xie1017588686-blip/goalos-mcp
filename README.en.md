# GlowOS 2.5.0

[Curated project sources](docs/glow-project-index.md) · [Delivery and format checks](docs/glow-purpose-use.md)

Use an opt-in index to revisit prior examples, counterexamples and corrections in place. Verify requested deliverables separately from the shape of a reply.

**Resume from the last unresolved question.** Keep observations, exceptions and follow-up questions close to their evidence. Review long projects in revision-bound pages. New releases inherit checks, independent trials stay separate, and a corrected observation can reopen a completed item.

[Milestones](docs/glow-milestones.md) · [Batch handoff](docs/glow-brief-pages.md) · [Input review](docs/glow-long-intake.md) · [Capability checks](docs/glow-capabilities.md) · [English walkthrough](docs/glow-resume.md)

Small, unfrozen texts restored at their registered path can reopen after a full byte count and SHA-256 check. The reader reports this verification for the current read. The original identity change remains visible as `moved` in `portfolio` with `inspect`.

For a long document, pass the source's work, document, sha256, offset and limit to open_document. Check sourceScan in search for unread documents. A page starting after zero skips earlier context even if it reaches the end. Use open_record for pending restrictions and for repeated conclusions whose shared basis has changed.

[中文](README.md) · [Handoff protocol](docs/glow-receiving.md) · [Build and rollback](docs/glow-release.md) · [License](LICENSE)

**Share a finding before a decision.** [Team learning](docs/glow-team.md) delivers a scoped reference for the receiving project to evaluate independently. Check what actually changed, retain counterexamples and resume interrupted six-hour rounds. A running client can see due work. The package does not install a background scheduler.

**Open the work in a new conversation.** People read the actual work, compare versions and leave feedback in a local interface. MCP clients follow the same goals, changes and evidence. Files stay in their original folders. Selected working records live in SQLite.

Imagine a visitor asking for more signs. The goal is to find a pickup desk using a ticket. If the ticket numbers disagree with the posted signs, the next person can see the original request, the test and the reason for changing the plan.

## Try it locally

Use Node.js 24. No account, package install or external database is required. Try the isolated checks first.

```sh
node --no-warnings --test test/glow-delivery.test.mjs test/glow-objective.test.mjs test/glow-long-input.test.mjs
```

Replace the last path below with an existing workspace. Choose a separate, private data folder outside the repository. Run the first command once.

```sh
node bin/glow.mjs init --home ../GlowOS-data --root ../my-workspace
node bin/glow.mjs ui --home ../GlowOS-data --open
```

The interface is in Chinese. Open 项目 (Projects), select your work, use 记一笔 to write a goal, then open 查看接续摘要 to check the handoff. Ask a client connected to the same library to inspect it, record a correction, and check the change from the UI.

## Connect an MCP client

For an installed desktop build run `node /absolute/path/to/GlowOS/launch.mjs mcp`. For a source checkout set absolute paths in your client as follows.

```json
{
  "mcpServers": {
    "glowos": {
      "command": "node",
      "args": ["--no-warnings", "/absolute/path/to/bin/glow.mjs", "mcp", "--home", "/absolute/path/to/GlowOS-data"]
    }
  }
}
```

The optional plugin expects the absolute path of an initialized library in the server environment variable `GLOWOS_HOME`. Use one entry per library. Merge the relevant guidance from the [workspace template](templates/workspace-context/AGENTS.md) into your own instructions. Handoff and turn matching depend on trusted session metadata from the host. An MCP server alone does not give a client access to prior chat history.

## What to check

| Situation | Behavior |
| --- | --- |
| A project is named halfway through a long request | `compose` checks the full submitted text for names. Historical search is bounded. Check later pages against the first input digest. |
| An old summary contradicts the task | `brief` separates the recorded goal, project reference, historical pointers and input coverage. |
| A client drops the tail of a long response | Read `stepCheck` first. Recover through `read_step`. Acknowledgement is separate from acceptance. |
| A plausible plan no longer helps | `weigh_step` captures alternatives, falsifying observations and the actual change. New evidence can reopen a choice. |
| Feedback arrives after a handoff | The current owner reviews it on the same work. A read-only review leaves ownership intact. |
| You want to see what changed | Open the [work and feedback](docs/glow-portfolio.md) at a particular version and position. |

The model interprets language. GlowOS preserves evidence and exposes gaps. It cannot guarantee comprehension, determine that a claim is true or train a model in the background. See [input provenance](docs/glow-turn-source.md) and [decision checks](docs/glow-judgment.md).

## Privacy, builds and compatibility

Back up the private data folder together with original files. Optional local hooks do not archive entire conversations by default. An external MCP client can send retrieved excerpts to its model provider. Review that client's data policy before connecting private material.

[Build from a committed Git checkout](docs/glow-release.md). Use `node launch.mjs doctor` to inspect an installation and `node launch.mjs rollback` to switch to an available previous version. Reconnect clients after a program change. Rollback changes the active program and leaves later data and external actions intact.

Run the full Node suite with `node --no-warnings --test --test-concurrency=3 "test/*.test.mjs"` in an ordinary writable temporary environment. Windows transport tests require Windows, PowerShell 7 and Windows Script Host. The [classic board](CLASSIC.en.md) remains available through `node bin/goalos-mcp.mjs --controller --focus`.

## License

This version uses [MIT + NO CLAUDE (MITNC-1.0)](LICENSE), identified as `LicenseRef-MITNC-1.0`. It includes restrictions for Anthropic and related parties. Ordinary cloud hosting is not excluded merely because it runs in the cloud. Read the full terms, including notice requirements. [Prior MIT notices](docs/glow-prior-license.md) and third-party licenses remain in place. Based on [the-shop/mitnc](https://github.com/the-shop/mitnc).
