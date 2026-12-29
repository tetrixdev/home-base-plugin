# Home base

Use Claude on a server or PC you own, from your phone and your other devices. You sign in with a passkey: your fingerprint, face or device PIN. Nobody but you holds your data.

## What you need
- **Linux, or Windows with WSL.** It does not run on a Mac. Ubuntu 24.04 and later is what it is made for.
- **Your own Claude subscription.** You sign in to Claude in Claude's own screen; home base uses the ordinary Claude Code of Anthropic.
- **On a Linux desktop, something that can keep a passkey.** Chrome keeps it in Google Password Manager, when you are signed in to your Google account there. Firefox on Linux keeps none of its own: use a USB security key with a PIN, or a password manager with a browser extension that keeps passkeys.
- git, and curl or wget. An ordinary account, not root.

## Install, in one of two ways
**With one command**, in a terminal, as your ordinary user (on Windows: inside WSL). It asks nothing:

    git clone https://github.com/tetrixdev/home-base-plugin ~/home-base && ~/home-base/home-base install

**Or ask Claude Code**, if you have it already. This plugin does all of it in conversation, and only runs the commands of this page. On Windows, Claude Code has to run inside WSL for this, not in Windows itself. In a terminal:

    claude plugin marketplace add https://github.com/tetrixdev/home-base-plugin
    claude plugin install home-base@home-base

Then start `claude` and ask it to "set up home base", "update home base", or "what is wrong with home base?".

Either way, at the end it says what is left for you, in order, each with its command: usually the address, your passkey, and signing in to Claude. The passkey link works once, for 30 minutes.

