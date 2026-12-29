# Design notes

Technical detail behind `goal.md`. "Proposed" means not approved. How containers, Postgres, the panel and backups are meant is in the container manager's repo.

## One program
First there were two versions from one repo, `main` for the owner's machine and `member` for a container. The person then chose two repos: this one is only the interface with Claude, the same everywhere, and managing containers is a program of its own. So there are no rights and no list of people here: whoever is signed in is the owner. The table `people` still has its one row, because passkeys, sessions and links point to it and installs exist. A table `rights` in older data is left alone and not read.

## Who can do what
- The owner's Claude runs as the account that installed home base, with that account's normal rights (decided). We leave Claude Code's permission mode to the owner's own settings and never pass flags about it.
- The web app runs as that same account, never as root. Someone who breaks into it has what the owner's Claude has. A separate account would only protect its own files.
- Adding or removing a device needs a fresh check with an existing passkey, and the last one cannot be removed.
- **Links.** The first link opens something empty, so Claude may see it (decided). A used link must be noticed: the page then says that someone else may have set this up, and how to start over. A reset link opens what is already there, so the command shows it only in an interactive terminal. That prevents accidents, such as a link in a chat. It is not a wall: the owner's Claude can imitate a terminal.
- A one-time link is random, stored hashed, short-lived, and used up when the passkey is saved, not when the page opens (message apps open links for previews).
- A passkey is registered for the exact name, never a parent domain, and cookies are `__Host-`. Names in certificates are public, so choose one without personal details.

## Installing
What a person did by hand at the first install on a real server is now in `install`, `update` and two scripts.

- **`install` never touches a web server.** It looks whether one listens on port 443 and names the script or the lines that fit. A person runs that script, so changing their web server stays their act.
- **`setup/nginx-container.sh`** works inside the container, so it needs Docker and no other rights: a folder for the socket, a site for port 80 only, the certificate, then the https site. The order matters: with a certificate that is not there, no site at all would come up after a restart of nginx. Home base itself moves to the address only when the name leads here and the certificate is there. It then looks whether the new site works, and whether visitors with an unknown name still get what they got: without a `default_server` that is the first site nginx reads, which could now be ours. If not, it takes the site away. Undo removes its own file, and the certificate only when that file says that it was made along with it. When the site is there already it changes nothing. When certbot has several accounts it takes the one most of the other certificates use.
- **HTTP/2** makes loading faster. `http2 on` is for one site, from nginx 1.25.1 on; the older `listen … http2` switches every site at that address. So `nginx-container.sh` tries the first and otherwise leaves it out, and the printed lines have it as a comment. Browsers open live connections and sound over HTTP/1.1 beside it. A site made before this gets it by taking it away with `undo` and adding it again. Caddy has HTTP/2 by itself.
- **Caddy comes from the package source of its makers**: Ubuntu 26.04 has 2.6.2 of 2022 without security updates, and this program faces the internet. Their key (65760C51EDEA2017CEA2CA15155B6D79CA56EA34, the same at Caddy's source and at Ubuntu's key server) is in `setup/caddy.gpg`, so nothing is trusted on the day itself, and a test looks at its fingerprint. `Signed-By` keeps it to that source. The package is asked for as `caddy/any-version`: without that source, apt would quietly take Ubuntu's old one. An existing Caddy is never replaced, only named when it is old.
- **An address that somebody else sees to** (`install --managed`): whoever sets home base up says so, for example the container manager. Home base does not guess it from being in a container: one can also have its own web server, and a failed try from inside says nothing, as a firewall can keep it from its own address.
- **`setup/caddy.sh`** is for a machine without a web server. Caddy, from the system's packages, gets and renews its certificates by itself. Its settings go in a file of their own in `/etc/caddy/conf.d`, so other programs can add theirs beside it.
- **The service** belongs to the person's own account (`systemd --user`), so it needs no rights. Staying on without anyone logged in is one setting (`enable-linger`), which many systems let a person make; else it is a line for an administrator.
- **Node.js and packages** are fetched when missing, too old, cut off, or not those of this version. Its own Node.js is checked against the checksums on nodejs.org and kept in `.node`.
- **Later commands follow the service**: without a `HOME_BASE_DATA` of their own they read the folder and port from the unit that `install` wrote.
- **One list of parts** (`parts.ts`): Node.js, service, address, passkey, Claude Code, chat, dictating and calling, each with what it says and the one command that puts it right. `health` shows all of them, `install` those that are left for the person. `getParts` gets what needs no administrator. A part that cannot be had never stops home base: it is said, and the rest works.
- **`update`** first lays everything ready beside what is in use, while home base goes on: packages in `.next`, Node.js in `.node.next`. It also asks git whether changes of the person stand in the way. Then it stops home base, copies the data (`data-copy.ts`), and changes files, packages and Node.js. If the new version does not answer within 15 seconds, all of that goes back, the data too.
- **Cut off halfway**, for example by a power cut: a note (`.lock/update.json`) stands from before the first change until the new version runs or all is back. Whoever starts home base next, also the service after a reboot, finds it and first finishes the way back (`way-back.ts`), before any data file is opened and with nothing but Node.js itself. A lock tells an update that still goes on from one that was cut off. What starts home base waits up to a second for it; every other command only sees the note, says so and keeps off the lock, so that it is never taken for an update. Each step can be done again, and nothing of the copy is moved before what it replaces is out of the way. As soon as the new version runs, the note goes: from then on the person makes new things, which going back would lose. What this cannot mend: a new version whose first lines (`home-base`, `cli.ts`, `way-back.ts` and the three files they load) do not run, together with a power cut in those seconds.
- **The copy of the data** is in the data folder, `before-update`. The databases are copied by SQLite itself, so what is not in the file yet comes along. Files of the chat are never changed after they were made, so those are second names for the same bytes and take no room. `handed.key` is opened for a moment, as at each start, and closed in the copy too. A copy is removed after a week, because what a person deletes should not stay.
- **Claude Code and the sound programs do not go back along with home base.** Each stands on its own: new sound programs only replace the old ones after they recorded something, and a new Claude Code that does not start makes place for the one from before. Claude Code updates itself anyway, so holding it back would last a day.
- **A new version of Claude Code** (`claude-code.ts`): home base looks at its file every ten minutes. If it is another one, it starts it once as the chat does, without saying anything, and lets it listen to a moment of silence as dictation does, and sees whether it keeps recording. Then it has Claude take a call, and hangs up before anything is said. It notes the version that last worked. It waits while the person dictates or calls. On the page it only says what worked before; what never did, for example with this subscription, only `health` says. A question of Claude for the person is not answered, and then nothing is said. What does not work is tried again each hour, because the internet can have been away.
- **After an upgrade of the system** the sound programs can miss a library. At each start home base lets them record for a moment, and gets them again if they worked before and do not now.
- **The plugin** (`plugin/`) is one page of instructions that calls these commands. It carries no version number, so each commit counts as a new one.
- **What really runs**: home base notes its version and commit when it starts. `health` tells that one, and `update` compares with it, so an update that was cut off is finished by the next one. After the question an update runs in a session of its own, so a lost ssh connection does not cut it off halfway. During the download it still can: npm stops when its terminal is gone, and then nothing has changed.
- **Claude can run these commands from the page**, where the restart would end the command halfway. They notice that, and go on in a unit of their own.
- **The Claude page is on** once someone installs at an address, because this program is only that page. Nobody gets in without the first link. An install from before that never chose stays off, and `claude off` still exists.

## Claude rules
Source: https://code.claude.com/docs/en/legal-and-compliance and https://www.anthropic.com/legal/consumer-terms

