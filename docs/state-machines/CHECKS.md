# Replica consistency: repair results at `63b36b6`

**Follow-up:** see [the six independent review repairs](REVIEW-REPAIRS.md) for the subsequent pull, sign-out, create/delete, queue migration, share fork and order atomicity results. Counts and protocol descriptions below are the earlier checkpoint.

The [inventory](README.md) and [baseline](BASELINE.md) describe the original 26-machine audit. At `888d9dc` its eleven opt-in witnesses asserted failures. At `f4e4bbd` all eleven instead assert desired behavior and **all eleven failed** against that product build. Those tests now run in the ordinary suite. The existing Pin regressions remain. No production data is needed.

## Outcomes

`R` = `tests/e2e/replica-consistency.spec.ts`; `T` = `tests/e2e/transaction-ownership.spec.ts`; `U` = `tests/e2e/update-recovery.spec.ts`. The first four repairs passed with both Pin tests at `f9b8b05`; the next three passed in the cumulative nine-test selection at `1fa9249`. All eleven plus both Pin tests passed at `5d00c5d`. The column on the right is **distinct states visited: fixed / negative control** (exit 0 / invariant violation, exit 12), not the number of implementation schedules tested.

| # | Regression: failure before → checked outcome after | Bounded model (fixed / old) |
|---|---|---|
| 1 | **R Sign-out.** B's offline checkpoint disappeared. Clear now checks outbox and order in the destructive transaction after logout. If debt appeared, keep data and require sign-in; the test signs back in and reads the new note on the server. | `ClearDevice`: one logout, one B checkpoint before or after clear, `NoUnsyncedLoss` **6/6** |
| 2 | **T Delete 204.** The split read/clear erased B's save. The reply removes only its mutation in one transaction. A stale editor's replacement survives and syncs as a conflict copy. | `Acknowledge`: one slot, two tokens, `KeepNewWork` **4/8** |
| 3 | **R Delete 409.** A blind clear dropped newer text. The same atomic check now preserves it; the remote original and the local conflict copy both reach the board and server. | `Acknowledge` **4/4**, blind control |
| 4 | **T Color.** A board action wrote back a stale title. Pin and Color now change only their own field of the current row while enqueueing. The test queues a competing IDB checkpoint immediately before the write and verifies new title + intended color after sync. | `PinVsEdit`: one field intent and one edit or delete, `Preserve` **12/9** |
| 5 | **R Stale list.** A delayed list rolled back an already-acknowledged edit. Each request claims a shared ticket; later requests, acknowledgements and device clearing invalidate it. The merge checks it alongside pending debt. The test opens the newer durable row. | `Pull`: one request, edit and upload, `NoRollback` **11/10** |
| 6 | **R Content ack vs move.** A save response restored its send-time position. It now keeps the position read inside the acknowledgement transaction. The server ends with the displayed move. | `OrderVsSave`: two notes, one move/reply/order send, `SendDisplayedMove` **5/6** |
| 7 | **T Order ack.** A reply deleted the next reorder token. Checking and clearing now share one transaction. The newer order is uploaded, not just displayed optimistically. | `Acknowledge` **4/8**, split control |
| 8 | **T Editor owner.** Completing a board delete closed another editor. Only the matching editor's status/key is reset; an unrelated editor stays open, accepts text and syncs it. | `EditorOwner`: one open, one completion, `KeepB` **4/4** |
| 9 | **R Cleared before first PUT.** A committed v0 note got HTTP 400. Uploads from durable rows identify themselves as checkpointed; a cleared note gets 201 and persists empty. An untouched empty draft still makes no row. | `EmptyUpload`: draft, first checkpoint, one clear and first send, `Stored` **6/5** |
| 10 | **R Share reload.** Reload before Close imported twice. The first note and its share receipt commit together; replay of a still-staged share opens the same saved note. Verify a later edit and the original note and image IDs on the server. | `ShareReload`: one staged ID, one reload, optional Close, `OneShareOneNote` **6/8** |
| 11 | **U Update recovery.** With a legacy worker ignoring activation, the offline fallback stranded Refresh. It now releases the attempt; after reconnect the user can explicitly retry and reload. Each worker test varies only its private served build. | `UpdateFallback`: one controller, ignored activation, arbitrary network flips, timer and retry, `CanRecover` **8/8** |

