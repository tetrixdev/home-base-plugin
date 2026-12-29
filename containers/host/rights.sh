# Which ways an account has to become administrator here. For install.sh and the helper; prints nothing when there are none.
rights_of() {
  local g said
  for g in $(id -nG "$1"); do case $g in sudo|admin|wheel|root|docker|lxd|incus|incus-admin|disk|libvirt) echo "the group $g" ;; esac; done
  said=$(sudo -n -l -U "$1" 2>/dev/null || true)
  if grep '^ *(.*) ' <<<"$said" >/dev/null; then
    if grep 'NOPASSWD:' <<<"$said" >/dev/null; then echo "sudo, without a password"; else echo "sudo"; fi
  fi
}
# Whoever may tell Caddy what to do has the window and everyone's address. As it comes, every program here may, at port 2019.
# So it listens only on a socket in a folder of its own account. Asked of Caddy itself: what counts is what it makes of its file.
CADDYFILE=/etc/caddy/Caddyfile CLOSED='admin unix//run/caddy-admin/admin.sock'
is_closed() { caddy adapt --adapter caddyfile --config "$1" 2>/dev/null | grep -F '"admin":{"listen":"unix//run/caddy-admin/admin.sock"' >/dev/null; }
web_open() {
  [ -z "$(ss -Hltn 'sport = :2019')" ] || echo "the web server, which takes orders on port 2019"
  [ ! -e /etc/home-base-containers/caddy ] || { [ -S /run/caddy-admin/admin.sock ] && is_closed $CADDYFILE; } ||
    echo "the web server, whose settings no longer close it to other programs ($CLOSED)"
}
# The files of Caddy that this account can change. With the next reload that is as good as giving it orders.
caddy_files_of() {
  local file
  for file in /etc/caddy $CADDYFILE /etc/caddy/conf.d /etc/caddy/conf.d/*; do
    [ -e "$file" ] || continue
    if [ "$(stat -Lc %U "$file")" = "$1" ] || runuser -u "$1" -- test -w "$file"; then echo "$file"; fi
  done
}
steps_for() {
  local g
  cat <<T

Do this once, in this order. Keep this terminal open until the last step works.
  1. An account for administering (choose another name than "boss" if you like):
       sudo adduser boss && sudo usermod -aG sudo boss
     Give it the public key of your own computer, copied from there. Do not copy the keys of the account $1:
     Claude could have added one.
       sudo install -d -m 700 -o boss -g boss /home/boss/.ssh
       sudo install -m 600 -o boss -g boss /dev/stdin /home/boss/.ssh/authorized_keys     # paste, Enter, Ctrl+D
  2. From your own computer, in a new terminal: ssh boss@THIS-SERVER, and there: sudo true
     From now on log in like that to administer; never with su or sudo from the account $1, nor in its terminal page.
  3. There, take the rights from $1:
T
  for g in $(id -nG "$1"); do case $g in sudo|admin|wheel|root|docker|lxd|incus|incus-admin|disk|libvirt) echo "       sudo gpasswd -d $1 $g" ;; esac; done
  { grep -lsE "^[[:space:]]*$1[[:space:]]" /etc/sudoers /etc/sudoers.d/* || true; } | while read -r file; do echo "       sudo visudo $([ "$file" = /etc/sudoers ] || echo "-f $file")      # take out the line that begins with $1"; done
  cat <<T
     and then: sudo reboot
  4. Log in as boss again, and run the same command as now.
Did Claude have these rights here before? Then nobody can be sure that nothing was left behind. With other people's
containers on it, a fresh server is best.
T
}
