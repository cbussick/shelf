----------------------------- MODULE ShareReload -----------------------------
EXTENDS Naturals
\* One staged share, one conflict publication, one reload. After routing, the
\* stale editor's title can conflict with an independent edit to the fork.
CONSTANT Protocol
VARIABLES staged, phase, reloads, rows, forked, receipt, reopenedAfterFork, opened, write, media, independent, body, titleAt
vars == <<staged,phase,reloads,rows,forked,receipt,reopenedAfterFork,opened,write,media,independent,body,titleAt>>
Routed == Protocol \in {"current","blindVersion"}
Init == /\ staged = TRUE /\ phase = "draft" /\ reloads = 0 /\ rows = 0 /\ forked = FALSE
        /\ receipt = "none" /\ reopenedAfterFork = FALSE /\ opened = "none" /\ write = "none" /\ media = "original"
        /\ independent = FALSE /\ body = "" /\ titleAt = "none"
Checkpoint == /\ phase = "draft" /\ phase' = "saved" /\ rows' = rows+1 /\ receipt' = "original"
              /\ UNCHANGED <<reloads,staged,forked,reopenedAfterFork,opened,write,media,independent,body,titleAt>>
Fork == /\ phase = "saved" /\ ~forked /\ forked' = TRUE
        /\ receipt' = (IF Routed \/ Protocol = "sessionOnly" THEN "copy" ELSE receipt)
        /\ UNCHANGED <<staged,phase,reloads,rows,reopenedAfterFork,opened,write,media,independent,body,titleAt>>
Close == /\ phase = "saved" /\ phase' = "closed" /\ staged' = FALSE /\ UNCHANGED <<reloads,rows,forked,receipt,reopenedAfterFork,opened,write,media,independent,body,titleAt>>
Reload == /\ reloads = 0 /\ reloads' = 1 /\ reopenedAfterFork' = (staged /\ forked)
          /\ opened' = (IF staged THEN receipt ELSE "none")
          /\ phase' = (IF ~staged THEN "closed" ELSE IF Protocol # "noReceipt" /\ rows > 0 THEN "saved" ELSE "draft")
          /\ UNCHANGED <<rows,staged,forked,receipt,write,media,independent,body,titleAt>>
IndependentBody == /\ forked /\ opened = "original" /\ write = "none" /\ ~independent
                   /\ independent' = TRUE /\ body' = "new body"
                   /\ UNCHANGED <<rows,staged,forked,receipt,reloads,opened,phase,reopenedAfterFork,write,media,titleAt>>
LaterTyping == /\ reloads = 1 /\ opened = "original" /\ phase = "saved" /\ forked /\ write = "none"
               /\ write' = (IF Routed THEN receipt ELSE "secondFork")
               /\ media' = (IF write' = "copy" THEN "firstForkIds" ELSE "otherIds")
               /\ titleAt' = (IF independent /\ Protocol = "current" THEN "conflictCopy" ELSE write')
               /\ body' = (IF titleAt' = "copy" THEN "" ELSE body)
               /\ UNCHANGED <<rows,staged,forked,receipt,reloads,opened,phase,reopenedAfterFork,independent>>
Next == Checkpoint \/ Close \/ Reload \/ Fork \/ IndependentBody \/ LaterTyping \/ UNCHANGED vars
OneShareOneNote == rows <= 1
FollowLocalFork == reopenedAfterFork => opened = "copy"
SameWritableFork == write # "none" => (write = "copy" /\ media = "firstForkIds")
KeepBothEdits == /\ (independent => body = "new body")
                 /\ (write # "none" => (titleAt = "copy" \/ (independent /\ titleAt = "conflictCopy")))
=============================================================================
