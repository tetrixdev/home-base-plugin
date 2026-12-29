# Secrets

Claude can use your keys without seeing them by accident. It is a part of home base: same program, same account, no administrator, nothing to set up. It stops accidents. It does not stop a Claude that is tricked or wants to read a key: that runs as your account and can.

*Built, and partly tested. The repairs after the first check (pauses, long runs of zeros, writing back, several tools in one message, large answers, zsh) were tried once by hand at most; their tests are written but have not run. The card in the chat, the question about a new key and the line in `health` were only tried by hand or read.*

## What a person sees
- **Keys**, behind the small person at the top right: name, what it is for, where it may go, last used when and for what. Never the key itself, not even to you.
- **Add a key**: *Hetzner Cloud*, *GitHub* or *Something else*. The first two fill in the rest. Adding, changing and deleting each take a passkey, here or on your phone, for exactly that change: with another address or another key the confirmation does not work.
- A message in the chat that holds a stored key is not sent, and not kept either.
- When Claude misses a key: a card "Claude asks for a key: hetzner, to list your servers", with a button that opens Add. What Claude suggests is filled in, the person decides. Once it is saved, Claude gets a message and goes on. In the terminal Claude can only tell where the page is.
- A message in the chat that looks like it has a new key (as GitHub, OpenAI or Amazon make them, or a private key) is held back once, with the advice to save it under Keys. Pressing Send again sends it. Not in the terminal.

## What Claude can do

    secrets list                                                       names, and what each may be used for
    secrets request --with hetzner GET https://api.hetzner.cloud/v1/servers
    secrets run --with github -- gh repo list
    secrets ask hetzner --for "to list your servers"

| | `request` | `run` |
|---|---|---|
| Who has the key | home base; the command never gets it | the command, in a variable such as `GH_TOKEN` |
| Limits, per key | only to its own addresses, https only, never along with a redirect; **only reading** (GET, HEAD) until the person allows more | none that hold: the command can do anything with it |
| In a conversation on *auto* | nobody asks you first; the limits hold | nobody asks you first, Claude Code only holds back what looks dangerous to it |
| At first | on | off, a tick when adding |

For Hetzner: make the key read-only at Hetzner too. That limit holds whatever happens here.

## Keeping keys out of what Claude reads
Home base gives this to every Claude it starts that has tools: the chat, a call and the terminal page. Dictation has no tools and sends what is said, so there is nothing to catch. What a call is told of the conversation before it is cleaned too. A key that Claude asks for in a call: the card is in the conversation, and Claude hears that it is saved after the call. It holds only for that process; `~/.claude` stays as it is.

| Layer | Catches |
|---|---|
| a filter around every shell command (`CLAUDE_CODE_SHELL_PREFIX`, `bin/around`) | commands, also when they fail, take too long or run in the background; skills; local tool servers. Before it is on disk |
| PostToolUse hook | Read, Grep, and other tools that succeed |
| PostToolBatch hook, which stops when it fails | the rest, such as an error of a remote tool server. That conversation then cannot go on |
| PreToolUse hook for Agent, SendMessage, Skill and Workflow, which only refuses | a key in the task of a helper, in a message from one Claude to another, or in what a skill or a script is given, also when the script stands in a file. No script starts either while there is a key in any script that is saved in a folder `.claude/workflows` where Claude looks, because one can start another by its name. Whoever sends it hears why, and in which file |
| SubagentStop hook, and PreToolUse for the two tools with which a helper hands over (SubagentHandback, StructuredOutput) | a key in the report of a helper, for whoever started it. The helper hears it, takes the key out and hands over again |
| PreToolUse hook for Write and Edit, which only refuses | `[hidden: hetzner]` written back into a file, which would destroy the key there. Not when a command writes it |
| prompt hook, and `@file` read by a tool instead | keys typed in the terminal, files named with @ |

Beside what Claude reads: notes, lists and pages are not saved with a key in them ([knowledge.md](knowledge.md)), and what a tool answers to a button of its card is cleaned before the card gets it. What any tool says is cleaned before it is shown and kept in the conversation, also the error of a remote tool server and what Claude itself says when something went wrong. A key that such an error left in a conversation before 1.6 stays there; a new key makes it worthless.

**On auto** the check of each step happens within the same requests to Anthropic as the conversation itself, so it sees what Claude sees. Tried once with the real 2.1.358: in no request a key, with a file that was read, a command and a tool server. Not tried: a real check, because the stand-in for Anthropic cannot give a verdict, and a helper on auto.

Claude then reads `[hidden: hetzner]`. Hidden is **every piece of 12 or more signs** of a key, also with colours, line ends or backslashes in between, or with those written out as in JSON (`\n`, `\u001b[31m`), and also in base64, hex, a web address, JSON or HTML. In a web address each program chooses which signs it writes as a code (`'` or `%27`, a space as `%20` or `+`), and any mixture of those is recognised, also when it was written so twice (`%2527`). The same holds for signs that JSON (`\u0027`, `\u00e9`) and HTML (`&#39;`, `&amp;`) write as a code. A key with letters such as é is also found in UTF-16 and in Latin-1.

