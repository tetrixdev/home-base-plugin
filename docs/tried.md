# Tried

- **Passkeys at `127.0.0.1`**: browsers refuse passkeys on a bare address. Only the name `localhost`; other names get a page that says so.
- **Only a cookie for the session**: measured in a real browser, a page on another localhost port gets our cookie, also with `SameSite=Strict`. Added a second half, kept in the page's storage, which is per port.
- **`__Host-` cookie name on localhost**: not used there; it needs `Secure`, which not every browser accepts without https. It is meant for the later https addresses.
- **Listening on `127.0.0.1` only**: another account could then answer on `::1`. Main takes both.
- **Sections as scripts in the main page**: replaced by sandboxed frames before it was finished, so what a terminal prints can never touch the panel's session.
- **`'self'` in the frame's security policy**: avoided, since the frame has no origin; full addresses instead. Its own files need `Cross-Origin-Resource-Policy: cross-origin`, or the browser blocks them.
- **A link only in an interactive terminal, also the first one**: dropped by decision. Only after a first setup, because then the link leads to existing data.
- **A web framework** (Hono, Fastify): not used; about 15 routes and one list of checks fit in one file.
- **Do the tests fail when they should?** 25 deliberate breaks, one at a time. 24 were noticed; the one that was not (a reset during the last passkey check) got its own test.
- **Creating the data file in place**: dropped. A first start cut off at the wrong moment left a file of 0 bytes, just like an emptied one. It is now made under another name and then put in place.
- **A file with the process number as lock**: not used; it stays behind after a crash. SQLite's own lock on a separate file ends with the process.
- **Is `node_modules` complete?** Its presence says nothing after a cut-off `npm ci`. npm writes `.package-lock.json` last: 12 downloads killed at different moments were all repaired by the next start.

## Part two
- **tmux to keep Claude running**: not needed, home base holds the terminal itself, and it would be a system package.
- **`node-pty` 1.1.0**: needs a compiler on Linux. `@lydell/node-pty` was used instead, until the beta 1.2.0-beta.19 of `node-pty` came with programs for Linux; it also closes what a program should not inherit, so our own `bash` step went. That step also threw away what Claude printed as errors.
- **`script` from util-linux as the terminal**: works, but the size cannot be changed.
- **Sending the last part of the raw output to a page that comes back**: breaks when it starts halfway a full-screen program. Replaced by a real copy of the screen.
- **The library's copy of the screen as it is**: leaves out how the mouse is reported and a hidden cursor. Added; without it, scrolling after coming back sends nonsense to Claude.
- **Passing output on before it was on our copy**: a page arriving at that moment missed a piece. Now it is passed on when our copy has it.
- **Every page answering the terminal's questions**: gives several answers, or none without a page. Only the server's copy answers.
- **Any message as a sign of use**: the page's own reports then kept a session alive forever while Claude was printing. Now only what a person does counts.
- **Forms in the frame**: the sandbox blocks them. Buttons instead, rather than a wider sandbox.
- **Looking for links after the output pauses**: Claude's screen kept changing, so the button came late or not at all. Now a few times a second.
- **Copying from inside the frame**: needs more rights for the frame. The page around it does it, which also shows the whole address first.
- **Do the part two tests fail when they should?** 24 deliberate breaks. 19 were noticed at first, and one break was a wrong one; tests were added for 3. One more, the page not going to sign-in at once when it is put out, stays unnoticed because the next ticket request does the same a moment later.
- **Real `claude` (2.1.358) on a phone-sized page, without sending it anything**: first screen, folder question and sign-in link appear; the link came through whole, although Claude breaks it over two lines.
- **Starting programs as the terminal library does**: each one inherited the open terminals of the others. Found because stand-ins from broken test runs stayed alive. Now closed first, with a test.

## After the review of part two
- **Lowering the numbers inside the terminal library**: its handlers cannot change a number, only swallow the whole sequence, which then does nothing. Lowered before the library sees it.
- **Only lowering the numbers**: 64 KB of nothing but "scroll one screen" still takes 6 seconds at 300 by 150. Hence also a thread with a time limit.
- **A new, empty copy after a hang, with Claude going on**: not done. The settings Claude made in its terminal are then lost, and output that keeps hanging would do so every 5 seconds.
- **`claude --session-id` with an id of our own**: wrong after `/clear` or `/resume`, and it does not say whether anything was said. A hook does both.
- **Continue without anything said** (real `claude` 2.1.358): "No conversation found with session ID", so the button is not offered.
- **Do these tests fail when they should?** Eight deliberate breaks, all noticed; the test for a long link only after it was made harder.

## The phone route
- **The server adding the phone options**: not used. When adding a device, the server has already sent its question before the person picks a button, and it would have to be told a choice it must not trust. The page adds them.
- **Forcing the QR code**: not possible from a web page; the browser or Windows decides. The normal button stays.

- **Without Bluetooth, through the browser's own QR code**: not possible. The phone has to prove over Bluetooth that it is near. So home base has a QR code of its own for signing in a computer.
- **Letting the phone make a passkey for the computer**: not possible, a passkey stays with its device or account. The computer gets a session instead.
- **Remembering each request**: strangers could fill the memory or push out the owner's. They are sealed and handed out.
- **Typing the number on the phone**: harder to get right by chance than choosing from six, but more work on a phone; a wrong choice ends it either way.
- **Drawing the QR code on the server**: dropped. It took 2 ms, for anyone and without a limit: 200 starts at once made a sign-in take 17 s. A limit per address would keep out the owner behind a shared address, so the page draws it.
- **Counting each step by its request**: dropped. A stranger could fill the table of limits with requests of their own; only the passkey step is counted now.
- **Do these tests fail when they should?** Fifteen deliberate breaks, all noticed; counting the starts only after the test was made harder.
- **A column in the sessions table**: an older version could not put a session in it after going back. A table beside it works for both.

## An own address
- **A port on the Docker bridge**: works without touching the nginx container, but every other container can reach it too. Dropped for a socket.
- **`X-Forwarded-For`**: a list that partly comes from the client. `X-Real-IP`, set by nginx, is one address.
- **Taking the address from forwarded headers**: not done. It is a setting, so a forged header has nothing to change.
- **One limit for everybody**: one client could block all. Per client instead, and nothing to push out.
- **HTTP/2 with `listen … http2`**, which older nginx knows too: tried with nginx 1.28.3 and two sites at one address. The other site, and names nginx does not know, then also became HTTP/2. With `http2 on` only ours did. So an older nginx does not get it from us.
- **Caddy from Ubuntu's packages**: too old, see design-notes.md. Its makers' source was tried with a separate apt, nothing installed: 2.11.9, and with Ubuntu's sources alone `caddy/any-version` is refused.
- **A real nginx in the tests**: 1.28.3, unpacked from the package without installing, with exactly the printed lines. In the test browser the certificate counts as good by its key; without that, browsers refuse passkeys.
- **Do these tests fail when they should?** 19 deliberate breaks. One was not noticed (closing the window with the QR code), and one only by chance (the page about a new address); both got a test. Along the way: a stop signal in the first moment after starting was not a neat stop. Fixed.
- **Are the QR codes readable?** The one for the page and the one for the terminal were read back with a separate program (jsQR). Not yet with a real camera.
- **A cookie that marks a browser that signed in before**, with an allowance of its own: not needed. It would not help on a new device or with a link. The passkey or link itself says it, so that is counted.
- **Counting only failed attempts by address**: then the check comes after the work, and one who may get in could go on without limit. Counting by passkey limits that too.
- **More deliberate breaks**: 11 more, for the shared address, the log and what strangers see. All noticed.
- **The first install** (a runbook, since replaced by `install`): the commands were checked for typing errors, and the service was tried as a temporary unit of an ordinary user. Docker, certbot and a reboot were not tried.

