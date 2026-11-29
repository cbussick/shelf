---------------------------- MODULE ClearDevice ----------------------------
\* A's editor is clean; B can commit one never-uploaded note. From the
\* initiating tab's perspective, logout and clearing are separate I/O steps.
VARIABLES step, row, wrote
vars == <<step,row,wrote>>
Init == /\ step = "open" /\ row = FALSE /\ wrote = FALSE
Check == /\ step = "open" /\ ~row /\ step' = "awaitLogout" /\ UNCHANGED <<row,wrote>>
CommitB == /\ ~wrote /\ step # "gate" /\ wrote' = TRUE /\ row' = TRUE /\ UNCHANGED step
Clear == /\ step = "awaitLogout" /\ step' = "gate" /\ row' = FALSE /\ UNCHANGED wrote
Next == Check \/ CommitB \/ Clear \/ UNCHANGED vars
NoUnsyncedLoss == wrote => row
=============================================================================
