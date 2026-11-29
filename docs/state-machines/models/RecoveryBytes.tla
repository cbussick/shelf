---------------------------- MODULE RecoveryBytes ----------------------------
\* One available local attachment A and one possible server-only B. Either
\* the later checkpoint precedes dispatch, or it arrives after DELETE(1) is
\* already on the wire. In the latter case the server may retire immediately.
CONSTANT Protocol
VARIABLES hadSource, remote, retired, error, attempted, phase, text, media, warned, wire, reserved
vars == <<hadSource,remote,retired,error,attempted,phase,text,media,warned,wire,reserved>>
Init == /\ hadSource \in BOOLEAN /\ remote = hadSource /\ retired = FALSE /\ error \in BOOLEAN
        /\ attempted = FALSE /\ text = "" /\ media = {} /\ warned = FALSE /\ reserved = FALSE
        /\ wire \in {"queuedWithEdit","unsent"} /\ phase = (IF wire = "unsent" THEN "delete" ELSE "pending")
RetryRead == /\ wire = "unsent" /\ error /\ error' = FALSE
             /\ UNCHANGED <<wire,phase,hadSource,remote,retired,attempted,text,media,warned,reserved>>
Dispatch == /\ wire = "unsent" /\ ~error /\ wire' = "sent" /\ reserved' = (remote /\ Protocol # "lastCheckOnly")
            /\ UNCHANGED <<phase,hadSource,remote,retired,error,attempted,text,media,warned>>
LateEdit == /\ wire = "sent" /\ phase = "delete" /\ phase' = "pending"
            /\ UNCHANGED <<wire,hadSource,remote,retired,error,attempted,text,media,warned,reserved>>
WireCommit == /\ wire = "sent" /\ wire' = "done" /\ remote' = FALSE /\ retired' = TRUE
              /\ reserved' = (reserved /\ phase = "pending")
              /\ UNCHANGED <<phase,hadSource,error,attempted,text,media,warned>>
Prepare == /\ phase = "pending" /\ ~attempted /\ attempted' = TRUE
           /\ UNCHANGED <<hadSource,remote,retired,error,wire>>
           /\ IF Protocol = "requireLocal" \/ (error /\ Protocol # "omitOnError") THEN UNCHANGED <<phase,text,media,warned,reserved>>
              ELSE /\ phase' = "staged" /\ text' = "latest" /\ warned' = (~(remote \/ reserved) \/ error)
                   /\ media' = (IF (remote \/ reserved) /\ ~error THEN {"A","B"} ELSE {"A"}) /\ reserved' = FALSE
Retry == /\ attempted /\ error /\ phase = "pending" /\ error' = FALSE /\ attempted' = FALSE
         /\ UNCHANGED <<hadSource,remote,retired,phase,text,media,warned,wire,reserved>>
Retire == /\ wire = "queuedWithEdit" /\ ~retired /\ (phase = "staged" \/ Protocol = "deleteFirst")
          /\ remote' = FALSE /\ retired' = TRUE /\ UNCHANGED <<hadSource,error,attempted,phase,text,media,warned,wire,reserved>>
Upload == /\ phase = "staged" /\ retired /\ phase' = "copy"
          /\ UNCHANGED <<hadSource,remote,retired,error,attempted,text,media,warned,wire,reserved>>
Next == Prepare \/ Retry \/ Retire \/ Upload \/ RetryRead \/ Dispatch \/ LateEdit \/ WireCommit \/ UNCHANGED vars
RecoverText == /\ (attempted /\ ~error => phase \in {"staged","copy"} /\ text = "latest" /\ "A" \in media /\ (("B" \in media) = hadSource) /\ warned = ~hadSource)
               /\ (error => phase \in {"pending","delete"} /\ ~warned)
KeepSourceBytes == wire = "queuedWithEdit" /\ retired /\ hadSource => ("B" \in media /\ text = "latest" /\ ~warned)
InFlightHandoff == /\ (wire = "done" /\ hadSource /\ phase # "delete" => reserved \/ "B" \in media)
                   /\ (wire = "done" /\ phase \in {"copy","delete"} => ~reserved)
=============================================================================
