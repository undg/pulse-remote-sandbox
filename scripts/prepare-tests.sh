#!/usr/bin/env bash

set -euo pipefail

show_help() {
	cat <<EOF
Usage: ${0##*/} [-h | --help]

Install pinned E2E dependencies into the guest image's reusable cache, then
verify types and sandboxed Chromium from a disposable checkout without npm install.
Run once as the normal guest test user, after system preparation and reboot.
Existing checkouts and disk images are not modified. No system upgrade is run.
EOF
}

while [[ $# -gt 0 ]]; do
	case $1 in
		-h | --help) show_help; exit 0 ;;
		*) printf 'Unknown argument: %s. Use --help.\n' "$1" >&2; exit 2 ;;
	esac
done

cleanup() {
	[[ -z ${STAGING_DIR:-} ]] || rm -rf -- "$STAGING_DIR"
	[[ -z ${PROBE_DIR:-} ]] || rm -rf -- "$PROBE_DIR"
}

SCRIPT_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
ROOT=$(cd -- "$SCRIPT_DIR/.." && pwd -P)
if [[ $EUID -eq 0 ]]; then
	printf 'Run as the normal guest test user, not root.\n' >&2
	exit 1
fi
for TOOL in npm node sha256sum flock pacman chromium pactl; do
	command -v "$TOOL" >/dev/null || { printf 'Missing prerequisite: %s\n' "$TOOL" >&2; exit 1; }
done
CACHE_KEY=$(cd -- "$ROOT" && sha256sum package.json package-lock.json | sha256sum | cut -d ' ' -f 1)
CACHE_ROOT="$HOME/.local/share/pulse-remote-e2e"
CACHE_DIR="$CACHE_ROOT/$CACHE_KEY"
mkdir -p -- "$CACHE_ROOT"
# Preparation changes the cache; ordinary runs only read it.
exec 9> "$CACHE_ROOT/prepare.lock"
flock -n 9 || { printf 'Another test-dependency preparation is running.\n' >&2; exit 1; }
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

if [[ ! -e $CACHE_DIR ]]; then
	STAGING_DIR=$(mktemp -d "$CACHE_ROOT/.prepare.XXXXXX")
	cp -- "$ROOT/package.json" "$ROOT/package-lock.json" "$STAGING_DIR/"
	(cd -- "$STAGING_DIR" && npm ci --include=dev --ignore-scripts)
	mv -T -- "$STAGING_DIR" "$CACHE_DIR"
	STAGING_DIR=
fi
cmp -- "$ROOT/package.json" "$CACHE_DIR/package.json"
cmp -- "$ROOT/package-lock.json" "$CACHE_DIR/package-lock.json"

PROBE_DIR=$(mktemp -d)
cp -r -- "$ROOT/e2e" "$ROOT/scripts" "$ROOT/playwright.config.ts" "$ROOT/tsconfig.json" \
	"$ROOT/package.json" "$ROOT/package-lock.json" "$PROBE_DIR/"
ln -s -- "$CACHE_DIR/node_modules" "$PROBE_DIR/node_modules"
(
	cd -- "$PROBE_DIR"
	npm run test:scripts
	npm run check:types
	npm run test:e2e -- --list
	npm run check:browser
)
{
	printf 'Prepared dependency key: %s\n' "$CACHE_KEY"
	pacman -Q go nodejs npm pnpm chromium pipewire pipewire-pulse wireplumber libpulse
	printf '\nPlaywright: '
	node "$CACHE_DIR/node_modules/@playwright/test/cli.js" --version
} > "$CACHE_DIR/image-versions.txt"
touch "$CACHE_DIR/ready"
printf '\nPrepared cache: %s\n' "$CACHE_DIR"
cat "$CACHE_DIR/image-versions.txt"
printf '\nFresh-checkout dependency and browser checks passed. No image has been frozen.\n'
