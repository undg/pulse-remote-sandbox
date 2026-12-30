#!/usr/bin/env bash

set -euo pipefail

: "${PULSE_REMOTE_BINARY:?Set PULSE_REMOTE_BINARY to the built backend executable}"
: "${PULSE_E2E_RUN_DIR:?Set PULSE_E2E_RUN_DIR to the run artifact directory}"

exec "$PULSE_REMOTE_BINARY" > "$PULSE_E2E_RUN_DIR/backend.log" 2>&1
