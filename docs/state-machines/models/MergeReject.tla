----------------------------- MODULE MergeReject -----------------------------
\* Held generation with one changed remote row, one reference to reclaim and
\* a second local row that can fail validation. A successful retry is explicit.
CONSTANT ValidateFirst
VARIABLES valid, phase, row, bytes, generation
vars == <<valid,phase,row,bytes,generation>>
Init == /\ valid \in BOOLEAN /\ phase = "ready" /\ row = 1 /\ bytes = TRUE /\ generation = "active"
Merge == /\ phase = "ready" /\ UNCHANGED valid
         /\ phase' = (IF valid THEN "success" ELSE "rejected")
         /\ row' = (IF valid \/ ~ValidateFirst THEN 2 ELSE row)
         /\ bytes' = (IF valid \/ ~ValidateFirst THEN FALSE ELSE bytes)
         /\ generation' = (IF valid THEN "completed" ELSE generation)
Repair == /\ phase = "rejected" /\ valid' = TRUE /\ phase' = "ready" /\ UNCHANGED <<row,bytes,generation>>
Next == Merge \/ Repair \/ UNCHANGED vars
AtomicMerge == /\ (phase = "rejected" => row = 1 /\ bytes /\ generation = "active")
               /\ (phase = "success" => row = 2 /\ ~bytes /\ generation = "completed")
=============================================================================
