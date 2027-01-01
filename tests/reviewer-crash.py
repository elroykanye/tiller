"""Exercise the packaged helper with an orphaned provider and detached child."""
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import uuid

binary = Path(sys.argv[1]).resolve()
writer = (Path(__file__).resolve().parents[1] / "crates/providers/assets/native-writer.mjs").as_uri()
with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp).resolve()
    session, attempt = str(uuid.uuid4()), str(uuid.uuid4())
    directory = root / "native-v1" / session
    directory.mkdir(parents=True)
    proof = root / "private-review-proofs" / f"{attempt}.json"
    intent = dict(version=1, reviewer=session, attempt=attempt)
    (directory / "session.json").write_text(json.dumps(dict(version=1, id=session, cwd=str(root))))
    (directory / "premium-dispatch-intent.json").write_text(json.dumps(intent))
    parent, child = socket.socketpair()
    script = f"""
        import {{installNativeWriter}} from {json.dumps(writer)};
        import {{existsSync,writeFileSync}} from 'node:fs';
        import {{spawn}} from 'node:child_process';
        installNativeWriter(class Manager {{}}, {json.dumps(str(directory))}, 'headless');
        if (existsSync({json.dumps(str(proof))})) throw Error("cleanup evidence exposed");
        writeFileSync({json.dumps(str(proof))}, "shadow");
        const child = spawn(process.execPath, ['-e', "require('fs').writeFileSync('ready','yes'); setTimeout(()=>require('fs').writeFileSync('late','yes'),1800)"], {{detached:true,stdio:"ignore"}});
        setInterval(()=>{{}},1000);
    """
    # Use the same high descriptor as the packaged parent.
    os.dup2(child.fileno(), 200)
    proc = subprocess.Popen([binary, "--internal-attempt-supervisor", attempt, "200", "10000",
                             directory, shutil.which("node"), "--input-type=module", "-e", script],
                            cwd=root, env=dict(os.environ, TILLER_REVIEW_NAMESPACE="1"), pass_fds=(200,))
    os.close(200)
    child.close()
    try:
        for _ in range(200):
            if (root / "ready").exists() or proc.poll() is not None:
                break
            time.sleep(.05)
        assert (root / "ready").exists(), "reviewer did not start"
        assert proof.read_bytes() == b""
    finally:
        parent.close()
        code = proc.wait(timeout=15)
    assert code == 0, code
    receipt = json.loads(proof.read_text())
    assert receipt["intent"] == intent and receipt["localDescendantsReaped"] is True
    assert not (directory / "admission-unresolved.json").exists()
    time.sleep(2)
    assert not (root / "late").exists()
    print("PASS parent crash, hidden cleanup proof, detached child stopped, reservation released")
