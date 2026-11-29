# Three repairs from the independent review of `e95c925`

Only the three authorized `four-witness` / `delete-lineage` assertions were promoted to repairs. All three failed on a clean `e95c925` build, using unchanged copies and the isolated browser/SQLite fixtures. The corresponding repository regressions also went red before the repairs.

| Schedule | Baseline loss | Repaired outcome and regression |
|---|---|---|
| Reload a pending shared editor before fork publication, pull an independent edit to that fork, then change only the title. | The fork advanced from v2 to v3 with an empty body. | The writer projects its own checkpoint through the redirect's title and media-ID mapping. Only unchanged content permits adopting a newer acknowledged version. On divergence, the existing conflict-copy protocol saves the stale edit separately; it does not overwrite the independent fork body. `replica-consistency.spec.ts` checks both edits, the remote original and downloaded image bytes. Its uncontested control still checks **the same fork ID and attachment ID**. |
| Hold the first 201; after a matching DELETE(0) conflict but before DELETE(1), perform a legacy delete and recreate at the same UUID/v1 with a different creation ID. | The renewed DELETE removed the replacement. | A first-create retry sends `expectedCreateId` with its version. SQLite compares both in the transaction that would retire the ID and delete the note. On mismatch it does neither. The queue uses the lineage that survived the earlier round trip, not another update's mutation ID. `sync-delete-race.spec.ts` checks the replacement's ID, version and body, and then a successful legacy delete/recreate (no latent tombstone). Controls include matching first-create deletion and genuine v2 edits on either side of the first 409. |
| A stale editor queues later text plus a server-only image on a source that must be retired. | The image returned byte-identical HTTP 200 just before sync, but the fork had only a missing-image warning. | DELETE(0) can retire absence, not a live row. If matching v1 is found, prepare the fork while it is live. Fetch outside IDB, then recheck the mutation and retirement version in a write transaction. Commit fork, blobs, upload, redirects and separately dispatchable retirement together. `deleted-image-recovery.spec.ts` injects a 503 during preparation (source and queued edit survive), then interrupts the fork upload after retirement and reloads. The synced fork has the later title, original bytes and no warning. Its earlier test still covers true absence, retryable IDB read failure and a second available image. |

## Bounded checks

`docs/state-machines/check.sh` ran the actual `everystate@0.4.1` CLI on 17 modules / 61 configurations. **30 implementation configurations passed; 31 old-behavior controls exited 12 with the named invariant violation.**

- `ShareReload.KeepBothEdits`: one reload, fork and independent body edit; 22 distinct states. Blindly adopting the fork version violates preservation (20 states reached). The uncontested routing and media invariants remain separate.
- `FirstCreate.KeepDeleteIntent`: one initial PUT, optional v2 edit or legacy removal followed by same-ID foreign creation, and a conditional retry; 36 states. Comparing only version on retry violates foreign survival (32 states reached).
- `RecoveryBytes.KeepSourceBytes`: retirement changes remote availability. An initially server-only attachment must be durable with the later text when retirement succeeds; 12 states. Destroy-first violates the invariant (10 states reached). `RecoverText` separately checks confirmed absence and transient failure.

## Final verification

Production build, typecheck, lint and both Knip modes passed. **85/85 unit tests, 43/43 focused browser tests and 289/289 full Playwright tests** passed (full run: two workers, 11.2 minutes, no retries). The 43 focused cases cover `pull-rejection`, `deleted-image-recovery`, `pin-checkpoint`, `replica-consistency`, `transaction-ownership`, `update-recovery`, `sync-delete-race`, `note-autosave` and `audio-conflicts`.

On that build, **3/3 unchanged independent assertions** from this review and **5/5 applicable unchanged controls** from the preceding review passed. The preceding review's deliberately excluded old image-failure assertion is documented in [the previous report](REREVIEW-REPAIRS.md); its positive replacement ran here. Checksums for all supplied review evidence matched before and after replay.

## Reproduce

```sh
npm ci && npm run build
npm run typecheck && npm run lint && npm run knip && npm run knip:production
npm run test:unit
npx playwright test --workers=2 --reporter=list
OUT=$(mktemp -d) bash docs/state-machines/check.sh
```

For independent replay, copy the two review specs to a disposable `tests/e2e/`, link or copy this worktree's `tests/fixtures` and dependencies, and run Playwright from the built worktree using the copied `focused.config.ts`. The isolated fixtures launch temporary servers and use disposable SQLite and browser storage. No production data or services are required.

## Follow-ups explicitly outside this repair

1. **Established v1 delete vs. stale offline writer** (`outbox-review.spec.ts`): a later save can replace the queued delete and restore the original ID. Product intent for established notes needs resolution. No change to the v0-only checkpoint rule here.
2. **Malformed HTTP 409 during delete** (same probe): an invalid error body can clear the outbox and report Synced instead of a retryable protocol error. Not repaired or reclassified as a valid mismatch.

## Limits

Explicit conflict handling can create another note when edits diverge; this is not a general text merge. The server cannot enforce an identity condition omitted by an already-dispatched old client. Old ambiguous lineage is not proof: a mismatch keeps the live row. Missing bytes cannot be reconstructed when neither device nor server has them; transient failures need a successful retry. The media guarantee covers recoverable bytes before this queued retirement, not an independent delete that already destroyed the only copy. A page reload is not a disk-eviction or power-loss test. The finite models do not prove liveness or unbounded concurrency.
