# Resume a long-running project

Use the same local library for the desktop and the MCP client. No additional service, model, or scheduler is required. Upgrade a test library first, run the acceptance paths below, then select the new version. Old connections may need to reconnect. Check both version fields in `health`.

## When a project outlasts the conversation

Call `recall` to find a candidate. Inspect the original work with `brief`, including its purpose, active decisions, pauses and outstanding questions. A new request often changes just one detail. Preserve unrelated constraints. If a short approval refers to a specific proposal, link that milestone in the point's `refs`. Choose a new topic for a separate decision or specify the old point in `target` when revising it. You are responsible for resolving the reference. No text matcher can grant authority.

A `milestone` call with `action:"finish"` takes a topic, summary, lesson, applies, exception, optional next step, a source-backed evidence or completed-result ID in proof, and an exact quote from that record. Supply the current work, expected sequence, phase and generation on writes. Use previous for a new observation on the same topic. Store independent claims separately. Questions have a question and a trigger. The next phase can answer one with its ID, a new proof quote, reason and verdict (keep, revise, reject, unresolved). Unresolved items remain open. To inspect the old version or reopen one step, supply its ID. The default list groups by topic.

The controller can fold a verified, unpinned temporary request via `resolve`. A conflicting source, a new receipt or an explicit reopening can make it visible again. A milestone cannot erase decisions, grant permission or remove files. Use the materials list to flag reuse, rebuildability and uncertain ownership for human review. A compact summary is a view. The original evidence and change history remain available.

## Transfer large jobs

With the current generation, phase and expected sequence, run `work_brief` for the executor with `page:{action:"inventory"}`. Follow nextPage until complete, even when some records need verification. This readout cannot be used to dispatch a job. Use `review_input` for a receipt, or pass event to locate an older unlinked excerpt. Matching a fragment does not prove that the entire instruction was preserved. Short excerpts and omission checks remain bounded for privacy.

For a complete executor handoff, see the local `collectBriefPages` helper and [transport contract](glow-brief-pages.md). Fully read each part, verify order and final checksum, then review the assembled content. A change of owner, boundary or work revision requires a fresh batch. A restarted client can resume a retained batch only when it still has the prior parts. Otherwise start over. A blind reviewer requires explicit neutral selection and receives no stage history. Never send an incomplete or blocked packet.

## Verify an upgrade

1. With `capability`, check the current revision. Start a release candidate or an experiment. Use a distinct version for a distinct trial. Each registered item has an ID, a visible user action and a condition. Candidates inherit checks, including missing checks from an unfinished candidate.
2. Collect new evidence after starting the candidate. Run `assess` against the same condition. Record what was received, what was decided and what the trial actually demonstrated. A replacement needs a verified successor and a reason. Inspect each gap, regression or revised premise. Only a complete candidate can be promoted. An experiment may suspend a check within its own lane.
3. For a whole-version delivery supply `capabilityVersion` on a `remember` result. This checks the registered set before writing and binds the receipt to the evidence. Ordinary single outcomes remain possible. Verify adoption, behavior in a fresh context and user impact separately. No receipt proves that a human claim was true or that all possible checks were registered.

These commands exercise the local boundaries with synthetic data.

```sh
node --test --test-concurrency=1 test/glow-brief-pages.test.mjs test/glow-capabilities.test.mjs test/glow-utterance-completeness.test.mjs test/glow-milestone.test.mjs
```
