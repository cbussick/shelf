---------------------------- MODULE OrderVsSave ----------------------------
EXTENDS Integers
\* Two rows start A(-2), B(-1); A has a save in flight. Reordering doesn't
\* change either note's mutation ID. Model one move, one response, one upload.
CONSTANT KeepPosition
VARIABLES a,b,reply,moved,sent
vars == <<a,b,reply,moved,sent>>
Init == /\ a = -2 /\ b = -1 /\ reply = FALSE /\ moved = FALSE /\ sent = "none"
Move == /\ ~moved /\ moved' = TRUE /\ a' = 1 /\ b' = 0 /\ UNCHANGED <<reply,sent>>
Ack == /\ ~reply /\ reply' = TRUE /\ a' = (IF KeepPosition THEN a ELSE -2) /\ UNCHANGED <<b,moved,sent>>
Send == /\ moved /\ reply /\ sent = "none" /\ sent' = (IF a < b THEN "AB" ELSE "BA")
        /\ UNCHANGED <<a,b,reply,moved>>
Next == Move \/ Ack \/ Send \/ UNCHANGED vars
SendDisplayedMove == sent # "AB"
=============================================================================
