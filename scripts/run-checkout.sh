#!/usr/bin/env bash

set -euo pipefail

SANDBOX_BRANCH=master
BACKEND_BRANCH=master
FRONTEND_BRANCH=
OUTPUT_DIR=

show_help() {
	cat <<EOF
Usage: ${0##*/} [OPTIONS]

Fetch tests from GitHub and run them with dependencies baked into the guest image.
No E2E dependency installation, browser download, or system upgrade occurs here.
An optional frontend override still installs that branch's locked dependencies.

Options:
  --sandbox-branch NAME   Test/script branch (default: master)
  --backend-branch NAME   Backend branch (default: master)
  --frontend-branch NAME  Build this frontend branch instead of bundled assets
  --output-dir DIR       New artifact directory (default: ~/pulse-e2e-results/run.*)
  -h, --help              Show this help

Relative output paths resolve from the caller's directory. Artifacts survive
failure; only this invocation's private sandbox checkout is removed on exit.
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
		--sandbox-branch) require_value "$@"; SANDBOX_BRANCH=$2; shift 2 ;;
		--backend-branch) require_value "$@"; BACKEND_BRANCH=$2; shift 2 ;;
		--frontend-branch) require_value "$@"; FRONTEND_BRANCH=$2; shift 2 ;;
		--output-dir) require_value "$@"; OUTPUT_DIR=$2; shift 2 ;;
		-h | --help) show_help; exit 0 ;;
		*) printf 'Unknown argument: %s. Use --help.\n' "$1" >&2; exit 2 ;;
	esac
done

cleanup() {
	local status=$?
	trap - EXIT
	[[ -z ${WORK_DIR:-} ]] || rm -rf -- "$WORK_DIR"
	printf '\nCheckout runner exit status: %s\nArtifacts: %s\n' "$status" "$OUTPUT_DIR"
	exit "$status"
}

if [[ $EUID -eq 0 ]]; then
	printf 'Run as the normal guest test user, not root.\n' >&2
	exit 1
fi
if [[ -n $OUTPUT_DIR ]]; then
	mkdir -p -- "$(dirname -- "$OUTPUT_DIR")"
	# Refuse an existing directory, including an existing run's artifacts.
	mkdir -- "$OUTPUT_DIR"
else
	mkdir -p -- "$HOME/pulse-e2e-results"
	OUTPUT_DIR=$(mktemp -d "$HOME/pulse-e2e-results/run.XXXXXX")
fi
OUTPUT_DIR=$(cd -- "$OUTPUT_DIR" && pwd -P)
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
exec > >(tee "$OUTPUT_DIR/checkout.log") 2>&1
printf 'Artifacts: %s\n' "$OUTPUT_DIR"
WORK_DIR=$(mktemp -d)
git clone --single-branch --branch "$SANDBOX_BRANCH" -- \
	https://github.com/undg/pulse-remote-sandbox.git "$WORK_DIR/sandbox"
cd -- "$WORK_DIR/sandbox"
git rev-parse HEAD > "$OUTPUT_DIR/sandbox-commit.txt"
printf '%s\n' "$SANDBOX_BRANCH" > "$OUTPUT_DIR/sandbox-branch.txt"
CACHE_KEY=$(sha256sum package.json package-lock.json | sha256sum | cut -d ' ' -f 1)
CACHE_DIR="$HOME/.local/share/pulse-remote-e2e/$CACHE_KEY"
if [[ ! -f $CACHE_DIR/ready || ! -f $CACHE_DIR/node_modules/@playwright/test/cli.js ]]; then
	printf 'Missing prepared dependencies for key %s.\nPrepare this test revision in the image using scripts/prepare-tests.sh.\n' "$CACHE_KEY" >&2
	exit 1
fi
cp -- "$CACHE_DIR/image-versions.txt" "$OUTPUT_DIR/image-versions.txt"
ln -s -- "$CACHE_DIR/node_modules" node_modules
ARGS=(--backend-branch "$BACKEND_BRANCH" --output-dir "$OUTPUT_DIR/guest")
[[ -z $FRONTEND_BRANCH ]] || ARGS+=(--frontend-branch "$FRONTEND_BRANCH")
bash scripts/run-guest.sh "${ARGS[@]}"
