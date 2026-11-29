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
check ClearDevice signout 0 NoUnsyncedLoss 'RecheckDebt = TRUE'
check ClearDevice legacy-signout 12 NoUnsyncedLoss 'RecheckDebt = FALSE'
check Pull list 0 NoRollback 'UseFence = TRUE'
check Pull legacy-list 12 NoRollback 'UseFence = FALSE'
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
check ShareReload replay 0 OneShareOneNote 'UseReceipt = TRUE'
check ShareReload legacy-replay 12 OneShareOneNote 'UseReceipt = FALSE'
check UpdateFallback update 0 CanRecover 'ReleaseOnOffline = TRUE'
check UpdateFallback legacy-update 12 CanRecover 'ReleaseOnOffline = FALSE'
check EmptyUpload empty-put 0 Stored 'AcceptCheckpoint = TRUE'
check EmptyUpload legacy-empty-put 12 Stored 'AcceptCheckpoint = FALSE'
check OrderDelivery reversed-requests 0 KeepMove 'Stamped = TRUE'
check OrderDelivery legacy-reversed 12 KeepMove 'Stamped = FALSE'