**Not hidden:**
- a key home base does not have, such as one that a service makes for you (a password of a new server);
- the first signs of a key that a program prints with a pause in between: up to 3 after a pause of more than 20 ms (up to 6 in base64), and up to about 11 after one of more than 5 s, so nearly all of a short key. An end that is the beginning of a key waits that long, unless the command ends. What follows the pause is hidden;
- a part of a key shorter than 12 signs, such as 8 of its 9 signs: only the whole key is recognised;
- one that is turned round, compressed, or in a picture;
- one in pieces of 11 signs or fewer with something else in between, such as line numbers;
- a key in the report of a helper that keeps it in after being told eight times, or it would go on for ever: a helper that started it reads the key. The main conversation does not: there the prompt hook holds it back;
- what a helper had said when an error of Anthropic cut it off, for the helper that started it (tried);
- a key in a script for helpers that comes with a plugin (not tried);
- up to 11 signs of a key where Claude Code itself cuts a text before our hooks see it, such as a very long line of a file (not tried);
- a key in `CLAUDE.md` or a file it brings in: Claude Code reads those itself, and no hook sees it;
- a key that Claude had read before you stored it. That is out: replace it at its maker.

**Not hidden in 1.2 either, repaired in 1.3:**
- up to about 11 of the first signs of a key after a pause of more than 20 ms: 8 of a key of 9 signs;
- a key in a saved script for helpers that is started by its name: the first helper reads it (seen by a tester);
- a key with a letter such as é at least every 12 signs, in UTF-16, in Latin-1 or in JSON that writes such letters as `\u00e9`, as Python does by itself;
- pieces of a key with signs that HTML writes as a code (`&#39;`), or the whole key if it has such a sign at least every 12 signs.

A key under 8 signs, not counting spaces and backslashes, is refused, because hiding it would hide ordinary words. For the same reason, enter only the key itself: from a whole `postgres://` address or a JSON file of Google, words such as `googleapis.com` would be hidden everywhere.

A key, or a piece of one that would be hidden, is also refused in the other boxes, such as the name and what it is for: those are kept readable, and Claude can read most of them. A key that was saved as its own name before this check cannot be changed any more: delete it, and as Claude may have read it, replace it at its maker.

**How it works.** The filter knows no keys. It sends what a command says to home base, over a port on this machine only, and shows what comes back. If home base does not answer, the output is not shown and Claude is told why; the command itself goes on. Each Claude has a code of its own for this, in its surroundings and not on its command line, so other accounts cannot see it; it ends with that Claude. Measured: 16 ms more per command, about 9 ms for each MB (13 when it is full of written-out line ends), the same with 1 or 200 keys.

**When a hook stops something.** A raw answer that Claude has not read yet would go along with your next message, so then no message is sent any more in that conversation. What Claude has read before stops nothing: that would only end your work.

## On disk
A table in `home-base.sqlite`. Names and limits are readable; the key is encrypted (AES-256-GCM) with what is in `handed.key`, beside it, which nobody can read as it is and a plain copy skips.

**What that is worth:** the database alone, sent by mistake or found by a `grep` over your folder, shows no key. **It is no protection against** anything that runs as your account, the administrator, or a copy that has both files. **A backup of home base has both**, so guard it like the keys themselves. After a restore without `handed.key` the keys must be entered again.

A deleted or replaced key stays in older backups until those are removed. To really end a key, delete it at its maker; the page says so.

## Room for later, not built
- **Pages that use a key.** All use goes through `src/secrets.ts`, which can then also be told which page asks.
- **Sharing.** Each key has its own number, so it can later come from the container manager: one copy, and replacing it counts for all.
- **Asking each time** for what deletes or costs money. For `request` this can be a rule per key. For `run` it cannot: home base does not see what a command does.

## In doubt
1. Claude's own sandbox, if a person has that on: can the filter reach home base from there? Not tried. If not, output is not shown.
2. A person's own `CLAUDE_CODE_SHELL_PREFIX` is replaced by ours. `disableAllHooks` in their settings leaves only the filter around commands; the list of parts says so (`Keys`).
3. *Last used for* is the address or the command. Useful to look back, no proof.

4. A person with zsh: Claude Code then writes its commands for zsh, so the filter runs them with zsh. It recognises that by the name of the file with which such a command begins. Not tried with a real zsh.

## Tests
`tests/real-claude/keys.ts`: the real Claude Code against a stand-in for Anthropic's API that keeps every request, so it shows exactly what Claude would have read, and it is free. Run it with `npm run check all`, or alone:

    node --test --test-name-pattern="keys with" tests/real-claude.test.ts

It also has a key that home base does not know, which has to get through: that shows the test would see it. In the fast check: `hiding`, `secrets` and `keys-browser`.
