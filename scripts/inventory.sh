#!/usr/bin/env bash

set -euo pipefail

MODE=host

show_help() {
	cat <<EOF
Usage: ${0##*/} [--guest] [-h | --help]

Read-only inventory for local QEMU E2E preparation. Default: host inventory.
Run --guest inside the VM as the normal test user, not root.
No packages, services, images, or repositories are changed.
EOF
}

while [[ $# -gt 0 ]]; do
	case $1 in
		--guest) MODE=guest; shift ;;
		-h | --help) show_help; exit 0 ;;
		*) printf 'Unknown argument: %s. Use --help.\n' "$1" >&2; exit 2 ;;
	esac
done

probe() {
	printf '\n> '
	printf '%q ' "$@"
	printf '\n'
	if "$@"; then
		return 0
	else
		local status=$?
		printf '[unavailable or failed: exit %s]\n' "$status"
	fi
}

printf 'Inventory mode: %s\n' "$MODE"
probe uname -srmo
probe id
probe free -h
probe df -h .

if [[ $MODE == host ]]; then
	probe ls -l /dev/kvm
	for TOOL in qemu-system-x86_64 qemu-img ssh; do
		probe command -v "$TOOL"
	done
	# Only inspect images next to this script; do not reset or boot them.
	SCRIPT_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
	for IMAGE in "$SCRIPT_DIR/../arch-base.qcow2" "$SCRIPT_DIR/../arch-snapshot.qcow2"; do
		probe ls -lh "$IMAGE"
		if command -v qemu-img >/dev/null; then
			probe qemu-img info --backing-chain "$IMAGE"
		fi
	done
else
	probe cat /etc/os-release
	printf '\nAudio session environment:\nXDG_RUNTIME_DIR=%s\n' "${XDG_RUNTIME_DIR:-<unset>}"
	for TOOL in git make go node npm pnpm pactl paplay chromium; do
		probe command -v "$TOOL"
	done
	probe pacman -Q pipewire pipewire-pulse wireplumber libpulse git make go nodejs npm pnpm chromium
	probe systemctl --user is-active pipewire.service pipewire-pulse.service wireplumber.service
	probe systemctl --user is-enabled pipewire.socket pipewire-pulse.socket wireplumber.service
	probe pactl info
	probe pactl --format=json list sinks
	probe pactl --format=json list sink-inputs
fi

printf '\nInventory complete. Missing prerequisites above are findings, not changes.\n'
