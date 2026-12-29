# The test on an empty server
What the tests on one computer cannot show: a fresh Ubuntu with its real systemd, a real certificate, everything really downloaded, a real power cut, and Claude with a real account.

**Version to test:** the commit that this clone is on. **Not run yet**: expected lines come from the code. A FAIL can therefore also be a mistake in this page; look first.

**Needs:** a fresh Ubuntu 26.04 (x86_64), ports 80 and 443 open to the internet, an account with an ssh key and `sudo` without a password, 5 GB of free disk, and a DNS name that leads to it. No Docker, no web server.

## Together with the container manager's test
Its [server-test.md](../containers/docs/server-test.md) also wants an empty server. **This one goes first, then empty the server, then that one.** Both now install the same Caddy from the same source, so it is no longer about its version. But neither installs a Caddy that is there already, so whichever goes second needs the server emptied, and this one can be taken away completely (step 7) while that one leaves Incus and its network behind. One DNS record is enough for both: with its `*.BASE`, use `home.BASE` here.

**Back to empty:** best is to have the provider install Ubuntu again. Otherwise the commands at the end; they are enough for that test's own check, but do not give a truly fresh server.

## Who does what
- **The person:** the DNS record, a passkey with a phone, signing in to Claude, speaking, and looking at the usage. Steps 4 and 5, about 20 minutes.
- **Everything else** can be pasted, block by block, in one bash on a PC, in a clone of this repo. Every line says PASS or FAIL. After a FAIL in step 0, 1 or 3, stop; after another one, note it and go on.

## 0. Prepare
Fill in the first two lines. The test gets an account of its own, `hometest`, so that it can go away as a whole.

```bash
ADMIN=user@server.example.org
NAME=home.example.org
HOST=${ADMIN#*@}
admin() { ssh -o BatchMode=yes "$ADMIN" "$@"; }
at() { ssh -4 -o BatchMode=yes "hometest@$HOST" "$@"; }
ok() { local what=$1; shift; if "$@" >/dev/null 2>&1; then echo "PASS $what"; else echo "FAIL $what"; fi; }
says() { local what=$1 words=$2; shift 2; local out; out=$("$@" 2>&1); case $out in *"$words"*) echo "PASS $what";; *) echo "FAIL $what"; echo "$out" | tail -15;; esac; }
healthy() { for i in $(seq 60); do at 'home-base/home-base health' >/dev/null 2>&1 && return; sleep 3; done; return 1; }
version() { at 'git -C home-base rev-parse HEAD'; }

says "Ubuntu 26.04" 'VERSION_ID="26.04"' admin cat /etc/os-release
ok "empty: no Docker, Incus, Caddy or Node.js" admin '! command -v docker && ! command -v incus && ! command -v caddy && ! command -v node'
ok "nothing on ports 80 and 443" admin '[ -z "$(ss -Hltn "sport = :80 or sport = :443")" ]'
ok "the name leads to the server" test "$(getent ahostsv4 "$NAME" | awk 'NR==1{print $1}')" = "$(getent ahostsv4 "$HOST" | awk 'NR==1{print $1}')"
admin 'sudo useradd -m -G sudo -s /bin/bash hometest &&
  echo "hometest ALL=(ALL) NOPASSWD:ALL" | sudo tee /etc/sudoers.d/hometest >/dev/null &&
  sudo cp -r ~/.ssh /home/hometest/ && sudo chown -R hometest: /home/hometest/.ssh &&
  sudo apt-get update -qq && sudo apt-get install -y -qq git >/dev/null'
at 'git init -q --bare -b main source.git'
git push -q "ssh://hometest@$HOST/~/source.git" HEAD:refs/heads/main
at 'git clone -q source.git home-base'
ok "the version to test is there" test "$(version)" = "$(git rev-parse HEAD)"
```

