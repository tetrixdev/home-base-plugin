#!/usr/bin/python3
"""The real rules of net.sh with real connections: server, internet, a neighbour and two containers, each a network of its own.
Run through sandbox.sh. The only account that exists here is number 0, so "the door" is 0 or someone else in turn."""
import subprocess, sys, time
from pathlib import Path

LIB = "/usr/local/lib/home-base-containers"
A, B = "caaaaaa", "cbbbbbb"
passed = failed = 0
servers = []


def sh(command, check=True):
    done = subprocess.run(["bash", "-c", command], capture_output=True, text=True)
    if check and done.returncode:
        sys.exit(f"{command}\n{done.stdout}{done.stderr}")
    return done


def ok(what, good):
    global passed, failed
    passed, failed = passed + bool(good), failed + (not good)
    print("PASS " if good else "FAIL ", what, flush=True)


SERVE = """
import socket,sys,threading
for p in map(int,sys.argv[2:]):
    s=socket.create_server((sys.argv[1],p))
    def loop(s=s):
        while True:
            c,a=s.accept(); c.sendall(a[0].encode()+b'\\n'); c.close()
    threading.Thread(target=loop).start()
print('up',flush=True)
"""
CONNECT = """
import socket,sys
s=socket.socket(); s.setsockopt(1,2,1); s.settimeout(1)
try:
    if len(sys.argv)>3: s.bind((sys.argv[3],int(sys.argv[4])))
    s.connect((sys.argv[1],int(sys.argv[2])))
    print(s.makefile().readline().strip() or 'empty')
except ConnectionRefusedError: print('refused')
except TimeoutError: print('no')
except OSError as e: print('no' if e.errno in (101,113) else repr(e))
"""


def serve(net, host, *ports):
    p = subprocess.Popen([*net.split(), "python3", "-c", SERVE, host, *map(str, ports)], stdout=subprocess.PIPE, text=True)
    p.stdout.readline()
    servers.append(p)


def connect(net, host, port, *source):
    return subprocess.run([*net.split(), "python3", "-c", CONNECT, host, str(port), *map(str, source)], capture_output=True, text=True).stdout.strip()


def door_is(number):
    Path("/usr/local/bin/id").write_text(f'#!/bin/sh\n[ "$2" = hbc-door ] && echo {number} || exec /usr/bin/id "$@"\n')
    Path("/usr/local/bin/id").chmod(0o755)
    for one in (A, B):
        sh(f"PATH=/usr/local/bin:$PATH {LIB}/net.sh {one} up")


# --- the networks ---
sh("mkdir -p /run/netns; sysctl -qw net.ipv4.ip_forward=0")
for name, ours, here, there in [("internet", "wan0", "203.0.114.1/24", "203.0.114.2/24"), ("neighbour", "lan0", "10.9.0.1/24", "10.9.0.2/24")]:
    sh(f"""ip netns add {name}; ip link add {ours} type veth peer name eth0 netns {name}; ip addr add {here} dev {ours}; ip link set {ours} up
           ip -n {name} addr add {there} dev eth0; ip -n {name} link set eth0 up; ip -n {name} link set lo up""")
sh("ip route add default via 203.0.114.2; ip -n internet addr add 1.1.1.1/32 dev lo; ip -n internet addr add 10.77.0.1/32 dev lo")
sh("ip route add 10.77.0.1 via 203.0.114.2; ip -n neighbour route add default via 10.9.0.1")
for one, prefix in ((A, "192.168.200"), (B, "192.168.201")):
    Path(f"/etc/home-base-containers/{one}.conf").write_text(f"PREFIX={prefix}\nADDRESS=https://{one}.example.org\n")
