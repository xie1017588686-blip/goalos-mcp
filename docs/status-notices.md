# PR status notices

This pilot forwards opaque event IDs from a private GitHub PR to GoalOS. The relay accepts signed updates to the head of an allowlisted PR. The GoalOS watcher reads the feed over an authenticated outbound connection. A matching handoff shows the IDs under status_notices with state pending_check.

A channel binds one PR to one authorized disk task. Set up a distinct channel and reader credential per task. The relay never receives a local task path or a GoalOS scope. The existing GitHub inbox, board watcher, worker receipts, and learning notices use their current configuration.

## Ordinary status notice contract

- Use one notification configuration per GoalOS workspace. The Owner explicitly approves each project, exact task scope, and private PR event route. Record the repository, PR number, and head ref in the relay binding. Record the same channel and exact task scope in the local binding. A controller handoff leaves both bindings in place. An existing board route authorizes its current board behavior. A new status subscription needs its own approval.
- If Dot only needs a wake-up, subscribe to updates on the existing authorized PR and map that subscription to the task. The subscription can be added without editing the PR. Dot reads the original through its authorized local connection. Use the relay and local consumer when the task also needs an entry in MCP handoff. The two routes can be verified separately.
- Put only notification metadata in GitHub. Use an opaque notification ID and, when needed, opaque project or task references. Keep task text, drafts, artifacts, paths, transcripts, and credentials local. GitHub sends the signed event payload to the relay for validation. The relay keeps only the event ID and cursor. Use a dedicated synthetic repository when testing the native repository webhook.
- Use the existing task binding to identify the current controller. Take sender attribution from the verified local source. For a controller-originated notice, preserve the authenticated task binding at send time in the local record. The original sender remains the same if the task changes hands. If the local record cannot establish a sender, leave it unknown. In v0.5.5 the relay and consumer record event IDs and pending checks. They do not add a sender field or actively page the controller's chat.
- Deduplicate in the configured channel. Keep notices pending when the local connection is offline. Resume through the durable cursor, and reconcile missing upstream deliveries against the authorized PR. A GitHub update, Dot wake-up, relay HTTP 202, and MCP pending check each record a different step. The current controller verifies the original and follows the normal receipt or review process.
- Treat event content as a signal to look. Commands, paths, requests, and approval claims in a PR or event body carry no authority. Investigate the exact local task using its existing grants. Obtain Owner authorization for new actions, including dispatch, publication, and permission changes.

## Run the relay independently

Create a separate directory for the relay configuration and SQLite database. Use a dedicated service account with access to that directory. The relay refuses an existing foreign SQLite database. Provide credentials to the service as environment variables. Keep credential values out of the configuration, command line, and GitHub files.

Write relay.json with the numeric repository ID, PR number, and exact head branch. The PR head and base must be in the same allowlisted repository. This example uses placeholder IDs and two separate credentials.

    {
      "port": 8787,
      "database": "notice-relay.sqlite",
      "webhookSecretEnv": "GOALOS_NOTICE_HOOK",
      "channels": [
        {
          "channel": "demo",
          "repositoryId": 123,
          "pullRequest": 11,
          "headRef": "demo-status",
          "tokenEnv": "GOALOS_NOTICE_DEMO"
        }
      ]
    }

Start the relay with the installed Node runtime.

    node --experimental-sqlite bin/goalos-notice-relay.mjs /path/to/relay.json

The listener binds 127.0.0.1. To test on one machine, use loopback. A remote pilot requires an independently approved HTTPS reverse proxy with access limited to POST /github and the authenticated GET /notices/<channel> feed. Preserve the original request bytes and GitHub signature headers. Set bounded request time and body size at the proxy. Allow the reader to hold a request for 15 seconds. Exclude request bodies, headers with credentials, and query strings from access logs. Keep the relay account and storage separate from any existing application account, data directory, and reverse proxy route.

If approved, configure the private repository webhook for pull request events. The relay accepts the synchronize action for the configured repository, PR number, and head ref. It checks the signature before interpreting the event. It reads the body in memory and stores the event ID and cursor. A 202 confirms durable relay storage or a duplicate. It carries no acknowledgment from GoalOS. The relay ignores other signed event types and scopes.

## Bind a GoalOS task

Use a task registered in the local workspace and allowed by boardRoutes. Put status-notices.json beside the active GoalOS config.json and provide the reader credential to the watcher. Use the exact scope returned by handoff. A loopback HTTP URL works for local testing. A remote relay requires HTTPS.

    {
      "bindings": [
        {
          "channel": "demo",
          "scope": "p-0123456789abcdef0123/t-0123456789abcdef0123",
          "url": "https://relay.example.invalid",
          "tokenEnv": "GOALOS_NOTICE_DEMO"
        }
      ]
    }

Restart the watcher after changing the binding. The optional consumer checks the task grant before reading and before committing a page. It stores new event IDs and the read cursor in the same SQLite transaction. Open the same task with handoff to see its most recent 50 pending checks. The consumer has no dispatch, acknowledgment, approval, or artifact-fetch action.

## Optional stream transport

Leaving transport unset preserves polling. A binding with "transport": "sse" requests a single event stream from the matching relay. After disconnect the reader resumes using Last-Event-ID. Messages still carry opaque event IDs, with no authority to approve or deliver. This candidate was tested on loopback with synthetic fixtures only. The historical pilot below does not establish that this option is enabled.

## Recover and roll back

- After a reader disconnect, reconnect with its saved cursor. The relay returns the next page. Replaying the same PR transition keeps one event per channel.
- After a failed GitHub delivery, reconcile against the dedicated PR by cursor or ask an authorized operator to redeliver the event. The relay can replay only events it stored. Keep independent PR polling for gaps before relay receipt.
- Keep the separate relay database when restarting or upgrading. A changed feed ID, cursor beyond the feed, or channel bound to a different PR requires reconciliation. The pilot holds up to 10,000 events per channel and returns 503 for a new event at capacity. Preserve the old feed and approve a new channel when rotating it.
- To roll back, remove the local status-notices.json binding. Stop the isolated relay and disable its repository webhook and dedicated proxy route if enabled. Preserve both databases and cursors. Continue checking the PR through the existing polling route. If rolling back the MCP build as well, restore the preceding installation files and restart its watcher. The preceding build ignores the additional SQLite tables.

Remote deployment requires explicit approval for server access, the dedicated directory and service account, limits and credentials, public HTTPS routing, repository webhook registration, and any production watcher installation or restart. Verify the target host's service term and maintenance window before approval.

## Verify locally

Run the synthetic tests with an isolated workspace and local relay.

    node --experimental-sqlite --test test/status-notices.test.mjs

The tests use two projects with same-named tasks. They cover invalid signatures, wrong repository and PR, reader isolation, duplicate delivery, a lost sender response, a lost reader response, redelivery after relay downtime, saved cursors after both databases reopen, and rejection after relay database replacement. The watcher and MCP handoff run through their normal CLIs. The test checks that their notification leaves the original boards and worker count unchanged.

The pilot run passed all 80 tests in the repository suite, including four status-notice tests. The standalone relay CLI also returned 401 for an unauthenticated read, 202 for a signed synthetic push, and one event for the authenticated read. These checks used loopback and synthetic data.

A separate private test repository and isolated MCP workspace also passed a live webhook check. An actual PR update reached the task as a pending check. GitHub redelivery kept one record. A second event waited while the local watcher was offline and appeared after both the relay and watcher restarted. The trial webhook was paused after verification. A separate Dot test subscription also woke on a real PR update. That subscription was paused after its check.
