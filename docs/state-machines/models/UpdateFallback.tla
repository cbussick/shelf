--------------------------- MODULE UpdateFallback ---------------------------
\* Legacy waiting worker ignores SKIP_WAITING; controller does not change.
CONSTANT ReleaseOnOffline
VARIABLES online, phase, timer
vars == <<online,phase,timer>>
Init == /\ online = TRUE /\ phase = "waiting" /\ timer = "unarmed"
Network == /\ online' = ~online /\ UNCHANGED <<phase,timer>>
Refresh == /\ online /\ phase = "waiting" /\ phase' = "applying" /\ timer' = "pending" /\ UNCHANGED online
Fallback == /\ timer = "pending" /\ timer' = "fired" /\ UNCHANGED online
            /\ phase' = (IF online THEN "reload" ELSE IF ReleaseOnOffline THEN "waiting" ELSE phase)
Next == Network \/ Refresh \/ Fallback \/ UNCHANGED vars
CanRecover == (timer = "fired" /\ online) => phase # "applying"
=============================================================================