## 1. Install
```bash
at 'sudo apt-get remove -y -qq curl wget' >/dev/null 2>&1
says "without curl and wget: says which command helps" 'sudo apt-get install -y curl' at 'home-base/home-base install --chat'
at 'sudo apt-get install -y -qq wget' >/dev/null 2>&1
time at 'home-base/home-base install --chat; echo "exit $?"' | tee install.txt
ok "with wget only: it installs" grep -q '^exit 0' install.txt
ok "it runs" healthy
ok "its own Node.js" at '[ -x home-base/.node/bin/node ]'
says "Claude Code from Anthropic's installer" '2.' at '~/.local/bin/claude --version'
says "the sound programs work" 'ok     Dictating' at 'home-base/home-base health'
at 'du -shc ~/.local/share/home-base ~/.local/share/claude ~/home-base'     # expected: about 20 MB of sound programs, 330 MB of Claude
at 'home-base/home-base health'                                             # only the address, the passkey and signing in may be "to do", and perhaps the next step
ok "installing again changes nothing and works" at 'home-base/home-base install'
```

## 2. Staying on
```bash
at 'loginctl show-user hometest -p Linger'                                  # write down: yes = it could do this without sudo
at 'sudo loginctl enable-linger hometest'
says "starts after a reboot, says health" 'also after a reboot' at 'home-base/home-base health'
ok "stops within 15 s" at 'timeout 15 systemctl --user stop home-base'
ok "health says that it is off" at '! home-base/home-base health'
ok "and starts" at 'systemctl --user start home-base'
boot=$(at 'cat /proc/sys/kernel/random/boot_id')
admin 'sudo systemctl reboot'; sleep 20
ok "back by itself after a reboot" healthy
ok "it did reboot" test "$(at 'cat /proc/sys/kernel/random/boot_id')" != "$boot"
```

## 3. The address, with a real certificate
```bash
at "home-base/home-base install https://$NAME"
says "Caddy with one command" "https://$NAME works." at "sh home-base/setup/caddy.sh $NAME"
ok "from here, with a real certificate" curl -fsS "https://$NAME/api/state"
ok "over HTTP/2" test "$(curl -s -o /dev/null -w '%{http_version}' "https://$NAME/")" = 2
ok "it sees the visitor's own address, not the web server's" test "$(curl -s4 "https://$NAME/api/address")" = "{\"address\":\"$(at 'echo ${SSH_CONNECTION%% *}')\"}"
ok "curl came along by itself" at 'command -v curl'
ok "Caddy is from its makers" at 'caddy version | grep -Eq "^v?(2\.(1[1-9]|[2-9][0-9])|[3-9])" && apt-cache policy caddy | grep -A1 "^ \*\*\*" | grep -q cloudsmith'
says "and gets its updates by itself" 'cloudsmith/caddy/stable' at 'apt-config dump | grep Origins-Pattern'
```

## 4. The person: passkey and Claude
First, in the same bash as before, a small tool server that brings a card, from the tests of home base:

```bash
at '~/.local/bin/claude mcp add --scope user garden -- ~/home-base/.node/bin/node ~/home-base/tests/fake-tools/server.mjs'
says "the tool server for the card is there" 'garden' at '~/.local/bin/claude mcp list'
```
Open with a phone the link, or scan the code, of `ssh -t hometest@SERVER home-base/home-base link`.

| Do | PASS when |
|---|---|
| Make a passkey on the phone | you see the chat |
| Open the same link on another device | it says that the link does not work any more |
| The chat says that Claude is not signed in. Press **Open the terminal**, sign in to Claude there, and press **← Chat** | the chat asks what Claude can do for you, and `health` says "signed in" |
| Send "Write hello in hello.txt" | an answer comes, and the file is in `~/claude-workspace` |
| Send a photo from the phone and ask what is on it | the answer is right |
| Dictate one sentence | your words stand in the box; nothing is sent |
| Look at the usage (`/usage` in the terminal: small person at the top right, Advanced). Call, and hang up at once. Look again | write both down: this is not known yet |
| Call, ask "what is two plus three", listen, hang up | you hear the answer, and both sentences stand in the chat |
| Hang up, and call again at once | the second call listens too; it does not stay at "Connecting" |
| Send "Use the garden tool". Then, under the three dots at the top, Outside tools, tick **May show cards** at garden, and send it again | the first time there are only words; the second time there is a button "Show what garden made of it" |
| Press that button | a window over the chat says "3 roses, watered 0 times" |
| Press Water, and then Dig | it says "watered 1 times"; Dig is refused in words |
| Press Look closer, and then Ask Claude | you see the whole address, and then the words, each with a button; nothing opens or is sent by itself |
| Lock the phone during an answer, open it after a minute | the whole answer is there |

