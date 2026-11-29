---------------------------- MODULE OrderDelivery ----------------------------
EXTENDS Naturals
\* Two tabs share one order clock. Each sends its own distinct intent once.
\* Requests, replies and a snapshot GET can finish in different orders.
CONSTANT Stamped
VARIABLES second, a, b, server, local, pending, list, ticket
vars == <<second,a,b,server,local,pending,list,ticket>>
Init == /\ second = FALSE /\ a = "sent" /\ b = "idle" /\ server = 0
        /\ local = 1 /\ pending = 1 /\ list = 3 /\ ticket = FALSE
Move == /\ ~second /\ second' = TRUE /\ pending' = 2 /\ local' = 2 /\ b' = "sent"
        /\ UNCHANGED <<a,server,list,ticket>>
ReceiveA == /\ a = "sent" /\ a' = "reply" /\ server' = (IF Stamped /\ server = 2 THEN server ELSE 1)
            /\ UNCHANGED <<b,second,local,pending,list,ticket>>
ReceiveB == /\ b = "sent" /\ b' = "reply" /\ server' = 2
            /\ UNCHANGED <<a,second,local,pending,list,ticket>>
AckA == /\ a = "reply" /\ a' = "done" /\ pending' = (IF pending = 1 THEN 0 ELSE pending)
        /\ ticket' = FALSE /\ UNCHANGED <<b,second,local,server,list>>
AckB == /\ b = "reply" /\ b' = "done" /\ pending' = 0 /\ ticket' = FALSE
        /\ UNCHANGED <<a,second,local,server,list>>
Fetch == /\ list = 3 /\ list' = server /\ ticket' = TRUE /\ UNCHANGED <<a,b,second,local,server,pending>>
Merge == /\ list \in 0..2 /\ list' = 4 /\ local' = (IF ticket /\ pending = 0 THEN list ELSE local)
         /\ UNCHANGED <<a,b,second,server,pending,ticket>>
Next == Move \/ ReceiveA \/ ReceiveB \/ AckA \/ AckB \/ Fetch \/ Merge \/ UNCHANGED vars
KeepMove == /\ (second => local = 2) /\ (b = "done" => server = 2)
=============================================================================
