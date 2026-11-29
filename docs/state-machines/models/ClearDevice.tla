---------------------------- MODULE ClearDevice ----------------------------
\* A's editor is clean; B can commit one never-uploaded note. From the
\* initiating tab's perspective, logout and clearing are separate I/O steps.
CONSTANT RecheckDebt
VARIABLES step, row, wrote
vars == <<step,row,wrote>>
Init == /\ step = "open" /\ row = FALSE /\ wrote = FALSE
Check == /\ step = "open" /\ ~row /\ step' = "awaitLogout" /\ UNCHANGED <<row,wrote>>
CommitB == /\ ~wrote /\ wrote' = TRUE /\ row' = TRUE /\ UNCHANGED step
Clear == /\ step = "awaitLogout" /\ step' = "gate" /\ row' = (IF RecheckDebt THEN row ELSE FALSE) /\ UNCHANGED wrote
Next == Check \/ CommitB \/ Clear \/ UNCHANGED vars
NoUnsyncedLoss == wrote => row
=============================================================================
