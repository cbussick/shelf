----------------------------- MODULE EditorOwner -----------------------------
\* One async completion belonging to A. User can open B before it returns.
\* Guarded completion models close; unguarded models delete. This tests the
\* reducer boundary; DOM modality may exclude some timings in a real session.
CONSTANT CheckOwner
VARIABLES active, openedB, done
vars == <<active,openedB,done>>
Init == /\ active = "A" /\ openedB = FALSE /\ done = FALSE
OpenB == /\ ~openedB /\ active' = "B" /\ openedB' = TRUE /\ UNCHANGED done
Complete == /\ ~done /\ done' = TRUE /\ UNCHANGED openedB
            /\ active' = (IF CheckOwner /\ active # "A" THEN active ELSE "none")
Next == OpenB \/ Complete \/ UNCHANGED vars
KeepB == openedB => active = "B"
=============================================================================
