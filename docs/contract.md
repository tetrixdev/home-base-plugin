# For who installs home base for somebody else

The part for containers ([containers/](../containers)) uses exactly this, and any other program can too. None of these commands asks a question.

**Before**, as administrator: `loginctl enable-linger <account>`, put the files in `~/home-base` of that account (a git clone, or the tree of a release without `.git`), and `git`, `curl` and `bash`. Then, always **as that account**, never as root:

| | |
|---|---|
| Install | `~/home-base/home-base install --managed https://a1.example.org`. Exit 0: it runs and answers. It also gets Claude Code, if that is not there; when that fails it says so, and the exit is still 0. It starts again after a reboot, thanks to the first line above. |
| Update | put the new files in place, then `~/home-base/home-base install`. Address, data and passkeys stay. |
| New address | the first command again, with `--managed` and the new one. Passkeys belong to a name, so the person then needs a reset. |
| Health | `~/home-base/home-base health`. Exit 0 and a first line with the version that runs, or exit 1 and what is wrong. If other files were put in place and not installed yet, that line says so. Below it one line for each part, with `ok` or `to do`, and what puts it right. A part that is to do does not change the exit: home base runs. |
| First link | `~/home-base/home-base link`. The one line with `#setup=` in it is the link. It works once, for 30 minutes. A new one replaces it. Exit 1 when there is a passkey already. |
| Reset | `~/home-base/home-base reset`. Only by a person in a terminal: it opens what is already there. |

- **A restart ends the running conversation with Claude.** Installing, also again, and updating restart. Ask the person or choose a quiet moment. "Continue" on the page goes on with the conversation.
- **`--managed` says that you see to the address.** Then home base does not try it, never lists it as to do, and names no web server or `sudo` for it; `install` and `health` say in one line that the server manages it. Whether it works from outside is yours to check. It is kept for that address, so `update` and a plain `install` need nothing, and giving it again changes nothing. Another address without it, or `address off`, ends it. For one that is there already: `install --managed`, without an address.
- **Only `link` and `reset` show a link**, and `install` or a bare `./home-base` when a person runs it in a terminal while there is no passkey yet. The service never does, with or without a terminal, because its output is a log. Run `install` without a terminal, or its output can hold a link too.
- It uses a `node` of 24.12 or newer in the `PATH`, or else gets its own in `~/home-base/.node`. The packages come from npm. Both need internet.
- Data: `~/.local/share/home-base`. Back up that folder, and what Claude and the person made. `handed.key` in it has no rights at all: a copy made as that account leaves it out, one made as administrator has it.
- The chat is off unless someone chooses it (`chat on`, or `install --chat`), and is for private use only.

**How visitors reach it.** At an address it opens no port. It answers HTTP and WebSockets (`/live/`) on the socket `~/.local/share/home-base/proxy/web.sock`. The file is new after each start, so connect to it anew for each connection. Whatever passes visitors on
- keeps the `Host` they asked for; anything but the address is refused;
- sets `X-Real-IP` to the visitor's own address and throws away what the visitor sent under that name. It is used for limits and the log, never to let someone in. No other such header is read.

`GET /api/state` answers 200 to anyone with the right `Host`. It tells nothing about the person.

**The sign-in code** (`src/passkeys.ts`, `signin.ts`, `login-questions.ts`, `pending.ts`) is not a package. Copy what fits; it is MIT.
