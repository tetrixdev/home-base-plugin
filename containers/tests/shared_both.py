"""tests/shared_both.py FOLDER: the two halves of the shared data together, about a minute. FOLDER: new, with a short path.
It prints what it sees; next to it stands in words what that has to be. shared.py's own order with home base's real commands and a real Postgres, all as one account.
Pretended: other accounts, systemd, the disk image, the containers."""
import importlib.util, json, os, pwd, shutil, signal, subprocess, sys, time, types
from importlib.machinery import SourceFileLoader
from pathlib import Path
sys.dont_write_bytecode = True
R = Path(__file__).resolve().parents[2]; D = Path(sys.argv[1]).resolve()
l = SourceFileLoader('s', str(R/'containers/host/shared.py')); s = importlib.util.module_from_spec(importlib.util.spec_from_loader('s', l)); l.exec_module(s)
P = D/'p'; s.PLACE=P; s.FOLDER=P/'data'; s.SOCKETS=P/'s'; s.PROGRAMS=P/'programs'; s.SOCKET=s.SOCKETS/'.s.PGSQL.5432'; s.COPIES=s.FOLDER/'knowledge-backups'
s.LIB=D/'lib'; s.ETC=D/'etc'; s.LOGINS=D/'logins'; s.SEEN=D/'seen'; s.UPDATED=s.LOGINS/'updated'; s.MOVED=s.LOGINS/'moved'; s.LOCK=D/'lock/shared'; s.ACCOUNT=pwd.getpwuid(os.getuid()).pw_name
for p in (s.FOLDER, s.SOCKETS, s.LIB, s.ETC, s.LOGINS): p.mkdir(parents=True)
(s.FOLDER/'s').symlink_to(s.SOCKETS); (s.ETC/'owner').write_text(s.ACCOUNT); (s.ETC/'folder').write_text(str(R))
subprocess.run(f"git -C {R} archive --prefix=home-base/ HEAD | gzip >{s.LIB}/home-base.tar.gz", shell=True, check=True)
owner = {**os.environ, 'HOME_BASE_DATA': str(D/'owner'), 'HOME_BASE_SHARED': str(s.SEEN), 'HOME_BASE_PORT': '8397'}
member = {**owner, 'HOME_BASE_DATA': str(D/'member'), 'HOME_BASE_PORT': '8398', 'HOME_BASE_SHARED': str(s.LOGINS/'caaaaaa')}
real = s.sh; procs = []
s.theirs = lambda *a, home=None, **k: real(*a, cwd=home or s.PROGRAMS, env={'HOME': str(home or s.PROGRAMS), 'PATH': os.environ['PATH'], 'LANG': 'C.UTF-8'}, **k)
def sh(*a, **k):
    if a[0] == 'runuser': return real(R/'home-base', 'shared', 'dump', env=owner, **k)
    if a[0] == 'systemctl': return
    return real(*a, **k)
s.sh = sh; s.shared.__kwdefaults__['home'] = s.PROGRAMS
def stop():
    while procs: p = procs.pop(); p.terminate(); p.wait(30)
def starts():
    stop(); s.SOCKET.unlink(missing_ok=True)
    procs.append(subprocess.Popen([s.PROGRAMS/'home-base/home-base', 'shared', 'run', s.FOLDER], env={'HOME': str(s.PROGRAMS), 'PATH': os.environ['PATH']}, stdout=open(D/'run.log','a'), stderr=subprocess.STDOUT))
    for _ in range(150):
        if s.SOCKET.exists(): return True
        time.sleep(.2)
s.starts = starts
s.subprocess = types.SimpleNamespace(run=lambda a, **k: stop() if a[:2] == ['systemctl', 'stop'] else None, DEVNULL=subprocess.DEVNULL, PIPE=subprocess.PIPE, SubprocessError=subprocess.SubprocessError, CalledProcessError=subprocess.CalledProcessError, Popen=subprocess.Popen, CompletedProcess=subprocess.CompletedProcess, TimeoutExpired=subprocess.TimeoutExpired)
def hb(env, *a): r = subprocess.run([R/'home-base', *a], env=env, capture_output=True, text=True, timeout=60); return (r.stdout + r.stderr).strip()
def sees(env): return [i['title'] for i in json.loads(hb(env, 'knowledge', 'find', '--shared'))] if hb(env, 'knowledge', 'find', '--shared').startswith('[') else hb(env, 'knowledge', 'find', '--shared')
def save(env, t): hb(env, 'knowledge', 'save', '--shared', json.dumps({'kind': 'list', 'title': t}))
homes = []
try:
    for env in (owner, member):
        hb(env, 'knowledge', 'on'); homes.append(subprocess.Popen([R/'home-base', 'start'], env=env, stdout=open(D/'home.log','a'), stderr=subprocess.STDOUT))
    for env in (owner,):
        for _ in range(120):
            save(env, 'From before') if sees(env) != ['From before'] else None
            if sees(env) == ['From before']: break
            time.sleep(.5)
    print('owner alone, From before:', sees(owner), flush=True)
    t = time.time(); s.update(); print('update %.0f s' % (time.time() - t), flush=True)
    s.SEEN.mkdir(); (s.SEEN/'s').symlink_to(s.SOCKETS); print('between, nothing is shared:', sees(owner))
    s.move(s.ACCOUNT); s.let_in(s.SEEN/'login', s.OWNER, '', 0o400, os.getuid()); print('moved, From before and 0o100400:', sees(owner), oct((s.SEEN/'login').stat().st_mode))
    # SEEN of the real thing is a fixed path, so for the member point at the socket here
    s.give('caaaaaa', '2 Anna'); (s.LOGINS/'caaaaaa/s').rmdir(); (s.LOGINS/'caaaaaa/s').symlink_to(s.SOCKETS)
    first = json.loads((s.LOGINS/'caaaaaa/login').read_text())['user']; print('member in, From before:', sees(member)); save(member, 'By member'); print('owner sees also By member:', sees(owner))
    t = time.time(); s.update(); print('second update %.0f s; owner:' % (time.time() - t), sees(owner), 'member:', sees(member), flush=True)
    s.take('caaaaaa'); print('out, nothing is shared, no .out file:', sees(member), sorted(p.name for p in s.LOGINS.iterdir()))
    s.give('caaaaaa', '2 Anna'); print('in again with another login, True:', json.loads((s.LOGINS/'caaaaaa/login').read_text())['user'] != first, sees(member))
    s.shared('backup'); save(owner, 'After backup'); s.restore(s.copies()[-1]); print('put back, all but After backup:', sees(owner))
except BaseException as e:
    print('STOPPED', type(e).__name__, e); raise
finally:
    stop()
    for p in homes: p.terminate(); p.wait(30)
    print((D/'run.log').read_text()[-1200:] if (D/'run.log').exists() else '')
