"""Watch a single ordinary file. Only metadata may leave the observer."""
import datetime
import os
import stat
import sys
import time

root, name, interval, timeout = sys.argv[1:]
end = time.monotonic() + float(timeout)
parts = name.split("/")
if any(not part or part.startswith(".") or part.lower().endswith((".key", ".pem", ".p12", ".pfx")) for part in parts):
    sys.exit("Unsupported watch path.")
print("Watching " + name, flush=True)
root_fd = os.open(root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
while True:
    directory = os.dup(root_fd)
    try:
        for part in parts[:-1]:
            child = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=directory)
            os.close(directory)
            directory = child
        item = os.stat(parts[-1], dir_fd=directory, follow_symlinks=False)
        if not stat.S_ISREG(item.st_mode) or item.st_nlink != 1:
            sys.exit("The watched path is not a regular, single-link file.")
        print("Source modification time:", datetime.datetime.fromtimestamp(item.st_mtime, datetime.timezone.utc).isoformat())
        print("Observed at", datetime.datetime.now(datetime.timezone.utc).isoformat(), flush=True)
        sys.exit(0)
    except FileNotFoundError:
        pass
    finally:
        os.close(directory)
    remaining = end - time.monotonic()
    if remaining <= 0:
        sys.exit(124)
    time.sleep(min(float(interval), remaining))
