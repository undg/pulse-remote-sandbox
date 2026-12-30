#!/usr/bin/env bash

set -euo pipefail

BACKEND_BRANCH=master
FRONTEND_BRANCH=
OUTPUT_DIR=

show_help() {
	cat <<EOF
Usage: ${0##*/} [OPTIONS]

Build GitHub revisions and run E2E tests inside the prepared guest.

Options:
  --backend-branch NAME   Backend branch (default: master)
  --frontend-branch NAME  Build this frontend branch instead of bundled assets
  --output-dir DIR       New artifact directory (default: ~/pulse-e2e-results/run.*)
  -h, --help              Show this help

Run as the normal test user. Test dependencies must already be installed.
Artifacts default to ~/pulse-e2e-results/. --output-dir requires a new directory;
relative paths resolve from the caller's directory. Disposable source checkouts
are removed when the script exits. Existing repositories are not modified.
EOF
}

require_value() {
	if [[ $# -lt 2 || -z $2 || $2 == -* ]]; then
		printf 'Missing value for %s. Use --help.\n' "$1" >&2
		exit 2
	fi
}

while [[ $# -gt 0 ]]; do
	case $1 in
		--backend-branch) require_value "$@"; BACKEND_BRANCH=$2; shift 2 ;;
		--frontend-branch) require_value "$@"; FRONTEND_BRANCH=$2; shift 2 ;;
		--output-dir) require_value "$@"; OUTPUT_DIR=$2; shift 2 ;;
		-h | --help) show_help; exit 0 ;;
		*) printf 'Unknown argument: %s. Use --help.\n' "$1" >&2; exit 2 ;;
	esac
done

clone_branch() {
	local repository=$1 branch=$2 destination=$3
	git clone --single-branch --branch "$branch" -- "https://github.com/undg/$repository.git" "$destination"
}

cleanup() {
	local status=$?
	trap - EXIT
	# WORK_DIR is created privately by this invocation, never a caller's checkout.
	rm -rf -- "$WORK_DIR"
	printf '\nRun exit status: %s\nArtifacts: %s\n' "$status" "$PULSE_E2E_RUN_DIR"
	exit "$status"
}

SCRIPT_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
ROOT=$(cd -- "$SCRIPT_DIR/.." && pwd -P)
if [[ $EUID -eq 0 ]]; then
	printf 'Run as the normal guest test user, not root.\n' >&2
	exit 1
fi
for TOOL in git make go node npm pactl paplay chromium; do
	command -v "$TOOL" >/dev/null || { printf 'Missing prerequisite: %s\n' "$TOOL" >&2; exit 1; }
done
if [[ ! -f $ROOT/node_modules/@playwright/test/cli.js ]]; then
	printf 'Missing pinned test dependencies. Prepare the image before running tests.\n' >&2
	exit 1
fi
if [[ -n $FRONTEND_BRANCH ]]; then
	command -v pnpm >/dev/null || { printf 'Missing prerequisite: pnpm\n' >&2; exit 1; }
fi

if [[ -n $OUTPUT_DIR ]]; then
	mkdir -p -- "$(dirname -- "$OUTPUT_DIR")"
	mkdir -- "$OUTPUT_DIR"
	PULSE_E2E_RUN_DIR=$(cd -- "$OUTPUT_DIR" && pwd -P)
else
	mkdir -p "$HOME/pulse-e2e-results"
	PULSE_E2E_RUN_DIR=$(mktemp -d "$HOME/pulse-e2e-results/run.XXXXXX")
fi
export PULSE_E2E_RUN_DIR
WORK_DIR=$(mktemp -d "$PULSE_E2E_RUN_DIR/work.XXXXXX")
trap cleanup EXIT
exec > >(tee "$PULSE_E2E_RUN_DIR/run.log") 2>&1
printf 'Artifacts: %s\n' "$PULSE_E2E_RUN_DIR"

cd -- "$ROOT"
node scripts/check-browser.mjs
sha256sum package.json package-lock.json playwright.config.ts e2e/*.ts scripts/* > "$PULSE_E2E_RUN_DIR/test-files.sha256"
if [[ -d $ROOT/.git ]]; then
	git rev-parse HEAD > "$PULSE_E2E_RUN_DIR/sandbox-commit.txt"
	git status --short > "$PULSE_E2E_RUN_DIR/sandbox-status.txt"
else
	printf 'Bootstrap copy; see test-files.sha256 for exact test inputs.\n' > "$PULSE_E2E_RUN_DIR/sandbox-commit.txt"
fi

clone_branch pulse-remote "$BACKEND_BRANCH" "$WORK_DIR/backend"
(cd "$WORK_DIR/backend" && git rev-parse HEAD) > "$PULSE_E2E_RUN_DIR/backend-commit.txt"
printf '%s\n' "$BACKEND_BRANCH" > "$PULSE_E2E_RUN_DIR/backend-branch.txt"

if [[ -n $FRONTEND_BRANCH ]]; then
	clone_branch pulse-remote-web "$FRONTEND_BRANCH" "$WORK_DIR/frontend"
	(
		cd "$WORK_DIR/frontend"
		git rev-parse HEAD > "$PULSE_E2E_RUN_DIR/frontend-commit.txt"
		pnpm install --frozen-lockfile
		pnpm build
	)
	# Replace rather than merge, so old hashed assets cannot survive an override.
	rm -rf -- "$WORK_DIR/backend/_GUI/web/dist"
	cp -r -- "$WORK_DIR/frontend/dist" "$WORK_DIR/backend/_GUI/web/dist"
else
	printf 'Bundled with backend commit %s\n' "$(< "$PULSE_E2E_RUN_DIR/backend-commit.txt")" > "$PULSE_E2E_RUN_DIR/frontend-commit.txt"
fi

(
	cd "$WORK_DIR/backend"
	# Bound compiler concurrency in the initial 2 GiB guest; no toolchain download.
	GOTOOLCHAIN=local GOMAXPROCS=2 GOFLAGS=-p=2 make build
)
PULSE_REMOTE_BINARY="$WORK_DIR/backend/build/bin/pulse-remote-server"
export PULSE_REMOTE_BINARY
node node_modules/@playwright/test/cli.js test