## The terminal in its own process
- **Only refusing input after the end**: makes it rarer. The library's own queue goes on writing after it closed the file number, and what is on its way cannot be called back.
- **Stopping that queue from outside**: works by changing private parts of the library, and depends on the moment. In a process that opens nothing else there is no other file to write to.
- **The copy of the screen in that process too**: not done. Output can make the copy hang, and then nothing could stop Claude any more, except killing the process, which a program that ignores a hang-up survives.
- **`sh` to set the file rights**: gone, that process sets them for itself.
- **Do these tests fail when they should?** All three do without their fix. The one for leftover text only after its programs ran one after the other; side by side it went wrong too seldom.

## Without making the nginx container again
- **The socket in the data folder, with an extra volume**: works, but all sites are away for a moment, and what exists only in the container is lost: perhaps certbot and its cron line. Now the last resort.
- **An access list for the worker's user number** instead of a group: `setfacl` is often not installed and copies lose it. A group does the same.
- **Setting the socket's rights after making it**: goes by name, in a folder that the web server's container can write in too. The rights are now there from the start.
- **The runbook's own lines were run** with a real nginx 1.28.3 and this layout of folders, with stand-ins for `docker` and `sudo`. The other site answered 200 all the time. It showed that the list of site names missed a `server_name` that is not first on its line. Not tried: another account being kept out (needs an administrator), Docker, certbot, a reboot.
- **Do these tests fail when they should?** Four more deliberate breaks, all noticed.
- **A test that failed now and then**: it sent a message before Claude was ready, and then Enter does not arrive as Enter. The tests now wait for Claude. The page does not yet.

## A message that answers a question
- **The `SessionStart` hook as the sign that Claude is ready**: no. With the real Claude 2.1.358 it had already run while the question about auto mode was on the screen, with "Yes" selected.
- **Bracketed paste being on** as that sign: no, it is on during both questions at the start.
- **Ctrl+X Enter** (`chat:queueSubmit`), which would wait its turn: at a question, the Enter in it counts as an answer. Tried at the folder question.
- **The `PermissionRequest` hook**: comes in time for permissions, but not for every question, and the moment between looking and sending stays. A key that cannot answer needs no such moment.
- **Tried with the real Claude**, in a throwaway home and without an account, up to its first prompt: seven messages through home base at the two questions all came back, nothing was answered and the settings stayed the same. Not tried with it: sending a message with Ctrl+X Ctrl+S, and questions later in a conversation.
- **Do these tests fail when they should?** Eight deliberate breaks, sending with Enter among them. One was not noticed at first (text that already stood there); the test now covers it.

## Messages while Claude is busy
All with the real Claude 2.1.358 in a throwaway home, against a small imitation of the API on this machine, without a network.
- **The `Stop` hook as the sign that Claude is done**: not enough. It also comes while Claude goes on with what was queued in its own box, and `!` commands start work without `UserPromptSubmit`. After Esc there is `Interrupt`, and then Claude can still go on with its queue.
- **The title of the terminal** (a spinner while busy): right in every case, but a picture that has changed before. The status protocol says the same in words, and is documented.
- **Ctrl+X Enter**, which waits its turn inside Claude: answers questions. Not used.
- **What was seen through home base**: a waiting message went after the whole answer; "Send now" cut the answer off; a permission question stayed open under a waiting message and "Send now", and the message went after the person's yes; after Esc it stayed; with the key bound to something else the page said "may not have arrived"; with a command in the background messages went on. Each arrived once.
- **Several texts that come back**: each was put above the box's text, so they stood in reverse. The page now remembers what came back and puts the next one below it.
- **A message of a removed device**: the page was closed but its message still went. Giving it back to "whoever is there" could pick the closing page itself, and then it was gone; only pages that are open and allowed count now.
- **Do these tests fail when they should?** Twelve deliberate breaks, ten noticed. The other two were double safety: a check done twice, now once, and one that a second check covers.

## Links and the log
- **The first link in the output of every start**: dropped. Started as a service, that output is the system log, which others may read. Without a terminal it now says to run `./home-base link`.
- **A test that failed about one in ten times on a busy machine**: the page can change size just after a text went in, and the imitation Claude then wrote its size through that text. The real one draws its box again; now the imitation does too.

## One command to install
- **What it was**: a runbook of six steps with 84 lines to paste and a file to edit, followed once on a real server. Most of it is now `install` and one script.
- **The lines for the web server printed, to be pasted**: replaced by a script the person runs. Pasting left the order to the person, and an https block without its certificate makes the settings of all of nginx invalid.
- **A flag for "without a terminal"** on the service: not needed. The service says `start`, a person types `./home-base`; only the second can show a link.
- **Restart during an update from the page**: the command is inside the service and ended with it. Now it goes on in a unit of its own.
- **Asking the new site until it answers, after a reload of nginx**: failed now and then. For a moment the old workers still take visitors, so one good answer proves nothing, nor do three. The script then waited until no old worker took visitors any more; now it waits a second, and asks the new site only.
- **Comparing what the other sites answer before and after**: dropped. A site with a random part always counted as changed, and one that was down for a moment cost a working home base its site. A new file with a name of its own does not change other sites, and nginx checks the settings before it reads them. One exception is still looked at: who gets the visitors with an unknown name.
- **The new version fetching its own packages**: a download that failed left the old version without any. Now they are ready before anything changes.
- **A Node.js that is too old**: the first run fetched one and still said that it could not. The shell remembered where the old one was.
- **Claude Code going back along with a failed update**: not done. It updates itself again within a day, and an old one lacks repairs for security.
- **The data copied with `cp`**: leaves out `handed.key`, and what SQLite has not written into its file yet.
- **An output that nobody receives any more**: after a lost connection the new version could not write its last lines, ended with an error, and the update took it for one that does not work and went back. Now a lost output is no error.
- **Files of the chat copied for real**: twice the room on a disk that can be nearly full. A second name costs nothing, because they are never changed.
- **`HOME_BASE_CLAUDE_INSTALLER` to test the installer**: a setting only for tests in the real program. A stand-in for `curl` does the same.
- **Tests that ended the server and not the update that was still going on**: it found its server gone, went back to the old version and started another one, now and then more than 5 seconds later. Now everything with that home folder is ended, and what a stopped test run leaves behind ends by itself.

## The chat
- **One Claude at a time for all conversations**: simple, but a second conversation had to wait for the first, and looking at another ended what ran. Now one process per conversation.
- **A fixed maximum of eight**: dropped. Memory is the real limit.
- **A process per message**: works, but takes MCP servers down and up each time and is slower. One that stays open does all we need.
- **Claude's own queue for messages while it works**: works too, but after a stop it goes on with what was waiting. Ours leaves that to the person.
- **Deciding at each update whether the view is near the end**: not done; two earlier chats pulled readers back that way. See the design notes.
- **Text in elements from the parts the Markdown library finds**: replaced, because HTML comes in loose pieces there. Now everything goes through one list of allowed tags.
- **Keeping unsent text after a pause in typing**: lost what was typed right before a reload. Now at every change.
- **A permission card that scrolls without a word**: with 60 empty lines in it, the end of a command was out of sight and Yes worked. Now emptiness is counted in words, the card says how many lines are left, and Yes waits until the end was in sight.
- **Claude's own description as the title of a card**: it can say "Show the date" above anything. The title is ours now, and Claude's words are marked as such.
- **The limit of a connection below the limit of a message**: a long paste closed the connection and was sent again for ever. The page now looks first, and the server has room for the longest message in any script.
- **"Show all" that follows the end**: a long command jumped to its last line and Yes came on, with the middle never seen. It now opens from its top, and only what went past without a jump counts as seen.
- **Deleting while Claude does not stop**: a message that waited started Claude again in the deleted conversation. Nothing goes in or on while a conversation is being deleted, and what fails in one conversation is written down and does not end home base.
- **Taking all cards away at the end of a turn**: a helper in the background asked something just before that end, its card became "Not answered", and it waited for ever.
- **Counting only background work as a reason to keep a process**: timers and `/loop` are not in that list, so they were lost after ten minutes. A hook at the end of each turn does tell them.
- **Passing a card's calls through Claude Code**: it has no such request (three names tried with 2.1.358). So the tool server is started once more.
- **A card written into a frame with `srcdoc`**: that takes over the rules of the chat, where no script of others may run. An empty page with rules of its own does it.
- **Trusting the browser's list of requests in the test for escapes**: it also names those that it blocks. A real server counts now, and the test fails when either lock is taken away.
- **"As set in Claude" as a choice of model**: after another choice, Claude Code goes back to its own default and not to the person's setting (tried with 2.1.358, two ways). So it is only there until something is chosen.

