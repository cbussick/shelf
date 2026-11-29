-------------------------------- MODULE Pull --------------------------------
\* Two tabs, shared IDB, one row. A receives a list, B edits and uploads.
VARIABLES db, server, pending, list, phase, edited
vars == <<db,server,pending,list,phase,edited>>
Init == /\ db = 1 /\ server = 1 /\ pending = FALSE /\ list = 0 /\ phase = "idle" /\ edited = FALSE
Fetch == /\ phase = "idle" /\ phase' = "merging" /\ list' = server /\ UNCHANGED <<db,server,pending,edited>>
Edit == /\ ~edited /\ edited' = TRUE /\ pending' = TRUE /\ db' = 2 /\ UNCHANGED <<phase,server,list>>
Upload == /\ pending /\ pending' = FALSE /\ server' = db /\ UNCHANGED <<phase,list,db,edited>>
Merge == /\ phase = "merging" /\ phase' = "done" /\ db' = (IF pending THEN db ELSE list)
         /\ UNCHANGED <<server,pending,list,edited>>
Next == Fetch \/ Edit \/ Upload \/ Merge \/ UNCHANGED vars
NoRollback == edited => db = 2
=============================================================================
