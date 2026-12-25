#!/usr/bin/env python3
"""Hosted-only feasibility probe; does not change Tiller's provider launcher."""
import os
import pathlib
import signal
import stat
import subprocess
import sys
import tempfile
import time
import uuid

if os.environ.get("CI") != "true" or os.environ.get("GITHUB_ACTIONS") != "true":
    raise SystemExit("This probe runs only on a disposable GitHub Actions runner.")

bwrap = os.environ.get("TILLER_PROOF_BWRAP", "/usr/bin/bwrap")
if bwrap != "/usr/bin/bwrap":
    candidate = pathlib.Path(bwrap).resolve()
    runner_temp = pathlib.Path(os.environ["RUNNER_TEMP"]).resolve()
    if not candidate.is_relative_to(runner_temp) or not candidate.is_file():
        raise SystemExit("PIDNS_UNAVAILABLE: extracted bubblewrap must be a runner-local regular file")
    if candidate.stat().st_mode & (stat.S_ISUID | stat.S_ISGID):
        raise SystemExit("PIDNS_UNAVAILABLE: extracted bubblewrap must not be setuid or setgid")
    bwrap = str(candidate)
if not os.access(bwrap, os.X_OK):
    raise SystemExit("PIDNS_UNAVAILABLE: bubblewrap executable is not available")

with tempfile.TemporaryDirectory(prefix="tiller-pidns-proof-") as tmp:
    root = pathlib.Path(tmp)
    env = {"PATH": "/usr/bin:/bin", "HOME": tmp, "TMPDIR": tmp, "LANG": "C.UTF-8"}
    base = [bwrap, "--unshare-user", "--unshare-pid", "--die-with-parent", "--bind", "/", "/", "--proc", "/proc", "--chdir", tmp, "--"]
    probe = subprocess.run(base + ["/bin/true"], env=env, capture_output=True, text=True, timeout=10)
    if probe.returncode:
        print(f"PIDNS_UNAVAILABLE: bubblewrap exited {probe.returncode}: {probe.stderr.strip()}")
        raise SystemExit(78)
    token = "tiller-pidns-" + uuid.uuid4().hex
    ready = root / "ready"
    pulse = root / "pulse"
    child_script = """import pathlib,sys,time
ready,pulse=sys.argv[1:3]
pathlib.Path(ready).write_text('ready')
while True:
 with open(pulse,'a') as output: output.write('alive\\n'); output.flush()
 time.sleep(0.05)
"""
    parent_script = """import os,subprocess,sys,time
subprocess.Popen([sys.executable,'-c',sys.argv[1],sys.argv[2],sys.argv[3],sys.argv[4]],start_new_session=True,stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
while True: time.sleep(1)
"""
    p = subprocess.Popen(base + [sys.executable, "-c", parent_script, child_script, str(ready), str(pulse), token], env=env, start_new_session=True, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True)
    replacement = None
    owned = set()
    def matching_pids():
        found = set()
        for path in pathlib.Path("/proc").iterdir():
            if not path.name.isdigit():
                continue
            try:
                if token.encode() in (path / "cmdline").read_bytes():
                    found.add(int(path.name))
            except FileNotFoundError:
                continue
        return found
    def cannot_write(pid):
        try:
            # Zombies cannot write and can remain until the namespace's parent reaps them.
            stat = pathlib.Path(f"/proc/{pid}/stat").read_text()
            return stat[stat.rfind(")") + 2] == "Z"
        except FileNotFoundError:
            return True
    def fixture_roles(pids):
        roles = set()
        for pid in pids:
            try:
                args = pathlib.Path(f"/proc/{pid}/cmdline").read_bytes().split(b"\0")
            except FileNotFoundError:
                continue
            if len(args) > 2 and args[1] == b"-c":
                if args[2] == parent_script.encode():
                    roles.add("parent")
                if args[2] == child_script.encode():
                    roles.add("detached-child")
        return roles
    try:
        deadline = time.monotonic() + 10
        while not ready.exists():
            if p.poll() is not None:
                raise RuntimeError(f"namespace ended before fixture started: {p.stderr.read()}")
            if time.monotonic() >= deadline:
                raise RuntimeError("detached child did not become ready")
            time.sleep(0.025)
        owned = matching_pids()
        if fixture_roles(owned) != {"parent", "detached-child"} or not pulse.exists():
            raise RuntimeError(f"could not identify both fixture roles: {fixture_roles(owned)}")
        os.killpg(p.pid, signal.SIGTERM)
        p.wait(timeout=10)
        deadline = time.monotonic() + 5
        while not all(cannot_write(pid) for pid in owned):
            if time.monotonic() >= deadline:
                raise RuntimeError("a namespace fixture process survived termination")
            time.sleep(0.025)
        before = pulse.read_bytes()
        time.sleep(0.3)
        if pulse.read_bytes() != before:
            raise RuntimeError("detached fixture kept writing after namespace termination")
        print("PASS: operation namespace stopped, including the setsid child; no later writes")
        # A completed operation must remain completed: no signal is sent after wait.
        completed = subprocess.run(base + ["/bin/sh", "-c", "printf completed > completed"], cwd=tmp, env=env, capture_output=True, timeout=10)
        if completed.returncode != 0 or (root / "completed").read_text() != "completed":
            raise RuntimeError("completion-wins fixture did not complete")
        replacement = subprocess.Popen(base + ["/bin/sh", "-c", "sleep 0.3; printf replacement > replacement"], cwd=tmp, env=env, start_new_session=True, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
        old_identity, current_identity = "completed-a", "active-b"
        # Model the required identity check before any signal; never signal the old PID after wait.
        if old_identity == current_identity:
            replacement.kill()
            raise RuntimeError("stale operation identity was accepted")
        if replacement.wait(timeout=10) != 0 or (root / "replacement").read_text() != "replacement":
            raise RuntimeError("replacement operation failed after stale Stop")
        print("PASS: completion wins and the modeled stale identity leaves its replacement alone")
    finally:
        if replacement is not None and replacement.poll() is None:
            os.killpg(replacement.pid, signal.SIGKILL)
            replacement.wait(timeout=5)
        if p.poll() is None:
            os.killpg(p.pid, signal.SIGKILL)
            p.wait(timeout=5)
        deadline = time.monotonic() + 5
        while True:
            live = {pid for pid in matching_pids() if not cannot_write(pid)}
            if not live:
                break
            for pid in live:
                # Recheck this fixture's unique token immediately before signaling.
                if pid in matching_pids():
                    try:
                        os.kill(pid, signal.SIGKILL)
                    except ProcessLookupError:
                        pass
            if time.monotonic() >= deadline:
                raise RuntimeError("fixture cleanup could not confirm process exit")
            time.sleep(0.025)
