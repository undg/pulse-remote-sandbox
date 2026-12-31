#!/usr/bin/env bash

set -euo pipefail

SANDBOX_BUNDLE=
SANDBOX_COMMIT=
BACKEND_BRANCH=
BACKEND_BUNDLE=
BACKEND_COMMIT=
FRONTEND_BRANCH=
FRONTEND_BUNDLE=
FRONTEND_COMMIT=
OUTPUT_DIR=

show_help() {
	cat <<EOF
Usage: ${0##*/} [OPTIONS]

Run a host-provided Git bundle with dependencies baked into the guest image.
No E2E dependency installation, browser download, or system upgrade occurs here.
An optional frontend override still installs that branch's locked dependencies.

Options:
  --sandbox-bundle FILE   Local Git bundle supplied by the host (required)
  --sandbox-commit SHA    Exact committed test revision (required, full SHA)
  --backend-branch NAME   GitHub backend branch (default: master without a bundle)
  --backend-bundle FILE   Host-provided backend bundle instead of GitHub
  --backend-commit SHA    Exact backend bundle commit (required with bundle)
  --frontend-branch NAME  GitHub frontend override instead of bundled assets
  --frontend-bundle FILE  Host-provided frontend override bundle
  --frontend-commit SHA   Exact frontend bundle commit (required with bundle)
  --output-dir DIR       New artifact directory (default: ~/pulse-e2e-results/run.*)
  -h, --help              Show this help

Relative paths resolve from the caller's directory. Each component's bundle and
branch options are mutually exclusive. Artifacts survive failure; only this
invocation's private sandbox checkout is removed on exit.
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
		--sandbox-bundle) require_value "$@"; SANDBOX_BUNDLE=$2; shift 2 ;;
		--sandbox-commit) require_value "$@"; SANDBOX_COMMIT=$2; shift 2 ;;
		--backend-branch) require_value "$@"; BACKEND_BRANCH=$2; shift 2 ;;
		--backend-bundle) require_value "$@"; BACKEND_BUNDLE=$2; shift 2 ;;
		--backend-commit) require_value "$@"; BACKEND_COMMIT=$2; shift 2 ;;
		--frontend-branch) require_value "$@"; FRONTEND_BRANCH=$2; shift 2 ;;
		--frontend-bundle) require_value "$@"; FRONTEND_BUNDLE=$2; shift 2 ;;
		--frontend-commit) require_value "$@"; FRONTEND_COMMIT=$2; shift 2 ;;
		--output-dir) require_value "$@"; OUTPUT_DIR=$2; shift 2 ;;
		-h | --help) show_help; exit 0 ;;
		*) printf 'Unknown argument: %s. Use --help.\n' "$1" >&2; exit 2 ;;
	esac
done

bundle_path() {
	local name=$1 bundle=$2 commit=$3 branch=$4
	if [[ -z $bundle && -z $commit ]]; then return 0; fi
	if [[ ! -f $bundle || ! $commit =~ ^[0-9a-f]{40}$ || -n $branch ]]; then
		printf 'For %s, provide a bundle and full commit SHA, or a GitHub branch, not both.\n' "$name" >&2
		exit 2
	fi
	realpath -e -- "$bundle"
}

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
if [[ ! -f $SANDBOX_BUNDLE || ! $SANDBOX_COMMIT =~ ^[0-9a-f]{40}$ ]]; then
	printf 'Provide --sandbox-bundle FILE and --sandbox-commit with its full commit SHA.\n' >&2
	exit 2
fi
SANDBOX_BUNDLE=$(realpath -e -- "$SANDBOX_BUNDLE")
BACKEND_BUNDLE=$(bundle_path backend "$BACKEND_BUNDLE" "$BACKEND_COMMIT" "$BACKEND_BRANCH")
FRONTEND_BUNDLE=$(bundle_path frontend "$FRONTEND_BUNDLE" "$FRONTEND_COMMIT" "$FRONTEND_BRANCH")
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
git clone --no-checkout -- "$SANDBOX_BUNDLE" "$WORK_DIR/sandbox"
cd -- "$WORK_DIR/sandbox"
git checkout --detach "$SANDBOX_COMMIT"
CHECKED_OUT_COMMIT=$(git rev-parse HEAD)
if [[ $CHECKED_OUT_COMMIT != "$SANDBOX_COMMIT" ]]; then
	printf 'Bundle checkout does not match requested commit %s.\n' "$SANDBOX_COMMIT" >&2
	exit 1
fi
printf '%s\n' "$CHECKED_OUT_COMMIT" > "$OUTPUT_DIR/sandbox-commit.txt"
printf 'Local host-provided Git bundle\n' > "$OUTPUT_DIR/sandbox-source.txt"
sha256sum "$SANDBOX_BUNDLE" > "$OUTPUT_DIR/sandbox-bundle.sha256"
printf 'Sandbox commit: %s\n' "$(< "$OUTPUT_DIR/sandbox-commit.txt")"
CACHE_KEY=$(sha256sum package.json package-lock.json | sha256sum | cut -d ' ' -f 1)
CACHE_DIR="$HOME/.local/share/pulse-remote-e2e/$CACHE_KEY"
if [[ ! -f $CACHE_DIR/ready || ! -f $CACHE_DIR/node_modules/@playwright/test/cli.js ]]; then
	printf 'Missing prepared dependencies for key %s.\nPrepare this test revision in the image using scripts/prepare-tests.sh.\n' "$CACHE_KEY" >&2
	exit 1
fi
cp -- "$CACHE_DIR/image-versions.txt" "$OUTPUT_DIR/image-versions.txt"
ln -s -- "$CACHE_DIR/node_modules" node_modules
if [[ -n $BACKEND_BUNDLE ]]; then
	ARGS=(--backend-bundle "$BACKEND_BUNDLE" --backend-commit "$BACKEND_COMMIT")
else
	ARGS=(--backend-branch "${BACKEND_BRANCH:-master}")
fi
ARGS+=(--output-dir "$OUTPUT_DIR/guest")
if [[ -n $FRONTEND_BUNDLE ]]; then
	ARGS+=(--frontend-bundle "$FRONTEND_BUNDLE" --frontend-commit "$FRONTEND_COMMIT")
elif [[ -n $FRONTEND_BRANCH ]]; then
	ARGS+=(--frontend-branch "$FRONTEND_BRANCH")
fi
bash scripts/run-guest.sh "${ARGS[@]}"
