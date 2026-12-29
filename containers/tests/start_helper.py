"""Starts the real helper for whole.sh. Two things are pretended there: Incus and systemd (stand-ins on the PATH), and who
asks, because the sandbox has only account 0. So the kernel's answer is replaced by looking which program is asking."""
import struct, sys, types
from pathlib import Path
sys.path.insert(0, "/usr/local/lib/home-base-containers")
import helper as h

for stand_in in ("check.sh", "answers.py"):
    Path(h.LIB, stand_in).write_text("#!/bin/sh\nsleep ${SLOW:-0}\n")
h.ENV["PATH"] = "/usr/local/bin:" + h.ENV["PATH"]
h.ENV["SLOW"] = "1"
h.shutil = types.SimpleNamespace(disk_usage=lambda _: types.SimpleNamespace(free=100 << 30))


def unpack(form, data):
    if form != "3i":
        return struct.unpack(form, data)
    pid, uid, gid = struct.unpack(form, data)
    asks = Path(f"/proc/{pid}/cmdline").read_bytes()
    return pid, 1001 if b"web.py" in asks else 1002 if b"hbc-mcp" in asks else uid, gid


h.struct = types.SimpleNamespace(unpack=unpack)
h.pwd = types.SimpleNamespace(getpwnam=lambda name: types.SimpleNamespace(pw_uid=1001 if name == "hbc-web" else 1002))
h.main()
