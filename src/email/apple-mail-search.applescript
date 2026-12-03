use AppleScript version "2.7"
use framework "Foundation"
use scripting additions

-- Mail.sdef codes: mssg=message, rdrc=date received, meid=message id,
-- sndr=sender, subj=subject, ctnt=content, mbxp=mailbox, mact=account.
-- Raw terms permit compilation without launching Mail or resolving its dictionary.
-- Read-only. No check-for-new-mail, mailbox moves, flags, deletion or sending.
-- argv: lookback days (default 1), maximum hits (overflow FAILS, never truncates).
on receivedISO(receivedDate)
    set localISO to (receivedDate as «class isot» as string)
    set formatter to current application's NSDateFormatter's alloc()'s init()
    formatter's setLocale:(current application's NSLocale's localeWithLocaleIdentifier:"en_US_POSIX")
    formatter's setTimeZone:(current application's NSTimeZone's localTimeZone())
    formatter's setDateFormat:"yyyy-MM-dd'T'HH:mm:ss"
    set nativeDate to formatter's dateFromString:localISO
    if nativeDate is missing value then error "Cannot parse received date"
    formatter's setDateFormat:"yyyy-MM-dd'T'HH:mm:ssXXX"
    return (formatter's stringFromDate:nativeDate) as text
end receivedISO

on inspectMailbox(boxRef, boxPath, sinceDate, seenIDs, outputLines, maxHits)
    tell application "Mail"
        set recentMessages to every «class mssg» of boxRef whose «property rdrc» is greater than or equal to sinceDate
        repeat with messageRef in recentMessages
            set msgID to «property meid» of messageRef as text
            -- Some local messages have no RFC Message-ID: preserve a stable Mail-local id.
            if msgID is "" then set msgID to "mail-local:" & (boxPath as text) & ":" & («property ID  » of messageRef as text)
            if not ((seenIDs's containsObject:msgID) as boolean) then
                if (outputLines's |count|() as integer) is greater than or equal to maxHits then error "Mail search hit limit exceeded"
                set receivedAt to my receivedISO(«property rdrc» of messageRef)
                set senderText to «property sndr» of messageRef as text
                set subjectText to «property subj» of messageRef as text
                set excerptText to «property ctnt» of messageRef as text
                if (count characters of excerptText) > 4000 then set excerptText to text 1 thru 4000 of excerptText
                set hit to current application's NSMutableDictionary's dictionary()
                hit's setObject:msgID forKey:"messageId"
                hit's setObject:receivedAt forKey:"receivedAt"
                hit's setObject:senderText forKey:"sender"
                hit's setObject:subjectText forKey:"subject"
                hit's setObject:boxPath forKey:"mailbox"
                hit's setObject:excerptText forKey:"excerpt"
                hit's setObject:"received-since-window (no keyword filter)" forKey:"searchedTerm"
                set jsonData to current application's NSJSONSerialization's dataWithJSONObject:hit options:0 |error|:(missing value)
                if jsonData is missing value then error "Cannot encode MailHit"
                set jsonLine to current application's NSString's alloc()'s initWithData:jsonData encoding:(current application's NSUTF8StringEncoding)
                outputLines's addObject:jsonLine
                seenIDs's addObject:msgID
            end if
        end repeat
        set childBoxes to every «class mbxp» of boxRef
        repeat with childBox in childBoxes
            my inspectMailbox(childBox, boxPath & "/" & (name of childBox as text), sinceDate, seenIDs, outputLines, maxHits)
        end repeat
    end tell
end inspectMailbox

on run argv
    set lookbackDays to 1
    set maxHits to 10000
    if (count argv) ≥ 1 then set lookbackDays to item 1 of argv as integer
    if (count argv) ≥ 2 then set maxHits to item 2 of argv as integer
    if lookbackDays < 1 or lookbackDays > 365 or maxHits < 1 then error "Invalid bounded search window"
    set sinceDate to (current date) - (lookbackDays * days)
    set seenIDs to current application's NSMutableSet's |set|()
    set outputLines to current application's NSMutableArray's array()
    tell application "Mail"
        set allAccounts to every «class mact»
        set localBoxes to every «class mbxp»
        if (count allAccounts) is 0 and (count localBoxes) is 0 then error "No searchable Mail accounts or mailboxes"
        repeat with accountRef in allAccounts
            set accountName to name of accountRef as text
            set accountBoxes to every «class mbxp» of accountRef
            repeat with boxRef in accountBoxes
                my inspectMailbox(boxRef, accountName & "/" & (name of boxRef as text), sinceDate, seenIDs, outputLines, maxHits)
            end repeat
        end repeat
        -- Application-level mailboxes also cover local archives (On My Mac).
        repeat with boxRef in localBoxes
            my inspectMailbox(boxRef, "Mail/" & (name of boxRef as text), sinceDate, seenIDs, outputLines, maxHits)
        end repeat
    end tell
    -- Only emit once ALL mailboxes succeeded; partial results cannot look like success.
    return (outputLines's componentsJoinedByString:linefeed) as text
end run