## Files in the chat
- **A file in one request**: stops at 1 MB behind a standard nginx, and everyone would have to change theirs. In pieces it also shows how far it is, and goes on after a lost connection.
- **Over the live connection**: not done. It has the same limit of 1 MB, needs text for bytes, and holds up what Claude is saying.
- **Attached files in Claude's own folder**, so that no flag is needed: not done. That is the person's project, often with git.
- **Making pictures smaller on the server**: needs a library that reads pictures of strangers. The browser has one, and does it in the locked frame.
- **A tool with which Claude hands over a file**: an extra process, or a way that is not documented, and more code. **A folder that home base watches**: Claude has to copy the file there, which asks the person each time. A line in the answer needs neither.
- **Finding that line with rules of our own**: replaced by the Markdown library the page uses too, only its first step. That one takes at most 50 ms for 100,000 awkward characters.
- **Do these tests fail when they should?** 42 deliberate breaks, 39 noticed. Two were weak tests (the size of a piece, and a file that arrives while another conversation is shown), now better. The third is double safety: a file is looked at before it is opened and again after; with both gone it is noticed.
- **Copies of handed-over files among the attached ones**: Claude reads there without asking, so handing over a file was a way round its questions (found by a reviewer). A folder of their own with a `deny` rule: enough in the usual folder, but `cat .../*/*` still read the copy when the conversation worked in a folder around our data. Taking away the rights of the file: does nothing for a home base that runs as root. Scrambled: holds, though in such a folder Claude could still read the key beside it, so that is now sealed with one that nobody may read.

## Drafts and search
- **One draft that changes its owner when the server answers**: text went to the wrong conversation when an answer came late, twice, or not at all. Changing it at the press repaired one case and made two new ones, because the answers for the old one were then lost. Now the owner is fixed (`drafts.js`), and a test does everything in any order over a bad connection.
- **Search in the order of the conversation**: 17 s for 30,000 messages, because there is no index for that order. By id: 1.3 s.

## Cards from tools
- **A card in the conversation itself, shown at once**: a check found four ways through. Its changing height moved a Yes under a finger, any press in the chat counted as its own, a loop in it froze the chat at every opening, and it used tools by itself. Each could be patched; a window that opens on request takes three of them away, and is less code to follow.
- **`navigator.userActivation` for "was there a press?"**: says nothing about where. Looking at which frame has the focus does not help either, because a card can take the focus itself.
- **"From now on, open this site at once"**: a second press of Space could tick it, and it went by the server's name, which another can take. It saved one press, so it is gone.
- **A timer before "Open" may be pressed**: it goes on while the page is kept busy, and a waiting tap opened 4 ms after the question was first drawn. Pictures are counted now.
- **Passing the time of a press on as time of day** (`timeOrigin` + `timeStamp`): after the computer's clock was set 20 s back no press counted, and 20 s forward the first moment did. Now in the clock of our own page.
- **The whole row waiting with "Open"**: a card that kept the page busy kept Close waiting too. Only what does something waits.
- **Counting clicks in the card**: browsers make a trusted click by themselves, for a label that a script presses. So the end of a touch and the keys Enter and Space are counted.

## Dictating
- **Words on the screen as the sign that Claude listens**: somebody who dictated "transcribing" made it wait for ever. The recorder at the sound server is a sign that cannot be said.
- **Passing sound on as soon as the recorder is there**: the first word was lost (found in the prototype, 5 of 5 right with 300 ms of silence first).
- **Reading the words from the screen**: broken over lines and mixed with its own hints. Ctrl+G gives them exactly.
- **A second speaker as the microphone, with a player in front of it**: fell further and further behind. A pipe does not.
- **A fixed list of packages for the sound programs**: each system misses others (7 on one machine, 23 on another). apt itself knows; here 21 packages, 4.8 MB, under a second.
- **Keeping all that apt gives**: 153 MB on a bare server, nearly all video codecs and such for parts of PulseAudio that are not used. Now only what `ldd` says the programs load.
- **Asking the browser for 24 kHz**: not every browser can connect a microphone at another rate than its own, so the page does the converting.
- **Removing the private folder at once at the end**: PulseAudio, still ending, made it again. Now after its end.
- A microphone at 8 or 16 kHz (a headset in calling mode): the worklet gave at most one sample for each that came in, so speech came out too fast and too high. Now it gives what lies between two samples; tried from 8 to 96 kHz.
- Listening that stops by itself (Claude, its recorder or the sound server gone) was only noticed at Stop. Now it is watched, and the page gets the words so far and hears that some may be missing.
- **One yes or no for whether Claude records**: at its first press the real Claude opens two recorders and lets go of the first, which looked like the end, so each first dictation was cut off (8 of 8, found on the real one; the stand-in had only one). Now they are counted, and the stand-in does the same.

## Calling
- **Limiting "Voice requests while locked" to our calls**: 16 likely names through `--settings` changed nothing (2.1.358).
- **"Started a call" as the sign that Claude listens**: it says that 0.5 to 0.9 s too early, and what is said then is lost. The line under the box is right.
- **Emptying the page's sound when Claude stops speaking**: would also cut the end of a normal answer. A short queue does it: never more than 0.3 s.
- **Four round buttons beside the text box on a phone**: 90 px were left to type in. There they have a row of their own.
- **Going on in the same conversation, so the call knows it**: it does not, 0 of 10 questions right with the real one. Nor with the same text in `--append-system-prompt` (0 of 10) or in `CLAUDE.md` (0 of 2). Typed during the call: 10 of 10.
- **Finding out which spoken request was refused**, to offer "Send as message" only there: no field says so and the words differ each time. So it stands under each spoken line of the person.
- **A fixed wait between typing a command and Enter**: on a busy machine both can arrive together, which counts as pasted. Now Enter waits until the words are on the screen.
- **Letting Claude answer what it was told of before**: its voice then said something about that answer each time, and 4 of 4 questions spoken over it were lost. No wording of the last line prevented it. Stopping the answer does: 12 of 12 questions right with the real one.
- **Telling Claude to point to "Send as message"**: 0 of 4; it keeps naming its setting. The page says it instead.
- **Watching only an open connection for silence**: one that hangs while it opens or closes was never given up, so a call that lost its line before Claude listened stayed at "Connecting" (about 1 in 10 runs of a test that by mistake went on too early). Now every one counts, 6 s.
- **Refusing a call while the last one ends**: Claude takes up to some seconds to end, and whoever called again at once read "You are already in a call". Now the new call waits for that.
- **Reading the whole screen for Claude's questions and refusals**: a conversation with "can I trust this folder?" or "Enter to confirm" in it could never be called, and one refused call (no microphone) would have refused all later ones, as Claude keeps that line. Seen with the real one.
- **Calls without tools** (until this version): safe, but a call that cannot do anything was not what it is for.
- **Work by voice, with the real one** (2.1.358, a computer where it can tell whether it is locked, setting off): a request became a message of the person 0.7 s after it was said, and was carried out. In "asks first" the hook `PermissionRequest` brought the question of a Write out twice, and the yes back after 8 s. Talking on during the work: yes. Hung up during a command of 25 s: the voice ended at once, the work went on and was done 17 s later.
- **Saying yes to a question**: Claude's voice says that it cannot approve anything and points to the screen.
- **What was said, from the record alone**: during work it comes there only when the turn is over, up to 15 s late. On the screen it stands at once.
- **No box means no call**: while Claude asks something there is no box to type in, and the call seemed over after 1.5 s. Now the last line counts then.
- **Test calls beside the person's own call**: their words broke off at about 20:51:30 and 20:53:06, both during one of our three calls (20:49:11 to 20:49:33, 20:50:10 to 20:51:57, 20:52:17 to 20:53:27). A second possible cause: tests of several helpers ran then, with a load above 18. Earlier 12 calls two at a time had gone well, so that says little.
- **The setting through `/config key=value`**: not possible for one that wants a yes in the panel, by Claude Code's own documentation. So the person presses the key.

