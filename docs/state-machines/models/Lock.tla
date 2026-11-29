-------------------------------- MODULE Lock --------------------------------
\* A suspended recorder can have either a running stream or a late permission
\* callback. Observe the settled state after the React effects run (not time).
CONSTANT CachedUnlock
VARIABLES access,phase,expired
vars == <<access,phase,expired>>
Init == /\ access = "open" /\ phase = "ready" /\ expired = FALSE
Request == /\ access = "open" /\ phase = "ready" /\ phase' = "requesting" /\ UNCHANGED <<access,expired>>
Grant == /\ phase = "requesting" /\ phase' = (IF access = "open" THEN "recording" ELSE "ready") /\ UNCHANGED <<access,expired>>
Expire == /\ access = "open" /\ access' = "locked" /\ expired' = TRUE
          /\ phase' = (IF phase = "recording" THEN "preview" ELSE phase)
Observe == /\ access' = (IF CachedUnlock THEN "open" ELSE access) /\ UNCHANGED <<phase,expired>>
Login == /\ access = "locked" /\ access' = "open" /\ expired' = FALSE /\ UNCHANGED phase
Next == Request \/ Grant \/ Expire \/ Observe \/ Login \/ UNCHANGED vars
PreserveLock == expired => access = "locked" /\ phase # "recording"
=============================================================================
