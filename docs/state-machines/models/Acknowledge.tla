---------------------------- MODULE Acknowledge ----------------------------
\* A request for token 1 is already in flight. A new checkpoint (or reorder)
\* can replace its queue slot with token 2. Replies own only token 1.
CONSTANT Protocol
VARIABLES pending, newer, phase, saw
vars == <<pending,newer,phase,saw>>
Init == /\ pending = 1 /\ newer = FALSE /\ phase = "sent" /\ saw = 0
Replace == /\ ~newer /\ newer' = TRUE /\ pending' = 2 /\ UNCHANGED <<phase,saw>>
Read == /\ Protocol = "split" /\ phase = "sent" /\ phase' = "read"
        /\ saw' = pending /\ UNCHANGED <<pending,newer>>
Reply == /\ phase = (IF Protocol = "split" THEN "read" ELSE "sent")
         /\ phase' = "done" /\ UNCHANGED <<saw,newer>>
         /\ pending' = (IF Protocol = "blind" \/ (IF Protocol = "split" THEN saw ELSE pending) = 1 THEN 0 ELSE pending)
Next == Replace \/ Read \/ Reply \/ UNCHANGED vars
KeepNewWork == newer => pending = 2
=============================================================================
