"""Run the two authorized Git writes inside the filtered project sandbox."""
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys

operation = json.loads(os.environ.pop("TILLER_LOCAL_GIT"))
scope = os.environ.pop("TILLER_GIT_SCOPE", "")
git_command = ["/usr/bin/git", "--no-pager", "-c", "core.hooksPath=/dev/null",
               "-c", "core.fsmonitor=false", "-c", "maintenance.auto=false"]
git = git_command + ["--literal-pathspecs"]

def capture(*args):
    return subprocess.run(git + list(args), stdout=subprocess.PIPE, check=True).stdout

def inspect():
    reserved = set(json.loads(os.environ.pop("TILLER_GIT_PRIVATE_NAMES")))
    private_prefixes = json.loads(os.environ.pop("TILLER_GIT_PRIVATE_PREFIXES"))
    def visible(path):
        name = os.fsdecode(path)
        if any(name == prefix or name.startswith(prefix + "/") for prefix in private_prefixes):
            return False
        return all(part not in reserved and not part.startswith(".env.")
                   and not part.endswith((".key", ".pem", ".pfx", ".p12"))
                   for part in name.lower().split("/"))

    view = operation["view"]
    paths = operation["paths"] or (["."] if scope else [])
    if view == "status":
        statuses = capture("status", "--porcelain=v1", "--no-renames", "-z", "--untracked-files=all", "--", *paths)
        for record in statuses.split(b"\0"):
            if record and visible(record[3:]):
                print(os.fsdecode(record))
    elif view in ("diff", "staged_diff"):
        filters = ["--cached"] if view == "staged_diff" else []
        flags = ["--no-ext-diff", "--no-textconv", "--no-renames"]
        files = capture("diff", *filters, *flags, "--name-only", "-z", "--", *paths).split(b"\0")
        def in_scope(path):
            name = os.fsdecode(path)
            return not scope or name.startswith(scope + "/")
        def visible_diff(path):
            name = os.fsdecode(path)
            return visible(os.fsencode(name[len(scope) + 1:] if scope else name))
        selected = [":(top,literal)" + os.fsdecode(path) for path in files if path and in_scope(path) and visible_diff(path)]
        excluded = [":(top,exclude,literal)" + os.fsdecode(path) for path in files if path and in_scope(path) and not visible_diff(path)]
        if selected:
            os.execv(git[0], git_command + ["diff", *filters, *flags, "--", *selected, *excluded])
    elif view == "log":
        os.execv(git[0], git + ["log", "-20", "--format=%h %cs %s", "--", *paths])
    else:
        sys.exit("Choose Git status, diff, staged diff, or log.")

if operation["name"] == "git_inspect":
    try:
        inspect()
    except subprocess.CalledProcessError:
        sys.exit("Git could not inspect the selected project paths.")
    sys.exit(0)

repository = dict(os.environ, GIT_DIR=os.environ.pop("TILLER_REAL_GIT_DIR"),
                  GIT_COMMON_DIR="/tiller-git-common")
