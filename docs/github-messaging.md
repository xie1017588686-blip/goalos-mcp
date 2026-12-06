# Optional GitHub receipt transport

For the isolated PR status notification pilot, see [PR status notices](status-notices.md).

This transport is **opt-in**: if neither `github-messaging.json` nor `github-review.json` exists beside your active `config.json` (typically `~/.goalos/`), the local watcher stays completely offline for GitHub.

## Quick setup (bring your own GitHub repository)

No shared backend or hosted service is required. Any private GitHub repository you own can serve as the hub.

### Prerequisites and boundary

1. Install and authenticate the GitHub CLI locally (`gh auth login`) with read/write access to your hub repository. Do **not** store tokens or private keys in binding files or repositories.
2. Create or choose a private GitHub repository (for example `owner/goalos-hub`, branch `main`).
3. Create or locate the target local task in your GoalOS workspace, then run `handoff` to obtain its exact `project`, `task`, and `scope` values (`task` must match `^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$`).
4. **Remote writer responsibility**: GoalOS only polls GitHub, validates envelopes, indexes accepted records into local SQLite, and publishes immutable receipts back to `outbox`. Setting up the remote producer (such as an external agent with GitHub connector access, a reviewer script holding the Ed25519 private key, or CI) is up to the operator.

### Option 1: Scoped message inbox (`github-messaging.json`)

1. Copy [templates/github-messaging.example.json](../templates/github-messaging.example.json) to `~/.goalos/github-messaging.json`.
2. Fill in `repo`, `branch`, `project`, `task`, `scope`, `sender`, `recipient`, `inbox` (`messaging/inbox/goalos/<channel>`), and `outbox` (`messaging/outbox/goalos/<channel>`).
3. Prepare an approved UTF-8 JSON envelope (for example a connectivity echo):

```json
{
  "schema_version": 1,
  "message_id": "DEMO-ECHO-001",
  "task_id": "demo-task",
  "from": "remote-reviewer",
  "to": "goalos",
  "type": "task",
  "created_at": "2026-12-03T00:00:00Z",
  "payload": "transport-echo-v1",
  "payload_hash": "3daec66438a8d4f4f822cba64b4d3e2af6ea544dd224772ca187b5c39863436e"
}
```

   Compute `payload_hash` as the lowercase SHA-256 of the UTF-8 `payload` string, and add the lowercase SHA-256 of the **exact committed UTF-8 file bytes** (including any trailing newline) to `grants` in `~/.goalos/github-messaging.json`:

```sh
node -e "import('node:crypto').then(async ({createHash})=>{const fs=await import('node:fs');console.log(createHash('sha256').update(fs.readFileSync(process.argv[1])).digest('hex'));})" envelope.json
```

4. Commit that file to `<inbox>/DEMO-ECHO-001.json` in your hub repo and start a writable GoalOS workbench/watcher.
5. After the poll interval, receipts appear at `<outbox>/DEMO-ECHO-001-received.json` and `<outbox>/DEMO-ECHO-001-completed.json`, and `handoff` for that task includes the `github_messages` list.

### Option 2: Signed append-only review log (`github-review.json`)

1. Generate an Ed25519 key pair locally (keep `reviewer-private.pem` strictly on the signing side, outside the repo and outside `~/.goalos/github-review.json`):

```sh
node -e "import('node:crypto').then(async ({generateKeyPairSync})=>{const fs=await import('node:fs');const {publicKey,privateKey}=generateKeyPairSync('ed25519');fs.writeFileSync('reviewer-public.pem',publicKey.export({type:'spki',format:'pem'}));fs.writeFileSync('reviewer-private.pem',privateKey.export({type:'pkcs8',format:'pem'}));})"
```

2. Copy [templates/github-review.example.json](../templates/github-review.example.json) to `~/.goalos/github-review.json` and fill in `repo`, `branch`, `project`, `task`, `scope`, `sender`, `recipient`, `sourceThread`, `sourceGeneration` (`1` for the initial thread), `reviewerPublicKey` (the SPKI PEM string), `review` (`projectId`, `id`, `version`, `ref`, and the exact SHA-256 of the reviewed artifact bytes), `inbox` (`reviews/<projectId>/<id>/events.jsonl`), and `outbox` (`messaging/outbox/goalos/<id>`). Keep `grants` as `[]`.
3. Optionally store companion human/agent recovery files beside `events.jsonl` in the hub repo (`brief.md`, `current.md`, and `README.md` pinning the artifact SHA-256 and checkpoint sequence).
4. Each line appended to `reviews/<projectId>/<id>/events.jsonl` must be a single-line UTF-8 JSON envelope followed by `\n` (LF), with `type: "review_increment"` and `payload` set to a JSON string containing:

