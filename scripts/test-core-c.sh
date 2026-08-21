#!/usr/bin/env bash
# Compiles the pure-C domain core with sanitizers and runs its unit tests.
# Usage: scripts/test-core-c.sh
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CORE="$ROOT_DIR/packages/core/cpp"
OUT="$(mktemp -d /tmp/aviation-core-test.XXXXXX)"
trap 'rm -rf "$OUT"' EXIT

CC="${CC:-cc}"
SDK_FLAGS=()
command -v xcrun >/dev/null 2>&1 && SDK_FLAGS+=("-isysroot" "$(xcrun --show-sdk-path)")

"$CC" -std=c11 -Wall -Wextra -Werror -g \
   -fsanitize=address,undefined \
   "${SDK_FLAGS[@]}" \
   -I"$CORE/core" \
   "$CORE/tests/test_interruption.c" \
   "$CORE/core/aviation_coordinator.c" \
   "$CORE/core/aviation_state_machine.c" \
   "$CORE/core/aviation_queue.c" \
   "$CORE/core/aviation_event_bus.c" \
   -lpthread \
   -o "$OUT/test_interruption"

"$OUT/test_interruption"
