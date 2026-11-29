----------------------------- MODULE FirstCreate -----------------------------
EXTENDS Naturals
\* Two deliveries of the same first PUT(v0), one DELETE(v0), optional competing creation OR
\* edit to v2 (including between a matching 409 and retry), one stale editor.
CONSTANT Protocol
VARIABLES server, retired, put, del, foreign, later, pending, copy
vars == <<server,retired,put,del,foreign,later,pending,copy>>
Init == /\ server = "absent" /\ retired = FALSE /\ put = 0 /\ del = "sent"
        /\ foreign = FALSE /\ later = FALSE /\ pending = FALSE /\ copy = FALSE
Create == /\ put < 2 /\ put' = put + 1
          /\ server' = (IF ~retired /\ server = "absent" THEN "own1" ELSE server)
          /\ UNCHANGED <<del,retired,foreign,later,pending,copy>>
Remote == /\ ~foreign /\ ~retired /\ del # "removed" /\ foreign' = TRUE
          /\ server' = (IF server = "absent" THEN "other1" ELSE "v2") /\ UNCHANGED <<retired,put,del,later,pending,copy>>
Delete == /\ del = "sent" /\ UNCHANGED <<server,put,foreign,later,pending,copy>>
          /\ del' = (IF server = "absent" THEN "removed" ELSE IF server = "own1" /\ Protocol # "drop409" THEN "retry1" ELSE "cancelled")
          /\ retired' = (server = "absent" /\ Protocol # "noRetire")
\* A legacy delete does not retire. Remote may now create a different v1
\* at the same ID before the retry commits, or the retry may find no row.
LegacyRemove == /\ del = "retry1" /\ server = "own1" /\ server' = "absent"
                /\ UNCHANGED <<put,del,foreign,later,pending,copy,retired>>
Retry == /\ del = "retry1" /\ UNCHANGED <<put,foreign,later,pending,copy>>
         /\ IF server = "own1" \/ (server = "absent" /\ Protocol # "rejectAbsent") \/ Protocol = "force" \/ (Protocol = "versionOnly" /\ server = "other1")
            THEN /\ server' = "absent" /\ retired' = TRUE /\ del' = "removed"
            ELSE /\ del' = "cancelled" /\ UNCHANGED <<retired,server>>
Edit == /\ del \in {"sent","retry1","removed"} /\ ~later /\ later' = TRUE /\ pending' = TRUE
        /\ del' = (IF Protocol = "replaceDebt" /\ del = "sent" THEN "cancelled" ELSE del)
        /\ UNCHANGED <<server,retired,put,foreign,copy>>
Recover == /\ pending /\ del \in {"removed","cancelled"} /\ ~copy /\ copy' = TRUE /\ pending' = FALSE /\ UNCHANGED <<server,retired,put,del,foreign,later>>
Next == Delete \/ Create \/ Remote \/ LegacyRemove \/ Retry \/ Edit \/ Recover \/ UNCHANGED vars
NoResurrection == /\ (del = "removed" => server = "absent") /\ (later => pending \/ copy)
KeepDeleteIntent == /\ (del \in {"cancelled","removed"} /\ ~foreign => server = "absent")
                    /\ (foreign => (server \in {"other1","v2"} /\ ~retired))
=============================================================================
