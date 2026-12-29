# Containers for other people
**Not yet on a server that you use.** This has not been tried on a real server; first comes the test on an empty one: [docs/server-test.md](docs/server-test.md). Until then leave it off, sharing too.
Part of home base, and off. On a server you own it gives each family member or colleague a locked-down container with a home base of their own. You add someone from your own Claude chat or with one command. Why it is built like this, and its risks: [docs/containers.md](../docs/containers.md).

**Not used on a real server yet.** What was not tested is at the end.
**Backups are by hand only**, see below. Snapshots are on the same disk: they help after a mistake, not when the disk or the server is lost.

## Switch it on
You need an Ubuntu 26.04 server (x86_64) with at least 3 GB of memory and 30 GB of free disk, and home base running there at an address of its own. Every person takes 15 GB of disk and at most 3 GB of memory.

1. Choose a name for the others, beside that of home base and not under it: `people.example.org` next to `home.example.org`. Choose a neutral one, because certificate names are public. As the account of home base:

       ./home-base containers people.example.org

2. It names two DNS records of type A to make, both to this server: `approve.home.example.org` and `*.people.example.org`. One record `*.example.org` covers both, unless a name in between, such as `home.example.org`, has a record of its own: then `approve.home.example.org` needs one too.
3. Run the command that it shows, `sudo .../containers/install.sh people.example.org home.example.org`. It first looks whether everything fits, and changes nothing if it does not. It shows both names: only go on when they are the ones you chose.
4. **Can Claude become administrator there?** Then it asks one question.
   - *Leave it so*: right when you also build or run your own things on that server. Your approval then only guards against mistakes, because a tricked Claude can go around it, into everyone's container.
   - *Take it away first*: best for a server that is mainly for others. It shows the steps and stops; it never takes rights away by itself. From then on you administer from an account of its own, logged in to straight from your own computer.
5. Let two passkeys approve, on two devices, so that losing one does not lock you out. They are the ones home base has already. For each, in your own terminal over ssh: `sudo hbc link`. It shows a link that works once, and then asks whether that was you.

Does another web server already use ports 80 and 443? Then it is left alone, and you get the lines to add there. You also need certificates for both names.

## Add someone
Ask your Claude on that server ("add a container for Anna"), or run `sudo hbc add Anna`. In the chat you press the card, see in a small window what will happen, and approve with your passkey. Making a container should take 5 to 10 minutes. Then you get a first sign-in link to send. Ask afterwards whether it was really them who used it.

Removing someone stops their container and closes their address. For 7 days you can put it back; then it is deleted.

Restoring an old snapshot brings back its files, but always with the protections and the home base of today. Passkeys that this person removed since then work again.

`sudo hbc` shows all commands: snapshots, restore, updates, a lost passkey of theirs.

## Your own passkeys
- **A new device** signs in to home base at once, but approves only after `sudo hbc link`.
- **Lost one:** remove it in home base, on the other device. It then approves nothing any more. Two always stay, so add a new device first.
- **Lost all of them:** `./home-base reset` for a new one, a second device, then `sudo hbc link replace` and `sudo hbc link`.
- **Another address for home base:** passkeys belong to an address. `sudo hbc home NEW-ADDRESS`, and `sudo hbc link` for both again.

## Updates
Nothing updates by itself. For now, a new version for the root part comes from running the command of step 3 again after updating home base. That trusts what is in home base's folder, which Claude can change: look at it first. `sudo hbc update` without a name will fetch and check a version once there is a way to see that a person approved it: [docs/releases.md](../docs/releases.md).

`sudo hbc update all` then gives every container that version and restarts it. One in which Claude is at work is left out and named. `sudo hbc list` and `./home-base health` say who has another version.

## Data that people share
Off until you want it: `sudo hbc shared on`. It makes one database apart from everyone, in a disk of at most 10 GB, and moves in what your home base already kept as shared data. Then only you are in it. Let someone in by asking Claude, or with `sudo hbc share NAME`; `sudo hbc unshare NAME` shuts them out at once, and what they wrote stays.

