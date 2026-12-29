# Tried
The tries of the container scripts themselves are in app-space, `docs/tried.md`.

- **Incus proxy device for the way in**: not used. A process with administrator rights on the server would handle bytes from the container, and it could not be tried here. systemd's own socket proxy runs without rights.
- **A key or OAuth for claude.ai**: left out of the first version; the first user is the interface on the same server, where the kernel tells who asks.
- **Yes in the chat as approval**: proves nothing when Claude has a shell under the same account. Passkey on our own page instead.
- **The first link in the card**: the same shell could read it. It is only on the page.
- **python3-fido2 as it is**: it also accepts other ports and sub-names, frames, a second use, and signatures without fingerprint or PIN unless asked. All checked by us, each with a test.
- **Python's `grep` for a free network** (app-space): a route to a larger network that contains ours does not show the same text. Now compared as networks.
- **Overlay file systems in the test sandbox**: no right to write in folders of root. Copies and empty folders instead.
- **`server_name` with a pattern for nginx**: needs quotes when it has braces. Found by trying the shown lines in a real nginx.
- **Pressing in the panel, window with the same passkey**: the imitated passkey's counter started at 0 in each window and was refused as a copy. That was the test; the check stays.
- **Settings of containers readable by others**: the file rights were only set when started as a service. Moved to where the helper begins.
- **Caddy from Ubuntu's packages**: 26.04 has 2.6.2 (2022), and Launchpad's publishing history shows no update or security update for it (looked up December 2026; Ubuntu Pro not looked at), while Caddy published about 30 security notices in 2026. Now from Caddy's own source: its key is in `setup/caddy.gpg` (fingerprint 65760C51EDEA2017CEA2CA15155B6D79CA56EA34), and unattended-upgrades is told about it.
- **Update, snapshot, restore and start in the helper**: only root could ask for them, so they went to `create.sh`, called by `hbc`. 70 lines less with administrator rights behind a socket.
- **Looking at a container's state before taking its lock**: shorter, but "delete" could then pass the look while "put back" was still busy, and delete what had just been put back. The state is looked at with the lock.
- **A rehearsal of the server test with stand-ins** gave TLS errors on people's own addresses, now and then. Cause: the stand-in for `systemctl restart` started a second Caddy next to the first, and they answered in turn. The stand-in now ends the first; `whole.mjs` opens a person's address 20 times, after a second install, a removal and putting back. Right after a new address is added, Caddy still needs a moment for its certificate.
- **Restoring a snapshot as Incus does it**: it also brings back the container's settings of that day, so protections added later were gone. Now all are set again before it starts.
- **Counting only what goes wrong in `check.sh`**: a part that broke off halfway said nothing wrong, so it passed. Now each part must give its number of answers. The numbers are tested; a new check means a new number.
- **Start at boot as one of the settings of a container**: an old snapshot brings it back as "true" together with weak settings, so a reboot after a failed restore started it like that. Now it is off until everything is set, and every start of a stopped one sets everything first. Left: a power cut in the moment between Incus' restore and the next command. Idea of a reviewer, not tried: switch `hbc-net@ID` off before the restore and on again after, since without its bridge the container should not start at boot. Try it on the test server.
- **`apt-get install caddy` with the makers' source added**: when that source fails at that moment, `apt-get update` still says all is well and apt takes Ubuntu's 2.6.2. Tried with the real apt. `caddy/any-version` can only be met by their source. Fetched before anything of ours is made, so stopping there leaves nothing half.
- **Looking in the source files whether the makers' source is there already** (two with different keys and apt refuses everything): also finds one that is commented out or switched off. Now apt itself is asked. Without `--no-release-info` it only names sources that it has reached before; a test found that.
- **Copying a person's files as their own account**: misses `handed.key` (mode 0). Now as root in the container, with everything of that person stopped, so that no database is copied halfway through a change.
- **Leaving Claude Code to the interface**: it now fetches it too, but goes on when that fails. Ours stops then, so ours stays and comes first; the interface finds it and does not fetch it. Without ours, it does.
- **The address as one of the protections in `check.sh`**: making a container ends with that check, and a certificate or DNS record that is late would then have thrown the new container away. Now only `sudo hbc check` asks for it. From outside can not be tried without a stranger's service, which would learn everyone's address; so it says what was not proven.
- **A trap inside the container to start a person's things again**: does not run when the connection is lost, because Incus then kills it with SIGKILL (found by a reviewer). Now the server repairs it from outside, and the homes change places by renaming, so that a whole one is there at every moment. Tested by killing it before each of its commands.
- **A restored home without the interface until it is installed again**: cut off just then, nothing could be started (found by a reviewer). Now the interface that was there goes along into the new home first; on btrfs that takes no room.
- **Killing only between the commands of `copy.sh`**: did not see that `cp` ran on by itself after a kill, so that cleaning up failed and nothing was started (found by a reviewer). Now `cp` ends along with the script, starting does not depend on cleaning up, and a test kills it during the copying, 15 times.
- **Our panel only in a small frame of our own**: says nothing about the rules that home base has for cards. `tests/card.test.ts` shows it in the real home base. Not covered: more than 60 questions without a press, which is after 2 minutes on a request that nobody approves.

## Moving into home base
- **Home base's own page as the place to approve**: its server and Claude are one account, so Claude could add a key, change the words, or read a first link. A small window of root's own, with the same passkey, instead.
- **Remembering each question to a device, at most 500**: whoever asked many pushed out the owner's. Now a question carries a seal and nothing is remembered.
- **Taking home base's list of passkeys as it is**: Claude can change that list. Now each key signs once through a link that only `sudo` shows, and the administrator says yes to the time and address.
- **A button that wakes up after a second and stays on**: it stayed on when the window went to the back. Now it looks all the time.
- **The steps for taking rights away**: the script stopped halfway when no line in sudoers named the account, because `grep` found nothing. Seen by the test of the installer.
- **Two installers for Caddy**, each with its own key and file: now one, `setup/get-caddy.sh`. It also uses a source of the makers that is there already, for home base too.
- **The key for signing releases kept by root**: parked, see docs/releases.md.
- **Caddy as its package sets it up**: every program on the server can give it orders on port 2019. Claude could have served its own page at the window's address, with a real certificate and the right origin, and all checks of the signature would have passed (found by a reviewer by reading). Our test could not see it, because the stand-in for the package had closed that port itself. Now the installer closes it, and the stand-in is as open as the real one.
- **A question on any input**: `echo 1 | sudo .../install.sh` switched it on, and `echo Anna | sudo hbc purge Anna` deleted at once (found by a reviewer). Now these want a terminal. That stops a helpful Claude, not a tricked one with `sudo`.

## Shared data (written, never run)
- **The socket in the database's own folder, mounted in the containers from there**: that account could put a link in its place and so have root mount another folder of the server in someone's container. Then in `/srv`, where it could fill the server's disk (found by a reviewer). Now in the image, in a folder of root.
- **A person's name as who they are in the database**: someone called "the owner" would have got the owner's login, and a new Anna the old one's (found by a reviewer). Now the id of the container.
- **Updating only with the installer, over the old files, with the database stopped**: no security updates, and off when it failed. Now weekly, beside the ones that run.
- **Shutting out only with a working database**: a broken one then stopped every purge, and even switching it off. Now the login is put aside and ends later.
- **A disk with all its blocks taken, as the containers have**: 10 GB gone for a database that is nearly empty. Now a file that grows, up to 10 GB, begun only with 15 GB free.
