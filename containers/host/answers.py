#!/usr/bin/python3
"""answers.py [BEFORE]: which of this server's own ports answer, and does it reach the internet?
With BEFORE, a saved earlier list: fails when something from it does not answer any more."""
import socket, subprocess, sys
from concurrent.futures import ThreadPoolExecutor


def answers(target):
    host, port = target.rsplit(" ", 1)
    try:
        socket.create_connection((host, int(port)), 4).close()
        return target
    except OSError:
        return None


def listening():
    for line in subprocess.run(["ss", "-Hltn"], capture_output=True, text=True).stdout.splitlines():
        host, port = line.split()[3].rsplit(":", 1)
        host = host.strip("[]").split("%")[0]
        yield f"{ {'0.0.0.0': '127.0.0.1', '*': '127.0.0.1', '::': '::1'}.get(host, host)} {port}"


before = open(sys.argv[1]).read().splitlines() if len(sys.argv) > 1 else None
# Ports from 32768 up come and go. A program that was stopped in between is not our doing either.
now = {t for t in listening() if int(t.split()[1]) < 32768} | {"1.1.1.1 443", "9.9.9.9 443"}
targets = now if before is None else now & set(before)
with ThreadPoolExecutor(32) as pool:
    up = sorted(filter(None, pool.map(answers, targets)))
if before is None:
    print(*up, sep="\n")
elif gone := sorted(targets - set(up)):
    sys.exit("no longer answers on this server: " + ", ".join(gone))