```json
{
  "project_id": "example",
  "review_id": "review-001",
  "task_id": "demo-task",
  "reviewer": "remote-reviewer",
  "source_thread": "replace-with-authorized-thread-id",
  "source_generation": 1,
  "event_id": "observation-1",
  "sequence": 1,
  "created_at": "2026-12-03T00:00:00Z",
  "artifact_ref": "docs/tasks/demo-task/deliverable.md",
  "artifact_version": "v1",
  "artifact_hash": "<64-hex-sha256-of-artifact-bytes>",
  "finding": "Summary of observation",
  "decision": "comment",
  "evidence_refs": ["docs/tasks/demo-task/deliverable.md#L1"]
}
```

   Sign the envelope by sorting all top-level keys except `signature`, serializing with `JSON.stringify` (no whitespace), and signing those UTF-8 bytes with Ed25519 (`base64` encoded into `signature`).

---

## Protocol specification

The existing board watcher reads optional bindings beside the active GoalOS configuration. `github-messaging.json` enables the message inbox. The watcher uses the existing GoalOS SQLite connection and watcher lease. It runs the authenticated GitHub CLI with argument arrays. Keep access tokens out of the binding. Incoming messages carry no authority to change local facts or publication permissions.

The binding selects repo, branch, inbox, outbox, task, project, GoalOS scope, sender, recipient, intervalSeconds, and grants. Grant entries are SHA-256 digests of approved complete UTF-8 envelope bytes. Optional review grants use reviewerPublicKey (Ed25519 public PEM), sourceThread, and reviews (id, version, sha256). Unsigned messages outside the digest allowlist are rejected. A source thread name alone cannot authenticate anyone.

Each immutable input has schema_version 1, message_id, task_id, from, to, type, created_at, payload (UTF-8 string), and payload_hash (lowercase SHA-256 of that string). Replies may include in_reply_to and correlation_id. The single executable test payload is transport-echo-v1. Other accepted types are indexed for the local controller. For review_increment, the payload string contains project_id, review_id, reviewer, source_thread, task_id, event_id, created_at, artifact_version, artifact_hash, finding, decision and evidence_refs. A review signature covers UTF-8 JSON with top-level envelope keys sorted, no whitespace and signature omitted.

The receipt points to the local message, source commit and processing status. Outbox creates are immutable; on retry the receiver reads GitHub bytes before allowing a new create. Different bytes at that path leave the outbox uncertain. Receipts never dispatch commands. Interrupting inbox pagination keeps the old cursor. Durable events can be scanned again. An unreachable GitHub endpoint leaves local outbox entries pending.

To stop GitHub polling, rename the binding outside its expected filename; allow the current poll to settle. Keep receipt files and ledger rows. Restore the binding to resume. A rewritten upstream history that no longer contains the durable cursor requires reconciliation. The normal handoff response includes a scoped list of recent received messages when the optional ledger exists.

## One review log

The same watcher can read one optional `github-review.json` beside its active configuration. The existing `github-messaging.json`, TEST grant and receipt history stay separate. Prepare the review binding only after the local controller confirms the one pilot, the reviewer identity and the source conversation. The connector account or a thread ID in a JSON field carries no signing authority.

Use the fields required by the existing binding. Set `project`, `task` and `scope` to the actual local task, and `sender` to the registered reviewer identity. Set `grants` to an empty array. Set `reviewerPublicKey` to the reviewer's Ed25519 public PEM, `sourceThread` to its authorized conversation ID and `sourceGeneration` to its positive integer generation. Set `review` to `{projectId, id, version, ref, sha256}`. The `ref` is a stable artifact reference and `sha256` covers its exact content bytes. Set `inbox` to `reviews/<projectId>/<id>/events.jsonl` and `outbox` to the task's dedicated `messaging/outbox/goalos/<id>` directory. Keep private keys away from the binding and the repository.

With that binding, the watcher reads only `events.jsonl` and only accepts signed `review_increment` envelopes. Add these payload fields to the existing review envelope: `artifact_ref`, `source_generation` and `sequence`, the latter starting at 1. Append one complete UTF-8 JSON envelope and a trailing LF per line. Preserve every previous byte when updating the file. Use GitHub's current blob SHA for a conditional update, then read back the committed bytes. If a write outcome is unclear, inspect the blob and its receipt before attempting another append.

GoalOS verifies the signed binding, consecutive sequence, and complete known prefix before indexing new lines in the existing SQLite ledger. A rejected update leaves the last accepted prefix and index intact, and the watcher publishes an error receipt for that commit. The completed receipt includes `review_id`, `event_id`, `sequence`, `artifact_hash`, `payload_hash`, and `event_hash` (SHA-256 of the UTF-8 envelope line without LF). This records advisory evidence for the controller. The watcher has no review-driven dispatch or approval action.

For recovery, verify the artifact bytes against the pinned hash in `brief.md` and `current.md`, then check the entire log's sequence and the last checkpoint against confirmed receipts. Read the events after that checkpoint before continuing. A replacement Chat keeps the review ID and advances the generation. A trusted local operator must register its source conversation and signing key before it writes accepted increments. Keep the old Chat and the accepted prefix. Pause only this log by moving `github-review.json` outside its expected filename.