## Reading
- **Quoting only what is wholly inside the conversation**: a triple click on the last message ends its selection at the start of what comes next, outside, so nothing was offered. Now where it starts counts.
- **Claude's thinking without asking for it**: with Opus 5.6 the block comes empty. With `showThinkingSummaries` it says what was weighed; one try each with the real one, first word after 4.8 s against 4.0 s, which is within what thinking differs from time to time. `--thinking-display` does the same, but a flag that an older version does not know could stop it from starting.
- **Showing a thought while it is being written**: left out. The line below says that Claude thinks and for how long, and the thought is there when it is done.
- **The time of a step from its start to its end**: counted the wait for the person's Yes too. It now starts at the Yes.
- **Colours for code up to 50,000 characters**: half a second for a text of only `"\\`, because each quote looks for its end. That grows with the square, so now up to 20,000.

## The question about the folder
- **Down and Enter as soon as the question stands there**: Claude Code (2.1.358) ignores an Enter within about half a second and goes back to "No". So: look, and again only if it is back at "No".
- **Pressing Enter again when nothing changed for 2 s**: a Claude that was slow for 2.2 s got two, and the second answered its next question (found by the check, also with the real one). Time says nothing; only the screen does.
- **The words of the question anywhere on the screen**, as for a call: too loose for an answer that no person sees. Now the whole screen must be that question.
- **Only the path as proof that a folder is ours**: a `~/claude-workspace` with files of a stranger can have been there before. Now the folder that was made is remembered.

## Loading
Measured through a relay with the delay and speed of a phone, until the conversation came in.
- **Keeping and compressing alone**: 26 files, F5 in 1.5 s, but only in a test browser that shares its cache. As Chrome does it by default, frames without an origin keep nothing: 71 KB again each time.
- **The frame's files as one each**: opened later, on new connections, 3.6 to 3.1 s.
- **The frame's files given by the page around it**, which could keep them: not built. The frame would lose its own rules (CSP) or need them loosened, for about 0.3 s on a slow line.
- **"Who is signed in" and "what is this" asked together**: slower on new connections, since the second needs one of its own. Now one question answers both.
- **The first ticket asked for while the frame loads**: saves one wait.
- **The text box before its script is there**: what was typed in it was wiped, 6 of 6 with the script 1.2 s late (found by the check). It is now read when the script starts and comes after what was kept. Closing the box until then would have been as safe, but whoever begins to type at once loses that time. Until the conversation has come in it is only in the box, so a reload before that loses it.

- **Taking back "do not ask again"**, with the real 2.1.358. A rule given with the answer: nothing takes it out. An `ask` rule on top of it: Claude asks again, but no longer suggests a rule, so it could not be allowed a second time. The rule as a setting of the process: 5 of 5 not asked again in the same turn, asked again after taking it back. Starting Claude anew without the rule would also do, but ends what runs in the background.
- **The time of a step from when it began to when it ended**: with two at once, the second had the wait for the person on the first in it (found by a reviewer: 1661 ms, 1200 of the person).

- **A preview of PDF**: 10 files of the test set of PDF.js: 8 good, scans in JBIG2 and JPEG 2000 among them, first page in 0.1 to 0.3 s; one with a password says so; one in Japanese without letters stays empty. The module worker of PDF.js itself did not start in the locked frame, a plain one that imports the same code did.
- **The width of the frame read again for each page of a PDF**: 5000 pages took 11 s to open (found by a reviewer), because the browser worked out the whole page anew each time. Read once: 0.3 s.
- **PDF.js brings a drawing program for Node** (35 MB) that a browser does not need. The packages are now fetched without optional ones, and the look whether all packages are there leaves those out. An update from an older version still fetches it once.

## Leading helpers from the chat
Tried with the real 2.1.358 against a stand-in for Anthropic's service.
- **Reading a message as "with Claude" once it is handed over**: too early; Claude can still drop it at a stop or by a hook. Now only when Claude repeats it.
- **A made-up next turn for what was not read when a turn ends**: could hang if a hook drops the message. Left out: Claude says itself that it begins.
- **A plain interrupt**: what waited started a new turn right after the stop. With `cancel_queued` it is dropped and comes back to the person.
- **Stop at once, also with helpers**: hours of their work could go with one press on a small button. With helpers it asks once and says how many; without them it stops at once.
- **Auto, trusting the answer to `set_permission_mode`**: Claude says yes, also where its safety check does not exist, and then refuses each step while telling that nobody can be asked. Now that sets the conversation to ask first.
- **A button of its own for asking first or auto**: no room beside the model at 360 px. Both are in one button of two lines, with one dialog.

## A team in a conversation
- **Giving the typing back only while the mouse is not over the page, and never on a touch screen** (went, found by a reviewer): a running page could take what was meant for Claude in exactly those cases. Now the locked frame's word that a person really pressed in it decides. Not tried in a browser yet.
- **`--add-dir` for the folder with the instructions** (went, found by a reviewer): it gives more than reading, so in auto a misled helper could change what every later team is told. Now a rule to read it and a rule that refuses to edit it. Tried with the real 2.1.358: read without a question, edit refused.
- **`flock --no-fork` for the turn of heavy work** (went, found by a reviewer): what a command left running in the background kept the turn for ever, and one inside another waited for itself. Now the script holds the lock and the command does not get it.
- **A page that never stops, in the locked frame** (stayed, repaired): it stood in the same process as the chat and the page around it, so nothing answered, and a reload did not help. `--site-per-process` saved only the page around it. With `Document-Isolation-Policy: isolate-and-require-corp` on the locked frame the chat answered in 4 ms (Chrome 161). It holds for cards of tools too.
- **The list above the text box beside the overview** (went): the same helpers stood there twice, and on a phone, with a question open, nothing of the conversation was left. With the overview beside it the list is away, and under a question it is one line.
Tried with the real 2.1.358 and its smallest model, each once.
- **Our own tools as an "SDK server" over the line of the chat** (stayed): arrived at the first try, also for helpers. No port and no process of its own. Helpers first had to look the tool up; `anthropic/alwaysLoad` is there to save that.
- **The roles as `agents` in the first request** (stayed) instead of in the command line, where eight roles with the shared rules come near the most that one argument may be.
- **The result of a helper from what Claude Code says when it is done** (went): for a helper that hands over a report that only says "delivered to you as a message", which stood in the bar as its result. Now it comes from the handing over itself.
- **A helper from before a restart** (works): woken by its number it goes on, with the role and task from our own table, because the waking does not tell those.
- **A page that opens and runs by itself** (went before it was built, found by a reviewer): no browser closes WebRTC, so a page can send out what is in it, and one that keeps the browser busy takes the chat along. Now it stands there without scripts until "Run".
- **A pane that opens beside the chat by itself** (went before it was built, found by a reviewer): the chat gets narrower and every button moves. Now its place is always there with a team on a wide screen, and elsewhere it opens by a press.
- **Telling Claude why a page could not be shown** (went before it was built, found by a reviewer): it could look around with that without asking. Only the person reads why.

