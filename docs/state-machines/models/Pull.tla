-------------------------------- MODULE Pull --------------------------------
\* db initially hasn't seen server v1. One edit/ack and a competing failed
\* list can race the successful list. Retry at most once on a real fence.
CONSTANT Protocol
VARIABLES valid, db, server, pending, list, phase, edited, failedB, retried
vars == <<valid,db,server,pending,list,phase,edited,failedB,retried>>
Init == /\ valid = FALSE /\ db = 0 /\ server = 1 /\ pending = FALSE /\ list = 0 /\ phase = "idle"
        /\ edited = FALSE /\ failedB = FALSE /\ retried = FALSE
Fetch == /\ phase = "idle" /\ valid' = TRUE /\ phase' = "merging" /\ list' = server
         /\ UNCHANGED <<db,server,pending,edited,failedB,retried>>
FailedReadB == /\ ~failedB /\ phase = "merging" /\ failedB' = TRUE
               /\ valid' = (IF Protocol = "ticket" THEN FALSE ELSE valid)
               /\ UNCHANGED <<db,server,pending,list,phase,edited,retried>>
Edit == /\ ~edited /\ edited' = TRUE /\ pending' = TRUE /\ db' = 2 /\ UNCHANGED <<valid,phase,server,list,failedB,retried>>
Upload == /\ pending /\ valid' = FALSE /\ pending' = FALSE /\ server' = db /\ UNCHANGED <<phase,list,db,edited,failedB,retried>>
Merge == /\ phase = "merging" /\ UNCHANGED <<valid,server,pending,list,edited,failedB>>
         /\ IF valid \/ Protocol = "noFence" THEN /\ phase' = "done" /\ db' = (IF pending THEN db ELSE list) /\ UNCHANGED retried
            ELSE /\ UNCHANGED db /\ retried' = TRUE
                 /\ phase' = (IF Protocol = "ticket" THEN "done" ELSE IF retried THEN "error" ELSE "idle")
Next == Fetch \/ FailedReadB \/ Edit \/ Upload \/ Merge \/ UNCHANGED vars
NoRollback == edited => db = 2
HonestSync == (phase = "done" /\ ~pending) => db = server
=============================================================================
