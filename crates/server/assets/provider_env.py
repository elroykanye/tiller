"""Pass only the selected provider's secrets to Tiller's fixed read-only command."""
import os
import stat
import sys

allowed = {"aws": {"AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN", "AWS_DEFAULT_REGION", "AWS_REGION"}}
project, provider, binary, *arguments = sys.argv[1:]
if provider not in allowed or binary not in ("/usr/bin/aws", "/usr/local/bin/aws", "/snap/bin/aws-cli"):
    sys.exit("Unsupported credential consumer.")
try:
    directory = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    project_fd = os.open(project, directory)
    folder = os.open(".secrets", directory, dir_fd=project_fd)
    handle = os.open("env", os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW, dir_fd=folder)
    info = os.fstat(handle)
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_uid != os.getuid():
        raise ValueError()
    with os.fdopen(handle, "rb") as data:
        raw = data.read(65537)
    if len(raw) > 65536:
        raise ValueError()
    env = {"HOME": "/nonexistent", "PATH": "/usr/bin:/bin", "AWS_PAGER": "", "AWS_EC2_METADATA_DISABLED": "true"}
    for line in raw.decode().splitlines():
        key, separator, value = line.removeprefix("export ").partition("=")
        if separator and key in allowed[provider]:
            if len(value) >= 2 and value[0] == value[-1] and value[0] in ("'", '"'):
                value = value[1:-1]
            env[key] = value
    if not {"AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY"} <= env.keys():
        raise ValueError()
    os.chdir("/")
    os.execve(binary, [binary, *arguments], env)
except (OSError, UnicodeError, ValueError):
    sys.exit("Project credentials unavailable for this provider.")