## The check
- **More test files at a time** (20 cores, without the sound tests): 5 took 42 s, 8 took 37, 11 took 40, 14 and 22 took 41 and 45 and tests failed. Each file runs several tests side by side already, so more only wait for each other.
- **Tests with sound beside the others**: on a busy computer words got lost, because they go at the speed of speech. They now come after the others, two files at a time. That costs a few seconds and three full checks in a row passed.
- **Four tests at once that look at a new Claude**: a look waits until nobody speaks, for the whole process, so they waited for each other without a queue, and one took 10 to 40 s (found by a reviewer, as a check that failed now and then). One after another a look takes about 5 s and the file as long as before.
- **Leaving the lock to whoever starts the check**: some did and some did not, and two at once made each other fail. Now the check takes it itself. The system lets go of it when the check ends in any way.
- **Tests that leave their folders when they are stopped**: a few dozen stopped runs filled a /tmp of 16 GB, and then nearly everything failed. The folders are now in one of the check itself, which the next check removes. The stand-in server also copied 167 MB of programs that links in /etc lead to; now it copies the links.
- **Does it show when an installed part fails?** 17 deliberate breaks in installing, updating and the check of a new Claude, 16 noticed (two only after a test was added: the copy that goes after a week, an installer that arrives half). Not noticed: closing our data file before the old one comes back. SQLite itself seems to see that; it stays, because SQLite warns against it.
- **`curl … || wget …` in one substitution**: what curl got before it broke off stood in front of what wget got. Now each starts anew.
- **Going back only from the memory of the update itself**: after a power cut in the 15 seconds that it waits, home base stayed down on the new version, and `update` said that it was the newest already. Cut off while the data was put back, the next update removed the only whole copy. Now a note tells it, and the next start finishes the way back: 28 of 28 moments end well.
- **Every command looking at the lock of the update**: a service that started in the moment that `health` held it took that for an update that goes on, and started the half-made new version (found by a tester). By hand, with the lock held for 0.4 s: before, the new version on the damaged data; now the old one with its data after 0.6 s. A start by a real update takes a second longer.
- **`git reset --keep` for the way back**: after a cut-off git can have written half of the files, and then it keeps those. Now it puts back exactly the files that the update brings.
- **Removing only git's `index.lock` before the way back**: a git that is cut off can also leave the locks of HEAD and of the branch, and a damaged index. Then home base stayed down for good. Now all of those go, and git makes the index anew.
- **A second home base by settings of the surroundings** (`HOME_BASE_DATA`, `HOME_BASE_PORT`): the service name was fixed, so its `install` would have overwritten the service of the first, and a command without those settings would have been about the first. Now a file in its own folder says which one it is.

## Knowledge and small pages
- **One Postgres on the main server with everybody's databases**: dropped before it was built. A function hidden in a person's database ran with full rights when the owner restored it, a container would talk to a program with the owner's rights, and a container's own backup would not have that data.
- **Postgres from npm** (`@embedded-postgres`): 24 MB, runs anywhere, but only `postgres`, `initdb` and `pg_ctl`. No `pg_dump`, so no backup.
- **Restoring all rows at once** (`pg_restore --data-only`): fails, because it puts the items in before their kinds. Now table by table.
- **A form in a page**: a locked frame may not send forms, and then the browser does not tell the page either, so "Add" did nothing. `inside.js` now tells the page itself.
- **The whole row before and after in the history**: 11 MB for five changes of the title of a large item. Now only what changed.
- **Looking for a newer Postgres in the system's own lists of packages**: those can be weeks old, for example in a container, and then nothing is ever newer. Lists older than three days are now fetched anew, for this one look.
- **What was not sent yet as one row in the browser's storage**: two tabs that send at the same time each took one away, and so lost a change (found by a reviewer, by reading). Now each change has its own place, and one tab sends at a time.
- **Two renames, one after the other, at the end of a restore**: cut off in between, the next start would have made an empty database. Now both at once, and an empty one is never made where an old one is.
- **Ending only what is idle for too long**: a member who keeps it busy could hold up everybody. Now by how long it goes on.
- **The check for a full database on every change of `kind`**: it also stopped home base itself, which adds the kinds at each start. A full database would never have started again (found by a reviewer, by reading). It now holds for people and not for home base.
- **Calling a busy database a wrong question**: the page then threw the change away. Now it keeps it and sends it later.
- **Tidying before the backup**: when tidying failed, there was no backup either. Now the backup comes first.
- **Knowing people in the shared database by name**: whoever is called "the owner" would get the owner's login (found by a reviewer, by reading). Now by the number of their container.
- **Letting someone in again with the login they had**: another person with that name would stand in the history as the first one. Now a login is never given twice.
- **`home-base share NAME on`**, for a shared database beside what is only yours: refused from the start, so it is gone. The container manager lets people in.
- **Cleaning up backups by number only**: failed ones pushed out good ones, and 14 large ones fill a disk. Now half ones do not count, and all together have a limit.
- **Letting the owner of the tables read in a backup**: pg_restore runs what is in the file as it stands, so a changed file could leave functions and rights behind (found by a reviewer, by reading). Now a login that can only add rows.
- **Keeping the numbers of actions and logins of a backup from another Postgres**: both begin again at 1 there, so one undo took back two actions, and one person's changes stood under another's name. Now a database knows where it belongs.
- **One queue for unsent changes, that stops at the first that cannot go**: a shared database that is away then held up what is only yours too. Now each database waits by itself.
- **Keeping the last 14 backups, whenever they were made**: a few by hand on one day pushed out those of other days. Now one of each day, and all of the last day.
- **Numbers after a restore from the backup alone**: a phone could still have a change for an item that was made after that backup, and a new item then had its number. Now they go on past all that were given here.
- **Replacing the programs while Postgres runs**: it loads parts of itself later on, and would then mix two versions. Newer ones now lie ready until it starts again.

## Secrets
- **One hook that cleans what tools say** (109 cases with the real Claude Code): 20 let a key through, among them commands that fail, time out or are watched, errors of tool servers, and a hook that crashes. A filter around every command fixes most of these; the hooks stay for what is no command.
- **A PreToolUse hook that rewrites the command**: breaks the person's own rules on what may run without asking. `CLAUDE_CODE_SHELL_PREFIX` leaves them alone.
- **A list of the ways a key can be written**: missed colours of `grep` inside the key, `\/` of PHP, lines of `base64` and the first 20 signs (found by a reviewer). Now every piece of 12 signs counts, with what stands in between left out.
- **The filter gets the keys from home base**: then every command has all of them at hand. Now it sends its text and gets clean text back.
- **The filter as a Node program**: 140 ms per command, and its last words got lost when it ended before they were written. With bash and cat only: 16 ms.
- **No message any more once a key is in the conversation**: ended the work at the moment that somebody stored a key which was there already. Now only what Claude has not read yet counts.
- **A message that a hook stops**: Claude Code then never says that it has the message, so the chat kept waiting. It is now marked as not sent. This also held for a hook of the person.
- **Claude Code does not read a `CLAUDE.md` in the scratch folder of a session**: a test there says that `CLAUDE.md` is ignored. The tests have to run elsewhere.
- **What was held back is shown after 20 ms and then forgotten** (found by a reviewer): a key printed as 11 signs, a pause, 11 signs came out whole. Now the signs already shown are remembered, and what follows is judged together with them.
- **Holding back without a limit** (found by a reviewer): after one letter, a long run of zeros was held and looked through again with each piece. Now at most twice the longest key and 4 KB. 100 MB of zeros: 0.8 s. The first repair missed empty lines, which are shown at once but were still kept (found by a reviewer).
- **What Claude has not read ends at its last line in the file** (found by a reviewer): a message with several tools is several lines, with answers in between. Now it ends at the last *message*.
- **`bash` for every command**: Claude Code writes for the shell of the person. With zsh the command now goes to zsh.

### Together with messages said during work
- **A message that a hook stops belongs to the turn that runs**: not so. Of messages said during work Claude Code tells by number that they are over. Messages that wait together become one turn, and then the hook stops all of them, also one that already came back as read; the result of that turn (`num_turns` 0) has their numbers. Going by the last number that was `started` (one version) left the first one hanging. Tried once by hand with the real 2.1.358: one to four messages, any of them stopped, at rest, during work and beside a helper; each was read or came back, and nothing hung.
- **A held turn without numbers counted as the message just sent**: it can be the report of a helper with a key in it. Tried with the real one: then the result has an `origin` and no numbers.
- **Checking for keys before looking whether the message had arrived already**: after a lost connection the person was asked whether they were sure, and sent it twice.
- Tried in the same way, through the chat: a stored key typed during work is refused and kept nowhere; after a changed effort and after "do not ask again" what is read stays hidden; "the key is saved now" reaches Claude during the same work, once.
- **Calls and keys**: a call has the same door as the chat. Its own hooks (questions, end of a turn) and those for keys hold beside each other: tried once with the real 2.1.358 in lines, not in a call. A question came through the filter around commands, and what the command said was hidden.
- **The PATH for keys in the place of the one of the sound room**: on a server without `arecord` every call failed with "no microphone found" (found by a reviewer). It was not seen here because the tests put the programs in the PATH of home base itself. Now both, and a test with only our own.
- **Enter a moment after typing in a call**: a question that comes up just then would get it as an answer. Now it is only sent while the box is there. Typing the words still goes a moment before that look.
- **One backup a day, at the start** (gone): on the first day it was made before anything was entered. Now each backup says how far its changes go, and a new one is made within the hour, or at a stop, when there are later ones.
- **Undo that puts every field and row back as it was** (gone): it took away what others had put on a list since, and overwrote their later changes. Now it looks in the history at who touched each field or thing since, and leaves that alone. When someone takes back another person's action, nothing that anybody did since is touched, also not by that other person: it is not theirs to lose.

