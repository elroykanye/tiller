"""Run a lane command in an ephemeral local container with a filtered input snapshot."""
import os
import re
import signal
import subprocess
import sys
import tempfile
import uuid
from pathlib import Path


def run(root, image, command):
    if not re.fullmatch(r"sha256:[0-9a-f]{64}", image):
        raise ValueError("Choose a locally installed Docker image by its full image ID.")
    env = {"PATH": "/usr/bin:/bin", "HOME": "/nonexistent"}
    name = "tiller-lane-" + uuid.uuid4().hex
    with tempfile.TemporaryDirectory(prefix="tiller-docker-config-") as config, tempfile.TemporaryFile() as snapshot:
        cli = ["/usr/bin/docker", "--config", config, "--host", "unix:///var/run/docker.sock"]
        mounts = Path(__file__).with_name("project_mounts.py")
        subprocess.run([sys.executable, "-I", "-S", str(mounts), root, "--tiller-archive"],
                       env={**env, "TILLER_PRIVATE_ROOT": os.environ["TILLER_PRIVATE_ROOT"]},
                       stdout=snapshot, check=True, timeout=90)
        snapshot.seek(0)
        flags = ["run", "--rm", "-i", "--pull=never", "--name", name,
                 "--network=none", "--log-driver=none", "--no-healthcheck", "--read-only", "--cap-drop=ALL",
                 "--security-opt=no-new-privileges", "--pids-limit=128",
                 "--memory=1g", "--cpus=2", "--user=65534:65534", "--init",
                 "--tmpfs", "/work:rw,nosuid,nodev,size=512m,mode=1777",
                 "--tmpfs", "/tmp:rw,nosuid,nodev,size=128m,mode=1777",
                 "--workdir=/work", "--env", "HOME=/tmp", "--entrypoint=/bin/sh"]
        script = 'tar -xf - && exec /bin/sh -c "$1"'
        try:
            result = subprocess.run([*cli, *flags, image, "-c", script, "tiller", command],
                                    env=env, stdin=snapshot, timeout=300)
            return result.returncode
        finally:
            subprocess.run([*cli, "rm", "-f", "-v", name], env=env, stdin=subprocess.DEVNULL,
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=15)


def interrupt(*_):
    raise KeyboardInterrupt()


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, interrupt)
    try:
        sys.exit(run(*sys.argv[1:]))
    except (OSError, ValueError, subprocess.SubprocessError, KeyboardInterrupt) as error:
        print("Docker lane command stopped:", error, file=sys.stderr)
        sys.exit(125)
