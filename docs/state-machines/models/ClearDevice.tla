---------------------------- MODULE ClearDevice ----------------------------
\* One same-tab typing attempt, one cross-tab durable checkpoint. Typing has
\* not reached autosave; a successful logout unmounts the initiating editor.
CONSTANT Protocol
VARIABLES step, row, wrote, typed, dirty
vars == <<step,row,wrote,typed,dirty>>
Init == /\ step = "open" /\ row = FALSE /\ wrote = FALSE /\ typed = FALSE /\ dirty = FALSE
Check == /\ step = "open" /\ ~row /\ ~dirty /\ step' = "awaitLogout" /\ UNCHANGED <<row,wrote,typed,dirty>>
TypeA == /\ ~typed /\ (step = "open" \/ (Protocol = "allowTyping" /\ step = "awaitLogout"))
         /\ typed' = TRUE /\ dirty' = TRUE /\ UNCHANGED <<row,wrote,step>>
CommitB == /\ ~wrote /\ wrote' = TRUE /\ row' = TRUE /\ UNCHANGED <<step,dirty,typed>>
Clear == /\ step = "awaitLogout" /\ step' = "gate" /\ dirty' = FALSE /\ row' = (Protocol # "blindClear" /\ row) /\ UNCHANGED <<wrote,typed>>
Next == Check \/ TypeA \/ CommitB \/ Clear \/ UNCHANGED vars
NoUnsyncedLoss == wrote => row
NoLostTyping == typed => dirty
=============================================================================
