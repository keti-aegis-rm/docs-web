#!/bin/bash
# Prints the state of the clone when a coding session starts.
cd "$(dirname "$0")/.." || exit 0
GIT_TERMINAL_PROMPT=0 GIT_SSH_COMMAND="ssh -o BatchMode=yes" git fetch --all --prune --quiet 2>/dev/null || echo "fetch failed, the remote state is unknown"
git status --short --branch
git for-each-ref --format='%(refname:short) %(upstream:track)' refs/heads | grep '\[' || true
echo "Next: scripts/check"
exit 0
