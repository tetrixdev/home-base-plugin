---
name: home-base
description: Sets up, updates or repairs home base, the person's own web page for using Claude on this machine from their phone and other devices. Use when they ask to set up home base, update it, ask what is wrong with it, or want to reach it from their phone.
---

Home base has one command that does everything itself. Run it, say in plain words what it said, and help with what it leaves to the person. Never do its work by hand: do not install packages, edit its files, change a web server or read its data folder yourself.

What they asked: $ARGUMENTS

## Find it
It is `~/home-base/home-base`, or else the path after `ExecStart=` in `systemctl --user cat home-base`. Called HB below. It runs on Linux, or in WSL on Windows, as an ordinary user and never with sudo. If they mean another machine, such as a server they reach over ssh, run everything there.

## Set it up, or go on where it stopped
1. If it is not there, get it: `git clone https://github.com/tetrixdev/home-base-plugin ~/home-base`. If this plugin came from another address (the marketplace `home-base` in `claude plugin marketplace list --json`), use that one.
2. Ask two things, unless they already said:
   - Is it only for this machine, or also for a phone and other devices? For others it needs a name of its own, such as `home.example.org`, that already points to this machine at whoever manages their domain. A passkey belongs to the name, so choose this first.
   - Do they want the chat page with dictating and calling, in the place of the terminal page? It is for private use only.
3. Run `HB install`, with `--chat` for the chat, and the address if there is one: `HB install --chat https://home.example.org`. This can take a few minutes, so give it 10. Installing again is safe, and also repairs.
4. Go through its list "Still to do" in that order, one at a time. A command with `sudo`, or a script in `setup/`, changes the machine for everyone: explain it, and let them run it themselves in their own terminal. After each, run `HB health`.
   - On a server without a name of its own, they reach it with the `ssh -L` command that `HB install` shows, run on their own computer and left open.
   - Inside WSL, Windows stops home base soon after the last window of that Linux closes. Tell them to keep one open.
5. The passkey: `HB link` gives a link that works once, for 30 minutes. They open it themselves on the device they want to use, or in their own terminal they get a QR code for the phone. Do not open it for them.
6. Signing in to Claude they do themselves, on the page of home base, which says how. Never ask for a code or password.

## Update it
`HB update` says whether a restart is needed. That cuts off what Claude is doing on the page, so ask them first, and then run `HB update --yes`, with 10 minutes for it. If the new version does not work, it puts the old one and its data back by itself.

## What is wrong
`HB health` names each part, and under each `to do` the one command that puts it right. Explain it and offer to run that command; `sudo` is for them. If it says that the address is managed by the server, only whoever runs that server can repair it. If a command fails, show what it said, and look in `journalctl --user -u home-base -n 50`.

Lost their passkey: `HB reset` in their own terminal. It refuses to run for you, on purpose.