Whoever is let in can read, change and delete everything in it, and so can their Claude. What one person writes there is read by the Claude of another, so a trick can travel that way. Someone who keeps the database busy slows it for the others, not the rest of the server. It keeps copies in the same disk, one for each of the last 14 days as long as they fit in 3 GB (`sudo hbc shared copies`, `sudo hbc shared restore COPY`). None goes off the server by itself, and `sudo hbc backup` of a person does not hold it. As it is now, from another computer, not encrypted:

    (umask 077; ssh SERVER sudo hbc shared backup >shared.dump)

Put back with `sudo hbc shared restore FILE`. `sudo hbc shared off` deletes all of it; your own home base then goes back to the shared data from before you switched it on, without what was added since.

Every Sunday night it gets the newest Postgres by itself, and is away for a moment; `sudo hbc list` and `./home-base health` say when that has not worked for a month. After shutting out someone you do not trust, also restart their container: a program there can keep hold of the socket until then. It has no password any more, but can take up connections.

Whoever uses it needs `./home-base knowledge on` in their own home base. **Never run yet.**

## Backups, by hand
From another computer, so that it is not on the same disk:

    (umask 077; ssh SERVER sudo hbc backup Anna >anna.tar.gz)     # umask: nobody else on that computer can read it
    ssh SERVER sudo hbc restore-backup Anna <anna.tar.gz

**The file is not encrypted. It holds the keys of that person and what unlocks them, so guard it like the keys themselves.** It has everything in their home folder: their work, conversations and home base's data, in which `handed.key` unlocks the rest. Left out is the login to Claude, which they do again (every file named `.credentials.json`; a copy of it that someone gave another name is not left out). Both commands stop everything of that person for as long as it takes. Do not copy the folder yourself as that person's account: `handed.key` may be read by nobody and would be missing.

Putting back needs as much free room in the container as the backup is large. A file that is not whole is refused and changes nothing. First a snapshot is made, and it says which. Was it cut off halfway? Run the same command again. After a power cut that person's things may stay off: then `sudo hbc restart NAME`, or the same command again. In another container it also works, but passkeys belong to an address: then also `sudo hbc lost-passkey NAME`.

## Good to know
- https is done by [Caddy](https://caddyserver.com), from its makers' own package source and updated automatically: the one in Ubuntu 26.04 is from 2022 and got no security updates there. When its makers can not be reached, the installer stops instead of taking Ubuntu's. One that you already have stays; the installer says so when it is old. It does close it to other programs on the server, which could change what Caddy does through port 2019, and restarts it once.
- You, as administrator, can read everything in every container. Tell people.
- Containers can reach the internet, so what is inside can leak if someone's Claude is tricked. All containers share the server's Linux kernel: install updates and reboot.
- **Never use `incus file` or SFTP on a container**, nor any `security.syscalls.intercept.*` setting: in the Incus of Ubuntu 26.04 a planted file could take over the server (CVE-2026-150336). Use `sudo incus exec ID -- cat FILE > FILE`.
- `sudo hbc check NAME` tries all protections, and whether the address answers with a valid certificate and leads to that person's own container. It can only try that from the server itself: whether it also works from outside, a phone with wifi off shows.
- Two watches show as a failed unit (`systemctl --failed`): `hbc-table@ID` stops a container when its firewall was changed; `hbc-pool@ID` warns about a full disk or missing snapshots.

**Not there yet:** reaching it over Tailscale, snapshots and restore on the card, use from claude.ai, the shared data off the server as a backup, updates with an approved version, and **backups by themselves**, encrypted and off the server.

## Take it away
`sudo hbc remove NAME` and `sudo hbc purge NAME` for everyone, then `sudo hbc uninstall`. It tells which packages stay, because something else may use them. Home base itself stays.

## Working on it
[docs/design.md](docs/design.md) has the parts and rules, [docs/tried.md](docs/tried.md) what did not work.

    containers/tests/setup.sh                # once: downloads packages to ~/.cache, installs nothing
    node containers/tests/show.ts            # to look at: a home base with made-up people, containers pretended
    npm run check all                        # before a push: everything, containers/tests/all.sh among it

**Not tested:** anything with a real Incus, systemd or separate accounts. So also not: making a real container, `check.sh`, the door and its limits, the service settings, a reboot, installing on an empty server, a real phone or passkey, a real certificate, the card in a real Claude chat. `tests/server.py` does most of that on a real empty server; it has not been run yet.
