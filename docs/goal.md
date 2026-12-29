# Home base: the plan

*First split into two projects, then joined again by the person: one repo, one install. Points marked **(suggestion)** have not been answered.*

Home base lets you use Claude on a server or PC you own, from your phone and computer. It is free, open source and easy to set up. You run it, so its makers never hold your data.

## One program, and a part that is off
```
 phone / computer
   |                       the server
   +------------> [ home base ]  the owner's, directly on the machine
   |                    |
   |                    | asks, and the owner approves with a passkey
   |                    v
   |              [ containers ]   only if you want to do this for others
   |                    | makes, updates, removes
   |                    v
   +------------> container of person 1:  [ home base ]
   +------------> container of person 2:  [ home base ]
```

- **Home base** is an interface with Claude: sign-in, your devices, and a good way to talk to Claude. It is the same program everywhere.
- **Containers for other people** gives family or colleagues a container each with home base in it. It is off, and cannot be switched on inside a container. Only its small helper has administrator rights. Whoever does not want this never needs it. See [containers.md](containers.md).

## What the installer sees
1. One command, on a PC or a server. It asks nothing. To use it on that machine only, that is all.
2. To reach it from elsewhere: a DNS name of their own, the same command with that name, and one command for the web server, which home base picks for their machine. An existing web server is left alone; they get what to add.
3. A link that works once and expires soon. Claude may pass it on. They open it on the phone and make a passkey. From then on only the passkey works. If it is lost, they get a new link in their own terminal on the machine.
4. They sign in to their own Claude account in Claude's own screen, and can start.

## Good enough when
The times are proposals.
1. Someone who follows only the README has it running within 5 minutes, or 15 with an address of their own.
2. A non-technical person with a Claude account goes from link to Claude's first answer, on their phone and without help, within 10 minutes.
3. They lock the phone for ten minutes, come back, and the conversation is still there.
4. A website already on the server works the same before and after installing.
5. A used link no longer works, and nobody gets in without a passkey.
6. An update that does not work puts the version from before back by itself.

## The chat, step by step
There now: messages with live answers, stop, permission and question cards, asking first or auto per conversation, messages that reach Claude while it works, several conversations at work at once, in groups with tabs that say what goes on, names, an archive to delete from, a bar with the helpers, commands and timers that run now, a list of the outside tools, which model answers and how hard it thinks, search in names and text that opens where it was said, tabs in the order you want, steps folded with their count and failures, unsent text kept per conversation, Markdown with some HTML, and dark colours when the device has them, a time and copy under each message, lines between days, colours in code, and quoting a selected part.

Also there: files and pictures to attach, drag or paste, with progress, and a preview of pictures, PDF, text, tables and locked HTML; and files that Claude hands over, as a card with a download. And cards from tools (MCP Apps), in which nothing happens without a press. While Claude works you see what it waits for and for how long; after that how long steps took, its thinking folded, and why it ended. A new conversation can be in a folder of your choice. What was allowed with "do not ask again" is listed, to take back. How much of the subscription is used can be asked.

The plan for reading is built. Next comes what the person finds in use.

Dictating is built: a microphone beside the text box. So is calling Claude. Notifications have little priority.

## Main risks
- **Whoever gets in can do what the owner's account can.** The passkey is the most important key.
- **The owner's Claude can do that too.** A mistake by it, or a trick played on it, reaches everything of that account, home base included. In the chat, new conversations start in Claude Code's auto mode (chosen by the person), and each can be set to ask first. In the terminal it is the owner's own setting in Claude, which we never change.
- **Updates come straight from the repo**, without a signature of their own. Whoever controls the repo controls what runs. Signed releases, before others use it **(suggestion)**.
- **Anthropic's rules can change**, and some points need their answer. We use their unmodified program and never handle Claude logins. Claude accounts are for people of 18 and over.

## Decided
- Free and open source, MIT.
- Installed directly on a PC or server, as the owner's own account. The owner has no container and the owner's Claude is not limited.
- Passkeys only, no passwords. One owner per home base, with several devices.
- Claude may see the first sign-in link. A reset link is only for the owner's own terminal.
- An existing web server is left alone.
- Installing must be as lean as possible.
- The way to talk to Claude is a terminal page. A chat screen can be turned on beside it; the terminal stays as the fallback.

## Open
- **What else belongs in the interface**, such as things that change how Claude behaves.
- **Where secrets go**: decided, here in home base, as a part of it: `docs/secrets.md`.
- **A chat screen of our own** is for private use until Anthropic has answered whether a public project may have one.
- **Tailscale** instead of a name of your own was planned as a way in. Not built.