format_check = subprocess.run(git + ["rev-parse", "--show-object-format"], env=repository,
                              stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
if format_check.returncode != 0 or format_check.stdout.strip() != b"sha1":
    sys.exit("Git writes require a standard SHA-1 repository.")

if operation["name"] == "git_stage":
    paths = operation["paths"]
    absent = {os.fsencode(path) for path in paths if not Path(path).is_file()}
    if absent:
        indexed = subprocess.run(git + ["ls-files", "-z", "--", *paths],
                                 stdout=subprocess.PIPE, check=True).stdout.split(b"\0")
        if not absent.issubset(indexed):
            sys.exit("A missing path does not match an individual tracked file.")
    ignored = subprocess.run(git_command + ["check-ignore", "--stdin", "-z"],
                             input=b"\0".join(b"./" + os.fsencode(path) for path in paths) + b"\0",
                             stdout=subprocess.PIPE)
    if ignored.returncode == 0:
        sys.exit("Git ignores one of the selected paths. Review the paths before staging.")
    if ignored.returncode != 1:
        sys.exit("Git could not check the selected paths for ignore rules.")
    os.execv(git[0], git + ["update-index", "--add", "--remove", "--verbose", "--", *paths])
if operation["name"] != "git_commit":
    sys.exit("Unsupported local Git operation.")

metadata = Path(repository["GIT_DIR"])
if any((metadata / state).exists() for state in (
    "MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply", "sequencer",
)):
    sys.exit("Finish the existing merge, rebase, or cherry-pick before using Git commit.")

name = operation.get("author_name", "")
email = operation.get("author_email", "")
message = operation.get("message", "")
if (not isinstance(name, str) or not name.strip() or len(name) > 256
        or any(character in name for character in "<>\0\r\n")
        or not isinstance(email, str) or len(email) > 256
        or not re.fullmatch(r"[^<>\s@\0]+@[^<>\s@\0]+", email)
        or not isinstance(message, str) or not message.strip()
        or len(message) > 4096 or "\0" in message):
    sys.exit("Supply the commit message and the author name and email authorized by the user.")

try:
    try:
        branch = capture("symbolic-ref", "--quiet", "HEAD").strip()
    except subprocess.CalledProcessError:
        sys.exit("Create or switch to a named branch before using Git commit.")
    if not branch.startswith(b"refs/heads/"):
        sys.exit("Git commit requires a local branch.")
    expected = subprocess.run(git + ["rev-parse", "--verify", "--quiet", "HEAD"],
                              stdout=subprocess.PIPE, check=False)
    previous = expected.stdout.strip() if expected.returncode == 0 else None
    if previous is not None and not re.fullmatch(b"[0-9a-f]{40}", previous):
        sys.exit("Git could not identify the current branch tip.")
    snapshot = Path(os.environ["GIT_DIR"]) / "index"
    if not snapshot.is_file():
        sys.exit("Stage the selected paths before committing them.")
    os.environ["GIT_INDEX_FILE"] = "/tmp/tiller-commit-index"
    shutil.copyfile(snapshot, os.environ["GIT_INDEX_FILE"])
    changes = capture("diff", "--cached", "--no-ext-diff", "--no-textconv", "--no-renames",
                      "--name-only", "-z").split(b"\0")
    staged = {name for name in changes if name}
    expected_paths = {os.fsencode(scope + "/" + path if scope else path)
                      for path in operation["paths"]}
    if not staged or staged != expected_paths:
        sys.exit("The staged paths differ from the selected paths. Inspect git diff --cached before committing.")
    tree = capture("write-tree").strip()
    os.environ.update(GIT_AUTHOR_NAME=name, GIT_AUTHOR_EMAIL=email,
                      GIT_COMMITTER_NAME=name, GIT_COMMITTER_EMAIL=email)
    parent = ["-p", previous.decode("ascii")] if previous is not None else []
    commit = capture("commit-tree", tree.decode("ascii"), *parent, "-m", message).strip()
    if not re.fullmatch(b"[0-9a-f]{40}", commit):
        sys.exit("Git did not return a valid commit ID.")
    # Only publish on the branch selected above, and only if its tip still
    # matches the snapshot. Git takes the ref lock and checks the old ID.
    subprocess.run(git + ["-c", "core.logAllRefUpdates=true", "update-ref", "--no-deref",
                          "-m", "commit: " + message.splitlines()[0], os.fsdecode(branch),
                          commit.decode("ascii"), (previous or b"0" * 40).decode("ascii")],
                   env=repository, check=True)
    print(f"Created local commit {commit.decode('ascii')} on {os.fsdecode(branch)}.")
except subprocess.CalledProcessError as failure:
    sys.exit("The local commit did not finish. Inspect the index and branch tip before retrying.")
