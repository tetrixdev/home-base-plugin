#!/usr/bin/python3
"""The test for a real server must itself be able to fail, and must keep its hands off other people. No server needed."""
import sys, tempfile
from pathlib import Path
sys.path.insert(0, str(Path(__file__).parent))
import server as s

failed = 0


def t(what, good):
    global failed
    failed += not good
    print("PASS " if good else "FAIL ", what, flush=True)


s.ok = lambda what, good, more="": bool(good)
full = "PASS  x\n" * s.CHECKS
t("it knows how many checks there are", s.CHECKS == 60)
for what, said, wanted in (("all good", full + "exit=0", True), ("wrong exit code", full + "exit=1", False), ("hbc not there", "exit=127", False),
                           ("nothing said", "", False), ("one check missing", full[8:] + "exit=0", False), ("one too many", full + "PASS  x\nexit=0", False),
                           ("one FAIL", full + "FAIL  y\nexit=0", False)):
    s.ssh = lambda command, said=said, **_: said
    t(f"protections: {what}", s.holds("x", "Test One") is wanted)

s.KEEP = Path(tempfile.mkdtemp()) / "keep.json"
s.ADMIN = "tester@example.org"
s.SITE = "https://home.example.org"


def stops(do):
    try:
        do()
    except (SystemExit, RuntimeError) as error:
        return str(error)


mark = ""
s.ssh = lambda *a, **_: mark
t("going on without a beginning is refused", "not the server" in (stops(s.same_server) or ""))
s.keep(mark="abc")
t("on a server without the mark too", "not the server" in (stops(s.same_server) or ""))
mark = "other\n"
t("or with another one", "not the server" in (stops(s.same_server) or ""))
mark = "abc\n"
t("on the same one it goes on", stops(s.same_server) is None)

everyone = {"Test One": {"id": "caaaaaa", "state": "running"}, "Someone": {"id": "cbbbbbb", "state": "running"}}
done = []
s.people = lambda: dict(everyone)
s.approve = lambda number, *_: done.append(number)
s.mcp = lambda tool, **given: {"number": given["id"]}


def ssh(command, **_):
    done.append(command)
    if command == "sudo hbc purge 'Test One'":
        everyone.pop("Test One")
    return ""


s.ssh, s.typed = ssh, lambda command, *_, **how: (0, ssh(command))
s.web = lambda *_: (200, "", "")
s.claude = lambda *_, **how: ""
s.keep(people=["caaaaaa"])
t("a stranger here: nothing is taken away", "did not make" in (stops(s.step_gone) or "") and done == [])
everyone["Test One"], everyone["Someone"] = everyone["Test One"], {"id": "cbbbbbb", "state": "running", "name": "Test Two"}
everyone["Test Two"] = everyone.pop("Someone")
t("nor someone with the name of ours", "did not make" in (stops(s.step_gone) or "") and done == [] and list(s.ours()) == ["Test One"])
del everyone["Test Two"]
stops(s.step_gone)
t("only ours: those are taken away", "caaaaaa" in done and any("purge" in d for d in done) and not everyone)

# The whole way in, with a home of its own: at a later step the mark is asked for before anything else happens.
s.Path.home = classmethod(lambda _: Path(tempfile.mkdtemp()))
for first in range(1, len(s.STEPS)):
    done.clear()
    reached = []
    steps, s.STEPS = s.STEPS, [lambda: reached.append(1)] * len(s.STEPS)
    for step in s.STEPS:
        step.__doc__ = "x"
    said = stops(lambda: s.main("tester@example.org", "example.org", str(first))) or ""
    s.STEPS = steps
    t(f"beginning at step {first} without the mark: refused, nothing done", "not the server" in said and not reached and not done)
sys.exit(bool(failed))
