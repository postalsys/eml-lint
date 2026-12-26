#!/bin/bash
# check-binary.sh <binary> <version>: checks a message with a valid signature and a broken one. The one script here that
# is not shared with the other repositories
set -euo pipefail

binary=$1
version=$2

fail() {
    echo "::error::$*"
    exit 1
}

"$binary" --version | tee version-output.txt
grep -qF "$version" version-output.txt || fail "--version does not say $version"

# RFC 8463's example message, with its keys as the DNS would answer and the day it was signed
echo '{"brisbane._domainkey.football.example.com":{"TXT":[["v=DKIM1; k=ed25519; p=11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo="]]},"test._domainkey.football.example.com":{"TXT":[]}}' >dns.json
"$binary" --format json --time 1528637909 --dns-cache dns.json test/fixtures/rfc8463.eml >report.json || true
jq -e '[.. | objects | select((.algorithm? // "" | tostring | startswith("ed25519")) and .status? == "pass")] | length > 0' report.json >/dev/null || {
    head -c 2000 report.json
    fail "the ed25519 signature does not pass"
}

code=0
printf 'Date: x\r\n\r\n' | "$binary" >/dev/null || code=$?
[ "$code" -eq 1 ] || fail "a broken message gives exit code $code, not 1"
echo "checks messages"