## The release run of version 1.0
- **`--add-dir` for the uploaded files**: went. That makes it a working folder, and in auto the real 2.1.358 changed a file there with Edit, Write and `echo >>` without any check. An `ask` rule for Edit stopped the first two and not the command. Now one `allow` rule to read it: Read and `cat` go as before, the rest is checked or asked like anywhere else.
- **One call at a time, kept for the whole process**: home bases in one process (only in tests) refused each other. It belongs to one home base now.
- **A choice of the mode still under way when home base closes** looked at the closed record: an error nobody caught (from reading, not seen again). Closing waits for it now.
- **Help inside the label of a field** became part of its name for a screen reader. The label is the name now, and the help its description.
- **3000 times `cat` as large output**: measures how fast programs start (2.9 s for 1000, the same with its output thrown away), not the filter. One `awk` gives the same bytes.

### Tests of the release run
- **A stand-in that answers the same words once per file**: tests at the end of the file said words that an earlier one had used, so nothing happened and they failed. Nobody saw it, because the file was always cut off at 45 s first, and the number of tests it had to have was too low. Now each test begins anew.
- **A press "in the first moment" of a card, just by pressing at once**: on a busy computer it came after 0.6 s, and then it rightly counts. Seen by waiting 0.75 s on purpose: the same failure as in the release run. Now a press that came late proves nothing and the card is opened again; one that counted within 0.6 s is a fault.
- **Expecting a question for `sleep 4; echo built`**: Claude Code 2.1.358 does not ask for that, also not in a conversation that never was in auto.
- **300 ms of delay to be sure that a refusal comes after going to another conversation**: on a busy computer the refusal was there first, and the page rightly said something else (seen by waiting 0.8 s on purpose). Now nothing comes back until the test is in the other conversation.
- **8 test files at a time on half of the computer**: each whole run then had one failure, each time another one, of a test that passes alone. The number was right for 20 cores. Now it follows the cores that the check may use.
- **An answer within 1 second to show that home base goes on while a copy of the screen hangs**: it took up to 0.8 s with other tests beside it on a busy computer, and 0.02 s alone on one just as busy. Now it looks at the usual time and at one as long as the hang. It also missed a home base that stood still for 5 s, when that began in the pause between two questions; now that pause counts too.
- **A key in short pieces, in JSON that a command prints** (found with the fast tests): `\n` there is a backslash and an n, and that n stood in the middle of the key. Pieces of 12 signs or more were found, shorter ones not. Leaving out every written-out line end does not do: the n after a backslash can also be of the key. So such a text is read in both ways. That took up to 5 times as long, until the room for reading was used again. Now ordinary output takes as long as before, and JSON full of line ends 1.4 times (30 MB through the filter: 288 to 404 ms).

## Four weak places (1.1)
- **A message to Claude at rest was "sent" before Claude had it**: tried with the real 2.1.358 by copying the data between giving and the answer: after a restart it says that it is not sure, also for one given during work. The message is on the disk before Claude gets it, which costs one write to the disk for each.
- **Marking the message as still waiting instead**: not done. The page would offer to take back what Claude is about to begin with.
- **A session with only tickets** ends after 24 hours (clock moved by hand); before, a page that reconnected kept it for a week. That was not enough for the chat: with each new connection it also asks for its conversation (`open`), which counted (found by a reviewer). Now that one says `again` and does not count.
- **A connection that hangs while it is made** ends after 10 seconds, as long as a ticket works, and is tried again (tried with a stand-in for the browser).
- **A message under way made a conversation anew that was deleted at another page** (found by the fast tests, `weak:6`): the page names a new conversation itself, so the server could not tell a new one from a deleted one. It keeps the names of the deleted ones now, and nothing else of them. Letting the page say whether it is new: not enough, because the first message of one can be sent twice, before and after it was deleted.
- **Telling only pages that show a conversation that it was deleted**: text typed there and then left for another tab was out of sight for good (found by a reviewer). Every page of the person is told now, and one that had no connection asks for where it has text.
- **Writing small files under another name and renaming them, without forcing them to the disk** (gone): the change of name can reach the disk before what is in the file. Tried by hand: with an empty `logins` or `superuser` the knowledge never starts again, though all data is whole. Now src/whole-file.ts forces the file and then its folder.
- **The hook for prompts as the place for all that a helper hears** (found by a tester): it only runs for the lead. What a helper got from another helper, or as its task, passed no hook. Now it is refused where it is sent, before SendMessage, Agent, Skill and Workflow. The report of a helper to the helper that started it in the background passes no hook for prompts either, and comes in a message with the role `system`, so a count of only what a `user` said does not see it.

