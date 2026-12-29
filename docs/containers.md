# Containers for other people
How to use it: [containers/README.md](../containers/README.md). How it is built: [containers/docs/design.md](../containers/docs/design.md). This page: what was decided, why, and what it risks.
*A review of what was built found one serious hole: Caddy takes orders from every program on the server, so Claude could have put its own page in the place of the window. Repaired since, but neither tried nor checked again. See "The web server" below.*

**This stays off on production**, containers as well as the data that people share through them (`sudo hbc shared on`), until the test on an empty server went well: [server-test.md](../containers/docs/server-test.md). The rest of home base does not wait for that: without this part switched on, nothing of it runs.

One repo, one install. On a main server the owner can switch on a part that gives other people a container each. Everywhere else it is off.

## Three places, three amounts of power
| | Runs as | May |
|---|---|---|
| Home base and Claude | the owner's own account | list, restart, ask for something, see how that went, say that a passkey is gone |
| The approval window, `approve.home.example.org` | `hbc-web`, no rights | show one request or one first link, pass on one signature |
| The helper | root, not on the network | what the owner approved with a passkey, or an administrator asks with `sudo hbc` |

Home base only remembers the wish for it. Switching on is a command with `sudo` that a person types. It cannot be done inside a container: home base refuses there, the installer refuses there, and the files for a container do not have this part.

## One passkey, but not one page
Home base's server and Claude are the same account. So whatever that server decides, keeps or shows, a tricked Claude can too. If home base's own page did the approving, Claude could add a passkey of its own to its data, show "sign in" while the signature is for "add a person", or read a first link. Therefore:

- The window has a name under that of home base, and comes from files of root. A passkey for `home.example.org` also works on names under it, so the owner makes none for this.
- The browser signs which page asked. The helper makes the question, checks the signature, and accepts only `https://approve.home.example.org`, not in a frame, with a fingerprint, face or PIN. A signature given on home base's own page is worth nothing there.
- The helper has its own list of the owner's public keys. `sudo hbc link` asks home base which keys it has, and that is not trusted: a key counts only after it signed in the window, opened with the link that only `sudo` showed, and after a yes in that terminal.
- The window asks for the passkey only after a press on a button that says what for, and that has been in sight for a second. The device shows the same name here as for signing in.
- Removed in home base is removed here. Claude can ask for that too: it only takes away.
- No session and no cookie. Every approval and every first link takes a signature, and a first link is only in the answer to that signature.
- Two passkeys, on two devices, before anything can be approved. That is the whole plan for a lost phone. We cannot see whether they are really on two devices.

## The web server
Whoever tells Caddy what to do can serve a page of their own at the window's address, with a real certificate, and read everyone's traffic. As it comes, Caddy takes such orders on port 2019 from any program. The installer therefore closes that before Caddy can reach the window or the people: only root and Caddy's own account can give orders. When a Caddyfile has settings at the top already, it stops and says what to add. It also stops when the owner's account can change Caddy's files, and names files that Caddy reads from elsewhere. The helper looks at each request whether port 2019, the socket and the Caddyfile are still as they should be, and the window says it when they are not. It does not see who can change a web server other than Caddy: only root may.

A Caddy that was there before was open until then, so its certificate keys may have been read. New ones would repair little: a stolen key stays good until its certificate ends, and using it takes someone between the browser and the server. The installer says so, and that a fresh server is best for who doubts it.

## With or without administrator rights for Claude
The owner chooses when switching on, because it depends on the server.

- **With**: for someone who also builds or runs things there. Claude can then technically reach root and so every container. Approving guards against mistakes, not against a tricked Claude.
- **Without**: for a server that is mainly for others. The approvals are meant to hold against Claude too. That has not been tried on a real server.

The installer only looks, explains and gives the steps; it never takes rights away. The helper looks again at every request, and the window, `sudo hbc list` and `health` say it when Claude's account can become administrator. A sudo password does not repair it: Claude runs as the account that types it, and could wait for it. So could it with `su` from that account. Did Claude have the rights before, then nobody can be sure that nothing was left behind, and a fresh server is best.

## What it risks
| What | How much |
|---|---|
| A command for `sudo` that Claude wrote or changed | Home base shows the command, and Claude can change what it shows. The installer shows both names and the folder and wants a yes, in a terminal. That stops a mistake, not a trick: Claude can imitate a terminal when it has `sudo` without a password. |
| The first `sudo` runs a file from the owner's folder, which Claude can change | Real, at that moment, and again when the same command is used to update. After it root uses only its own copy. |
| The window's name is under home base's name | Home base's page can set cookies there; the window reads none. |
| A taken-over window | It can show "add Anna" while the question is for another open request. It cannot make a request, add a passkey, or use a signature twice. |
| Claude makes passkeys stop counting | It can, by saying that they are gone. Then the owner uses `sudo hbc link` again. |

People's addresses may not be under home base's name, nor the other way round: their pages could ask for our passkeys and set our cookies.

## Still open
- Which versions root may fetch by itself: [releases.md](releases.md).
- The test on an empty server that Claude makes, after Secrets.
- The shared database: written on both sides, never run together. Each person's private database is in their own container and needs nothing from the server.

## The shared database
| Part | How |
|---|---|
| Runs as | `hbc-shared`, an account without rights, from its own copy of home base; no network, at most 1 GB memory and one processor |
| Disk | an image of at most 10 GB, so a full database can not fill the server |
| Way in | one socket and one login each, mounted read-only in the container; no port |
| Letting in, shutting out | with the owner's passkey, or `sudo hbc share` / `unshare` |
| Root | runs none of its programs, checks the login that it gives, and follows no link that its account can make. All that this account can write stands in folders of root, and all of it is in the image |
| Who someone is | the id of their container, never the name: names can be used again, and someone can be called "the owner" |
| Updates | every week, and with home base. Made ready beside the ones that run; the old ones come back when the new ones do not start |
| A database that is broken | does not stop shutting out, purging or `shared off`: the way in goes from the container, and the login ends when the database works again |

A snapshot from before someone was shut out does not bring their access back.