## 5. The person: the plugin
In `ssh -t hometest@SERVER`, with the Claude that is signed in now:

    claude plugin marketplace add ~/home-base && claude plugin install home-base@home-base
    claude

Ask "what is wrong with home base?". PASS: it runs `health` and tells the same as that command, without changing anything.

## 6. Updating, going back, and a power cut
New versions are made on the server itself. Do this after step 4: the passkey and the conversation have to survive.

```bash
at 'git clone -q source.git maker'
make() { at "cd maker && $1 && git -c user.name=test -c user.email=test@localhost commit -qam '$2' && git push -q"; }
passkey() { says "$1: the passkey is still there" 'there is one' at 'home-base/home-base health'; }

make 'echo >>README.md' 'A good version'
says "asks first" 'Not updated yet' at 'home-base/home-base update </dev/null'
says "updates" 'Updated from' at 'home-base/home-base update --yes'
ok "runs" healthy; passkey "after the update"

before=$(version)
make 'echo "throw new Error(\"broken on purpose\")" >>src/app.ts' 'A broken version'
says "a broken version: back by itself" 'The one from before is back and running' at 'home-base/home-base update --yes'
ok "the same version as before" test "$(version)" = "$before"
ok "runs" healthy; passkey "after going back"
at 'cd maker && git reset -q --hard HEAD~1 && git push -q -f'

# The power goes off (no clean shutdown) at once, and 3 seconds after the update began to change things.
for pause in 0 3; do
  before=$(version)
  make "echo >>README.md" "Another good version"
  at 'nohup home-base/home-base update --yes >update.txt 2>&1 </dev/null &'
  timeout 100 ssh "hometest@$HOST" "for i in \$(seq 900); do [ -e home-base/.lock/update.json ] && break; sleep 0.1; done
    [ -e home-base/.lock/update.json ] || { echo 'FAIL the update did not begin'; exit; }
    sleep $pause; echo b | sudo tee /proc/sysrq-trigger" 
  sleep 30
  ok "power cut after $pause s: runs again" healthy; passkey "after the power cut"
  now=$(version); [ "$now" = "$before" ] && echo "went back to the version from before" || echo "is on the new version"
  ok "nothing half: the files are exactly that version" at '[ -z "$(git -C home-base status --porcelain --untracked-files=no)" ]'
  ok "no update left unfinished" at '[ ! -e home-base/.lock/update.json ]'
  ok "updating works after it" at 'home-base/home-base update --yes'
done
```
Then the person opens the page once more. PASS: still signed in, and the conversation of step 4 is there.

## 7. Back to empty
The person first signs Claude out: `ssh -t hometest@SERVER .local/bin/claude auth logout`, and removes the passkey on the phone.

```bash
at 'systemctl --user disable --now home-base'
admin 'sudo loginctl disable-linger hometest; sudo loginctl terminate-user hometest; sleep 5
  sudo userdel -r hometest; sudo rm -rf /etc/sudoers.d/hometest /srv/home-base
  sudo apt-get purge -y -qq caddy >/dev/null; sudo rm -rf /etc/caddy /var/lib/caddy
  sudo rm /etc/apt/sources.list.d/home-base-caddy.sources /etc/apt/keyrings/home-base-caddy.gpg /etc/apt/apt.conf.d/52home-base-caddy; sudo apt-get update -qq'
ok "nothing of it left" admin '! getent passwd hometest && [ ! -e /srv/home-base ] && ! command -v caddy && [ -z "$(ss -Hltn "sport = :80 or sport = :443")" ]'
```

## Not covered
- **A system upgrade** (24.04 to 26.04) that breaks the sound programs: needs a server that starts on 24.04.
- An nginx in a container (`setup/nginx-container.sh`): needs Docker, so do that on another server. Also HTTP/2 with an nginx older than 1.25.1.
- Claude Code updating itself to a version that changes how the chat works.
- An ARM server.
