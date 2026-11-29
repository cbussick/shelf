------------------------------ MODULE PinVsEdit ------------------------------
\* One synced unpinned note, one offline device, two tabs sharing one outbox
\* slot. OpenMenu retains a card; the second tab edits or deletes once.
CONSTANT SnapshotPin
VARIABLES body, pinned, op, menu, target, other
vars == <<body,pinned,op,menu,target,other>>
Init == /\ body = "old" /\ pinned = FALSE /\ op = "none"
        /\ menu = "closed" /\ target = "unset" /\ other = "idle"
OpenMenu == /\ menu = "closed" /\ body # "absent"
            /\ menu' = "open" /\ target' = body /\ UNCHANGED <<body,pinned,op,other>>
Edit == /\ other = "idle" /\ other' = "edited" /\ body' = "new" /\ op' = "edit"
        /\ UNCHANGED <<menu,target,pinned>>
Delete == /\ other = "idle" /\ other' = "deleted" /\ body' = "absent" /\ op' = "delete"
          /\ pinned' = FALSE /\ UNCHANGED <<menu,target>>
Pin == /\ menu = "open" /\ menu' = "used" /\ UNCHANGED <<other,target>>
       /\ IF body = "absent" /\ ~SnapshotPin THEN UNCHANGED <<body,pinned,op>>
          ELSE /\ body' = (IF SnapshotPin THEN target ELSE body)
               /\ pinned' = TRUE /\ op' = "pin"
Next == OpenMenu \/ Edit \/ Delete \/ Pin \/ (UNCHANGED vars)
Preserve == /\ (other = "edited" => body = "new")
            /\ (other = "deleted" => body = "absent" /\ op = "delete")
            /\ (menu = "used" /\ other # "deleted" => pinned)
=============================================================================
