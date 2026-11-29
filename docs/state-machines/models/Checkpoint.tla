----------------------------- MODULE Checkpoint -----------------------------
EXTENDS Naturals
\* One editor and writer, two revisions and one optional failed I/O.
CONSTANT AcknowledgeLiveInput
VARIABLES input,disk,saved,flight,failures
vars == <<input,disk,saved,flight,failures>>
Init == /\ input = 0 /\ disk = 0 /\ saved = 0 /\ flight = 0 /\ failures = 0
Type == /\ input < 2 /\ input' = input+1 /\ UNCHANGED <<disk,saved,flight,failures>>
Capture == /\ flight = 0 /\ input # saved /\ flight' = input /\ UNCHANGED <<input,disk,saved,failures>>
Success == /\ flight # 0 /\ disk' = flight /\ saved' = (IF AcknowledgeLiveInput THEN input ELSE flight)
           /\ flight' = 0 /\ UNCHANGED <<input,failures>>
Fail == /\ flight # 0 /\ failures = 0 /\ failures' = 1 /\ flight' = 0 /\ UNCHANGED <<input,disk,saved>>
Next == Type \/ Capture \/ Success \/ Fail \/ UNCHANGED vars
HonestCheckpoint == disk = saved
=============================================================================
