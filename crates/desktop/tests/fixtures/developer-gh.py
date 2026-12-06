#!/usr/bin/env python3
"""Offline GitHub CLI for the ticket-to-PR acceptance test."""
import json
import os
from pathlib import Path
import subprocess
import sys

root = Path(os.environ["TILLER_DEVELOPER_FIXTURE"])
args = sys.argv[1:]
if args[:2] == ["auth", "status"]:
    sys.exit(0)
if args[:3] != ["api", "--hostname", "github.com"]:
    sys.exit(2)
prefix = "repos/tiller-fixture/workspace/"
path = args[3].removeprefix(prefix)
if path == args[3]:
    sys.exit(3)

def revision(branch):
    return subprocess.check_output(["git", "--git-dir", root/"origin.git",
        "rev-parse", "--verify", "refs/heads/"+branch], text=True).strip()

if path.startswith("branches/"):
    print(json.dumps({"commit": {"sha": revision(path[len("branches/"):])}}))
elif path == "actions/runs?per_page=30":
    print(json.dumps({"workflow_runs":[{"id":17,"name":"Verify ticket","status":"completed","conclusion":"success"}]}))
elif path == "actions/runs/17/jobs?per_page=100":
    print(json.dumps({"jobs":[{"id":42,"name":"Check release","status":"completed","conclusion":"success"}]}))
elif path.startswith("actions/runs?"):
    print('{"total_count":0}')
elif path == "pulls" and args[4:] == ["--method", "POST", "--input", "-"]:
    pr = json.load(sys.stdin)
    assert pr["draft"] and pr["base"] == "main" and pr["head"] == "ticket-17"
    pr.update(number=1, head={"sha": revision(pr["head"])})
    with (root/"pull.json").open("x") as output:
        json.dump(pr, output)
    print(json.dumps(pr))
else:
    sys.exit(4)
