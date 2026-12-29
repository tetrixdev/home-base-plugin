# What is untested, and what should cover it
For whoever runs the tests before a release with containers. The container part has not had a whole run since it was joined with home base: only the type check, shellcheck and reading.

| What | Covered by |
|---|---|
| Teams and shown pages, together with the rest | `tests/team.test.ts`, `tests/chat.test.ts`; `tests/real-claude.test.ts` with a real Claude |
| The Usage window: its bars and Close stay in the window | "usage: asked, then shown, with Close in one place" in `tests/chat-browser.test.ts`; look at it too |
| A folded or coloured key in an answer of a tool that Claude has not read stops the next message, and stops at once when it could not be taken out | "a key in an answer that Claude has not read stops the next message, however it is written there" in `tests/secrets.test.ts` |
| A key in pieces under 12 signs with the line ends or colours between them written out, as in JSON, and in JSON within JSON | "a key in short lines is hidden in JSON too, where the line ends are written out" in `tests/hiding.test.ts`; when the output comes in parts: "the same when it comes in pieces, wherever it is cut" there |
| A message given to Claude just before home base or the machine stops comes back as not sent, with words that Claude may have read it; the person sends it again, or not. At rest and while Claude is at work | **no test yet**; tried by hand with a real Claude by who made it |
| What a page asks by itself (`byItself`) does not keep a session; what a person does, and opening home base, does | `tests/sessions.test.ts` (unused for a day, a week at most) and `tests/terminal.test.ts` (an open page alone); a ticket, a file or a page that asks by itself: **no test yet** |
| A connection that hangs while it is made ends after 10 seconds and is tried again | **no test yet** |
| A tool with a name that every object has, such as `constructor`, does not throw | **no test yet** |
| A key in the task of a helper, in a message between helpers, or in what a skill or a script of helpers is given, is refused before it is sent | "a key in what goes to a helper is refused, and the sender hears why" in `tests/secrets.test.ts`; with a real Claude: by hand |
| A key in a web address, whichever signs are written as a code (`%27`, `%2527`, `+`), also in pieces | `tests/hiding.test.ts`, the new test never run; through the real filter around a command and with a real Claude: **no test yet** |
| A helper with a key in its report hears which key, eight times at most, and reports again; also an agent of a Workflow. A Workflow whose script has a key in it, or can not be read, does not start | what the hooks answer: `tests/secrets.test.ts`, never run. With a real Claude: **no test yet**, by hand except on auto, see [next.md](../../docs/next.md) |
| A report of a helper that is held back for a key in it: the lead hears it and asks again; from the third time of one helper, or the fifth of all together since the person said something, only the person gets a note | the first, second and third time of one helper, at work and at rest: `tests/chat.test.ts`. The count of all together, the note on auto, and that the count starts again when the person speaks in a call: **no test yet** |
| The room for the buttons at the top right, in the overview beside the chat and over it, when there are pages | **no test yet**; look at it on a phone too |
| Small pages (`/page`) in the shared locked frame, which now gets a process of its own in Chrome and Edge: a press still counts there | `tests/pages-browser.test.ts` |
| A helper of a team that needs a key asks with `secrets ask`, and one that changes a file with a key in it from the shell does not write `[hidden: ...]` there | **no test yet**; with a real Claude |
| Claude reads how to make a page without asking, and can not change it | **no test yet**; with a real Claude |
| The head of the chat on a narrow phone, with "Claude asks you" and "Newer version" both there | **no test yet**; look at it |
| `busy` while only helpers work in the background, so that `sudo hbc update all` leaves that container out | **no test yet** |
| A chat page that has its connection back does not keep the session; a tab shows that a message in it is in doubt | "a page that asks again by itself ..." and "the machine goes off before Claude said that it has a message ..." in `tests/chat.test.ts` |
| A deleted conversation stays deleted when a message was under way, and what was typed there, at any page, stands once in a new one | "deleted stays deleted ..." in `tests/chat.test.ts`, "deleted on another device ..." in `tests/chat-owner-browser.test.ts` |
| No stored key of the person goes into notes, lists and pages, nor out through a button of a card | `tests/knowledge.test.ts`, `tests/secrets.test.ts`, `tests/chat.test.ts`; by hand, see [next.md](../../docs/next.md) |
| What a stop of home base cut off says so and is sent again with one press; a new conversation and all that was chosen for it are written at once; the model holds over another connection and in a call | `tests/chat.test.ts`, `tests/chat-browser.test.ts`; a call with a chosen model: **never run**. By hand, see [next.md](../../docs/next.md) |
| A pause in the middle of a key, and of the end mark of `bin/around`; a saved script with a key in it stops every Workflow; other letters and codes of HTML | `tests/hiding.test.ts`, `tests/secrets.test.ts`. The pause through a real command: tried by hand. Scripts of a plugin: **no test yet** |
| Speech while the sound server stands still, and what happens when it stops for good | `tests/voice.test.ts`, never run; and by hand in a real call, see [next.md](../../docs/next.md) |
| Closing the terminal ends home base with its last backup and no Postgres left, also when that is said twice; started with `nohup` it goes on, also after the restart that follows a cut-off update; a change made while a backup is being made is in the one at the stop | `tests/stop.test.ts`, `tests/backups.test.ts`, `tests/install.test.ts` |
| `containers`, `passkeys`, `busy`, removing a passkey, `health` | `tests/containers.test.ts` |
| After an update that was cut off, a start finds the way back, also when another command looks at that moment | "the computer goes off halfway through an update ..." in `tests/install.test.ts` |
| A second home base (`.place`) stays out of containers; containers follow a home base that moved (`install --move`) | **no test yet** |
| Helper, passkeys, letting in and shutting out, with a stand-in for the database | `containers/tests/helper_test.py`, through `all.sh` |
| Closing Caddy, the installer in a terminal, the two names | `containers/tests/caddy_test.sh`, `whole.sh` |
| Window and card, also the buttons for shared data | `whole.sh`, `card.test.ts`; the new buttons: **no test yet** |
| Version per container, `hbc update`, `hbc home`, backup and putting back | `whole.sh`, `inside_test.sh` |
| `host/shared.py` with home base's own `shared` command and a real Postgres | `containers/tests/shared_both.py`. Begun twice, never finished: up to the update it went well |
| A backup of the shared data within the hour after a change and at a stop, with the real service (60 seconds to stop); `sudo hbc shared copies` lists it | **no test yet** in `server.py`, step 8 |
| Undo leaves what somebody else did since and says in `stays` whose it is; `along`: what went with it | `tests/undo.test.ts` |
| `knowledge backup`, a backup within the hour after a change (also right after a restore), and one at a stop or Ctrl+C (cut off after 5 seconds, or by a second Ctrl+C, after which no Postgres may be left) | `tests/backups.test.ts`, and the command in `tests/knowledge.test.ts`. The second Ctrl+C and the 5 seconds only within one process; in a real terminal only the first Ctrl+C |
| Undo of an undo; a link that somebody else made stays, also after a removal and its undo | `tests/undo.test.ts`, in random orders of two people; a link of somebody else also in `tests/knowledge.test.ts` |
| Postgres starts again after a power cut that left `postmaster.pid` or the lock beside its socket empty or full of zeros; such a file stays while a program works in that data, and then home base tries again a minute later | `tests/backups.test.ts` for the empty and zeroed files. That such a file stays while a program works in that data: **no test yet**. A real power cut and in a container: not tried |
| Small files that home base can not start without are forced to the disk (`src/whole-file.ts`): the logins and the secret of Postgres, `handed.key`, the service file, the note of an update. A half `handed.key.new` does not stop the copy before an update | `tests/power-cut.test.ts` empties what was not forced and starts again: the data folder at the first start, with knowledge, and after another start. The half key: "an update keeps a copy of the data ..." in `tests/install.test.ts`. The service file and the note of an update: **no test yet**; a real power cut: not tried |
| The same for containers: `state.json`, the settings of a person, logins for the shared data, its mount file, and the `sync`s in `install.sh`, `create.sh` and `shared.py` | never run on a server; `containers/tests/helper_test.py` and `server.py` go through these files, but no test cuts the power |
| `health` says that switching on the shared data stopped halfway | **no test yet** |
| Moving in cut off halfway, disk image, services, weekly timer, real accounts, a database that hangs, full disk | only `containers/tests/server.py`, step 8 |
| Everything on a real server | `containers/tests/server.py`, see [server-test.md](server-test.md) |
| Real phone and laptop | by hand, see [server-test.md](server-test.md) |

**Known, not repaired:** `sudo hbc update all` leaves out a container where Claude is at work, but not one where Claude only set a timer for later. The update restarts home base there, and that timer is lost.
