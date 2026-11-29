#!/usr/bin/env bash
# Run from anywhere. OUT must be a fresh directory; traces/configs remain there.
set -euo pipefail
models=$(cd "$(dirname "$0")/models" && pwd)
out=${OUT:-$(mktemp -d)}
mkdir -p "$out"
if [[ -n $(ls -A "$out") ]]; then echo "Use an empty OUT directory" >&2; exit 1; fi
cli=(npm exec --yes --package=everystate@0.4.1 -- everystate)
if [[ -n ${EVERYSTATE:-} ]]; then cli=("$EVERYSTATE"); fi
banner=$("${cli[@]}" --help 2>&1); [[ $banner == *'everystate 0.4.1'* ]] || { echo "Wrong checker" >&2; exit 1; }
printf 'Traces and configs: %s\n' "$out"
check() {
  local model=$1 tag=$2 expected=$3 inv=$4 param=${5:-} rc=0
  local cfg="$out/$tag.cfg" log="$out/$tag.log"
  if [[ $tag == pin ]]; then cp "$models/PinVsEdit.cfg" "$cfg"; else
    { if [[ -n $param ]]; then printf 'CONSTANT %s\n' "$param"; fi; printf 'INIT Init\nNEXT Next\nINVARIANT %s\n' "$inv"; } > "$cfg"
  fi
  "${cli[@]}" -workers 1 -config "$cfg" "$models/$model.tla" > "$log" 2>&1 || rc=$?
  printf '%-20s exit=%s  ' "$tag" "$rc"; grep 'distinct states found' "$log" || true
  if [[ $rc != "$expected" ]] || { [[ $rc == 12 ]] && ! grep -Fq "Invariant $inv is violated" "$log"; }; then
    tail -20 "$log" >&2; exit 1
  fi
}
check PinVsEdit pin 0 Preserve
check PinVsEdit snapshot-pin 12 Preserve 'SnapshotPin = TRUE'
check Acknowledge save-ack 0 KeepNewWork 'Protocol = "atomic"'
check Acknowledge delete-204 0 KeepNewWork 'Protocol = "atomic"'
check Acknowledge delete-409 0 KeepNewWork 'Protocol = "atomic"'
check Acknowledge order-ack 0 KeepNewWork 'Protocol = "atomic"'
check Acknowledge legacy-delete-409 12 KeepNewWork 'Protocol = "blind"'
check Acknowledge legacy-split-ack 12 KeepNewWork 'Protocol = "split"'
check ClearDevice signout 0 NoUnsyncedLoss 'Protocol = "current"'
check ClearDevice legacy-signout 12 NoUnsyncedLoss 'Protocol = "blindClear"'
check ClearDevice logout-admission 0 NoLostTyping 'Protocol = "current"'
check ClearDevice logout-allows-edit 12 NoLostTyping 'Protocol = "allowTyping"'
check Pull list 0 NoRollback 'Protocol = "current"'
check Pull legacy-list 12 NoRollback 'Protocol = "noFence"'
check Pull honest-pull 0 HonestSync 'Protocol = "current"'
check Pull failed-read-ticket 12 HonestSync 'Protocol = "ticket"'
check OrderVsSave position 0 SendDisplayedMove 'KeepPosition = TRUE'
check OrderVsSave legacy-position 12 SendDisplayedMove 'KeepPosition = FALSE'
# Pin's Boolean abstracts one field changing from its prior to its intended value.
check PinVsEdit color 0 Preserve 'SnapshotPin = FALSE'
check PinVsEdit legacy-color 12 Preserve 'SnapshotPin = TRUE'
check ConflictCopy conflict-copy 0 KeepLatest 'BlindCommit = FALSE'
check ConflictCopy blind-copy 12 KeepLatest 'BlindCommit = TRUE'
check Checkpoint checkpoint 0 HonestCheckpoint 'AcknowledgeLiveInput = FALSE'
check Checkpoint live-ack 12 HonestCheckpoint 'AcknowledgeLiveInput = TRUE'
check EditorOwner owner-close 0 KeepB 'CheckOwner = TRUE'
check EditorOwner owner-delete 0 KeepB 'CheckOwner = TRUE'
check EditorOwner legacy-delete-close 12 KeepB 'CheckOwner = FALSE'
check Lock lock 0 PreserveLock 'CachedUnlock = FALSE'
check Lock cached-unlock 12 PreserveLock 'CachedUnlock = TRUE'
check ShareReload replay 0 OneShareOneNote 'Protocol = "current"'
check ShareReload legacy-replay 12 OneShareOneNote 'Protocol = "noReceipt"'
check ShareReload share-fork 0 FollowLocalFork 'Protocol = "current"'
check ShareReload stale-receipt 12 FollowLocalFork 'Protocol = "oldReceipt"'
check UpdateFallback update 0 CanRecover 'ReleaseOnOffline = TRUE'
check UpdateFallback legacy-update 12 CanRecover 'ReleaseOnOffline = FALSE'
check EmptyUpload empty-put 0 Stored 'AcceptCheckpoint = TRUE'
check EmptyUpload legacy-empty-put 12 Stored 'AcceptCheckpoint = FALSE'
check OrderDelivery reversed-requests 0 KeepMove 'Protocol = "current"'
check OrderDelivery legacy-reversed 12 KeepMove 'Protocol = "arrival"'
check OrderDelivery upgrade-order 0 KeepMove 'Protocol = "migrate"'
check OrderDelivery unstamped-upgrade 12 KeepMove 'Protocol = "noMigration"'
check OrderValidation invalid-clock 0 AtomicMove 'ValidateFirst = TRUE'
check OrderValidation partial-order 12 AtomicMove 'ValidateFirst = FALSE'
check FirstCreate retired-create 0 NoResurrection 'Protocol = "current"'
check FirstCreate absent-only 12 NoResurrection 'Protocol = "noRetire"'
check FirstCreate owned-creation 0 KeepDeleteIntent 'Protocol = "current"'
check FirstCreate dropped-intent 12 KeepDeleteIntent 'Protocol = "drop409"'
check FirstCreate replaced-debt 12 KeepDeleteIntent 'Protocol = "replaceDebt"'
check FirstCreate version-only-retry 12 KeepDeleteIntent 'Protocol = "versionOnly"'
check FirstCreate force-delete 12 KeepDeleteIntent 'Protocol = "force"'
check FirstCreate rejected-absence 12 KeepDeleteIntent 'Protocol = "rejectAbsent"'
check EstablishedDelete established-delete 0 KeepBothIntents 'Protocol = "current"'
check EstablishedDelete stale-writer-cancels 12 KeepBothIntents 'Protocol = "overwriteDelete"'
check EstablishedDelete malformed-delete-ack 12 KeepBothIntents 'Protocol = "ackBadReply"'
check RecoveryBytes repair-bytes 0 RecoverText 'Protocol = "current"'
check RecoveryBytes stage-source 0 KeepSourceBytes 'Protocol = "current"'
check RecoveryBytes destroy-source 12 KeepSourceBytes 'Protocol = "deleteFirst"'
check RecoveryBytes require-local 12 RecoverText 'Protocol = "requireLocal"'
check RecoveryBytes omit-on-error 12 RecoverText 'Protocol = "omitOnError"'
check ShareReload writable-fork 0 SameWritableFork 'Protocol = "current"'
check ShareReload fork-baseline 0 KeepBothEdits 'Protocol = "current"'
check ShareReload blind-version 12 KeepBothEdits 'Protocol = "blindVersion"'
check ShareReload session-only 12 SameWritableFork 'Protocol = "sessionOnly"'
check ShareReload absent-fork 0 FreshIfGone 'Protocol = "current"'
check ShareReload v0-conflict 12 FreshIfGone 'Protocol = "forceV0"'
check ShareReload projected-edit 0 KeepProjectedEdit 'Protocol = "current"'
check ShareReload skip-warning 12 KeepProjectedEdit 'Protocol = "skipNotice"'
check ShareReload lose-warning 12 KeepProjectedEdit 'Protocol = "dropNotice"'
check RecoveryBytes dispatched-media 0 InFlightHandoff 'Protocol = "current"'
check RecoveryBytes last-check-only 12 InFlightHandoff 'Protocol = "lastCheckOnly"'
check MergeReject atomic-merge 0 AtomicMerge 'ValidateFirst = TRUE'
check MergeReject partial-merge 12 AtomicMerge 'ValidateFirst = FALSE'
