# Design
Why it is like this, and what it risks: [docs/containers.md](../../docs/containers.md).

## Parts, all on the server itself
| Part | Runs as | Does |
|---|---|---|
| **web** | `hbc-web`, no rights, no network | the approval window: one request, or one first link. Keeps nothing. |
| **MCP app** | the owner's own account, started by Claude | the card and tools in the chat. Remembers nothing. |
| **helper** | root, not on the network | the action list below, the owner's passkeys, the approvals. A local socket; the kernel tells which account asks, for every connection. |
| **scripts** | root, started by the helper | app-space's scripts, protections and check, under other names, so an app-space already there stays untouched. |
| **door** per person | `hbc-door`, no rights | systemd's own `systemd-socket-proxyd`: from a socket on the server to port 8080 in that container, and there on to the interface's own socket. The only way in. |
| **Caddy** | its own user | https. From its makers' package source with automatic updates, see README. Not installed where ports 80/443 are in use: then we show the lines for the existing web server. |

Python as it comes with Ubuntu, plus Ubuntu's packages for passkeys (`python3-fido2`) and QR codes (`qrencode`). Nothing from npm runs as root. Root uses its own copy of the repo in `/usr/local/lib/home-base-containers/source`, made from a commit by git as the owner; nothing in the owner's folder is run as root after the installer.

## Action list
The helper makes each id (`c` + 6 random characters) and only acts on ids it made itself: other containers on the server stay out of reach. A label ("Anna") is at most 30 letters, digits, spaces and `-`, unique whatever its case and spaces, and is only ever shown.

| Action | home base, Claude | the window | `sudo hbc` |
|---|---|---|---|
| list | yes | no | yes |
| restart: a running one whose firewall is in place, at most once in 5 minutes | yes | no | yes |
| **create**, **remove** (stops it, address closed, gone after 7 days), **put back** | asks | passkey | yes |
| first sign-in link, only while nobody has a passkey there | asks, and never sees it | passkey | yes |
| forget one of the owner's passkeys | yes | no | with `link replace` |
| let one of the owner's passkeys approve | no | its signature | the link before, the yes after |
| start after the firewall watch stopped it, purge, update, snapshot, restore and backup by hand, lost passkey, maximum | no | no | yes |

At most 3 people until `sudo hbc max N`, and never without 30 GB free disk or enough memory. Removed ones count for the disk until they are gone. Text from inside a container is never passed on: a first link must be exactly this person's address plus a code. Later (grants, Postgres, backups, secrets) means new rows here; grants need the passkey.

`sudo hbc` runs as root already, so start, update, snapshot, restore and backup call the scripts directly, not through the helper. One lock per container, `/run/hbc/lock/ID`, holds for the helper and the scripts together. The state is looked at with the lock.

**One list of settings** (`SETTINGS` and `protect` in `host/create.sh`) makes a container, updates it, and goes over whatever an old snapshot brought back, before it starts again. When that fails it stays stopped. `helper/passkeys.py` holds the passkeys and starts nothing; `helper/helper.py` holds everything that acts.

## Approval: exactly one action
1. A request gets a random number and never changes. At most 3 open; gone after 10 minutes.
2. The card in the chat has one button. It opens the window with the facts from the **helper**: action, container, when it was made, and the name in quotes, marked as chosen by Claude where it was.
3. A press on "Yes, add" asks for the passkey. The button works only for a press by a person, after the window was in sight, in front and large enough for a second.
4. The question to the device is sealed by the helper: a time and random bytes, with a key that lives as long as the helper, bound to this one request. So nothing has to be remembered, and a thousand other questions push none out. It is good for 5 minutes. The signature works once, because the request is crossed off under a lock before anything is done.
5. The window closes itself. It gives nothing to the chat: the card asks how it went.
6. A first link is asked for in the same way, and is only in the answer to that signature. It is not kept, logged or told by number.

Checked in the signature: exact address with port, not from a frame, fingerprint or PIN used, known key, counter that goes up.
Why not a Yes in the chat: Claude there has a shell under the same account as the chat, so it could send that Yes itself.

## Claude from elsewhere
Not in the first version: claude.ai would need a public address for the MCP part, with a key or OAuth. The helper would then get one more kind of caller, with the same list as Claude has now.

## Addresses
The owner picks one BASE, such as `people.example.org`, beside home base's own name and never above or under it. Two DNS records: `*.BASE` and `approve.HOME`. A person is `ID.BASE`: neutral, because certificate names are public. Each has its own passkeys and `__Host-` cookies. Browsers treat all names under one domain as the same site, so a domain that is used for nothing else is best.
**Tailscale** is wanted and not there yet: the window through `tailscale serve`, a person through a Tailscale Service; to be tried on a real tailnet first.

## Firewall: one change to app-space
Per container, only `hbc-door` may open a connection from the server, only to port 8080, and only replies to it come back. All doors share one account, so each one may also only reach its own container, with at most 100 connections. All else stays shut both ways, and the check tries that for real. The rules are in the copy that the firewall watch compares with.

## Install
`sudo containers/install.sh people.example.org home.example.org`, as shown by `./home-base containers`. It first checks system, disk, memory, ports, names and DNS, and changes nothing if one fails. When the owner's account can become administrator it asks once whether that stays (`host/rights.sh`). The owner is the account that the files are of, never root; installing again never changes it. Then root's own copy, packages, accounts, services, and Caddy if the ports are free. The last thing written is `/etc/home-base-containers/home`, which tells home base that it is on.
**Left for the person:** before, two DNS records; after, `sudo hbc link` for two passkeys. With an existing web server also its lines and certificates.
Did the server not forward traffic yet, then we turn that on the way Docker does: what is not allowed is dropped.

## Known limits
- Whoever can become administrator on the server (sudo, docker, incus-admin, ...) can go around the passkey. The helper looks at the groups and `sudo` rights of the owner's account at each request, and the window says so. It does not find every way, such as a program of root that this account may change.
- Putting back an old snapshot brings back passkeys that this person had removed since; `hbc` says so.
- 15 GB disk and up to 3 GB memory per person; kernel flaws as in app-space.
