----------------------------- MODULE ShareReload -----------------------------
EXTENDS Naturals
\* Count share-originated imports, not legitimate conflict copies. Fork models
\* an atomic 409 publication while the same share URL remains staged.
CONSTANT Protocol
VARIABLES staged, phase, reloads, rows, forked, receipt, reopenedAfterFork, opened, write, media
vars == <<staged,phase,reloads,rows,forked,receipt,reopenedAfterFork,opened,write,media>>
Init == /\ staged = TRUE /\ phase = "draft" /\ reloads = 0 /\ rows = 0 /\ forked = FALSE
        /\ receipt = "none" /\ reopenedAfterFork = FALSE /\ opened = "none" /\ write = "none" /\ media = "original"
Checkpoint == /\ phase = "draft" /\ phase' = "saved" /\ rows' = rows+1 /\ receipt' = "original"
              /\ UNCHANGED <<reloads,staged,forked,reopenedAfterFork,opened,write,media>>
Fork == /\ phase = "saved" /\ ~forked /\ forked' = TRUE
        /\ receipt' = (IF Protocol \in {"current", "sessionOnly"} THEN "copy" ELSE receipt)
        /\ UNCHANGED <<staged,phase,reloads,rows,reopenedAfterFork,opened,write,media>>
Close == /\ phase = "saved" /\ phase' = "closed" /\ staged' = FALSE /\ UNCHANGED <<reloads,rows,forked,receipt,reopenedAfterFork,opened,write,media>>
Reload == /\ reloads = 0 /\ reloads' = 1 /\ reopenedAfterFork' = (staged /\ forked)
          /\ opened' = (IF staged THEN receipt ELSE "none")
          /\ phase' = (IF ~staged THEN "closed" ELSE IF Protocol # "noReceipt" /\ rows > 0 THEN "saved" ELSE "draft")
          /\ UNCHANGED <<rows,staged,forked,receipt,write,media>>
LaterTyping == /\ reloads = 1 /\ opened = "original" /\ phase = "saved" /\ forked /\ write = "none"
               /\ write' = (IF Protocol = "current" THEN receipt ELSE "secondFork")
               /\ media' = (IF write' = "copy" THEN "firstForkIds" ELSE "otherIds")
               /\ UNCHANGED <<rows,staged,forked,receipt,reloads,opened,phase,reopenedAfterFork>>
Next == Checkpoint \/ Close \/ Reload \/ Fork \/ LaterTyping \/ UNCHANGED vars
OneShareOneNote == rows <= 1
FollowLocalFork == reopenedAfterFork => opened = "copy"
SameWritableFork == write # "none" => (write = "copy" /\ media = "firstForkIds")
=============================================================================
