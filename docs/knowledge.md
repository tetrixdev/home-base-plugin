# Knowledge and small pages: the design

*A prototype. What is built and what is not is at the end.*

Notes, people, places and lists stand in one database. Claude reads and changes them, and makes small pages that show and change the same data. It is one part of home base: same program, same update, same backup.

## Where the data is
**Decided by the person:** each home base has a small Postgres of its own with only that person's data. In a container it is inside that container, so its limits, snapshots, backup and removal hold for it by themselves. Only the family's `shared` database is on the main server.

**Whoever is administrator of the main server can technically reach what is in the containers**, this data too. A person who shares the server has to know that.

**How Postgres gets there: home base gets it itself from Debian or Ubuntu, unpacked in its own folder, without `sudo`**, as with the sound programs. The same everywhere: main server, container, or someone without containers. Measured on Ubuntu 26.04: 5.5 s the first time, 79 MB on the disk, and it starts in 0.02 s. It runs as a child of home base, listens on a socket file only, and leaves alone any Postgres that is there.

- **Security updates** come by themselves, from the distribution and checked with its keys. Home base looks once a week, and after a start if the last look was over a day ago; without internet it tries again every 6 hours. Taking one stops the database for a moment; pages keep what they could not send and send it again. If the new one does not run, the one from before goes on. If it could not look for a month, `health` says so. Libraries copied from the system are renewed too when the system repairs them.
- **A new main version** is never taken by itself, because it cannot read the data of an older one. It comes when the system is upgraded. Our copy brings its own libraries, so the old one should still run then: dump, load into the new one. **Not built or tried yet.**
- **Not chosen**: Postgres from npm (no `pg_dump`, and security fixes only when we release); a Docker image; the system package (needs `sudo` and starts its own service).

## The shared database
- **With containers it is a Postgres apart**, under an account of its own without rights and without a network, started by the system. A container must not talk to a program that has the owner's rights. Without containers, home base keeps `shared` itself and nobody else gets in there.
- **Every home base looks in `/srv/home-base-shared`**: the socket is in `s`, and `login` says who they are there. It looks at each question, so letting someone in or out needs no restart. As soon as that folder is there, a home base uses nothing it kept as shared itself. In a container it never keeps one.
- **The container manager lets people in**, after the owner's passkey, with `home-base shared let-in` and `shut-out`. Someone is known by the number of their container, not by their name: two people can have the same. Each gets a login of their own, with a number, because everyone can see which logins there are. Shutting out also ends open connections, and that login is never given again. In the history the name then gets the day.
- **What the owner's home base kept as shared until then moves along** (`shared dump`, `shared take`), before anybody is let in, with its history. The old one stays where it was, unused. **Turning the shared data off again does not bring back what was added since**: the owner's home base then goes on with its old one.
- Members read and edit rows, and can create nothing: no tables, functions, types or large objects. Only the owner adds kinds (the ID `owner` in `let-in`).
- **Limits**: 18 members with 4 connections each, 512 MB of memory per connection, 300,000 letters per item, and what goes on longer than 30 s is ended, whatever it does. Nobody waits longer than 3 s for someone else's change. The tables together stop at 2 GB; what is removed counts for 90 more days. These are brakes for mistakes. Against someone who tries, the container manager sets one memory limit for that whole Postgres (1 GB) and a disk of fixed size for all it writes (10 GB).
- **A backup only brings rows**: the tables come from our own SQL file, and a login that exists only for that moment, and can only add rows, reads the file in. So a file that somebody changed can hold false rows, and no programs or rights. Cut off halfway, the next start opens the data that was there; it never makes an empty database in its place.
- **A backup from another server**: logins there are of other people. So their names stand in the history with "(from elsewhere)", and old actions get new numbers, or one undo could take back two.
- **What someone deletes stays readable for the others for 90 days**, in the history, because undo needs it.

## Four tables, the same in every database
| | |
|---|---|
| `kind` | the structure: `note`, `person`, `place`, `list`, `entry`, `recipe`, `ingredient`, `page`, each with its fields. A field that is not listed is refused |
| `item` | everything: `id, kind, title, text, data` (the fields), `part_of` (an entry of its list), `sort`, `source` (where it came from; unique) |
| `link` | `a, b, word`: any item to any other. Real foreign keys, so no dead links |
| `change` | the history: who, when, and only what changed, before and after. Written by the database itself, also for plain SQL; no login that is in use can alter it. "Through which page" is only what the program said, no proof. Older than 90 days goes daily |

One `item` table, not one per kind: one search, one history, one way to link, and a new kind needs no change to the program. The price: Postgres does not check the type of a field. Undo works per action: a deleted list comes back with its entries and links. **It never removes or overwrites what somebody else did since**: a list that others put things on stays, with those things. The rest goes back, and the answer says in one line what stays and whose it is. What you yourself put in it later goes along, and the answer says that too. Everybody may undo everybody's actions in what is shared; then nothing that anybody did since is touched. An undo is an action too, under the name of who did it. There is no undo button on the pages yet: Claude does it.

## What Claude gets: one command
`home-base knowledge find | save | remove | page | undo | sql`, with a short skill that is read only when needed. `find` and `save` cover daily use; `sql` the rest, with the person's own login. **Nothing is saved with a key of the person in it** ([secrets.md](secrets.md)), not in what is shared and not in what is only theirs: Claude often cannot know that there is one, because it read `[hidden: hetzner]` in that file. It hears which key and in which field. That holds for `save`, `page`, `sql`, `undo` and what a person fills in on a page, because it is looked at within each action, before it counts. `sql` takes one statement for that reason: with a `commit` between two, the first would be saved already. Putting a backup back: their own comes back and the answer says where a key stands; what is shared is refused, until they put a new key in the place of the old one.

