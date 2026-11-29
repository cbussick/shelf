----------------------------- MODULE ShareReload -----------------------------
EXTENDS Naturals
\* One staged share/reload, one published fork (with or without an omission
\* notice), one independent edit, one title checkpoint, one delivery. A legacy
\* writer can remove the diverged target AFTER the checkpoint chose its intent.
CONSTANT Protocol
VARIABLES staged, phase, reloads, rows, forked, receipt, reopenedAfterFork, opened, write, media, content
vars == <<staged,phase,reloads,rows,forked,receipt,reopenedAfterFork,opened,write,media,content>>
Routed == Protocol \in {"current","blindVersion","forceV0","skipNotice","dropNotice"}
PublishedBody == IF content.notice THEN "warning" ELSE ""
Init == /\ staged = TRUE /\ phase = "draft" /\ reloads = 0 /\ rows = 0 /\ forked = FALSE
        /\ receipt = "none" /\ reopenedAfterFork = FALSE /\ opened = "none" /\ write = "none" /\ media = "original"
        /\ \E n \in BOOLEAN : content = [notice |-> n, independent |-> FALSE, live |-> TRUE, body |-> "", intent |-> "none", titleAt |-> "none", titleBody |-> ""]
Checkpoint == /\ phase = "draft" /\ phase' = "saved" /\ rows' = rows+1 /\ receipt' = "original"
              /\ UNCHANGED <<reloads,staged,forked,reopenedAfterFork,opened,write,media,content>>
Fork == /\ phase = "saved" /\ ~forked /\ forked' = TRUE
        /\ receipt' = (IF Routed \/ Protocol = "sessionOnly" THEN "copy" ELSE receipt)
        /\ content' = [content EXCEPT !.body = PublishedBody]
        /\ UNCHANGED <<staged,phase,reloads,rows,reopenedAfterFork,opened,write,media>>
Close == /\ phase = "saved" /\ phase' = "closed" /\ staged' = FALSE /\ UNCHANGED <<reloads,rows,forked,receipt,reopenedAfterFork,opened,write,media,content>>
Reload == /\ reloads = 0 /\ reloads' = 1 /\ reopenedAfterFork' = (staged /\ forked)
          /\ opened' = (IF staged THEN receipt ELSE "none")
          /\ phase' = (IF ~staged THEN "closed" ELSE IF Protocol # "noReceipt" /\ rows > 0 THEN "saved" ELSE "draft")
          /\ UNCHANGED <<rows,staged,forked,receipt,write,media,content>>
IndependentBody == /\ forked /\ opened = "original" /\ write = "none" /\ ~content.independent
                   /\ content' = [content EXCEPT !.independent = TRUE, !.body = "new body"]
                   /\ UNCHANGED <<rows,staged,forked,receipt,reloads,opened,phase,reopenedAfterFork,write,media>>
LaterTyping == /\ reloads = 1 /\ opened = "original" /\ phase = "saved" /\ forked /\ write = "none"
               /\ write' = (IF Routed THEN receipt ELSE "secondFork")
               /\ media' = (IF write' = "copy" THEN "firstForkIds" ELSE "otherIds")
               /\ LET baseline == IF Protocol = "skipNotice" THEN "" ELSE PublishedBody
                      intent == IF baseline = content.body \/ Protocol = "blindVersion" THEN "update"
                                ELSE IF Protocol = "forceV0" THEN "v0" ELSE "forkOnly"
                  IN content' = [content EXCEPT !.intent = intent, !.titleBody = IF Protocol = "dropNotice" THEN "" ELSE PublishedBody]
               /\ UNCHANGED <<rows,staged,forked,receipt,reloads,opened,phase,reopenedAfterFork>>
RemoveTarget == /\ write = "copy" /\ content.independent /\ content.live /\ content.titleAt = "none"
                /\ content' = [content EXCEPT !.live = FALSE]
                /\ UNCHANGED <<rows,staged,forked,receipt,reloads,opened,phase,reopenedAfterFork,write,media>>
Deliver == /\ write # "none" /\ content.titleAt = "none"
           /\ LET saved == IF content.intent = "forkOnly" THEN "conflictCopy"
                           ELSE IF content.intent = "v0" THEN IF content.live THEN "conflictCopy" ELSE "failedOrRecreated"
                           ELSE IF content.live THEN write ELSE "conflictCopy"
              IN content' = [content EXCEPT !.titleAt = saved, !.body = IF saved = "copy" THEN content.titleBody ELSE content.body]
           /\ UNCHANGED <<rows,staged,forked,receipt,reloads,opened,phase,reopenedAfterFork,write,media>>
Next == Checkpoint \/ Close \/ Reload \/ Fork \/ IndependentBody \/ LaterTyping \/ RemoveTarget \/ Deliver \/ UNCHANGED vars
OneShareOneNote == rows <= 1
FollowLocalFork == reopenedAfterFork => opened = "copy"
SameWritableFork == write # "none" => (write = "copy" /\ media = "firstForkIds")
KeepBothEdits == /\ (content.independent /\ content.live => content.body = "new body")
                 /\ (content.titleAt # "none" => (content.titleAt = "copy" \/ (content.independent /\ content.titleAt = "conflictCopy")))
FreshIfGone == ~content.live /\ content.titleAt # "none" => content.titleAt = "conflictCopy"
KeepProjectedEdit == content.titleAt # "none" => /\ content.titleBody = PublishedBody
                                                  /\ (~content.independent => content.titleAt = "copy" /\ content.body = PublishedBody)
=============================================================================
