#!/usr/bin/env bash

set -euo pipefail

show_help() {
	cat <<EOF
Usage: ${0##*/} [-h | --help]

Prepare an Arch Linux guest for local PipeWire E2E tests.
Run as the normal test user. Uses sudo for a full system upgrade and packages.
Does not clone code, change disk images, or freeze the golden image.
EOF
}

while [[ $# -gt 0 ]]; do
	case $1 in
		-h | --help) show_help; exit 0 ;;
		*) printf 'Unknown argument: %s. Use --help.\n' "$1" >&2; exit 2 ;;
	esac
done

if [[ $EUID -eq 0 ]]; then
	printf 'Run as the normal test user, not root.\n' >&2
	exit 1
fi
if ! command -v pacman >/dev/null; then
	printf 'This preparation script requires Arch Linux (pacman).\n' >&2
	exit 1
fi
if [[ ! -d ${XDG_RUNTIME_DIR:-/nonexistent} ]]; then
	printf 'No user runtime directory. Log in as the test user before preparation.\n' >&2
	exit 1
fi

# Arch does not support partial upgrades. Keep confirmation prompts visible.
sudo pacman -Syu --needed base-devel git go nodejs npm pnpm chromium pipewire pipewire-pulse wireplumber libpulse

systemctl --user enable --now pipewire.socket pipewire-pulse.socket wireplumber.service
systemctl --user start pipewire.service pipewire-pulse.service

SERVER_INFO=$(LC_ALL=C pactl info)
printf '%s\n' "$SERVER_INFO"
if [[ $SERVER_INFO != *'on PipeWire'* ]]; then
	printf 'Expected the PipeWire PulseAudio adapter.\n' >&2
	exit 1
fi
pactl --format=json list sinks
printf '\nBuild and browser prerequisites:\n'
go version
node --version
npm --version
pnpm --version
chromium --version
printf '\nGuest prerequisites ready. Reboot if the system upgrade requires it.\n'
