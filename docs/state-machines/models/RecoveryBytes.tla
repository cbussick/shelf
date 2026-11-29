---------------------------- MODULE RecoveryBytes ----------------------------
\* A stale editor's replacement includes new text, attachment A available
\* locally, and B missing locally. Server lookup yields B, 404, or an error.
CONSTANT Protocol
VARIABLES remote, error, attempted, phase, text, media, warned
vars == <<remote,error,attempted,phase,text,media,warned>>
Init == /\ remote \in BOOLEAN /\ error \in BOOLEAN /\ attempted = FALSE /\ phase = "pending"
        /\ text = "" /\ media = {} /\ warned = FALSE
Try == /\ phase = "pending" /\ ~attempted /\ attempted' = TRUE /\ UNCHANGED <<remote,error>>
       /\ IF Protocol = "requireLocal" \/ (error /\ Protocol # "omitOnError") THEN UNCHANGED <<phase,text,media,warned>>
          ELSE /\ phase' = "copy" /\ text' = "latest" /\ warned' = (~remote \/ error)
               /\ media' = (IF remote /\ ~error THEN {"A","B"} ELSE {"A"})
Retry == /\ attempted /\ error /\ phase = "pending" /\ error' = FALSE /\ attempted' = FALSE
         /\ UNCHANGED <<remote,phase,text,media,warned>>
Next == Try \/ Retry \/ UNCHANGED vars
RecoverText == /\ (attempted /\ ~error => phase = "copy" /\ text = "latest" /\ "A" \in media /\ (("B" \in media) = remote) /\ warned = ~remote)
               /\ (error => phase = "pending" /\ ~warned)
=============================================================================
