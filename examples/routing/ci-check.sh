#!/usr/bin/env bash
# ShopFlow CI gate, run the same way locally and in GitHub Actions from the repository root:
#   bash examples/routing/ci-check.sh
# The reference router generates the three prediction files from the ticket titles, then check-routing --shared
# must block retry (exit 1, SHOP-1 among failedTests) and pass transaction (exit 0). Any other outcome,
# including an input error (exit 2), fails the gate. Offline, no secret. ROUTER overrides the router for tests.
set -u
cd "$(dirname "$0")/../.." || exit 1

ROUTER="${ROUTER:-examples/routing/router.mjs}"
DATA=examples/routing/shared
OUT="$(mktemp -d)" || exit 1
trap 'rm -rf "$OUT"' EXIT

fail() { echo "FAIL: $*" >&2; exit 1; }

for version in active retry transaction; do
  node "$ROUTER" --version "$version" --keys "$DATA/takeover-tests.json" --tickets "$DATA/tickets.json" \
    > "$OUT/$version.json" || fail "the router could not produce $version predictions"
done

# expect <version> <exit code> <comma-separated failedTests>
expect() {
  node scripts/check-routing.mjs --shared "$DATA/takeover-tests.json" "$OUT/active.json" "$OUT/$1.json" > "$OUT/$1.report"
  local status=$?
  [ "$status" -eq "$2" ] || fail "$1: check-routing exited $status, expected $2"
  local failed
  failed="$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).failedTests.join(","))' \
    "$OUT/$1.report")" || fail "$1: unreadable report"
  [ "$failed" = "$3" ] || fail "$1: failedTests [$failed], expected [$3]"
}

expect retry 1 SHOP-1
echo "retry: blocked (exit 1), failedTests SHOP-1"
expect transaction 0 ""
echo "transaction: passed (exit 0)"