door_is(0)
ok("forwarding is on, and refuses by default", sh("sysctl -n net.ipv4.ip_forward; iptables -S FORWARD").stdout.split("\n")[:2] == ["1", "-P FORWARD DROP"])
for one, prefix in ((A, "192.168.200"), (B, "192.168.201")):
    sh(f"""ip netns add {one}; ip link add v{one} type veth peer name eth0 netns {one}; ip link set v{one} master {one}0 up
           ip -n {one} addr add {prefix}.2/24 dev eth0; ip -n {one} addr add {prefix}.77/24 dev eth0; ip -n {one} link set eth0 up
           ip -n {one} link set lo up; ip -n {one} route add default via {prefix}.1""")
    serve(f"ip netns exec {one}", "0.0.0.0", 22, 3000, 8080)
serve("env", "0.0.0.0", 22, 80, 8765)
serve("ip netns exec internet", "0.0.0.0", 443)
serve("ip netns exec neighbour", "0.0.0.0", 443)
a, b, out, near = (f"ip netns exec {n}" for n in (A, B, "internet", "neighbour"))
time.sleep(0.3)

# --- in ---
ok("the door reaches port 8080", connect("env", "192.168.200.2", 8080) == "192.168.200.1")
ok("the door reaches no other port", {connect("env", "192.168.200.2", p) for p in (22, 3000)} == {"no"})
ok("nobody from outside gets in", {connect(n, "192.168.200.2", 8080) for n in (out, near, b)} == {"no"})
ok("the server gets no ping back", sh("ping -c1 -W1 192.168.200.2", check=False).returncode)
door_is(4242)
ok("another account does not reach port 8080", connect("env", "192.168.200.2", 8080) == "no")
door_is(0)

# --- out ---
ok("a container reaches the internet, under the server's address", connect(a, "1.1.1.1", 443) == "203.0.114.1")
ok("and nothing on the server, whatever address",
   {connect(a, h, p) for h in ("192.168.200.1", "203.0.114.1", "10.9.0.1", "192.168.201.1") for p in (22, 80, 8765)} == {"no"})
servers[0].kill(); servers[0].wait()
ok("also not from port 8080, where replies come from", {connect(a, "192.168.200.1", p, "192.168.200.2", 8080) for p in (22, 80)} == {"no"})
serve(a, "0.0.0.0", 22, 3000, 8080)
ok("nor the neighbour, another container or a private address behind the internet side",
   {connect(a, "10.9.0.2", 443), connect(a, "192.168.201.2", 8080), connect(a, "192.168.201.2", 22), connect(a, "10.77.0.1", 443)} == {"no"})
ok("not with a forged address", connect(a, "1.1.1.1", 443, "192.168.200.77", 0) == "no")
ok("a neighbour cannot use the server as its way to the internet", connect(near, "1.1.1.1", 443) == "no")

# --- does the test see it when the wall is gone? ---
sh(f"nft delete table inet hbc_{A}")
ok("without the table it is open, so the table is what holds", connect(a, "192.168.200.1", 22) == "192.168.200.2")
ok("the other container's table still holds", connect(b, "192.168.201.1", 22) == "no")
door_is(0)
ok("put back, it holds again", connect(a, "192.168.200.1", 22) == "no" and connect("env", "192.168.200.2", 8080) == "192.168.200.1")
ok("the saved table is the real one", not sh(f"nft -s list table inet hbc_{A} | cmp - /var/lib/home-base-containers/{A}/table.expected", check=False).returncode)

# --- away ---
sh(f"{LIB}/net.sh {A} down")
rules = sh("nft list ruleset; iptables-save; ip link show type bridge").stdout
ok("down leaves nothing of it, and all of the other", A not in rules and rules.count(f"hbc:{B}") >= 2 and f"table inet hbc_{B}" in rules)
ok("the other still works", connect(b, "1.1.1.1", 443) == "203.0.114.1" and connect("env", "192.168.201.2", 8080) == "192.168.201.1")
for p in servers:
    p.kill()
print(f"{passed} passed, {failed} failed")
sys.exit(bool(failed))
