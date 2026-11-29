---------------------------- MODULE EmptyUpload ----------------------------
\* One draft, durable first checkpoint, one clear, one first-upload attempt.
CONSTANT AcceptCheckpoint
VARIABLES local, server, tried
vars == <<local,server,tried>>
Init == /\ local = "draft" /\ server = "absent" /\ tried = FALSE
Write == /\ local = "draft" /\ local' = "text" /\ UNCHANGED <<server,tried>>
Clear == /\ local = "text" /\ local' = "empty" /\ UNCHANGED <<server,tried>>
FirstPut == /\ local # "draft" /\ ~tried /\ tried' = TRUE
            /\ server' = (IF local = "text" \/ AcceptCheckpoint THEN local ELSE "absent") /\ UNCHANGED local
Next == Write \/ Clear \/ FirstPut \/ UNCHANGED vars
Stored == tried => server # "absent"
=============================================================================