## The sound server stands still (1.2)
Tried without any sound: a stand-in for the sound server that only passes pipes on, stopped with SIGSTOP during 3 s of speech. The real sound server, a real call and a phone were not tried after the change, because the person could be calling.
- **What was lost, by a tester with the real sound server**: 0.9 s after a stop of 1 s, 1.4 s after 2 s. Two causes. The pipe holds about 1.3 s, and what did not fit was dropped. And the space bar was let go 0.1 s after the last piece went in, while the rest was still in the pipe: at 1 s that was all of the loss.
- **Keeping what does not fit, alone**: not enough because of the second cause. A pipe does not say how much is still in it, so a recorder of our own listens at the same microphone. It costs one small process (`pacat`) for as long as Claude stands ready to dictate or is in a call.
- **After the change** all 3 s came out whole and in order after stops of 1, 2 and 5 s, also as in a call after 2 s. The old code lost 0.74 s after 2 s with the same stand-in, which only shows the first cause. A stop of 14 s as in a call: 12.4 s of 16 s heard, 3.6 s dropped, as meant. A stop without end: ended after 30 s.
- **Counting the stop as time that is over** (first version, gone after reading it through, not tried): in a call, what waited would seem ahead of time, so the speech after it would be dropped.
- **Speech that comes in a burst after a bad connection** is still dropped in a call when it is more than 0.1 s ahead, as before, and the page does not say so.
- **Three points of a reviewer, by reading**: when Claude stopped listening by itself, the page only heard it once the person stopped speaking; after 30 s only the sound ended and not the Claude in it; and waiting for our own recorder could take minutes.
- **Ending Claude together with its sound, also in a call**: not done. It would cut off what Claude is doing. Now the call is hung up and the work goes on.
- **Standing still seen from whether there is room for more** (gone): with only silence going in, a little room always stayed free, so at rest it never ended. Now it is seen from what comes out.
- **Dictation and calls from start to end**, with the stand-in for Claude and with pipes for all sound programs: 3 s heard as 3010 ms after stops of 0, 1, 2 and 5 s; the recorder ended while the person went on speaking: told after 0.3 s and the words after 0.8 s, with the speech still going on; a call stopped for 2 s: 1300 of 1300 ms; a call stopped for good while Claude worked: hung up after 30 s, and the work was done 5 s later.
- **Claude stops listening less than 0.3 s before the person ends** (found by a reviewer): the last words were lost and nothing said so, because only a longer absence counted. Now home base also looks whether Claude still records when it lets go of the space bar. Tried with the same stand-ins: ended 0.15 s before the end, the page gets the warning; five normal dictations, one of them of 60 ms and one with a stop of 2 s, got none.
- **Looking in Node.js whether home base was started with `nohup`** (does not work): Node.js puts what a signal does back to normal at its start, so there it always looks the same, and `nohup ./home-base` ended when its terminal closed, also before we listened to that. The file `home-base` looks it up before Node.js starts, and passes it on.
- **A key in the report of a helper, stopped at that helper** (stayed): the SubagentStop hook says `block`, and the helper goes on with our words and reports again. Holds also for the agents of a Workflow, whose words the script gives to the next one. A helper that never takes the key out is asked eight times. Leaving that count to Claude Code went wrong: it begins anew at each use of a tool (found by a reviewer), and a helper that used one in between made 523 requests in 10 s. Now home base counts. **`continue: false` instead**, after the first time (went): it ends the helper, but its report with the key goes to whoever started it all the same.
- **A key in a web address, where each program writes other signs as a code** (true: `encodeURIComponent` leaves `' ! ( ) *` as they are, and we only looked for all of them written as a code; also a space as `+`, the `/` that Python leaves, and an address within an address showed keys). One more form of each key for each program: not done, because mixtures never end. Now the second way to read a text, which was there for line ends written out in JSON, reads all codes back (`%27`, `%2527`, `\u0027`) and leaves out every `+`, in the text and in the key. By hand: 13 ways of writing with 6 made-up keys (something of the key left in 28 of 78 before, sometimes only a few signs; in 0 after), and 6000 random mixtures, whole and in pieces: all hidden, nothing beside a key lost, JSON still readable. Ordinary output takes 4.1 ms for each MB (was 3.6), base64 12.2 (was 4.4), because its `+` asks for the second reading.
- **Letters such as é, and codes of HTML** (stayed, for 1.3): UTF-16 and Latin-1 have one byte for é where we looked for the two of UTF-8, so the bytes of UTF-16 are now two more forms of each key. `\u00e9` and `&#39;` are read back in the second way to read a text. By hand: 15 ways of writing with 5 made-up keys, with real Python for some (22 rows of 75 wrong before, 0 after); 100,000 random mixtures: nothing left, when a program writes the same sign the same way each time. Without that, about 1 in 1000 showed a part, and seldom the whole key: only keys that have a code such as `%4b` in themselves, with one % of it written as a code and another not. No program we know does that. Not read back: an emoji that JSON writes as two codes.
- **Reading the codes of HTML with a regular expression** (went): 50 ms for each MB of a web page. Sign by sign 9 to 14 ms (was 4.6 without this). Ordinary output and JSON take as long as before.
- **A saved script for helpers, looked up by its name** (went, before it was built): with the real Claude Code 2.1.358, without network, the name is the one inside the file and not of the file, a script can start another with `workflow('name')`, and `/name` and a skill lead to the same tool. **All saved scripts looked through at each start** (stayed): short, and no need to know which one it is. Claude looks in the folder of its settings and in `.claude/workflows` of the working folder and each folder above it; not in a folder deeper, not in files that end in .mjs or .ts, not in a folder of `--add-dir`, and not in the main folder of a git worktree. The price: one saved script with a key in it stops all others, until it is taken out; the refusal names the file.
- **The end of what a command says waits when it is the beginning of a key** (stayed, for 1.3): after 20 ms all is shown but such an end, of 4 signs or more, which waits 5 s for the rest. It costs an ordinary word nothing but that wait, and only when a key begins with the same 4 signs. When the command ends, all is shown at once. By hand, 16,000 keys in three pieces with pauses: up to 3 signs of the key seen (was 8 of 9), up to 6 when it was written in base64. Through the real filter, with a key of 9 signs: nothing of it seen with a pause of 0.3 or 2 s after the 8th or 6th sign, 6 signs with one of 6 s. **Waiting without end** (went, before it was built): a tool server whose answer ends in such signs would never be heard. **Fewer than 4 signs**: not done, too many ordinary words begin so. **The end that waits cut off in the middle of what was recognised** (first version, found by a reviewer): when a key's first 4 signs come back later in it, a pause there showed up to 11 signs. Now the whole recognised piece waits along: 9000 keys of 2, 4 or 16 different signs, at most 3 seen.

## Cut off while Claude thinks, and choices that got lost (1.4)
- **Both were true** (found by the fast tests, `moments` and `saved`): after a start a message that Claude was thinking about stood there as sent, without a word; and a new conversation without its mode began in auto.
- **A mark on the message itself**: not done. It would change each message once more, and with much work done since then it stands far up. Now a note at the end, with one button.
- **"It ended while it was stopping" as the sign that the person stopped it**: closing home base stops Claude in the same way, so an ordinary start said nothing. What the person did is looked at before that.
- **The model for a new conversation** was kept only with the connection: after a lost one, or in a call that begins a conversation, the usual model answered. It goes along with the message and the call now, as the mode and the folder did.
- Tried with the real 2.1.358 and a stand-in for the API: closed while it wrote, started again, pressed twice: sent once more, once.
- **"success" as the sign that Claude was done while home base stops**: Claude Code calls an error of the API a success too, and a turn in the background can end just then (found by a reviewer, by reading). Now only one without an error, of a turn that had begun. Tried with the real one: closed during a command and during a question gives the note, closed after Stop does not.

## Claude in the archive, and a session that a page kept alive (after 1.4)
Both found by the fast tests in 3034 worlds (`chat:700193`, `getting-in:700233`), and both in the versions before.
- **What was said after Stop went on in the archive** (true): Stop, a message, and archiving while Claude was still stopping. The archive ended Claude, and the message then started a new one. It asked its questions where no tab shows them, and worked where nobody looks. A key saved for a conversation in the archive did the same. Now Claude does not start there: what waits becomes "not sent", and goes after restoring, when the person sends it.
- **Giving back what waits at the moment of archiving**: not done. A message can also begin to wait after that, so it is looked at where Claude starts, which is one place.
- **A message sent again by the page counted as something the person did** (true): with a line that broke just at sending, the session lasted a day from when the page came back, and not from the press. It has the same mark now as the rest that a page asks for again.
- **A message that stayed waiting** (true; found by a reviewer, by reading): archived while Claude starts, restored at once, and a message right after, all before the old process was gone. Nobody looked again at what waits, because the start had not ended in a Claude. Now it is always looked at once more. In a small world of our own 27 of 99 moments of archiving showed it, and none after.
- **A key pasted into the box for its name too** (true, found by a tester): with only small letters and digits it was taken as a name, and stood readable in the database and for Claude. The same held for every other box, such as what the key is for. Now each box is looked through for this key, also in small letters, as addresses are kept, and for the other keys. By hand: 15 tries over all boxes, all saved before and all refused now, without the key in the refusal; ordinary changes are saved. A stricter rule for names (went, not built): a name may look like anything, only the key itself is wrong there.
- **A key in a note or a page** (true, found by a reviewer): `knowledge` saved it without a word, with `--shared` for the whole family, and the history kept it for 90 days. **Looking at the history rows of an action before it counts** (stayed): one place for save, page, SQL, undo and pages of a person, and it does not matter how it was put together. Also before Postgres hears of it, or a mistake in the same text would put the key in its log. **Several statements in one `sql`** (gone, found by the maker of the knowledge): `insert ...; commit; begin` saved before anyone looked. **The command opening the keys itself** (only outside a Claude of home base): the file that unlocks them is open for a moment then, and closing it could be in the way of home base; so it asks the running home base. By hand, with a real Postgres: 54 cases in `own` and `shared`, all as meant.
- **The other boxes of a key, two gaps** (found by a reviewer): another key with capitals, pasted as an address, which is kept in small letters; and a key that stood in a box of another before it was saved itself. Both refused now, with the name of the box.
- **The kept result of a card from a remote tool server** (no fault): with the real Claude Code 2.1.358 and a stand-in for the API, `tool_use_result` has what our hook put in the place of the answer, and `structuredContent` and `_meta` are left out. Without the hook the key stands in all of them. The button of a card had a fault: home base asks that server itself, so nothing had looked at the answer.

