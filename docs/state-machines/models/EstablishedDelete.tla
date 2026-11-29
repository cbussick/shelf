--------------------------- MODULE EstablishedDelete ---------------------------
\* One established v1, its queued delete, one stale editor, one optional
\* remote update, and one unrecognized 409. No assumption that a retry runs.
CONSTANT Protocol
VARIABLES server, slot, edited, fork, uploaded, bad, remote
vars == <<server,slot,edited,fork,uploaded,bad,remote>>
Init == /\ server = "v1" /\ slot = "delete" /\ edited = FALSE /\ fork = FALSE
        /\ uploaded = FALSE /\ bad = FALSE /\ remote = FALSE
Edit == /\ slot = "delete" /\ ~edited /\ edited' = TRUE
        /\ slot' = (IF Protocol = "overwriteDelete" THEN "saveOnly" ELSE "both")
        /\ UNCHANGED <<server,fork,uploaded,bad,remote>>
Stage == /\ slot = "both" /\ slot' = "delete" /\ fork' = TRUE
         /\ UNCHANGED <<server,edited,uploaded,bad,remote>>
Upload == /\ fork /\ ~uploaded /\ uploaded' = TRUE /\ UNCHANGED <<server,slot,edited,fork,bad,remote>>
RemoteEdit == /\ ~remote /\ server = "v1" /\ server' = "v2" /\ remote' = TRUE
              /\ UNCHANGED <<slot,edited,fork,uploaded,bad>>
\* In particular the malformed reply can arrive without any server mutation.
BadReply == /\ slot = "delete" /\ ~bad /\ bad' = TRUE
            /\ slot' = (IF Protocol = "ackBadReply" THEN "none" ELSE slot)
            /\ UNCHANGED <<server,edited,fork,uploaded,remote>>
Finish == /\ slot = "delete" /\ slot' = "none"
          /\ server' = (IF server = "v1" THEN "absent" ELSE server)
          /\ UNCHANGED <<edited,fork,uploaded,bad,remote>>
Next == Edit \/ Stage \/ Upload \/ RemoteEdit \/ BadReply \/ Finish \/ UNCHANGED vars
KeepBothIntents == /\ (server = "v1" => slot \in {"delete", "both"})
                   /\ (edited => fork \/ slot \in {"both", "saveOnly"})
                   /\ (remote => server = "v2")
=============================================================================
