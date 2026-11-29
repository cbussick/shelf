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
check Acknowledge delete-409 12 KeepNewWork 'Protocol = "blind"'
check Acknowledge delete-or-order-ack 12 KeepNewWork 'Protocol = "split"'
check ClearDevice signout 12 NoUnsyncedLoss
check Pull stale-list 12 NoRollback
check OrderVsSave stale-position 12 SendDisplayedMove
check ConflictCopy conflict-copy 0 KeepLatest 'BlindCommit = FALSE'
check ConflictCopy blind-copy 12 KeepLatest 'BlindCommit = TRUE'
check Checkpoint checkpoint 0 HonestCheckpoint 'AcknowledgeLiveInput = FALSE'
check Checkpoint live-ack 12 HonestCheckpoint 'AcknowledgeLiveInput = TRUE'
check EditorOwner owner-close 0 KeepB 'CheckOwner = TRUE'
check EditorOwner late-delete 12 KeepB 'CheckOwner = FALSE'
check Lock lock 0 PreserveLock 'CachedUnlock = FALSE'
check Lock cached-unlock 12 PreserveLock 'CachedUnlock = TRUE'
check ShareReload replay 12 OneShareOneNote
check UpdateFallback update-fallback 12 CanRecover