The IDB barriers control event delivery, not the product's transaction semantics. For split acknowledgements B writes after the ownership read. For fixed acknowledgements B can instead write after commit but before completion is delivered. The Color test uses an injected, atomic notes/outbox checkpoint to hit the last legal slot before the Color write. The original UI-only browser characterization remains in the historical commit. A delayed response or IDB event establishes a possible order, not its frequency.

## Fresh bounded pass: combine move, reply, pull and delivery

At `1fa9249` the delayed list was fenced even for **absence**. Additional two-tab regressions on the completed repair build confirm that neither a newly acknowledged create nor a newly acknowledged delete can be undone by a held list. Then invert *request* delivery instead of reply delivery: A queues BAC, B queues and uploads ACB, and A's request reaches SQLite last. With the eleven repairs already present the server still finished **BAC**. The positive regression failed at `e9d645c`. This is distinct from comparing the local queue token after a response.

At `15ce859` each new reorder advances a per-replica revision in the transaction assigning positions. The sending tab snapshots the token, stamp and positions together. SQLite records the highest accepted revision for that replica in the transaction applying the order, and ignores duplicate/older requests. Other devices do not share this clock. A failed order validation does not advance the clock; unstamped older clients retain the original semantics. The reversed-delivery browser regression now finishes **ACB**. The extra `OrderDelivery` model checks two same-device intents, two independent request/reply pairs, one GET/merge, and zero or one pending token; `KeepMove` requires both local intent preservation and no rollback of the second accepted order. **63 states pass; the arrival-order control violates it after visiting 33.**

## Replay

```sh
npm run build
npm run typecheck && npm run lint && npm run knip && npm run knip:production
npm run test:unit
npx playwright test pin-checkpoint replica-consistency transaction-ownership update-recovery --workers=2 --reporter=list
npx playwright test --workers=2 --reporter=list
OUT=$(mktemp -d) bash docs/state-machines/check.sh
```

Do not rebuild while serving browser tests. The runner defaults to `npm exec --yes --package=everystate@0.4.1 -- everystate`; for an installed copy set `EVERYSTATE=/absolute/path/to/node_modules/.bin/everystate`. It checks the banner, writes every cfg and log under `OUT`, and runs `everystate -workers 1 -config <tag>.cfg <Module>.tla`. A control must violate the named invariant, not merely exit nonzero. The final model suite used the installed Matt Carey npm CLI: **13 modules, 33 configs: 18 passing implementation configurations and 15 deliberately failing controls.** The original Pin, conflict-copy, checkpoint, guarded-close and lock checks retain their properties and sensitivity controls.

## Final verification

With all repairs present: production build, typecheck, lint, both Knip modes and **85/85 unit tests passed**. The full repository Playwright run (`--workers=2`, including its build) passed **272/272** tests in 8.5 minutes, without retries. The separate focused replay passed **16/16**: the two Pin regressions, eleven promoted cases and three fresh interaction cases. The 18 positive model configs all exited 0; only the 15 named controls exited 12. The first full-suite attempt during development was interrupted for the request-delivery repair; these counts are from a clean final suite, not combined partial runs.

## Limits and leads, not additional confirmed loss cases

Checks cover specified finite interleavings, real local IndexedDB/SQLite and Chromium with injected delays. They do not establish liveness under indefinite disconnection, crash or eviction durability, arbitrary numbers of writers, compatibility guarantees for a mixed fleet, or OS-level share/capture behavior. The order model does not decide which independent *devices* should win simultaneous moves. Clock rows and share receipts are small durable metadata, not a tested long-term retention policy. The original audit's generic delete-conflict toast and retry wording remain separate UX leads, not proof of another lost mutation. This is not a security audit.
