--------------------------- MODULE OrderValidation ---------------------------
\* JS exceptions don't implicitly abort IDB. One move, valid or invalid clock;
\* model staged position writes becoming visible at transaction completion.
CONSTANT ValidateFirst
VARIABLES valid, step, staged, moved, queued
vars == <<valid,step,staged,moved,queued>>
Init == /\ valid \in BOOLEAN /\ step = "start" /\ staged = FALSE /\ moved = FALSE /\ queued = FALSE
Prepare == /\ step = "start" /\ staged' = (~ValidateFirst \/ valid) /\ step' = "commit" /\ UNCHANGED <<valid,moved,queued>>
Commit == /\ step = "commit" /\ moved' = staged /\ queued' = valid /\ step' = "done" /\ UNCHANGED <<valid,staged>>
Next == Prepare \/ Commit \/ UNCHANGED vars
AtomicMove == step = "done" => (moved = valid /\ queued = valid)
=============================================================================
