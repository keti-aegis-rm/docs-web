#!/usr/bin/env python3
"""Checks the branch name (error) and the commit titles (warning) for a task ID such as D23."""
import os
import re
import subprocess
import sys


def git(*args):
    return subprocess.run(["git", *args], capture_output=True, text=True).stdout.strip()


branch = os.environ.get("GITHUB_HEAD_REF") or git("branch", "--show-current")
for title in git("log", "--no-merges", "--format=%s", "origin/main..HEAD").splitlines():
    if not re.search(r"\b[DERBM]\d{2}\b", title):
        print(f"warning: commit title without a task ID: {title}")
if branch not in ("", "main") and not re.fullmatch(r"(feat|fix|doc)/[DERBM]\d{2}(-[\w.-]+)?", branch):
    sys.exit(f"branch name must look like feat/D23-topic: {branch}")
print("ok")
