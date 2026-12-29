# The test on a real server
What the tests on one computer can not show: real Incus, systemd, accounts, certificates and reboots. Only before a release. **Written, never run**: a FAIL can also be a mistake in the test, so look first.

    PYTHONPATH=~/.cache/hbc-test/root/usr/lib/python3/dist-packages containers/tests/server.py ADMIN@SERVER DOMAIN

**Needs**
- An EMPTY Ubuntu 26.04 server (x86_64) with 60 GB free disk and 8 GB memory, ports 80 and 443 open to the internet. Claude can make it, and deletes it afterwards.
- One DNS record `*.DOMAIN` of type A to it, and none for names in between. The test uses `home.DOMAIN`, `approve.home.DOMAIN` and names under `people.DOMAIN`.
- An account ADMIN with your ssh key and sudo without a password. Only a root login on the new server? There: `useradd -m -G sudo -s /bin/bash tester; echo "tester ALL=(ALL) NOPASSWD:ALL" >/etc/sudoers.d/tester; cp -r /root/.ssh /home/tester/; chown -R tester: /home/tester/.ssh`
- Connect once by hand with ssh, so that the server is known. Here: `containers/tests/setup.sh` once.

Home base's own test, [docs/empty-server-test.md](../../docs/empty-server-test.md), wants an empty server too: another one, or this one installed again.

It tests the version that is committed here. Home base gets an account `hometest`. That begins with sudo, as with most people, and loses it by the steps that the installer shows: so what is tried afterwards is the stronger way, in which the approvals have to hold against Claude too. The passkeys are software.

A protection counts as good only when `check.sh` ends well and all 60 checks answered (58 for the protections, 2 for the address). The 60 was counted with stand-ins: if a real container gives another number, look which part differs before changing it. The server is marked in step 0; going on at a later step is refused anywhere else. At the end it takes away only the people it made, and nothing at all when there is anyone else. It goes on after a FAIL, stops when a step breaks, and prints how to go on from there. The times are guesses until the first run.

| Step | What must be seen | Guess |
|---|---|---|
| 0 Empty | right system, room, all names lead there; the state before is written down | 10 s |
| 1 Home base | installs; containers are off; Caddy's makers out of reach: stops, without Ubuntu's old one; then its address with a real certificate, Caddy current and updating itself; two passkeys | 5 min |
| 2 Switch on | a wrong name, no terminal, and choice 2 each change nothing; the steps name every right to take away; after them and a reboot no sudo; Caddy open before, closed after to `hometest` and `nobody`, also after a reload and a reboot; home base keeps answering; again changes nothing | 6 min |
| 3 Passkeys | nothing can be approved before two; no link without a terminal; a no does not count; a strange passkey and a signature from home base's own page are refused | 1 min |
| 4 Accounts | others hear nothing from the helper; the window and Claude only their own actions; nobody gets to the window past Caddy | 10 s |
| 5 Two people | Claude's request waits for the passkey, then the container runs; `sudo hbc add` ends with the link; Claude Code was fetched once | 10-20 min |
| 6 Protections | `check.sh` without a FAIL for both; they can not reach each other; a door only reaches its own; memory, disk and number of programs end where they should; from outside only ssh and web; firewall removed: stopped within 40 s, Claude can not start it, the administrator can | 5 min |
| 7 First link | https to their home base; Claude can only ask; the link is in the answer to the signature and nowhere else, also not in the log | 10 s |
| 8 Shared data | off: nobody gets in; does not move while home base is off, and home base keeps it; then moves once; own account, no port; in with the passkey, both ways visible; the login can make nothing; letting in during an update; shut out during a long question, and an old snapshot does not bring it back; a database that hangs; a full disk; a copy put back | 15 min |
| 9 Restart | a container is back within 60 s, not twice in 5 minutes; the server reboots, all is back by itself, Caddy still closed, the real socket in the containers, and step 6 again | 10 min |
| 10 Snapshots, update | restore brings a file back, and a setting that was weaker in the snapshot is as strong as today; a new version is named by `list` and `health`, goes to both, and keeps the file; all protections checked after each; a backup put back has `handed.key` with the same contents, mode 0 and owner, half a backup changes nothing, and one that is cut off leaves everything running | 6 min |
| 11 Remove, undo | address closed, the other one unaffected; put back with everything in it, by the other passkey | 1 min |
| 12 Take away | with a shared database that hangs all the time; refuses while there are people, and without a terminal; then nothing of ours is left, compared with step 0, and home base still answers | 2 min |

**By hand after step 7, with a real phone and laptop (15 min).** Stop the script there, and start it again with step 8.
1. `./home-base link` cannot help any more, so in your own terminal as `hometest`: `./home-base reset`, make a passkey with the phone, add the laptop. Then as ADMIN: `sudo hbc link replace` for the one and `sudo hbc link` for the other. The question must show the right time and your address. Write down if any device does not offer the passkey in the window: it was made at `home.DOMAIN` and is used at `approve.home.DOMAIN`.
2. In the chat, ask Claude for a third person. Press on the card: the window says what for, asks for the passkey after a press, and closes itself; the card goes on. Also on the phone.
3. Send that person's first link to a second device and make a passkey there.
4. **Remove and purge that person** (`sudo hbc remove NAME`, `sudo hbc purge NAME`). After this the script's own passkeys count no more: end with step 12 by hand, or do this part last.

**Not covered:** 7 days passing after a removal; automatic updates really arriving, of Caddy too, after which it has to be closed still; a Caddy that was there before with settings at its top; an existing nginx; a container left out of an update because Claude is at work; a backup put into another container or on another server; and someone trying to break out. That last one is for the Breaker.
