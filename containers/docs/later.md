# Later: notes taken over from home-base

From an earlier version of its `docs/design-notes.md`, unchanged. Written for one product; "main" is now this manager. Built since: the shared database (`host/shared.py`, docs/containers.md); its inside is home base's. The rest is not.
## Postgres, owned by main (proposed)
- Per person, the owner included, one database and one login: no superuser, no CREATEDB, no CREATEROLE, a connection limit. Only the helper has the administrator login.
- `REVOKE CONNECT ... FROM PUBLIC` on every database, since Postgres allows connecting by default. `pg_hba.conf` ties each login to its container's address and databases.
- Still visible to everyone: database and role names. Use neutral names. One heavy user can slow the others; Postgres has no disk quota per database.
- **Family database** (decided: everyone adds, edits and deletes rows, only main changes structure):
  - All tables belong to a role without login, `family_owner`. Only main's side can act as it; no member login is a member of it, since the owner of a table can always alter or drop it.
  - Members share a group role with CONNECT, USAGE on the schema, SELECT, INSERT, UPDATE and DELETE on tables, and USAGE on sequences. Default privileges for `family_owner` give the same on tables made later.
  - Not granted: CREATE on the database or any schema (revoke it on `public` too), TEMPORARY, TRUNCATE, REFERENCES, TRIGGER. No `SECURITY DEFINER` functions that members can call directly.
  - The test tries CREATE, ALTER, DROP and TRUNCATE with a member login and expects refusal, and an INSERT, UPDATE and DELETE that must work.
  - **Old rows are kept for 90 days** (decided; no switch per table). A row trigger on every shared table writes the old row as JSON, with table, key, action, login and time, to a table in a schema members have no rights on. The trigger function runs as the owner of that schema (`SECURITY DEFINER`, fixed `search_path`, EXECUTE revoked). It covers cascaded deletes and upserts.
  - Main adds the trigger in the same transaction that creates a table, and at start checks that every shared table has it and that it is enabled. Rows older than 90 days are removed by main only.
  - Putting back: the owner picks a row version in the panel. Test: restore after an update, a delete and a delete of everything; a member login can neither read, change nor empty the history.
  - Limits: it can use much disk when someone rewrites everything repeatedly, so watch its size. Dropping or changing a table is not covered by row history; main makes a dump first. After a column is removed, an old row comes back without it.
  - Later (proposed): a member's Claude files a request with the exact table definition, the owner sees it in plain words in the panel, and main runs only what was approved, once.
- From the review: Postgres gets a volume of its own with a size limit, so a full database cannot stop the server. Shared tables get a limit on row size, and main ends transactions that stay open long. Members cannot use large objects (revoke EXECUTE on the `lo_*` functions; they escape the row triggers) and cannot connect to `template1`.
- The family database also carries text from one person's Claude to another's, so a trick can travel that way. Treat its contents as data, not instructions.

## People, rights and passkeys
Decided: one person per container. Proposed: the rest.
- A person has one or more passkeys. Adding or removing one needs a fresh check with an existing passkey, and the last one cannot be removed. If all are lost, a new link is made with a command under the account that installed main.
- A member version has exactly one person and no roles.
- In main, two separate rights from the start: `manage` (panel and fixed actions) and `owner_chat` (the owner's terminal, files and secrets). The first version has one person with both. Every route and every terminal connection checks the right it needs, not "is signed in".
- Later administrators get `manage` only. Whether they may add administrators, or make a new link for someone else, is to be decided then: a new link gives entry to that person's workspace.
- `manage` is still strong: restore and remove touch other people's work. It does not open anyone's files by itself.

## Backups (proposed)
**Built since:** `sudo hbc backup` and `restore-backup`, by hand, one person at a time, not encrypted (`host/copy.sh`). It copies as root in the container, because `handed.key` may be read by nobody.

**Next piece, in short** (not built, not agreed yet):
1. Every night, per person: the container's own home folder and the interface's data from a fresh snapshot, plus this manager's list and settings. Without Claude logins; the person signs in again.
2. Encrypted on the server with `restic` (in Ubuntu), one repository per person, to one place the owner picks: any S3 storage or another machine over ssh. The storage must refuse deleting for 30 days (object lock, or append-only), so that a server that was taken over can not wipe it.
3. One restore key, shown once, to keep off the server. restic itself needs a key to write, and that key can read as well: so whoever takes over the server can read the backups, not delete them. Is that not good enough, then `age` with only a public key on the server, at the cost of a full copy each night.
4. `sudo hbc backup` says when the last good one was; the page shows it in red after 48 hours. Once a month a test: put the newest one back in a throw-away folder and compare.
5. `sudo hbc restore-backup NAME` makes a new container and fills it: the same way on the same server and on an empty one.

Needed from the owner: which storage, how long to keep (proposal: 7 days, 4 weeks, 6 months), and whether people are told that the owner can read their backups.

One copy goes where this machine can add but not delete, because the owner's Claude may have sudo. Daily: database dumps, home folders, settings of main and each member version; without Claude logins. Encrypted, with a copy off the server; the key must be kept somewhere else. Snapshots are for quick undo and are not a backup, as they are on the same disk. Read files through a shell in the container, not the Incus file API. A restore onto an empty server is part of the acceptance checks.

- Each database is dumped **and restored under its own login, never as superuser**. The review proved why: a function planted in a database ran a system command when the superuser handled it.
- Only the public half of the backup key is on the server. The private half is needed only to restore.
- Putting back a container snapshot revives passkeys that were removed and sessions that had ended. Main therefore keeps a revocation counter per person outside the container; the member version refuses anything from before it.

