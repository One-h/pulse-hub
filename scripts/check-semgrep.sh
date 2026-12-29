#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

# Test discovery skips hidden directories when invoked from their parent.
(cd .semgrep && semgrep --test --metrics=off .)

# Reject suppression directives even if the line no longer triggers a rule.
if git grep -IlEi '(//|/\*|#|<!--)[[:space:]]*nosem(grep)?\b' -- .; then
  echo "Inline Semgrep suppression is prohibited." >&2
  exit 1
else
  [[ $? == 1 ]] || exit 2
fi

# Only the four examples with deliberate findings are test-only targets.
semgrep scan --config .semgrep --error --strict --disable-nosem --metrics=off \
  --max-target-bytes=0 --exclude='.semgrep/rust.rs' --exclude='.semgrep/web.tsx' \
  --exclude='.semgrep/widget.ts' --exclude='.semgrep/secrets.js' .
