-------------------------------- MODULE Pull --------------------------------
\* Two tabs, shared IDB, one row. A receives a list, B edits and uploads.
CONSTANT UseFence
VARIABLES valid, db, server, pending, list, phase, edited
vars == <<valid,db,server,pending,list,phase,edited>>
Init == /\ valid = FALSE /\ db = 1 /\ server = 1 /\ pending = FALSE /\ list = 0 /\ phase = "idle" /\ edited = FALSE
Fetch == /\ valid' = TRUE /\ phase = "idle" /\ phase' = "merging" /\ list' = server /\ UNCHANGED <<db,server,pending,edited>>
Edit == /\ ~edited /\ edited' = TRUE /\ pending' = TRUE /\ db' = 2 /\ UNCHANGED <<valid,phase,server,list>>
Upload == /\ valid' = FALSE /\ pending /\ pending' = FALSE /\ server' = db /\ UNCHANGED <<phase,list,db,edited>>
Merge == /\ phase = "merging" /\ phase' = "done" /\ db' = (IF pending \/ (UseFence /\ ~valid) THEN db ELSE list)
         /\ UNCHANGED <<valid,server,pending,list,edited>>
Next == Fetch \/ Edit \/ Upload \/ Merge \/ UNCHANGED vars
NoRollback == edited => db = 2
=============================================================================
