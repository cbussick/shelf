# Replaying the Shelf state checks

Scope: the local-first Shelf implementation at `936100a` (base `b23a7f7`), not an abstract redesign. The Pin fix, normal regression, and fixed model are one commit. The remaining material is an audit, **not fixes**. [Coverage checklist](README.md). No production sessions, notes, or filesystem paths needed.

## Commands

From the worktree root, with the repo's Node, npm dependencies and Playwright browsers installed:

```sh
npm run typecheck && npm run lint && npm run knip && npm run knip:production
npm run test:unit
npx playwright test pin-checkpoint note-context-color --reporter=list
npx playwright test --workers=2 --reporter=list       # repository global setup builds the app
bash docs/state-machines/check.sh                    # npm exec --yes --package=everystate@0.4.1
npm run build                                        # if no current build
npx playwright test -c docs/state-machines/probes/playwright.config.ts --reporter=list
```

The TLA+ runner checks the CLI banner. `EVERYSTATE=/absolute/path/to/node_modules/.bin/everystate` uses an already-installed **npm** CLI (the option used here); `OUT=/new/empty/dir` retains every generated config and full trace. Each invocation is `everystate -workers 1 -config <tag>.cfg models/<Module>.tla`. `check.sh` checks both the exit code and the *name* of the violated invariant, not just whether a process failed. It returns success when all expected outcomes were observed, **including known violations**. The fixed Pin config is checked in. The other configs are deliberately small and generated visibly by the runner. No random runs, depth cutoffs, or liveness claims. Stuttering is allowed: a paused browser need not make progress.

## Formal runs

Each is finite breadth-first search in Matt Carey's **everystate 0.4.1**. Counts are **distinct states visited**, not test cases; a violation stops the search early. Each passing policy has a negative control using the same transitions, bounds and invariant. Some controls are themselves real protocols elsewhere in Shelf, NOT accusations that the passing implementation has that fault.

