---------------------------- MODULE OrderDelivery ----------------------------
EXTENDS Naturals
\* A's first queue slot may be an upgraded {token} (no clock). Snapshot +
\* migration is atomic w.r.t. B's move. Request and reply delivery are not.
CONSTANT Protocol
VARIABLES second,a,b,server,local,pending,list,ticket,clock,tagA,accepted
vars == <<second,a,b,server,local,pending,list,ticket,clock,tagA,accepted>>
Init == /\ second = FALSE /\ a = "queued" /\ b = "idle" /\ server = 0
        /\ local = 1 /\ pending = 1 /\ list = 3 /\ ticket = FALSE /\ accepted = 0
        /\ clock = (IF Protocol \in {"current","arrival"} THEN 1 ELSE 0) /\ tagA = clock
SendA == /\ a = "queued" /\ pending = 1 /\ a' = "sent"
         /\ tagA' = (IF Protocol = "migrate" THEN 1 ELSE tagA) /\ clock' = tagA'
         /\ UNCHANGED <<second,b,server,local,pending,list,ticket,accepted>>
Move == /\ ~second /\ second' = TRUE /\ pending' = 2 /\ local' = 2 /\ b' = "sent" /\ clock' = clock+1
        /\ UNCHANGED <<a,server,list,ticket,tagA,accepted>>
ReceiveA == /\ a = "sent" /\ a' = "reply"
            /\ IF Protocol = "arrival" \/ tagA = 0 \/ tagA > accepted THEN /\ server' = 1 /\ accepted' = tagA ELSE UNCHANGED <<server,accepted>>
            /\ UNCHANGED <<b,second,local,pending,list,ticket,clock,tagA>>
ReceiveB == /\ b = "sent" /\ b' = "reply" /\ server' = 2 /\ accepted' = clock
            /\ UNCHANGED <<a,second,local,pending,list,ticket,clock,tagA>>
AckA == /\ a = "reply" /\ a' = "done" /\ pending' = (IF pending = 1 THEN 0 ELSE pending)
        /\ ticket' = FALSE /\ UNCHANGED <<b,second,local,server,list,clock,tagA,accepted>>
AckB == /\ b = "reply" /\ b' = "done" /\ pending' = 0 /\ ticket' = FALSE
        /\ UNCHANGED <<a,second,local,server,list,clock,tagA,accepted>>
Fetch == /\ list = 3 /\ list' = server /\ ticket' = TRUE /\ UNCHANGED <<a,b,second,local,server,pending,clock,tagA,accepted>>
Merge == /\ list \in 0..2 /\ list' = 4 /\ local' = (IF ticket /\ pending = 0 THEN list ELSE local)
         /\ UNCHANGED <<a,b,second,server,pending,ticket,clock,tagA,accepted>>
Next == SendA \/ Move \/ ReceiveA \/ ReceiveB \/ AckA \/ AckB \/ Fetch \/ Merge \/ UNCHANGED vars
KeepMove == /\ (second => local = 2) /\ (b = "done" => server = 2)
=============================================================================