## Not finished yet
- **The layout of the chat is new in 1.7**: groups in a column beside it, tabs above it, and the terminal under Advanced. It was tried by hand with a made-up Claude only, and this version has not been through the full test yet.
- **Calling and dictating** were tested with made-up speech only. A real call with a real account was not tested in this version.
- **The chat** is off by default and for private use: Anthropic has not been asked yet whether a public project may have one. See [below](#the-chat).
- **Notes and lists** are a prototype, and off.
- **A workspace for other people on your server** stays off: it has not been tried on a real server.

What else is known: [docs/next.md](docs/next.md).

## What the install does
It gets what is missing, for your account alone and without `sudo`: Node.js, packages, and Claude Code with Anthropic's own installer. With `install --chat` you also get the chat, dictating and calling (see below), and it gets the sound programs too. It keeps running and starts again after a reboot; on Windows only while a window of your Linux is open, see below.

| What | Where it comes from | Needs `sudo` |
|---|---|---|
| git, and curl or wget | your system; only if they are missing | yes |
| Node.js, packages | `.node` and `node_modules` in the folder of home base | no |
| Claude Code | `~/.local`, about 330 MB; it updates itself | no |
| sound programs, for dictating and calling | the data folder, 20 MB at most; Debian and Ubuntu only | no |
| starting after a reboot | a setting that many systems let you make | sometimes |
| a web server, for an address of your own | your choice, see below | yes |

**On Windows, inside WSL**: open the link in your ordinary browser on that computer. Windows stops the whole Linux, home base too, soon after you close its last window. So keep one open while you use it, and open one again after a restart of Windows.

**On a server, without a name of its own**: run this on your own computer and leave it open, with your account and the address that you use for ssh. Then open the link from the install in your browser there. The number has to be 8320 on both sides.

    ssh -L 8320:localhost:8320 you@SERVER

**To use it from your phone** it needs a name of its own that leads to the machine, here `home.example.org`. Make that DNS record first, then:

    ~/home-base/home-base install https://home.example.org

It looks what is there and says what is left for you, usually one command:
- **No web server yet**: `sh setup/caddy.sh home.example.org` installs Caddy, which also takes care of the certificate. **This adds a package source to your system**, that of Caddy's makers, because Ubuntu 26.04 still has the Caddy of 2022 without security updates. From there it also gets its updates by itself, where the system installs security updates by itself. A Caddy or that source that you have already stays as it is, and only gets our site. To take it all away:

      sudo apt-get purge caddy
      sudo rm /etc/apt/sources.list.d/home-base-caddy.sources /etc/apt/keyrings/home-base-caddy.gpg /etc/apt/apt.conf.d/52home-base-caddy

  With only the second line, Caddy stays but gets no more updates.
- **An nginx in a Docker container**: `sh setup/nginx-container.sh home.example.org` adds one site to it. It changes no file of another site and restarts nothing. If the new site does not work, it takes it away again. Adding `undo` takes it away later.
- **Anything else**: `./home-base address` shows what your web server needs.

Home base never touches a web server by itself. These scripts are short; read them first. Afterwards you get the link, also as a QR code for your phone.

**Whoever gets in can do whatever your account can do on that machine.** Your passkey is the key to it.

## Commands
In `~/home-base`:

| | |
|---|---|
| `./home-base update` | the newest home base and everything it needs. It restarts home base, which cuts off what Claude is doing, so it asks first (`--yes`: it does not). If it cannot be downloaded nothing changes. If the new version does not run, all of the old one comes back, your data too; also when the computer goes off halfway, at the next start. |
| `./home-base health` | does it run, which version, and is every part in order? Under what is not, it names the one command that puts it right. |
| `./home-base install` | again, it repairs what is missing or broken; nothing gets lost |
| `./home-base install --move` | from another folder: that one takes over the service, with the same data. Without `--move`, `install` and `update` refuse there |
| `./home-base link` | a new link, as long as there is no passkey |
| `./home-base reset` | lost your passkey: removes all passkeys, signs out every device and gives a new link. Run it in your own terminal. |
| `./home-base claude off`, `claude on` | without or with the Claude page, after `./home-base install` |
| `./home-base chat on`, `chat off` | a chat in the place of the terminal; then restart home base |
| `./home-base knowledge on`, `knowledge off` | notes, lists, recipes and small pages, in a database of their own; then restart home base. A prototype, see [docs/knowledge.md](docs/knowledge.md) |
| `./home-base` | run it here instead, until Ctrl+C |
| `./home-base address`, `address off` | what a web server needs; or back to this machine only |

To stop it for good: `systemctl --user disable --now home-base`. Its log: `journalctl --user -u home-base`. Your data is in `~/.local/share/home-base`, unless you installed with another `HOME_BASE_DATA`; later commands remember that.

**A copy of your data** from right before the last update is in `before-update` in that folder, for a week. What you delete meanwhile is still in it. When you make a backup of your own: the file `handed.key` may be read by nobody, so a plain copy skips it, and files that Claude handed over then no longer open. Make the backup with `sudo`.

A passkey belongs to one address. After a change of address, `./home-base reset` gives a link to make a new one. For another phone or computer: press the small person at the top right, then Add a device, and scan the QR code. On a computer without a passkey, choose Sign in with my phone and scan the QR code. On this machine only, at `localhost`, other programs of your own account can reach home base too.

## For other people on your server
Home base can give family or colleagues a container each, with a home base of their own. It is off until you switch it on: `./home-base containers people.example.org`. **Do not switch it on yet on a server that you use**: containers, and the data that people share through them, have not been tried on a real server. See [containers/README.md](containers/README.md).

Installing home base for somebody else in another way, by hand or with a program: [docs/contract.md](docs/contract.md).

## The chat
Off by default, and for private use only: Anthropic has not been asked yet whether a public project may have a chat screen of its own. `./home-base install --chat`, or `chat on`, puts it in the place of the terminal. You rarely need the terminal then: when you do, such as to sign in to Claude, the page says why and has a button to it, and there **← Chat** brings you back. You can also open it yourself: the small person at the top right, then **Advanced**.

It is the same `claude` with your own account and settings, shown as messages. You see answers while they are written, can stop them, and answer Claude's questions on a card. You also see what Claude waits for and for how long and, folded, what it did and thought. Above the text box you see which helpers and commands run now, and can end them. A helper that is done stays there for two minutes with its result, and a card says which helper asks. Stop ends what Claude and its helpers do and says how many those are, but it does not end a command that Claude started in the background, unless Claude does not react within five seconds and has to be ended whole. If Claude is not signed in yet, the chat says so and has a button to where you do that.

**Ask first or auto.** The button at the top right shows it, per conversation, and changes it at any moment, also for the helpers at work. *Auto*: Claude works on without asking you; Claude Code itself checks each step and holds back what looks dangerous, but it can miss something. *Ask first*: Claude asks you before it changes a file or runs a command. New conversations start in auto. If that is not possible with your account, model or gateway, Claude asks first and the conversation says so. Your own settings in Claude stay as they are.

**A message sent while Claude works** reaches it between two steps, without stopping it. Until Claude has read it, it says *Not read yet*, and you can change or remove it. It never answers a question that Claude asks: that takes a press on the card. If you stop Claude first, the message stays there for you to send, change or remove.

**With a team.** Before the first message of a new conversation you choose who does the work: Claude alone, or with a team. With a team, Claude agrees the goal with you and leads helpers that each have their own job, such as one that builds, one that looks for faults and one that finds out what exists already. It does none of the work itself, so it stays there for you. This is for large or hard work, and uses much more of your subscription. It cannot be changed later in that conversation. The two small persons at the top open the **overview**: what needs you, who works on what, and what is finished; on a wide screen it always stands beside the chat. When home base restarts, the helpers end; Claude can wake them, and they still know their task. What they are told is in the folder `team`.

**Pages.** Claude can show you a page that it made, such as a mock-up or a comparison. It stands beside the chat, or over it on a phone. At first its scripts do not run; **Run** lets them. It cannot see or press anything of the chat, but a page that runs can send out what is in it, so type no passwords in it.

Under the three dots at the top: **Usage** tells how much of your subscription is used, for the last five hours and the week. **Allowed** lists what you allowed in this conversation with "do not ask again", and takes it back.

**When Claude Code updates itself**, home base looks once whether the chat still works with the new version, and at night, between 3 and 5, whether dictating and calling do. That sends no message. What does not work any more is said at the top of the page and by `health`, with the command to go back to the last version that did. If that is the chat, a button there opens the terminal, which goes on working.

**Dictating.** Press the microphone beside the box, speak, and press again: the words come where the cursor is, and you send them yourself. Claude Code does the writing down, with your own subscription, so what you say goes to Anthropic; home base keeps no sound. It needs PulseAudio and arecord on the machine. `install --chat` and `update` see to that, and home base repairs them by itself when an upgrade of the system breaks them. If they are missing, a button gets them from Debian or Ubuntu, for home base alone and without `sudo`.

**Calling Claude.** The telephone beside the microphone starts a call in the conversation that is open, with Claude Code's own voice call. What you ask, Claude does, and it asks first just as often as in that conversation. A question stands on the page with buttons; saying yes does not answer it. The bar shows what Claude heard and has **Mute**, **Stop** (only the work) and **Hang up**. After hanging up, work that was going on is finished. What you both say stands in the conversation; **Send as message** under words that Claude did not act on puts them in the text box, and what you type during a call goes to Claude after it. If you interrupt Claude, its whole answer stands there, also what you did not hear. Closing the page hangs up. It uses the same sound programs as dictating. **On a server** Claude Code first does nothing that is said aloud, because it cannot tell whether the machine is locked. The bar then says so and brings you to Claude's own setting for it; you press the key that turns it on, and Claude's warning stands beside it: anyone near your microphone can then have things done on that machine. One call at a time: a second one with the same account, also in a terminal elsewhere, may disturb the first.

**Cards from tools.** Some tool servers that you connect to Claude Code bring a small page to show what they did. Allow that per server, under the three dots at the top, Outside tools, **May show cards**. After that, a button under what the tool did shows its page. The page is locked in: it cannot see or press anything of the chat. By itself it can only read from its own server; for anything else you have to press in it first.

**What is said is kept** in the data folder (`chat.sqlite`), so that every device shows the same after a reload or a restart. Conversations have tabs, in groups you name yourself, and several can be at work at once. Close what you are done with, or put a whole group away: both stay, and can come back. What you delete can be restored for 30 days, from **Recently deleted** at the bottom of the groups, and then it is gone. Claude keeps a copy of its own in `~/.claude`, which stays. A Yes on a card stops mistakes, not a Claude that was tricked: it runs as your account. Unlike the terminal, the chat does not ask whether you trust the folder it works in, whichever that is.

## Claude
The page shows the ordinary `claude` program, running as your own account. If it is not installed or not signed in, the page says what to do. You sign in to Claude in Claude's own screen; home base does not read or keep that login.

**The text box** only talks to Claude, and never answers a question that Claude asks: use the keys for that. If Claude is still starting or asks something, your text stays in the box. A message sent while Claude is busy waits in sight until Claude is done. You can change it, cancel it, or send it now: then Claude stops what it was writing, and moves a running command to the background. If you stop Claude, or it ends, a waiting message is not sent. This needs Claude Code 2.1.295 or newer.

**Claude may do things without asking you first.** Home base starts Claude with your own settings and changes nothing about this. Recent versions start in *auto mode* unless you chose otherwise: Claude then changes files and runs commands without asking, and only holds back what it judges risky. The line at the bottom of Claude's screen says which mode it is in. **Shift+Tab** (a button on the page) changes it for this conversation. To always start with questions, put `{"permissions": {"defaultMode": "default"}}` in `~/.claude/settings.json`; [Claude's own page about this](https://code.claude.com/docs/en/permission-modes) explains the modes.

- It works in `~/claude-workspace`, unless you choose another folder: in the chat for each new conversation, in the terminal for all that follow. A conversation stays in the folder it began in.
- **One question is answered for you.** Claude Code asks once whether it may trust the folder it starts in, because files in it can run programs. Home base says yes by itself for the two folders it made: `~/claude-workspace`, and the empty folder in its data folder that dictation runs in. Nothing is in them that did not come from you or your Claude. For any other folder, also a `~/claude-workspace` that was there before, you get the question. No other question of Claude is ever answered for you.
- It keeps working when you close the page. Any device you are signed in on shows the same conversation, in the size of the device used last.
- Stopping or restarting home base stops Claude. **Continue** then goes on with the last conversation you had here.

## Keys
Claude can use your keys, such as an API key of Hetzner or GitHub, without reading them by accident. Press the small person at the top right, then **Keys**. You enter a key there, never in the chat, and say where it may go; each change takes your passkey. Then ask Claude for something that needs it, such as "which servers do I have at Hetzner?".

This prevents accidents. It does not stop a Claude that is tricked into looking for a key: Claude works with your account. A backup of your data holds your keys, and also what unlocks them. What is hidden and what is not: [docs/secrets.md](docs/secrets.md).

## Working on it

    npm ci
    npm run browser    # once: the browser for the tests
    npm run check      # after every change: types and tests
    npm run check all  # before every push: also the slow ones

- `src/`: the program. `web/`: the pages. `setup/`: scripts a person runs for their web server.
- The tests use a stand-in for `claude` (`tests/fake-claude`), so they cost nobody any usage, and stand-ins for the service manager, docker and certbot.
- **One check at a time on a computer.** Two at once make each other fail, so `npm run check` waits until another one is done, also one of another copy of this repo. The tests, and after them those with sound, may each take 180 seconds; if not done by then it says that it stopped them. The wait does not count. After a failure, run only that file again: `node --test tests/<name>.test.ts`.
- `HOME_BASE_DATA` and `HOME_BASE_PORT` (8320) are for a second one beside your own. Start that second one with just `./home-base`, or give its folder a place of its own, see below.
- **A second one under the same account that stays**, for example to try a version: `echo test > .place` in its folder, before the first `install`. From that word follow its service (`home-base-test`), its data, `~/claude-workspace-test` and its names in `setup/nginx-container.sh`, and every page and the tab say TEST. Claude Code itself, its sign-in and its settings are of the account, so both use the same; the second one never installs or updates it.
- [docs/design-notes.md](docs/design-notes.md) has the reasons, [docs/tried.md](docs/tried.md) what did not work, [docs/empty-server-test.md](docs/empty-server-test.md) the test on a real server. How a version is tested before it goes out: [docs/testing.md](docs/testing.md). What is known and not done: [docs/next.md](docs/next.md). The plan: [docs/goal.md](docs/goal.md).

### Releases
    sh scripts/to-test.sh me@server <commit>   # 1. it runs at the test address, marked TEST, and can be tried
    npm run check all                          # 2. meanwhile, in a clean copy at that commit
    sh scripts/to-live.sh me@server <commit>   # 3. the same commit in production

The last one refuses a commit that did not pass step 2 on this computer (kept in git as `refs/passed/<commit>`), or that is not what runs in the test place. Both save the data and go back by themselves if the version does not run. They restart that home base, which cuts off what Claude is doing there. On the server the folders are `~/home-base` and `~/home-base-test`; the first time, give the test place its address with one of the scripts in `setup/`. Never delete `.place` in the second, also not with `git clean -x`: without it an `install` there would take over the service and data of the first. The script looks for it before it touches anything.

The tests at an own address use a real nginx and are skipped without one. Unpack the nginx program somewhere (no installation needed) and set `HOME_BASE_TEST_NGINX`, or put it at `~/.cache/home-base-test-nginx/nginx`. The tests of `setup/caddy.sh` do the same with a real Caddy: `HOME_BASE_TEST_CADDY`, or `~/.cache/home-base-test-caddy/caddy`.

If the test browser misses system libraries, install them, or unpack `libnspr4` and `libnss3` somewhere and set `HOME_BASE_TEST_LIBS` to that folder.

MIT licence.