## Tests for 1.5
- **The two repairs of weak places** (a cut-off answer, "ask me first" at a power cut) and the three after 1.4 were taken out again one by one, 23 faults in all. The new tests are for what the fast tests missed, and for what only a browser or the real command shows.
- **A tester's trial in a browser** became four tests. Most of it needs no browser: what counts as cut off is looked at through the server, eight ways of ending in one test. Fixed waits went: the stand-in for Claude now says when it is at work.
- **A step of 300 ms, so that a second message comes in the middle of it** (went): on a busy machine the message came after it, and the test failed without a fault. The step now lasts until the message is there.
- **Several statements in one `sql`** are refused now. The two tests that sent them send them with the login itself, as Claude could: one action that makes a list, puts something in it and removes it, and a question that takes too much memory.
- **Looking every few milliseconds whether the page says "thinking"** (went): it says so for 200 ms, and a busy machine missed it once in two whole runs. Now the test looks afterwards at all that the page was told, in order.
- **The line breaking before the first message** (went as a test of the model): the page tells the model again when it is back, so nothing was lost. The model was lost only when the line broke just as the message was sent, and that is what the test does now.
- **A key in the error of a remote tool server** (true; the fast tests knew it as by design): Claude did not read it, but it stood on the person's own page and stayed in the saved conversation. Now what a tool says is cleaned there too, before it is cut to 4000 signs: after that half a key can be left, which hiding no longer knows.
- **Asking home base to look for keys in 100 rows at once** (gone): 100 rows of a history can be more than the 64 MB that its door takes, and then a backup could not be put back in a Claude, with "Is it still running?" as the reason. Now the command asks by size, about 8 MB at a time.

## Stop in a call, right after saying something (after 1.5)
- **The call ended five seconds after Stop** (true; found by the fast tests, `speech:1500047`): Claude stopped, and within half a second began with what was said just before the press. A stopped turn has no end in Claude's record, so home base waits for half a second of rest, which never came. Then it took Claude for one that does not stop, and ended the call. Now a new request is proof as well that the stopped work is over.
- **A shorter wait**: not done. However short, something can begin within it, and a rest that is only a gap would count as the end.
- **What is left**: a request that Claude wrote down just before it stopped, and that we read just after, counts as a new one. Claude then seems at work for about three seconds more. By reading; seen with nobody. All of this only with the made-up Claude, not in a real call.
- **Half a second of rest as enough for a turn that begins right after a stop** (idea of a reviewer, not built): it would take away those three seconds. It needs one more thing to remember, and a new turn that Claude does not show as work within half a second would count as over. Worth it only when somebody meets those seconds in a real call. The same order can leave the stopped words in Claude's box; hanging up empties it first.

## Another layout: groups in a column, tabs, words in boxes (for 1.7)
- **A window with all groups and all conversations in them** (went): one had to open it to see what goes on elsewhere. Now the groups are in a column beside the chat, and the conversations of one group are its tabs. What is lost: all conversations of all groups in one view; searching and the counts per group stand in for it.
- **The group used last on top, always** (went at once, by thinking): an answer in another group would move the rows just when somebody presses. The order now waits until the mouse has left the column.
- **A cross on each tab, also on a phone** (went): 16 px beside a tab that opens with a tap. On a touch screen there is the menu instead.
- **Letters of 14 px in the text box everywhere** (went): an iPhone then zooms in at each tap. On a touch screen they are 16 px.
- **The list of helpers open from the start** (went): with five of them, half the screen of a phone. Now folded, with how many are at work in view.
- **A tap on the numbers of a group writes them out** (went on a phone; found by pressing through it): they stand in the middle of the row, so who wanted to go to the group got the numbers. With a mouse they come by themselves; on a phone they are in the menu of the group.
- **What is deleted is only known to the version that has `thrown`** (went; found by a tester): back in 1.6 the person could restore a conversation and go on in it, and the next version had it as deleted still, and removed it for good after 30 days. **Looking for signs of life at each start** (when it was used, whether it is in the archive; not built): one that is restored and closed again without being opened shows none. Now triggers in the file itself see to it, so they also hold while 1.6 uses the file. Tried with the real `ChatRecord` of both, on one file: 1.6, new, 1.6, new, 18 points.
- **What was typed in a conversation went when it was deleted** (went): it can come back now, so what was typed waits with it.
- **A group that was put away stayed hidden while Claude waited in it** (went): the button of the list had a mark, and the list had no row for it. Now such a group is shown while something in it asks or went wrong. A new answer in it does not call.
- **One row for the marks of what is at work** (went on a phone; found by pressing through it): with a timer and something done beside the helpers it was wider than the screen, and the arrow that opens the list was outside it. Now they go on to a second row.
- **Softer words with a size of their own** (went): in a file, a page of Claude and the overview they were larger than the name above them. Now they are never larger than what they stand with.
- **A new conversation's tab was half outside the screen** on a phone: it was only brought into view while it had no name yet. Now also when it gets one.

## The terminal under Advanced (for 1.7)
- **The terminal in the menu beside the chat** (went; decided by the person): it is rarely needed there. Now it is folded away under Advanced, and the words that say it is needed have a button to it.
- **Finding out from the words whether a button belongs beside them** (not built): the server says it apart (`offer`, `go`, `instead`), so that a changed sentence cannot lose its button.
- **The way back switched off with the other buttons of the terminal** (went at once; found by pressing): these only work while Claude runs. The way back always works, also without a connection.
- **A chat that never worked is only for `health`** (went, for the chat alone): the page showed nothing, and with the terminal out of sight nobody would know where to go. Dictating and calling that never worked are still only in `health`.

## A test that failed without a fault: said while Claude works (for 1.7)
- **Looking whether the page says "idle" once a message has been read** (went): it failed in 3 of 11 whole runs of one helper, and never in 210 tries of another. Home base was right. After the message Claude writes its last words, and then its turn is over; that is 12 ms, or nothing at all when it arrives in one piece. The test looks every 10 ms, so it could come when Claude was done already.
- How it was found: a record of all that the page was told, in order, and 20 ms between two turns of the stand-in, so that "idle" stands there for a while. Then the line of the old test failed in 2 of 60, and in all 60 the order was right. **More load on the processors** did not bring it out.
- **The order in which the page was told** (stayed): read, the rest of the answer, done. It checks more: "idle" said as soon as the message is read went past the old test and not past this one. Steps now last until the message is there, not 500 or 700 ms.

## Tests for Stop in a call and for a large backup (for 1.7)
- **Stop in a call, tried at eight moments after speaking, with real sound programs** (a trial of the tester, not kept as a test): 0 to 1000 ms after the last word, with waits of up to 7.5 s each. What matters is only the order in which the chat is told: what was stopped is over, then the new begins. Now the call itself is tested, with made-up sound programs and a made-up Claude that begins at once. No sound and no moment to hit: 3.6 s. It does not show that a real Claude does it in this order.
- **Restoring in six sizes, up to 240 rows and through a whole home base** (a trial of the tester, not kept as a test): only the size at once ever went wrong. Now 160 rows of history, 78 MB of them looked through in one go, by the real command and the real door: 7 s. Not in it: how long home base answers nobody else meanwhile (at most 65 ms in the trial).
- **30 long texts with another title** (went): the history keeps only the fields that changed, so it was 26 MB, and the old fault went past the test. Now the text itself changes.

## Keys that stood on a cut (for 1.7)
- **Cutting first and looking for keys after** (went, everywhere it was found): up to 11 signs of a key that stands on the cut stay, because shorter pieces are not known as a key. It was so in what a call is told of the conversation, and in the boxes of a key, which are now refused when they are too long. Notes with Claude's own words about what went wrong were not cleaned at all. Of what Claude says at its very end only 2000 signs were kept before anybody looked; now 200,000, and the page gets the same few as before.

## A group that is being deleted
- **Taking along what came into the group while Claude was still stopping** (went; found by the tester, 3 of 3 with a stop of 3 s): a conversation begun there meanwhile went along with Claude at work in it, and nobody was told. Now nothing comes into a group that is being deleted (a new conversation, a call, one moved, restored or brought back), and the page says why. A second press on delete does not end the wait of the first either.
- **Marking the group as deleted before Claude has stopped** (not built): its conversations would stand nowhere for those seconds, and for good if home base ended just then.
