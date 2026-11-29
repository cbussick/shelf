---------------------------- MODULE RecoveryBytes ----------------------------
\* Later text and local A need a fork. B is missing locally and may exist
\* only on the live source. Destructive retirement changes remote availability.
CONSTANT Protocol
VARIABLES hadSource, remote, retired, error, attempted, phase, text, media, warned
vars == <<hadSource,remote,retired,error,attempted,phase,text,media,warned>>
Init == /\ hadSource \in BOOLEAN /\ remote = hadSource /\ retired = FALSE /\ error \in BOOLEAN
        /\ attempted = FALSE /\ phase = "pending" /\ text = "" /\ media = {} /\ warned = FALSE
Prepare == /\ phase = "pending" /\ ~attempted /\ attempted' = TRUE
           /\ UNCHANGED <<hadSource,remote,retired,error>>
           /\ IF Protocol = "requireLocal" \/ (error /\ Protocol # "omitOnError") THEN UNCHANGED <<phase,text,media,warned>>
              ELSE /\ phase' = "staged" /\ text' = "latest" /\ warned' = (~remote \/ error)
                   /\ media' = (IF remote /\ ~error THEN {"A","B"} ELSE {"A"})
Retry == /\ attempted /\ error /\ phase = "pending" /\ error' = FALSE /\ attempted' = FALSE
         /\ UNCHANGED <<hadSource,remote,retired,phase,text,media,warned>>
Retire == /\ ~retired /\ (phase = "staged" \/ Protocol = "deleteFirst")
          /\ remote' = FALSE /\ retired' = TRUE /\ UNCHANGED <<hadSource,error,attempted,phase,text,media,warned>>
Upload == /\ phase = "staged" /\ retired /\ phase' = "copy"
          /\ UNCHANGED <<hadSource,remote,retired,error,attempted,text,media,warned>>
Next == Prepare \/ Retry \/ Retire \/ Upload \/ UNCHANGED vars
RecoverText == /\ (attempted /\ ~error => phase \in {"staged","copy"} /\ text = "latest" /\ "A" \in media /\ (("B" \in media) = hadSource) /\ warned = ~hadSource)
               /\ (error => phase = "pending" /\ ~warned)
KeepSourceBytes == retired /\ hadSource => ("B" \in media /\ text = "latest" /\ ~warned)
=============================================================================