- An end user may sign in to the unmodified Claude Code with their own subscription, also where a platform hosts it. No built-in sign-in method may be removed or restricted.
- Running or preinstalling Claude Code "in your products or services" requires agreeing to the Commercial Terms. Whether that applies to this project, or to a family running it, is not clear to us: **ask**.
- Developers may not offer Claude.ai login in their own application, route requests through subscriptions for their users, or collect, store or intermediate credentials or session tokens. Products using the Agent SDK should use API keys.
- A custom chat over `claude -p` with a subscription is unclear: **ask before making it public**. The person chose to build one for private use meanwhile; it is off by default.
- Customers may not pay for, resell or intermediate usage on behalf of their end users. How that reads for a company and its colleagues belongs in the same question.
- The names Claude Code and Anthropic may not be part of the project's name or logo.

Consequences: fetch `claude` from Anthropic at install time and never patch it. The terminal page only carries the terminal; it must not log or parse what passes, because the sign-in code goes through it. On Linux the login is in `~/.claude/.credentials.json` (mode 0600, https://code.claude.com/docs/en/authentication). Leave it out of backups. Container snapshots do contain it: keep them on the server, for a short time.

## Anthropic's own app
Not part of the plan; we neither build nor explain it. People may use it anyway (Remote Control, https://code.claude.com/docs/en/remote-control). It makes outbound requests only, so the firewall allows it, and it goes around our passkey: whoever has the person's Claude account can then steer the workspace.

## Terminal page and later chat page
A chat screen can start `claude -p --output-format stream-json` once per turn, continue with `--resume <session id>`, and turn the output into one event format.

| | Terminal page | Chat page later |
|---|---|---|
| Starts | interactive `claude` in a pseudo-terminal, held by home base | `claude -p` per turn |
| Carries | raw bytes and window size | structured events |
| Rules | allowed | ask Anthropic |

Shared: sign-in, address, page frame, WebSocket with reconnect, the account and folder Claude runs in, choosing a session, start/stop, and probably the conversations themselves through the session id (to be tested; not both at once). Not shared: display and input. The terminal cannot grow into the chat by adding to it, so keep "a way to talk to Claude" as a replaceable part. An outward connection to a web server elsewhere is unnecessary when the web app runs beside Claude.

Rules for the terminal page:
- It runs in a sandboxed frame or on its own address, away from the session of the page and the panel. What a program prints in a terminal is not trusted.
- Opening the WebSocket takes a ticket that works once and for seconds, asked for by the signed-in page; the server also checks Origin.
- Only http and https links can be clicked, and programs in the terminal cannot write to the clipboard.

For phones the terminal needs a key row (Esc, Tab, arrows, Ctrl), a proper text box, scrolling, and copying the sign-in link.

## Secrets
Accepted: start with service keys. Proposed way: values stored under the `web` account, encrypted on disk; Claude gets names only; a named tool runs with the value and its output is scrubbed. This stops accidental exposure in chats. It does not stop a tricked Claude from misusing a tool it may call, and scrubbing can be circumvented. The server's administrator can read the values. Each person's secrets stay in their own version; main does not collect them. A vault that is sealed in the browser protects better against the server, but needs an approved device that holds a key.

## Part one as built
**Stack: Node 24 with TypeScript, no framework and no build step.** One person has to keep this running for years. Node runs the TypeScript files as they are, and has a web server, SQLite and a test runner built in, so what is installed is what is in the repo. The page is plain JavaScript, checked by the same type checker. The terminal library for part two is in the same language.

Installed packages: `@simplewebauthn/server` and `@simplewebauthn/browser` (MIT, passkeys) with what they need, 26 in all; licences MIT, BSD-3-Clause, Apache-2.0 and 0BSD. For development only: TypeScript, Node's types and playwright-core (Apache-2.0). Exact versions, a lockfile, and install scripts of packages are off.

**What can be replaced without touching the rest**

| File in `src` | Hides |
|---|---|
| `listen.ts` | how requests arrive: now a localhost port; later a socket held by systemd, or a Unix socket behind a proxy |
| `site.ts` | the address: host, origin, passkey name, cookie |
| `passkeys.ts` | the passkey library |
| `store.ts` | SQLite |
| `link-output.ts` | where a link may be shown |

**Localhost is shared.** Browsers send a cookie to every port on `localhost`, so another program there can receive ours. Therefore:
- A session needs two secrets: the cookie (scripts cannot read it) and a key in the page's own storage (other ports cannot read it). One without the other is refused.
- Another page there can also add a cookie with our name. All cookies with that name are tried; one only counts with the key of its own session.
- Passkey answers are checked for the exact origin with port, the name `localhost`, and that the device asked for a fingerprint, face or PIN. A page on another port can ask for the same passkey; its answer is refused.
- Sessions end when home base starts, because another program may have used the port while it was off. They also end after a day without use and after a week.
- Adding or removing a device takes a fresh passkey check for that one change, so a stolen session cannot do it.
- Requests need the exact Host; changes also need the exact Origin. Headers in which a proxy names a person are not read.

Not solved: a program that takes the port while home base is off can show a copy of the page, and programs under the same account can read its data file. A local program can also get in the way of signing in: 500 sign-in requests push out one that is waiting (try again), and a page that sets very many large cookies on `localhost` makes the browser's requests too big or drops ours (clear the cookies). Remembering only the used sign-in questions, and signing the rest, would solve the first.

**Use my phone over Bluetooth.** A small second choice under each passkey button, except on a phone and where the browser says with `getClientCapabilities().hybridTransport` that it cannot (https://w3c.github.io/webauthn/#enum-clientCapability). Many browsers do not say; then it stays. The page then adds `hints: ['hybrid']` to what the server asks, and `authenticatorAttachment: 'cross-platform'` when making a passkey. That choice stays in the page: the server is not told and checks every answer the same.
- The standard says hints win over the attachment and over the stored `transports`, and advises this attachment for browsers that do not know hints (https://w3c.github.io/webauthn/#enum-hints). Signing in names no passkeys, so there are no `transports` to match; the hint is the only way to ask. Confirming a change of devices does name them, with the `transports` the browser gave when each was made.
- It stays a wish. Chrome says hints may be ignored where it does not draw the window itself, such as on Windows (https://developer.chrome.com/blog/passkeys-updates-chrome-129). The attachment still rules out this computer's own passkey there, but not a USB key.
- At an own address there are QR codes of our own that need no Bluetooth: to add a device and to sign in a computer; see "At an own address". That cannot work with `localhost`, which on the phone is the phone itself.

**One home base per data folder.** It holds a lock on `running.lock` that the system drops when the process ends, also after a crash. `problems.ts` puts troubles with disk, folder and data file into words.

**Sections run in a sandboxed frame** without an origin of their own. They cannot reach the session, the page's storage, the page around them or our address as the signed-in person. The terminal gets its one-use ticket from the page around it; see part two.

### Loading fast, and never two versions at once
`src/page-files.ts`. Every file but the first page has an address with the version in it (`/v/<version>/...`), a hash of all files and their headers. So a browser may keep them for good. The first page and all answers stay `no-store`.

- **On the way** files are compressed with brotli, made when first asked for. Answers are not compressed: they can hold secrets.
- **A section's scripts, and its styles, go as one file each**, put together when home base starts. Chrome keeps nothing for a page without an origin, which our frames are, so those come again at each load: about 60 KB. Safari and Firefox were not looked at.
- **After an update** a file of another version is never sent in place of one that is asked for. Whoever asks for an old script, or an old section page, gets a few words that make the page begin again. An open chat does so when it connects again: what was typed in it is kept. An open terminal page does not, because its text box is not kept; it does at the next change of section.
- **What was won**, on a line like a slow phone (150 ms there and back, 1.6 Mbit/s, HTTP/1.1): first load 4.9 to 3.1 s, F5 3.7 to 1.7 s, opened again later 4.9 to 2.7 s; 277 KB became 86, and 58 the next time. What is left is mostly waiting: setting up connections, four questions one after the other. HTTP/2 at the proxy would save connections.

## Part two as built: the Claude page
`claude` runs in a pseudo-terminal held by a small process of its own, one per person, which ends with it. Nothing is compiled or installed system-wide, and tmux is not needed.

| File | What it does | Can be replaced by |
|---|---|---|
| `src/page-files.ts` | the files of the pages: their version, compressing, what a page of before gets |
| `src/own-folders.ts` | the folders home base makes itself, and the one question answered for them |
| `src/live.ts` | tickets, WebSockets, closing them when a session or right ends | |
| `src/terminal.ts` + `web/terminal/` | this way to talk to Claude: one conversation per person, several pages | the chat, below; `sections.ts` chooses |
| `src/claude.ts` | finds `claude`, asks it whether it is signed in, sets its surroundings | |
| `src/pty.ts`, `src/pty-process.ts` | the pseudo-terminal library, in a process per terminal | |
| `src/screen.ts`, `src/screen-worker.ts` | a copy of the screen in memory, for a page that comes back, in a thread of its own | |

**Packages added** (all MIT): `@xterm/xterm`, `@xterm/headless`, `@xterm/addon-fit`, `@xterm/addon-serialize`, `ws`, and Microsoft's `node-pty`, with ready-made programs for Linux (glibc), macOS and Windows on x64 and arm64. It is a beta (1.2.0-beta.19, pinned): the newest full release has no programs for Linux in it. Its install scripts only check that such a program is there, or compile one, and on Windows copy two files; they stay off and are not needed on Linux. It takes 26 MB, nearly all for Windows. On Alpine it does not work.

**Getting in.** The signed-in page asks for a ticket (`POST /api/sections/terminal/ticket`) and hands it to the frame. The ticket is for one session and one section, works once, and for 10 seconds. It travels in the WebSocket's protocol header, not in the address. The server also wants the exact Host and `Origin: null`, which is what a sandboxed frame sends; anyone can make such a frame, so the ticket is the real check.

**Staying in.** Every message is checked against the session. After each request that can end sessions, and every second for the `reset` command (another process), connections without a session or right are closed. An open page that only watches does not keep a session alive; a person doing something does. What a page asks by itself does not count either: a ticket, the files it shows, and the looks of a page made with Claude (`byItself` at a route), and what the chat asks for or sends again after a lost connection (`again`). Opening home base counts.

**The frame gets nothing it does not need.** It may load scripts only from its own folder and connect only to its own WebSocket. Inline styles are allowed there, because the terminal library writes its colours that way. Opening a link and copying are done by the page around it, in a dialog that shows the whole address, after a tap there. Only http and https. Programs cannot write to the clipboard of the device. In its full-screen mode Claude copies what is selected by itself, with the clipboard program of the machine it runs on.

**Not kept.** What passes through is in memory only: no log, no file. Home base keeps the chosen folder, and which conversation Claude was last in: `conversation-<person>.json` in the data folder, with its id and where Claude keeps it, never what was said. Whether someone is signed in is the exit code of `claude auth status`; its output is thrown away. Claude itself keeps its conversations as usual, in its own folder.

**Restart.** The conversation ends with home base, also when home base crashes, because the pseudo-terminal goes with it. Chosen above letting Claude live on by itself: nothing runs that nobody can see or stop, and Continue picks up the conversation. What Claude was doing at that moment is cut off; the page says so.

**Several devices.** One terminal has one size, so it takes that of the device used last. The others show the same, possibly too wide, until they are touched.

**Lots of output.** A page reports what it has shown. More than half a million characters behind, it gets no more until it has caught up, then a fresh copy of the screen. If our own copy falls behind, the program is held back.

**Surroundings.** Claude gets the environment home base was started with, without what describes the terminal it was started from. If home base was itself started by Claude, that session's variables are left out too, also ones a person set starting with `CLAUDE` (except `CLAUDE_CONFIG_DIR`). The file rights are those of the person, not the stricter ones of home base.

**Continue.** `claude --continue` takes the newest conversation of the folder, also one from outside home base. So Claude is started with `--settings` and a `SessionStart` hook (https://code.claude.com/docs/en/hooks#sessionstart): Claude itself then writes which conversation it is in, also after `/clear` or `/resume`, and Continue is `claude --resume <id>`. Claude keeps a conversation only once something was said, so Continue is offered only when that file is there. Where hooks are switched off (`disableAllHooks`, or by an administrator) Continue is not offered; `/resume` inside Claude still works.

**Output that freezes a terminal.** The terminal library does "scroll 2147483647 lines" one by one. The server lowers such numbers to the size of the screen, for its own copy and for the pages alike, also when they come in pieces. If the copy hangs all the same, only its own thread does: after 5 seconds it is given up and Claude is stopped, with a message. The pages get output only once the copy has it, so not what made it hang.

**A process per terminal.** After a program ends, `node-pty` closes its file number but goes on writing leftover input to it, and by then that number can belong to a file or connection opened since (https://github.com/microsoft/node-pty/issues/987; fix proposed in pull request 1031, not in a release). So the library runs in a process that opens nothing else, holds one terminal and ends with it. Home base only sends it messages, and none after a stop. What was typed belongs to the Claude the page showed at that moment, and is dropped when that one stops. The copy of the screen stays in a thread of home base: output can make it hang, and the process with the terminal must stay able to stop Claude. Such a process costs roughly 50 MB while Claude runs.

**What Claude does not get.** `node-pty` closes everything else that its process has open.

**Stop and crash.** On a stop, Claude ends first (it gets 4 seconds) and the lock on the data folder is let go last. After a crash the system drops the lock, and the process with the terminal notices and ends Claude in the same way. Only a program that Claude deliberately started on its own can stay behind.

**The text box cannot answer a question.** Claude asks things in the same terminal, with "yes" sometimes already selected, and Enter says yes. A question can come up at any moment, also between typing and sending, so looking first is not enough. Therefore:
- The text goes in as pasted text. Claude's questions ignore that, and it does not turn up in Claude's own box later (tried with 2.1.358, at the folder question and the one about auto mode).
- Home base looks on its copy of the screen whether the text now stands before the cursor. If not within two seconds, it goes back to the person: "Not sent".
- It is sent with Ctrl+X Ctrl+S (`chat:sendNow`, https://code.claude.com/docs/en/keybindings), which exists only where a message is typed. If the text stays in Claude's own box, the page says so.
- The keys on the page go at once and never wait behind a message, or they could answer a later question.

**Knowing what Claude does.** Claude tells a terminal that asks for it whether it is idle, working, blocked by a question, done or in error: the Program Status Protocol, OSC 7501 (https://www.superlogical.com/rex/docs/build/program-status; in Claude since 2.1.295, https://code.claude.com/docs/en/terminal-config). Home base is that terminal, and gets it in order with what is on the screen. With it:
- **While Claude works or asks something, a message waits** in home base, in memory, and all open pages show it. It goes when Claude has been done for 0.4 seconds. Claude reports "done" only after what was typed in its own box. A command in the background does not count: the report then has a part for that command and a message on the whole.
- **While a question is open, nothing goes in**, also not with "Send now": Claude's own box can be there behind the question.
- **Only "done" and a closed menu let it go by itself.** After an interruption or an error it stays, for a person to decide. The same if there is already other text in Claude's own box, which would be sent along.
- **Once.** The server has the message, not a page. Whoever presses first gets it: send, change or cancel. The next finds nothing.
- **Not into another run.** Every start has its own list. What waited goes back into the text box of who wrote it, or else of who is there or comes next. If home base itself stops or crashes, it is lost.
- **Not for a device that is signed out or removed.** What it had waiting is taken out at once, and at the latest a second after a reset from the command line; it is also asked right before a text goes into Claude's box. The text comes back unsent to the same person, on another open device or at the next visit. A closed page or a lost connection is no reason: the message still goes.
- **"Sent" is said only when Claude starts working right after it.** While Claude is already working there is no such sign; then it counts if the key has worked before in this run. Otherwise the text stays in the box, with "may not have arrived".
- **No status at all** (an older Claude, or `CLAUDE_CODE_DISABLE_TERMINAL_TITLE=1`): nothing is sent until the person presses "Send anyway". That cannot answer a question either.

**Known limits.** If a question comes up in the instant between the text turning up and being sent, the text can stay behind in Claude's box; the page says that it may not have arrived. Folder trust is asked by Claude itself, and answered for the person only for a folder home base made (below).

## The chat as built
| File | What it does |
|---|---|
| `src/claude-stream.ts` | one process of `claude -p` with JSON lines in and out: start, say, answer, interrupt, stop. Knows nothing of pages or storage |
| `src/chat-run.ts` | one conversation: what waits in it, its process, what to do with what Claude says. Knows nothing of other conversations |
| `src/chat.ts` | one `Chat` per person: the pages and what each shows, and how many conversations may be at work |
| `src/chat-record.ts` | conversations and their items, in `chat.sqlite` |
| `src/tool-words.ts` | what Claude wants to do or did, in words |
| `web/chat/script.js` | the page: draws items, sends what the person does |
| `web/chat/work.js` | the bar of helpers and commands that run now |
| `web/chat/pane.js` | beside or over the chat: the overview of helpers, and the pages that Claude shows |
| `src/our-tools.ts` | the tools that home base itself gives to Claude, over the line of the chat |
| `src/team.ts`, `team/` | what a lead and its helpers are told. The design is in [team.md](team.md) |
| `web/chat/groups.js` | tabs, the list of all conversations, the archive |
| `src/chat-files.ts` | files in the chat: arriving, what Claude gets of them, giving them to a page, going |
| `web/files.js` | in the page around the chat: sends and gets files for it |
| `web/chat/files.js` | in the chat: attaching, the row above the box, cards and previews |
| `web/chat/markdown.js` | what Claude writes, as elements from a list of allowed tags |
| `web/connection.js` | ticket, connection and coming back; shared with the terminal page |

**Everything on the page is an item** (`user`, `claude`, `thought`, `tool`, `ask`, `note`, `file`) with a `place` and a `seq`, the number of its last change. A page says up to which change it has everything and gets what is newer. Only text that is being written goes in pieces (`add`, with the position, so a missing piece is noticed). A new kind of thing is a new kind of item in `chat-record.ts` and a line in `DRAW` in `script.js`.

**While Claude works.** `state` says what it does (`doing`), what it waits for in words and for how long already (`waits`): a step, the next try after an error, or the summing up of a long conversation. As a length and not as a moment, because the clock of a phone can be off. A step's time (`took`) starts anew when the person has answered its question, so it is only the work. *Thinking* comes as a summary, because we start Claude with the setting `showThinkingSummaries` for that process only; the person's own settings stay as they are, and it costs the same. A setting that a version does not know is ignored (tried with a made-up one), where an unknown flag would stop it from starting. A thought without words is not kept. *Why it ended* is one note at the end: stopped by the person, the words of the error, or a reason from `terminal_reason`. Claude also gives an error as if it were an answer; that one is left out.

**The folder of a new conversation** is chosen on the page and kept with its unsent text, so it is still there after a reload, and it goes along with the first message or call. The server looks where it really is (`typedFolder`, shared with the terminal), makes one only when the person says so, because a typing mistake should not, and refuses the message when the folder has gone meanwhile: beginning somewhere else without a word would be worse. Claude Code does not ask in the chat whether a folder may be trusted, so the page says what that means where the folder is chosen.

**How much is used** Claude itself tells for `/usage`, which is no turn and costs nothing (about 2 s, tried with a subscription). It is started for it without the person's settings, hooks and tool servers, at most once a minute. The rows are shown as the service gives them; home base reads no sign-in and asks no service itself.

**How long a step took** is on a clock that stands still while the person is asked something, because steps beside it then wait too. A folded group counts what was at the same time once.

**From page to server**: `usage`, `allowed`, `take-back`, `folders`, `folder`, `open`, `mode`, `no-key`, `say`, `again`, `cancel`, `stop`, `end-work`, `answer`, `earlier`, `look`, `read`, `rename`, `move`, `archive`, `restore`, `archived`, `delete`, `new-group`, `rename-group`, `remove-group`. **From server to page**: `state`, `groups`, `items`, `add`, `said`, `refused`, `late`, `back`, `archived`.

**Once.** The page makes the id of a message and of a new conversation. After a lost connection or a reload it sends the same again, and the server only says that it has it.

**Unsent text** is kept by the page around the frame in its own storage, because a frame without an origin has none. It goes when the message arrives, and at signing out.

**One process per conversation, kept open between messages.** Tried with 2.1.358: it survives an interrupt while writing, while asking and while a command runs. It is started again with `--resume`. Ending it: interrupt, close its input, and only then signals; ended by a signal at once, it would go on with the cut-off work the next time.

**Several at once.** Each conversation that works has a process of its own; looking at another stops nothing. How many is up to the memory: none is started with less than 500 MB available, except the first. One that rests, with nothing in the background, is ended after ten minutes, or earlier to make room, and goes on with `--resume`. Only if all are at work is a message refused, and it stays in the box. `HOME_BASE_AT_ONCE` sets a maximum for who wants one. Measured with 2.1.358: 115 to 149 MB per process at rest, of which under 30 MB belongs to it alone; six helpers at work added about 30 MB to their conversation, because they run inside its process. Those had almost nothing to read; long conversations take more, which was not measured.

**Groups, tabs and marks.** A conversation is in one group. What belongs to that is in tables of its own (`groups`, `tabs`), so the version before can still use the file; conversations it adds get a group at the next start. A tab says one thing, the first that is true: waits for you, at work, failed, new answer. The first two are never stored. An answer is read when a page that shows it is in sight, on any device. A new conversation is only kept with its first message, so there are no empty ones. Deleting is only possible from the archive.

**What runs now.** Claude tells the whole list of its background work each time that changes (`background_tasks_changed`), so nothing that ended can stay. A helper that Claude waits for is not in that list and is taken from its own start and end. What a helper started is part of it, and shown by itself only if it outlives the helper. The list goes with the process. A helper that waits for a command of its own leaves the list and stands in `waiting_task_ids`; it stays in the bar with what it waits for. A helper that ends stays two minutes with its last words, which also replace the "started" in the step that began it. Tried with 2.1.358: Stop ends helpers of all kinds, with what a waiting one waits for, but not a command that Claude itself started in the background; the person ends that one from the bar, with Claude's own `stop_task`. The line after a stop counts what really ended: the helpers from before that are no longer there. Such work keeps the process from being ended to make room.

**What is planned.** A timer or `/loop` of Claude lives in its process, so without that process it never comes. Claude tells of them in one place only: a hook at the end of each turn (`Stop`, field `session_crons`), which we ask for at the start and which changes nothing in Claude. A conversation with one is not at rest: its process stays, makes no room for others, and the timer stands in the bar with its time. If a turn is cut off after planning something, we assume that it stands. When home base itself stops, timers stop too; according to its documentation (not tried) Claude takes up those made with CronCreate again at the next message in that conversation, except one-time ones whose time has passed.

**What a helper asks.** A card stays until it is answered, Claude takes it back, or the process ends; not until the turn ends, because a helper in the background goes on waiting. Without a connection the page says nothing about what Claude does now.

**Cards from tools** (MCP Apps, 2026-01-26). A tool server can bring a small page that shows what a tool did. Claude Code tells which tool has one (`mcp_status`), and reads that page for us (`mcp_read_resource`; both documented for the Agent SDK, the second as alpha). Page, input and result are kept with the conversation, the same page once. The result is taken from `tool_use_result`: what Claude itself read can be only a part of it.
- *Whose.* Only of servers that the person allowed under "Outside tools". That holds for the name together with what the server is: its command or address, and for one that is not the person's own for everywhere, also the folder of the project. Anyone can take a name. Known limit: a server that is the person's own for everywhere and is started by a relative path counts as the same in every folder, though another file may start there. Of others the text is shown, and their page is not even read. Taking it back also counts for cards that are already there.
- *When and where.* Only after "Show", one at a time, as a window over the chat with an edge of ours that names the server. So a page that hangs is gone after a reload, cards cannot reach each other, and nothing of the chat can be pressed or typed while one is there. It hangs from the top, so it moves nothing of ours when it changes its height.
- *What a press is.* A browser only tells that something was pressed somewhere lately. So `web/locked.html`, the empty page into which the card is written, listens first, before anything of the card runs, and tells it over a line that the card never gets. The card is written in only when the message that brought that line is over, because until then its scripts could find it there. A made-up press does not count, nor one on our own buttons, nor one that began outside the card, nor one in the first moment, which can be the second of a double press on "Show". A key that is held down is one press, and as long as what a press asked for has no answer, the next does not count. One press gives one thing within 2 seconds: a tool of its own server that is marked for cards, an address, or words. Words are shown as an offer in our edge, and only a press there puts them in the message box; never sent. An address is shown whole, each time.
- *Not by accident.* One rule, in one place (`web/steady.js`), for the card as a whole, "Open", "Put it there" and the answers to Claude's questions: a press counts only if it was made after its button had stood still in sight for 0.6 s, in pictures the page could really draw. What does no harm, such as Close and Copy, never waits, because a card can keep the page busy and so the count too. All times are of the clock that starts when a page opens and that nobody can set; each page has its own, so our page sends the time along with the card and `locked.html` answers in that.
- *Without a press* it may only use tools that say they change nothing (`readOnlyHint`), 60 times, counted anew after each press, and none once the window is closed. That is for a card that follows something, such as a container being made. When they are used up our edge says that the card can be out of date, until the next press. Whether that mark is true is up to the maker of the server. For all cards together, 120 calls a minute and 8 at once.
- *What it can still give away.* Its frame has no network, no forms, no pictures from outside, and the chat's rules let it go nowhere else. But no browser we know closes WebRTC (`webrtc 'block'` is in the rules and does nothing in Chromium 161), so a card can reach a machine of its choice that way. What it could send: the input and result it was given, what its own tools answer, and what is typed in it. Not the chat, files, the session or other cards. The server behind it runs on this machine and could always do that; the new risk is a decent card with somebody else's text in it that it runs as code.
- *How its buttons work.* Claude Code passes no calls on, so `src/tool-server.ts` starts the same server once more, with the command Claude has, and only while Claude is connected to it. It ends five minutes after the last call. Claude's permissions do not count for these calls: it is the maker's own program behind the maker's own card, and the person presses. Two limits: Claude leaves out the environment variables from a server's settings, so one that gets its key that way does not work for buttons, and neither do servers elsewhere on the internet. The card then says so. After a restart of home base, or before Claude has used a tool in that conversation again, buttons do not work either.
- *What pages get to know.* Names, states and numbers of tools. How a server is started can hold a key, so that never leaves the server's side.

**Ask first or auto.** Kept per conversation (table `modes`), and given to Claude with `set_permission_mode` after its start and at each change; that counts for its helpers too, and touches no settings of the person. What the page shows is what Claude itself says it does (`permissionMode` in `init` and `status`). New conversations are in auto; one from before the choice existed has none, and then the person's own setting in Claude counts. Auto can fail in three ways, and each ends in asking first with a line in the conversation: Claude refuses it at once (off in the settings, wrong model), leaves it by itself, or takes it and finds at the first step that it cannot do its safety check (`non_execution_kind: automode-unavailable`; then it would refuse every step without asking anybody). A 'default' that Claude tells of counts as leaving auto only when no change of ours is under way, because its report on an earlier change can come after a newer choice; each change gives Claude the newest choice, so both end up the same. If Claude ever refuses to ask first, it gets no messages. What was asked before a change to auto still waits for the person.

**Said while Claude works.** A message goes to Claude at once and Claude reads it between two steps, in the same turn; a command such as `/context` waits for a turn of its own. It counts as read only when Claude repeats it (`isReplay` with our id), and then moves to where Claude read it. Until then it can be taken back (`cancel_async_message`, whose answer says whether that was in time), also when its device is signed out. Stop drops what was not read (`cancel_queued`), or it would start the next turn right after the stop. One that a hook of the person holds back is over without having been read and comes back as not sent. In this way of talking to Claude a message is never an answer: a question has a request of its own, which stays open (tried with both kinds).

**Which model.** Claude Code gives the list when it starts (`initialize`), and takes the choice while it runs (`set_model`, `apply_flag_settings` with `effortLevel`), so there is no list of ours and the person's own settings in Claude are not touched. The choice belongs to the conversation, counts from Claude's next step on, and is given again each time its process starts; a message waits until Claude has taken it. As long as nothing is chosen, what the person has set in Claude counts, and the button shows what runs. Going back to that is not possible, because Claude Code resets to its own usual model and not to the person's setting; so the page does not offer it. A model that is gone gives a line in the conversation and the usual one.

**Search.** All words, in names and in what the person and Claude said, without capitals and accents; newest first, 50 at most. It reads through everything each time, 200 items at a time so that others get their turn, and stops when a newer question comes. Measured with 30,000 messages of 1 KB: 1.3 s for a word that is nowhere, with at most 35 ms in which nothing else could happen. An index would be faster and would keep every word twice, also those that were deleted. It looks in the text as Claude wrote it, so a word with a sign in the middle (half of it bold) is not found, nor what tools did. A result opens the conversation from a little before that place to its end, so nothing is missing between.

**Whose text it is.** Each conversation has its own draft, files and state of sending, under its own id (`web/chat/drafts.js`), and the box shows the one that is open. Which one that is, is changed by a press and by nothing the server says, so it holds from the press on, also without a connection; that conversation then opens when the connection is back. Everything about a message, both ways, names its conversation and touches only that one's draft. A new conversation gets its id when its first message is sent; if that is refused, the text goes back under "New conversation". What was sent and not heard of is sent again after a lost connection, with its own id, so it arrives once.

**Reading** (`web/chat/reading.js`, `colours.js`). The time is kept with each item from now on, as a field in its content, so the version before can still use the file; older items simply have none. For what the person wrote it is when it went to Claude. An answer with steps in between has its time and Copy only at its end. What came before is asked for when less than two screens are left above, only after the person scrolled up. "Quote" appears while something in the conversation is selected, and puts it in the box as a quotation; it stands at the bottom, because phones put a menu of their own at the selection. The colours in code come from five ways of writing that nearly all languages share, 60 lines instead of a library; they only divide the text, never change it, and can be wrong in rare places. Code above 20,000 characters stays plain.

**Files and pictures** (`src/chat-files.ts`, `web/files.js`, `web/chat/files.js`)
- **On the way.** The chat's frame has no network and no session, so it hands the file to the page around it, which sends it with the person's own session. In pieces of 512 KB: nginx refuses more than 1 MB if it is not told otherwise. A piece says where it belongs, so one that is sent twice does nothing, and after a lost connection it goes on where it was.
- **Where.** `files/<person>/<id>/` in the data folder. We make the id; the name the person gave is cleaned and only the last part of the path. Nothing is accepted that would leave less than 1 GB free, and no file above 100 MB; there is no limit per person, because the disk is the real one.
- **A picture has a view**: a JPEG of at most 2000 pixels and 1 MB, made by the browser. Claude gets that one, pages show it, and the original stays as it was, for Claude to open. So the server never has to read pictures. What a browser cannot show is a file like any other.
- **What Claude gets**: the views as pictures, the full path of each file, and then the words. A rule of our own (`allow`, with `--settings`) lets it read the files of this person without a question. Writing or changing something there asks, or on auto goes through Claude Code's check, as anywhere else. It was `--add-dir` first, but that makes it a folder of its own: tried with 2.1.358, Claude on auto changed files there without any check. Right in that folder are only folders named by us, so an attached file cannot pass for settings or a skill of Claude.
- **Nothing in a file runs here.** The server gives files only as downloads, whatever they are. Text and tables are set as text. HTML and SVG are shown in a frame with an empty `sandbox`, in which no script runs, and which takes over the rules of the chat's page, so it loads nothing and a link in it stays inside. Only the person can still open one in a new tab, with Ctrl.
- **Claude hands a file over** by naming it in its answer: `[[file: /full/path]]` on a line of its own. It learns that from one sentence, given with `--append-system-prompt`: that is added after its own instructions and takes nothing away from those of the person. The line counts only in a plain paragraph of what Claude itself says, so not in code, a quote or a list, nor in what a tool gives; at most ten in one answer. The server copies the file, checked and read through the same opened file, and only a normal one. **The copy must not give Claude what it had to ask for**, also where the person forbade it: it is kept in `handed/<person>/<id>/`, which Claude is not given and is told never to read (a `deny` rule with `--settings`, added to the person's own); it cannot be attached to a message; and it is kept scrambled, because rules look at the words of a command, and `cat` with a star in the path gets past them when the conversation works in a folder around our data. Turning it back takes a program, and that asks. Its key lies beside it, sealed with the key in `handed.key`, which nobody may read (mode 0). Home base opens that one for a moment at the start, so copies still open after a restart; Claude would have to change its rights, and that asks. No folder would have done, because a conversation can work in any, and refusing those around our data would forbid the person's own home folder. Root could read it, but home base does not run as root. There is no protection against a Claude that may run any program without asking; that one can read the first file as well. A data folder moved without `handed.key` says so at each old copy. For backups: `cp -a` by the same account cannot read that file, ends with an error and leaves it out; the rest is whole. One made as root has it. In the rule, signs in the path that could mean something there are a `?`. The card always shows where the file really was, after following links, because something Claude read could have talked it into handing over another. What fails says why on the card. A page only asks for the copy by its id, never for a path.
- **They go** with their conversation; the archive keeps them. What was attached and never sent goes after a week, or when it is taken away; what never arrived as a whole after a day.

**Given, and not yet taken.** Before a message goes to Claude, that is written down and on the disk (`given`); it goes once Claude has repeated the message. If home base or the machine stopped in between, nobody knows whether Claude read it. Then it comes back as not sent, with those words and a mark on its tab, and only the person sends it again.

**Taken, and not yet done.** From then on it stands in the table `answering` until the turn is over. What is left there at a start was cut off: a note says so, the tab is marked, and one press says the messages of that turn once more, as new ones. When the person had pressed Stop, there is no such note.

**A new conversation is written at once.** Its folder, group, mode, model, whether it has a team, and its first message are one transaction, on the disk before the page hears that it arrived. The page sends all of these along with the message, so they also hold when it goes over another connection.

**Whose turn.** A result can belong to something in the background. The turn only ends after Claude has repeated our message (`--replay-user-messages`).

**Where a question stands.** Right above the text box, outside what scrolls, one at a time. Its buttons work only once they have stood still in sight for 0.6 s, measured before every picture that is drawn and again at the press itself, whatever moved them.

**Asking.** `--permission-prompt-tool stdio` brings every question to us. That value is not in the documentation, so `tests/real-claude.test.ts` runs all of this with the installed version, against a small imitation of the API and without a network. The whole request is shown, with marks that turn or hide text written out. What Claude gets back is made from our own copy. "Do not ask again" passes on the rule Claude itself suggests, for this process only, as a setting of that process (`apply_flag_settings`): it counts at once, also within the same turn, and can be taken back. The rule beside the answer (`updatedPermissions`) cannot, because only an answer can remove it and Claude then asks nothing any more. Each change gives the whole `permissions`, so our own closed folder goes along every time. The buttons work after 0.6 seconds, so a card that comes up under a finger does not take the tap.

**Following the answer** is a state, not a sum: off when the person moves up, on at the very end. Safari moves the view a little by itself while text is added, so a move only counts with a hand on it. What is being read stays in place.

**A PDF** is drawn by PDF.js (Mozilla, from npm) in a frame of its own, `web/pdf`. The browser's own viewer does not work in a locked frame, and hardly on a phone. The frame gets the bytes by a message, has no network, no session and no origin, and may load only our own files of PDF.js, so a fault in PDF.js gives nothing away. Links and forms do nothing and scripts in the PDF do not run. Only pages near the view are drawn. Reading goes in a worker beside the page: Chrome refuses the module worker that PDF.js makes in a frame without an origin, but gives a plain one that fetches the same code. Its files say that anyone may read them (`Access-Control-Allow-Origin: *`), without which a page without an origin gets no module; they are public software. Known limit: a PDF in Chinese, Japanese or Korean that does not bring its letters along can stay empty, because the tables for that (170 files) are not given.

**HTML in answers.** Markdown and HTML are read into a document that runs and loads nothing, and built anew with only the allowed tags and hardly any attributes. A piece with any other tag is shown as text. Pictures are links. The frame's own rules (no network, scripts only from our files) stand behind it.

**Not in both at once.** The chat refuses a conversation that is open in the terminal now. The other way round is not guarded: with `/resume` in the terminal one can pick a conversation of the chat.

### Dictating
Claude Code writes down speech itself while the space bar is held. Home base uses that as a person would, with the program unchanged.

| File | What it does |
|---|---|
| `web/voice.js`, `web/sound.js` | the microphone, in the page around the frames, and the sound in pieces of 20 ms |
| `web/chat/dictate.js` | the button, and where the words land |
| `src/voice.ts` | the live connection: one at a time per person, Claude ends after 3 minutes without use |
| `src/claude-terminal.ts` | Claude Code in a terminal that nobody looks at, with that sound |
| `src/dictation.ts` | in it: ready, hold the space bar, take the words out of its box |
| `src/sound-room.ts` | a private PulseAudio with a microphone and a speaker that are not real |
| `src/sound-programs.ts` | finds PulseAudio and arecord, or gets them |

- **The frame gets no microphone.** It asks the page around it. Only that page may use it (`Permissions-Policy`), and its connection wants a ticket for `voice` and our own origin, where the frames' wants `null`. As for every connection: once the session ends, so does it, and the Claude that was listening.
- **Claude** runs in `dictation` in the data folder, an empty folder, with `--tools ""`, `--strict-mcp-config` and hooks off, given at the start. The person's settings are not changed. Claude Code asks once whether it may trust that folder; see *The question about the folder*. Nothing is ever sent as a message.
- **Whether it listens** is seen from the recorder that appears at the sound server, not from words on the screen: those can be dictated too. The recorder loses its first moment, so 300 ms of silence go first, and what was said meanwhile follows at double speed.
- **When the sound server stands still**, as on a very busy computer, speech waits in home base and follows at double speed. A recorder of our own at the same microphone tells what has come out; at most 400 ms are on their way, and the space bar is only let go once all has come out. After 30 s without movement this Claude ends, also at rest, and dictation says so. More than 2 minutes waiting: the oldest is lost, and the page says that words may be missing.
- **The words** come through Ctrl+G, which opens the box in "the editor": ours is `take-text.sh`, which hands them over and empties the box. They stand in a file in a private folder for a moment. The sound is only in memory and in a pipe.
- **The programs**: `apt-get` says what is missing, fetches it and checks it against the keys of the distribution, all without rights; `dpkg-deb -x` unpacks it. What the programs load, as `ldd` says, is kept in `sound-programs` in the data folder: 19 MB at most, of up to about 90 MB that is downloaded. If the system's own lists are missing or too old, it fetches lists for itself. Before the kept files take the place of the ones before, arecord has to hear something with them; if not, everything apt gave is tried and kept. `refresh()` is for installing and updating: it does this when they are missing or the distribution has newer ones. The button on the page is a repair.

### The question about the folder
Claude Code asks once per folder whether it may trust it, since settings and hooks in it run programs without asking. A chat does not ask it (`-p`); the terminal, dictating and calling do. `src/own-folders.ts` answers it, and nothing else, for two folders that home base makes itself. The person decided this: they had no way to know what a folder was that they never chose.

- **Which folders.** `dictation` in the data folder, as long as it is empty. And `~/claude-workspace`, if home base made it: a note in the database keeps the number and the birth time of the folder it made, so one that was there before, or another put in its place, does not count. Both must be a real folder at exactly that path, without a link anywhere in it, belong to this account, and be closed to writing by others.
- **Why that is safe there.** What is in the workspace came from the person or their Claude, which already may run programs as this account; the chat works in it without the question. In dictation Claude has no tools and hooks are off.
- **Which question.** The screen must show nothing but this question, word for word, naming exactly this folder; layout may differ with the width. In a repository Claude Code asks about all of it with other words, so there a person answers, and is told that larger folder. If Claude Code changes its words, the question simply comes back.
- **How.** Arrow down, and Enter only once "Yes" is seen to be chosen. An Enter within about half a second of the question is ignored by Claude Code, which then goes back to "No"; only then is it tried again. After a key nothing more is typed until the screen shows what it did, however long that takes, or a second Enter could answer what comes next. The same holds after a person's own yes. In the terminal it is only the first thing Claude asks in a run, and not once somebody types.
- **Limits.** The question can be seen for about a second in the terminal. On a very low screen (9 lines, a phone with its keyboard) Claude Code cuts the name of the folder short, so it stays until the screen is higher or the person answers.

### Calling
Claude Code's own `/voice call`, in the conversation that is open.

| File | What it does |
|---|---|
| `web/call.js` | the bar, the microphone and the connection, in the page around the frames, so a call goes on while the frame shows something else |
| `src/calls.ts` | the call: one at a time over all persons, lent conversation, lost connections |
| `src/call.ts` | Claude Code itself: start, what it does now, what was said and done, hang up |
| `src/call-hooks.ts`, `src/call-hook.ts` | what Claude asks and tells during a call, through hooks |
| `src/voice-setting.ts` | Claude's own setting for spoken requests, opened at the right line |

- **Never two processes on one conversation.** The chat lends it (`Conversing.lend`): its own process ends, which it only does when that cuts nothing off, and the Claude of the call takes its place (`Conversing.takes`). It is a `Talking` like the one of `claude-stream.ts`, so steps, questions, Stop and what runs in the background go the same way as in the chat. What a person types meanwhile waits like any message. The archive, deleting and stopping home base end the call first.
- **What is asked aloud is carried out**, in the mode of the conversation and with the person's own settings and hooks. Claude Code decides what was a request and writes it in its record as a message of the person, with the lines it came from (`spokenOnCall`). Home base only reads that, and never types spoken words itself.
- **Questions.** On its screen Claude shows a dialog, and a spoken yes does not answer it. The documented hook `PermissionRequest`, given to this one process, brings the question to the page and the answer back, through a socket in the call's private folder. "Do not ask again" goes along with a yes as a rule for the session; it cannot be taken back before the call ends. If the person has turned off all hooks, the question stays on Claude's screen, where nobody sees it: then only Stop helps.
- **Hanging up** ends the voice. The process stays until its turn, its questions and its work in the background are over, and then the chat gets the conversation back. What was planned for later is lost, and a note says so.
- **Where Claude Code cannot tell whether the machine is locked**, as on a server, it refuses all spoken requests until its setting "Voice requests while locked" is on. No field in the record says so, but its voice names the setting, also in Dutch. Then the bar explains it, and a button opens Claude's own settings in the terminal page. Home base types only `/config`, `voice` and ↓. The key that turns it on is the person's: Claude Code takes this one only at its own screen, warns about it there, and has no documented other way. Home base never switches it on and never makes the machine look unlocked. Whether the setting is for the machine or the whole account is not documented.
- **Speech that was not meant for Claude** can become a request too. So what was heard stands in the bar at once, Mute and Stop are beside it, and a request is marked "Asked in a call".
- **One call at a time.** The person's own call broke off twice while calls of ours ran beside it. That they were the cause is not proven, the computer was also very busy. So home base allows one call over all persons, and tries a new Claude Code's dictating and calling only between 3 and 5 at night; when somebody starts to speak it stops at once and has then seen nothing.
- **What Claude does now** is read from its own line under the box (`Call · listening`). What is said before that line says so is lost, so the page says to wait and gives a soft tone.
- **What was said** comes from Claude's own record of the conversation (`voice_call_talk` rows). It is stored there as "not user input", so the chat afterwards knows it, and does not take it for a request.
- **What came before** (the last 8000 characters, not shown in the chat) is pasted as a typed message once the call stands: the voice only knows what is typed during it. Escape then stops the answer, because the voice would talk about it and what the person says meanwhile is lost, and Ctrl+U empties the box, where Claude puts the message back. Characters that could be a key are written out first, and "@" becomes "＠": Claude Code reads a file behind it and sends it along, from any folder and also without tools.
- **What stands on its screen** can be the conversation, which Claude draws again, with any words in it. So its own questions count only while there is no box to type in (they come before it), the state of the call only below that box, and a refusal only if it came after the command. The box stands between two lines from the very left, where nothing of the conversation begins.
- **Delay.** The page plays 80 ms behind; after a bad moment on the way it can be up to 1.5 s, and it catches up in the silences, so that no word is lost.
- **When the sound server stands still in a call**, speech waits up to 10 s and is heard later. What comes after that is dropped, and the bar says that Claude missed part of it. After 30 s without movement, or when the sound server ends, the call is hung up, and what Claude is doing goes on: so its private folder, with the socket for its questions, stays until then.
- **A lost connection** may come back within 20 s, with the number of the call. Signing out ends it at once.

## At an own address
The address is a setting in the data file (`address`), https only. `site.ts` derives everything from it: passkey name, Host, Origin, `__Host-` cookie, WebSocket address and links. Without it nothing differs from before. `settings.ts` holds the choices; they are used from the next start.

**Passkeys belong to a name.** Per person, home base remembers which name the passkeys were made for. If that is another one, the command, the start and the page say so. The old passkeys stay, so going back works; going on takes `reset`. Sessions end when the address changes.

**How nginx reaches us: a Unix socket in a folder shared with that one container.** Compared:

| | Socket in a shared folder | A port on a Docker bridge address |
|---|---|---|
| Asked of the person | a folder, plus the site; the script does both | only the site |
| Other containers | cannot reach it | can connect to it, from every Docker network; also needs a hole in many firewalls |
| Other accounts on the machine | kept out by the private data folder around it | can connect |
| The client's address in a header | can be believed: nobody else gets in | anyone who connects can make it up, unless nginx also adds a secret |

So the socket, although the port asks a bit less. At an own address there is no port open at all, not at localhost either.

What other containers can still do: ask the public address like anyone on the internet. A container that is given the same folder, the Docker socket, or administrator rights on the machine can get in between. And nginx itself sees everything that passes, sessions included: whoever controls it controls this.

- **First choice: a folder of its own inside one that the container already has**, such as `conf.d`. Then nothing is made again and no other site is away: a new site file and a reload. nginx reads only `conf.d/*.conf`, so what is in the subfolder is no configuration.
- That subfolder has no private folder around it, so its own rights keep others out: owner home base, group the worker's number (101 in the usual image), mode 710. Home base does not start with other rights, and shows the command that sets them. It cannot do that itself: `conf.d` belongs to the administrator. On the server the same number can be another group, such as the log service's; its programs could reach the sign-in page and make up a client address, no more.
- Whoever can write in `conf.d` could put another folder in its place, but also change every site, so that adds nothing. nginx's container can write in our folder too. So the socket gets its rights when it is made, not afterwards by name, and there is no moment for a link to another file.
- A missing or dead socket is a 502 for this site only, and either may start first. Tested.
- Without a choice, the folder is inside the data folder, which only the owner's account can enter. That is right for a proxy of that same account, as in a container of its own. If `HOME_BASE_DATA` is a folder that others may enter, they can reach the socket and make up a client address; they still need a passkey.
- A web server on the machine itself runs under another account. It gets a folder such as `/srv/home-base`, with its group and mode 710, as `setup/caddy.sh` makes it.

**From the proxy we believe one header**, `X-Real-IP`, and only when there is a proxy. It is used for limits and the log, never for access. nginx overwrites what a client sends. No header says which host or scheme it was: that is the setting. If another proxy stands before that nginx, its address is what we see, until nginx is told to trust it.

**Limits.** Per client (an IPv6 /64 counts as one), requests without a session that ask to get in: 30 at once, then one per two seconds. An IPv4 address written as IPv6 counts as that IPv4 address. When there are too many clients, the longest unseen is forgotten.

**When many visitors have one address**, as when Docker passes them on under its own, a flood by one must not keep out the owner. So whoever shows a passkey or link that exists is counted by that and not by the address; only the rest shares the address's count. A passkey's number is told to nobody without a session, and a question to sign in costs no more than a page, so asking is not counted. After installing, `/api/address` tells a visitor their own address, and Devices shows it.

**Strangers do not learn whether home base is set up.** At an own address the page and the answers are the same before and after; only a link that works opens the setup page. A page about a changed address is therefore only shown at localhost; the command on the server says it.

**Nothing to push out.** Sign-in questions are signed instead of remembered, so a flood cannot push out somebody else's; this also solves it at localhost. General floods are for nginx or the provider.

**Another device.** A link that works once, for 10 minutes, made after a fresh passkey check and only for that. It is kept in memory and ends when it is used, replaced, the window closes, or the session that made it ends. The first device says which device was added. QR codes are drawn with `uqr` (MIT, no dependencies): in the page by the browser, in the terminal by the program.

**Signing in a computer with a phone.** For a computer without the passkey and without Bluetooth. It shows a link as a QR code; the phone opens it, shows who asks, and lets the computer in with its passkey.
- The computer gets a secret of its own that is not in the QR code. Only that collects the session, once. Whoever sees the code can at most let that computer in with their own passkey.
- The danger is the other way round: someone sends you the QR code of their computer. So the phone shows browser, address and time, says to go on only if you opened this address yourself on that computer, and asks which of six numbers the computer shows. It learns only after the passkey step whether the number was right; a wrong one ends the request. The number does not help against a fake website that shows a live code with its right number; there the sentence on the phone is the only protection.
- The passkey question is for this request and this number only (the purpose is part of the signature on it), and an answer to it is of no use for signing in, or the other way round. It is asked always; a phone without a session is signed in by the same step.
- A request is sealed (AES-256-GCM, key in memory) and handed out, not remembered, so strangers can start any number without pushing one out. Only decisions are remembered, and those take a passkey. Two minutes to decide, 30 seconds more to collect. Only the passkey step is counted, by its passkey. The other steps have nothing to guess and leave nothing behind; starting costs no more than a page, because the browser draws the QR code.
- The computer's session belongs to the passkey that let it in, so it ends with it. What kind of computer it is stands in a table beside the sessions, which an older version ignores. The usual limits hold: a day without use, a week in all. Ending one takes no passkey, as it only takes away.
- **Confirming a change with the phone** (adding a device, a link for one, removing one) goes the same way, for a computer that has no passkey and no Bluetooth. What it is for is sealed into the request: the change, the session and the device. The phone says it in words. There is no loose yes: the computer sends its request and secret to the change itself, where a passkey's answer would go, again and again until the phone has answered, and that uses it up. It is refused for any other change, device or session, for signing in, and with a passkey of someone else; a yes for signing in is refused here. The phone gets no session from it. The code dies with the computer's session.
- **Once such a computer has a passkey itself**, it gets a new session of that passkey in the place of the old one, so removing the phone does not sign it out. Only when the browser says that the passkey is in the computer (`authenticatorAttachment: platform`), so not for a security key or a phone nearby, and not when it does not say. That word is not signed; it decides nothing but which passkey of the same person the session ends with.

**The Claude page** is left out when the program starts: there is then no page, ticket, WebSocket or process for it. At an own address it is off until the owner turns it on for that address; "on" is not carried along to another one, "off" is.

**The log** at an own address has the time, the client's address and what happened, in fixed words: no names, links, tickets or cookies. Refusals: per client (the same /64) one line a minute and one when it has to wait, and thirty in all. A start without a terminal, such as a service, shows no one-time link either, because others may read the log: it says to run `./home-base link`. That command does show it without a terminal, so that the owner's Claude can pass it on for an empty home base.

## Two under one account
A version is tried at a test address before it goes to the ordinary one, on the same server and account.
- One word in `.place`, in the program folder and not in git, gives all names that would clash: service, data folder, workspace, nginx file and socket folder. It belongs to the folder, so each later command there finds it, and the version is the same commit in both places.
- `install` and `update` refuse when the service of that name starts a home base in another folder that is still there (`servesOther`). So a folder that lost its word, or never had one, cannot take the service and the data of the first. Older versions do not have this.
- Without the file all names are those from before. A test holds them, because an installed home base has to find itself again at its next update.
- Locks and dictation were apart already: they are in the program folder and the data folder.
- Claude Code belongs to the account. The second one starts it with `DISABLE_UPDATES`, which also stops the update it does by itself. What a person changes in Claude's own settings on the test page still counts for both, and Claude there can do whatever the account can: this is no wall.
- `setup/caddy.sh` does not know places; it is for a server with one home base.
