----------------------------- MODULE FirstCreate -----------------------------
\* A sent a v0 PUT. B sends DELETE(v0); SQLite serializes the actual commits.
\* A subsequent editor can leave legitimate replacement save debt on this ID.
CONSTANT RetireId
VARIABLES server, retired, put, del, pending, later, copy
vars == <<server,retired,put,del,pending,later,copy>>
Init == /\ server = FALSE /\ retired = FALSE /\ put = "sent" /\ del = "sent" /\ pending = "delete" /\ later = FALSE /\ copy = FALSE
Delete == /\ del = "sent" /\ del' = (IF server THEN "conflict" ELSE "removed")
          /\ retired' = (~server /\ RetireId) /\ pending' = "none" /\ UNCHANGED <<server,put,later,copy>>
Create == /\ put = "sent" /\ put' = (IF retired THEN "conflict" ELSE "created") /\ server' = ~retired
          /\ UNCHANGED <<del,retired,pending,later,copy>>
Edit == /\ del = "removed" /\ ~later /\ later' = TRUE /\ pending' = "save" /\ UNCHANGED <<server,retired,put,del,copy>>
Recover == /\ pending = "save" /\ retired /\ copy' = TRUE /\ pending' = "none" /\ UNCHANGED <<server,retired,put,del,later>>
Next == Delete \/ Create \/ Edit \/ Recover \/ UNCHANGED vars
NoResurrection == /\ (del = "removed" => ~server) /\ (later => (pending = "save" \/ copy))
=============================================================================