What this does not do:
- hold back somebody who wants to get around it: Claude runs under the account that has the login of the database;
- find a key of someone else: each home base knows only those of its own person;
- take a key out of the history (90 days) and the backups. A key that stood here is out: replace it at its maker;
- look at what `home-base shared take`, `restore` and `dump` move: the main server has no keys to look for;
- find a key that was in a note before it was stored as a key. A change of that field is then refused.

Commands, not a tool server: they cost nothing while unused, work in the chat, the terminal and for helpers, and Secrets does the same.

## Pages
A page is an item of kind `page`, so history, undo, sharing and backup are there already. Its address is `/page#12`, or `/page#shared-12`. All of them are under **Pages**, at the top right of home base, as soon as there is one. After signing in, home base opens the chat if it is on, or else the pages. A link to a page in the chat opens at once; opening one changes nothing.

```
 our own page (signed in) --- which page is asking ---> home base ---> database
      |  messages only                                  checks: signed in, this page, these kinds
 [ locked frame: Claude's HTML ]
```
- The frame has no origin: no cookie, storage, chat or passkey. It can load nothing and send nothing out. All it can do is ask our page for `items`, `save` and `remove`.
- **A shared page reaches only shared data**, whoever made it, so it can never see your own notes. Your own page reaches your own data, and shared data only if it names that. Each page names the kinds it reads and the kinds it changes. Never pages.
- **Text from the data cannot run**: only scripts that were in the page when it was saved get a one-time code. What enters later, such as `<img onerror>` in a note, does nothing.
- The database login stays in home base. A page asks for items, never SQL.
- A page can change something only within 2 s of a press in it.
- Above it is a bar of ours. For a shared page it says who changed it last, whether that was since you last opened it, and never to type a password or key there.
- What is left: a wrong page can spoil the kinds it may change, for which there is undo. And it can draw anything inside its own frame, also a false sign-in; what is typed there can reach the family, not further.

**A bad connection, and two people at once.** Our page, not the frame, keeps what was not sent yet, shows it at once and sends it later, also after a reload, and with several tabs open. What the server cannot take is given up after five tries, and the page says what was not saved. A change sends only the field that changed, so two people do not overwrite each other; a new item carries its own number, so sending twice adds it once. Others see it within a few seconds. **Opening** a page without any connection does not work yet.

**Keys, later.** A page names the key, the address and whether it changes things. Our page, not the frame, asks you once; more asks again. Home base checks, Secrets adds the key and sends. For a shared page your yes also ends when someone else changes the page, or they could use your key through it.

## First example: two pages
**Groceries** works by itself: a shared `list` with `entry` items. **Recipes** is its own page; a `recipe` has `ingredient` items and servings. "Put on the grocery list" adds entries to the shared list, in one action that one undo takes back. The pages never talk to each other, only to the data. In the same database the entry also links to its recipe. For a private recipe the entry carries only the words "for Lasagne", so the family sees that name and nothing else.

## Backup, restore, import
- **Once a day** a `pg_dump` of each database in the data folder, another within the hour when something changed since, and one at each stop if something changed (also when the terminal closes; cut off after 5 seconds, or by a second Ctrl+C; then it is made after the next start). So the first day is in one too. Kept: the newest of each of the last 14 days, and fewer if they take more than 3 GB together. All of the last day stay too, also one made by hand (`knowledge backup`, `shared backup`). These are in the copy that home base makes before an update, so there is one backup. Containers: `hbc backup` takes the person's home folder, this included.
- What it is, in one sentence: *The backup holds everything home base keeps: chats, files, your notes and lists, and your keys, encrypted; the file that unlocks the keys is in it too, so guard it like the keys themselves. What you delete stays in older backups until those are removed.*
- **Restore** goes to a new database first, then they change names; the old one stays until the next restore. For small mistakes there is `undo`.
- A copy elsewhere is an open question for all of home base.
- **After a failed update** the old program goes on with the newer tables. That works because an update only ever adds to them.

## Choices for the person
They were told the recommendations as defaults they can change.
1. **May family members make pages for everyone?** *Yes (recommended)*: a page there reaches only shared data. Or only the owner.
2. **Are recipes shared or private at first?** *Shared (recommended)*, with "only for me" possible. Or private until shared.
3. **On from the start?** *Yes on a new install (recommended)*, or a switch as with the chat. In the prototype it is a switch: `./home-base knowledge on`.

## Built
Postgres, the tables, the command, `/page`, the two example pages, backup and restore. To see it with made-up data: `sh scripts/knowledge-demo.sh FOLDER`.

**Not built**: a new main version of Postgres, keys for pages, one person's dump for the container manager.
**Tried once by hand, with tests written but not run**: updating Postgres, and the shared database apart: moving to it, letting someone in and out, a backup and back. All as one account on one computer, not with the container manager.
**Seen once in one browser (Chromium), at phone and PC size**: Pages at the top right, where home base opens, links to pages in the chat, and two tabs that both changed things without a connection.
**Untested**: all of `tests/knowledge.test.ts` and `tests/pages-browser.test.ts` since the shared database came; the pages in a browser when only one of the two databases answers; an endless loop in a page; a kill halfway a move; a history that takes over 30 s to put back; putting back on a busy computer; an unsent change across a restore; a power cut with both numbers of Postgres taken; what the login that reads in a backup can reach; more than 2 GB; two accounts.
**Not tried**: Safari and Firefox, so no iPhone; a real container; the skill with a real Claude.
