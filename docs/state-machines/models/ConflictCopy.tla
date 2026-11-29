--------------------------- MODULE ConflictCopy ---------------------------
EXTENDS Naturals
\* Start at save 409. Preparation can yield while copying attachment bytes.
\* Values 1/2 are mutation identities and stand for different whole payloads.
\* A writer keeps using its editor session after retargeting.
CONSTANT BlindCommit
VARIABLES latest, prepared, copy, redirected, wroteAgain
vars == <<latest,prepared,copy,redirected,wroteAgain>>
Init == /\ latest = 1 /\ prepared = 0 /\ copy = 0 /\ redirected = FALSE /\ wroteAgain = FALSE
Prepare == /\ ~redirected /\ prepared = 0 /\ prepared' = latest /\ UNCHANGED <<latest,copy,redirected,wroteAgain>>
Edit == /\ ~wroteAgain /\ wroteAgain' = TRUE /\ latest' = 2
        /\ copy' = (IF redirected THEN 2 ELSE copy) /\ UNCHANGED <<prepared,redirected>>
Commit == /\ ~redirected /\ prepared # 0
          /\ IF prepared = latest \/ BlindCommit
                THEN /\ redirected' = TRUE /\ copy' = prepared ELSE UNCHANGED <<copy,redirected>>
          /\ prepared' = 0 /\ UNCHANGED <<latest,wroteAgain>>
Next == Prepare \/ Edit \/ Commit \/ UNCHANGED vars
KeepLatest == redirected => copy = latest
=============================================================================
