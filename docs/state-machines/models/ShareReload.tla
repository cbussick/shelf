----------------------------- MODULE ShareReload -----------------------------
EXTENDS Naturals
\* One valid, not-yet-expired share ID already loaded from the URL. Current
\* draft identity belongs to this editor instance, not the staging entry.
VARIABLES staged, phase, reloads, rows
vars == <<staged,phase,reloads,rows>>
Init == /\ staged = TRUE /\ phase = "draft" /\ reloads = 0 /\ rows = 0
Checkpoint == /\ phase = "draft" /\ phase' = "saved" /\ rows' = rows+1 /\ UNCHANGED <<reloads,staged>>
Close == /\ phase = "saved" /\ phase' = "closed" /\ staged' = FALSE /\ UNCHANGED <<reloads,rows>>
Reload == /\ reloads = 0 /\ reloads' = 1 /\ phase' = (IF staged THEN "draft" ELSE "closed") /\ UNCHANGED <<rows,staged>>
Next == Checkpoint \/ Close \/ Reload \/ UNCHANGED vars
OneShareOneNote == rows <= 1
=============================================================================