| Module / property | Bound and correspondence to code | Actual result and sensitivity |
|---|---|---|
| `PinVsEdit` / `Preserve` | One initial synced unpinned row, one retained menu snapshot, one Pin, one edit **or** delete in tab B; shared device offline. A Pin owns only the flag; missing must stay missing including delete debt. | Fixed transaction: **0 / 12**. Legacy full-snapshot write: **12 / 9**; open → edit → pin restores old text. Checking a copy of the model with the legacy policy also gave exit 12. The model stops at local persistence; real regression continues through reconnect. |
| `Acknowledge` / `KeepNewWork` | One reply for token 1, one replacement with token 2, one queue slot. Only tests ownership of removing that slot, not payload/version or transmission. Applies to save/delete responses and order tokens. | Atomic compare/clear (save): **0 / 4**. Blind clear (delete 409): **12 / 4**, replace → reply. Split read/clear (delete 204, order ack): **12 / 8**, read → replace → reply. All three failing paths replayed. |
| `ClearDevice` / `NoUnsyncedLoss` | Two tabs, A clean, no initial debt, one normally completed logout, one B checkpoint unsent to server. Distinct empty-count and clear transactions. | **12 / 6**: A checks empty → B commits → A clears. Replayed with a delayed *real* logout response and B offline. |
| `Pull` / `NoRollback` | One GET list, existing note at v1, B commits one v2 edit and syncs; pending-check and merge are atomic; network response can be old. Ignores UI snapshots. | **12 / 10**: fetch v1 → edit → acknowledge v2 → merge v1 when no debt remains. Real stale local display after sync; server still v2, **not** proven permanent loss. |
| `OrderVsSave` / `SendDisplayedMove` | Two notes A(-2), B(-1), one already-sent PUT for A, one move assigning B(0), A(1), one order upload after reply. Exact content mutation hasn't changed. | **12 / 6**: move → PUT reply restores A(-2) → send AB instead of BA. Replayed end to end. |
| `ConflictCopy` / `KeepLatest` | One text edit with a 409, at most one further edit before/during/after copy, one session + redirect, mutation IDs abstract payload revisions. Preparation yields; publish rechecks; if stale it retries. | **0 / 7**. Omit the commit-time check: **12 / 7**. Complements (doesn't model) real stable-media ID, recursive redirect, missing-byte and tombstone tests. |
| `Checkpoint` / `HonestCheckpoint` | One local writer, revisions 0, 1, 2, one optional failure/retry, at most one in-flight capture. The saved key must identify the durable revision. | **0 / 19**. Acknowledge live input rather than captured input: **12 / 11**. Revert-to-original, timers, actual native-editor capture, stop and reentrant flush are tested in code instead. |
| `EditorOwner` / `KeepB` | One pending completion for A, one admission of B. Completion may not dismiss unrelated B. | Key-checked close: **0 / 4**. Current unconditional `deleted` transition: **12 / 4**. Real board-delete completion dismissed an editor for B. Probe does not assert byte loss. |
| `Lock` / `PreserveLock` | Single mounted workspace, one recorder, permission pending/ready/recording/preview, repeated observations/expiry/confirmed login in a finite graph. Recording stops are collapsed to their settled phase; no timing assertion about a native callback. | **0 / 7**. Permit a cached observation to unlock: **12 / 6**. Real tests cover expiry with capture in progress or preview retained. |
| `ShareReload` / `OneShareOneNote` | One staged unexpired ID, one reload, one checkpoint per mount, optional close consumes staging. No expiry or user requesting a second share. At-most-once is a consistency expectation, not an API guarantee. | **12 / 8**: checkpoint → reload → checkpoint. Same image produced two notes via the real service worker and API. |

## Implementation witnesses and interpretation

`probes/` is a separate, opt-in Playwright project. Its assertions **characterize** current failures; don't turn them into permanent product requirements. A future fix should invalidate the relevant witness and replace it with a positive regression. The ordinary tests live under `tests/`. All probes use the repo's isolated server/SQLite + real browser fixture. `observations.spec.ts` delays real HTTP responses or blocks connectivity. `interleavings.spec.ts` widens a narrower, legal gap: a real readonly IDB request has produced its result; postpone delivering its success to the reader while actual writes from the UI complete. Neither probe writes synthetic note records, forges version errors, or edits Shelf code. This establishes possible behavior, not incidence on a normal device.

| Priority / finding other than the fixed Pin | Checked behavior | Suggested correction (not applied) |
|---|---|---|
| Data loss: clear after sign-out check | `observations`: clean A gets logout past its guard; B finishes a new offline checkpoint and closes before A processes the logout reply; sign-in and sync show no local or remote note. When B uploaded before logout instead, there was **no loss**. | Coordinate sign-out across tabs. Fence new commits and check durable work under that same fence before clearing; preserve pending data and offer recovery if state changed. |
| Data loss: stale delete 409 | `observations`: actual server v2 rejects A's v1 delete. Before the reply, B closes with a new checkpoint of that note. A clears B's outbox by ID and pulls the remote title instead, no copy. | Compare the delete's mutation ID and clear atomically, not by note ID. Decide separately what a still-open editor should do if another tab deleted its note. |
| Data loss: delete 204 / order-token acknowledgement | `interleavings`: after a successful DELETE and its ownership read, B saves; A clears B's save, then pulls an empty server list. Separately, after successful order PUT and token read, B reorders; A clears B's new token and pulls its own old order. | One read-write transaction per compare-and-clear (both paths). A request that no longer owns the key must leave the new work pending. |
| Data loss: board Color | `interleavings`: A *does* reread, but its read and write are separate. B commits a new title after A's read; A applies color and syncs old title + new color. Same stale-snapshot mechanism as Pin, narrower window. | Set color by ID on the latest row inside the enqueue transaction. Do not revive an absent row. |
| Wrong order: content ACK vs move | `observations`: reordered BA is visible locally during A's outstanding save. After its reply and order sync, server has AB. Different race from clearing a stale order token. | Apply content ACK without replacing independently owned position; verify the actual order payload. |
| Stale local replica: pull vs acknowledged save | `observations`: after B syncs new text (title field), A finishes an older GET and opens the old title; server retains new title. | Reject stale incoming versions. Also fence list/removal by generation: absence has no per-note version to compare. |
| Unexpected close: delete vs open | `interleavings`: while A's board deletion awaits a local overview read, opening B succeeds; A's completion closes B. B's existing persisted row survives. Losing typed-but-not-checkpointed bytes is a risk, not measured here. | Target completion to the owning editor key/ID; don't reset someone else's dirty/status state. |
| Pending note cannot upload | `observations`: checkpoint a new title while offline, clear it before *any* upload. Local note remains; first real PUT returns **400** and the card shows Sync failed. Emptying an already server-synced note works. | Reconcile the local “committed” rule with the server “new nonempty” rule; agree semantics for v0 clears rather than silently deleting user data. |
| Duplicate share | `observations`: wait for Saved, reload the same share URL before Close; server lists two `once.jpg` notes. Staging is consumed on close, not on first commit. | Give the staged share a stable destination note ID and idempotent consumption/recovery across the two databases. |

The generic conflict toast also describes a rejected **delete** as keeping both versions; that branch didn't create a copy. Per-note errors clear at online retry start while global detail can persist through retry. These are code/UI wording distinctions, not evidence of more lost edits. No additional behavior changes were made.
