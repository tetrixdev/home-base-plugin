# What is known, and still to be done
Being on this list is no promise.

## Not tried yet
- **A real call with a real account**, and dictating on a phone, with this version. Tried with made-up speech and a stand-in for Claude. Three things matter most: that nothing is lost when the sound on the server stands still for 2 seconds; that a call hangs up when it stops for good, while the work goes on; and that a question Claude asks after such a hang-up can still be answered in the conversation.
- **Stop in a real call**, right after saying something: the call goes on, and Claude answers what was said last. When a request is read just after the press, the call can show "thinking" about 3 seconds too long.
- **A key in the report of a helper on auto.** There a helper hands over with a tool, `SubagentHandback`. That a key is stopped there is built from the documentation of Claude Code.
- **Closing home base during an error of Anthropic**, and a full disk at the first message of a new conversation.
- **Containers for other people** on a real server.

## Known faults
- **Notes with the text of an error of Claude itself** are not looked through for keys. By reading; such a key would only reach your own page and conversation.
- **Notes that were saved before 1.5 with a key in them** stay as they are, and the update does not say so.
- **Only helpers at work in the background when home base stops**: the overview says that they were cut off, but the conversation gets no note.
- **After a call that began a new conversation**, the next new one on that connection gets that model too. The page shows it.
- **Going back to a version before 1.4 while Claude was at work** can give a late note, that something was cut off, after the next update.
- **Keys that can still reach a helper** ([secrets.md](secrets.md), under "Not hidden"): one that a helper keeps in its report after it was told eight times, or that it had said when an error cut it off, reaches the helper that started it, but not the lead. And one in a script that comes with a plugin (not tried).
- **A pause of more than 5 s in the middle of a key** shows its first signs, about 11, so of a short key nearly all: 8 of 9.
- **`sudo hbc update all` can lose a timer** that Claude set for later: it leaves out a container where Claude is at work, but not one where Claude only waits.
- **A file still uploading in a tab that is not shown** does not come along when that conversation is deleted. It is still on the person's own device.
- **Two starts at once after an update that was cut off**, such as the service after a reboot and a person who runs `install`: when forcing the data to the disk takes the first one longer than a second, the second one takes it for an update that goes on, and starts the half-made version. By reading. Possible repair: write `back` in the note first and force the rest after it, and let whoever does not get the lock read the note again.
- **In a call, speech that comes in a burst after a bad connection** is dropped when it is more than 0.1 s ahead, and the page does not say so: [tried.md](tried.md).

## Not built yet
- **Installing**: nothing moves on the screen while the 330 MB of Claude Code come in, so a slow line looks like a hang. And its installer then tells you to change your PATH, which home base does not need.
- **On Windows, staying on without an open window**: a way is being looked for.
- **An undo button on the pages.** Now Claude does it: [knowledge.md](knowledge.md).
- **`sudo hbc update` for everything at once**, with a version that a person approved. Parked until the person decides: [releases.md](releases.md).
- **Backups of containers by themselves**, every night and encrypted, on another computer. Not agreed yet: [containers/docs/later.md](../containers/docs/later.md).
- **Keys**: pages that use one, sharing one, and asking each time: [secrets.md](secrets.md), under "Room for later".

## Tests that are missing
[containers/docs/untested.md](../containers/docs/untested.md) says what has none.
