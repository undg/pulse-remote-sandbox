#!/usr/bin/env bash

set -euo pipefail

BASE_IMAGE=
SANDBOX_BRANCH=HEAD
BACKEND_BRANCH=master
FRONTEND_BRANCH=
SSH_HOST=pulse-remote-vm
QEMU_PID=
QEMU_ATTEMPTED=false
BOOT_READY=false
RUN_STARTED=false

show_help() {
	cat <<EOF
Usage: ${0##*/} [OPTIONS]

Run local committed E2E tests in a fresh QEMU/KVM overlay, collect artifacts,
then stop the owned VM. Never boots or writes directly to the golden image.

Options:
  --base-image FILE       Read-only prepared image (default: repo/arch-e2e-base.qcow2)
  --sandbox-branch NAME   Local test branch or HEAD (default: HEAD)
  --backend-branch NAME   Backend branch (default: master)
  --frontend-branch NAME  Build this frontend branch instead of bundled assets
  -h, --help              Show this help

Uses SSH alias pulse-remote-vm: pr@localhost:2222, with an existing trusted
host key and noninteractive identity. Ports 2222 and 8449 must be unused.
Artifacts persist under repo/guest-artifacts/host.*/. The disposable overlay
is removed only after the owned VM stops. Relative image paths use the caller's
directory. Uncommitted test changes are excluded; no test-source push is needed.
Backend/frontend branches still come from GitHub. Boot readiness is bounded to
90 seconds; guest execution to 20 minutes.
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
		--base-image) require_value "$@"; BASE_IMAGE=$2; shift 2 ;;
		--sandbox-branch) require_value "$@"; SANDBOX_BRANCH=$2; shift 2 ;;
		--backend-branch) require_value "$@"; BACKEND_BRANCH=$2; shift 2 ;;
		--frontend-branch) require_value "$@"; FRONTEND_BRANCH=$2; shift 2 ;;
		-h | --help) show_help; exit 0 ;;
		*) printf 'Unknown argument: %s. Use --help.\n' "$1" >&2; exit 2 ;;
	esac
done

vm_running() {
	[[ -n $QEMU_PID ]] && kill -0 "$QEMU_PID" 2>/dev/null
}

wait_for_stop() {
	local deadline=$((SECONDS + $1))
	while vm_running; do
		(( SECONDS < deadline )) || return 1
		sleep 1
	done
}

cleanup() {
	local status=$?
	trap - EXIT
	# A signal may arrive after daemonization but before the normal PID read.
	if [[ -z $QEMU_PID && -f $RUN_DIR/qemu.pid ]]; then
		QEMU_PID=$(< "$RUN_DIR/qemu.pid")
	fi
	if [[ ! $QEMU_PID =~ ^[1-9][0-9]*$ ]]; then
		QEMU_PID=
	fi
	if [[ $RUN_STARTED == true && $BOOT_READY == true ]] && vm_running; then
		if ! timeout 120s scp "${SSH_OPTIONS[@]}" -r \
			"$SSH_HOST:pulse-e2e-results/$RUN_ID" "$RUN_DIR/guest"; then
			printf 'Artifact collection failed; inspect host.log and serial.log.\n' >&2
			[[ $status -ne 0 ]] || status=1
		fi
	fi
	if vm_running; then
		if [[ $BOOT_READY == true ]]; then
			timeout 10s ssh "${SSH_OPTIONS[@]}" "$SSH_HOST" 'sudo -n poweroff' || true
		fi
		if ! wait_for_stop 20; then
			printf 'Graceful shutdown did not finish; terminating owned QEMU PID %s.\n' "$QEMU_PID" >&2
			kill -TERM "$QEMU_PID" 2>/dev/null || true
			if ! wait_for_stop 10; then
				printf 'Sending SIGKILL to owned QEMU PID %s.\n' "$QEMU_PID" >&2
				kill -KILL "$QEMU_PID" 2>/dev/null || true
				if ! wait_for_stop 5; then
					printf 'QEMU did not stop; keeping overlay at %s.\n' "$OVERLAY" >&2
				fi
				status=1
			fi
			[[ $status -ne 0 ]] || status=1
		fi
	fi
	if [[ $QEMU_ATTEMPTED == false || -n $QEMU_PID ]] && ! vm_running; then
		rm -f -- "$OVERLAY"
	elif [[ -f $OVERLAY ]]; then
		printf 'Retaining overlay because shutdown cannot be confirmed: %s\n' "$OVERLAY" >&2
	fi
	printf '\nHost run exit status: %s\nArtifacts: %s\n' "$status" "$RUN_DIR"
	exit "$status"
}

SCRIPT_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
ROOT=$(cd -- "$SCRIPT_DIR/.." && pwd -P)
BASE_IMAGE=${BASE_IMAGE:-$ROOT/arch-e2e-base.qcow2}
for TOOL in git qemu-system-x86_64 qemu-img ssh scp ss flock timeout sha256sum; do
	command -v "$TOOL" >/dev/null || { printf 'Missing prerequisite: %s\n' "$TOOL" >&2; exit 1; }
done
BASE_IMAGE=$(realpath -e -- "$BASE_IMAGE")
if [[ ! -f $BASE_IMAGE || -w $BASE_IMAGE ]]; then
	printf 'Expected a read-only prepared image: %s\n' "$BASE_IMAGE" >&2
	exit 1
fi
SSH_CONFIG=$(ssh -G "$SSH_HOST" 2>/dev/null)
if [[ $(awk '$1 == "hostname" { print $2 }' <<< "$SSH_CONFIG") != localhost ||
	$(awk '$1 == "port" { print $2 }' <<< "$SSH_CONFIG") != 2222 ||
	$(awk '$1 == "user" { print $2 }' <<< "$SSH_CONFIG") != pr ]]; then
	printf 'SSH alias %s must resolve to pr@localhost:2222.\n' "$SSH_HOST" >&2
	exit 1
fi
SSH_OPTIONS=(-o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=2
	-o ConnectionAttempts=1 -o ServerAliveInterval=5 -o ServerAliveCountMax=3)
mkdir -p -- "$ROOT/guest-artifacts"
exec 9> "$ROOT/guest-artifacts/host.lock"
flock -n 9 || { printf 'Another host E2E run is active.\n' >&2; exit 1; }
LISTENERS=$(ss -H -ltn '( sport = :2222 or sport = :8449 )')
if [[ -n $LISTENERS ]]; then
	printf 'Ports 2222/8449 are already in use. Stop the existing VM/service first.\n%s\n' "$LISTENERS" >&2
	exit 1
fi
RUN_DIR=$(mktemp -d "$ROOT/guest-artifacts/host.XXXXXX")
RUN_ID=${RUN_DIR##*/}
OVERLAY="$RUN_DIR/overlay.qcow2"
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
exec > >(tee "$RUN_DIR/host.log") 2>&1
printf 'Artifacts: %s\n' "$RUN_DIR"
SANDBOX_COMMIT=$(cd -- "$ROOT" && git rev-parse --verify --end-of-options "$SANDBOX_BRANCH^{commit}")
(cd -- "$ROOT" && git bundle create "$RUN_DIR/sandbox.bundle" "$SANDBOX_BRANCH")
printf '%s\n' "$SANDBOX_COMMIT" > "$RUN_DIR/sandbox-commit.txt"
printf '%s\n' "$SANDBOX_BRANCH" > "$RUN_DIR/sandbox-branch.txt"
sha256sum "$RUN_DIR/sandbox.bundle" > "$RUN_DIR/sandbox-bundle.sha256"
printf 'Local sandbox input: %s at %s\n' "$SANDBOX_BRANCH" "$SANDBOX_COMMIT"
qemu-img info --backing-chain "$BASE_IMAGE" > "$RUN_DIR/base-image.txt"
sha256sum "$BASE_IMAGE" > "$RUN_DIR/base-image.sha256"
sha256sum "$SCRIPT_DIR/run-host.sh" "$SCRIPT_DIR/run-checkout.sh" > "$RUN_DIR/host-scripts.sha256"
qemu-img create -f qcow2 -F qcow2 -b "$BASE_IMAGE" "$OVERLAY"
# Successful daemonization confirms QEMU initialized, including both forwards.
# No audio forwarding/device is needed: fixtures provide silent virtual sinks.
QEMU_ATTEMPTED=true
qemu-system-x86_64 -accel kvm -m 2G -hda "$OVERLAY" \
	-display none -monitor none -serial "file:$RUN_DIR/serial.log" \
	-nic user,hostfwd=tcp:127.0.0.1:2222-:22,hostfwd=tcp:127.0.0.1:8449-:8448 \
	-daemonize -pidfile "$RUN_DIR/qemu.pid"
QEMU_PID=$(< "$RUN_DIR/qemu.pid")
if [[ ! $QEMU_PID =~ ^[1-9][0-9]*$ ]]; then
	printf 'Invalid owned QEMU pidfile. Overlay retained for inspection.\n' >&2
	exit 1
fi
DEADLINE=$((SECONDS + 90))
until ssh "${SSH_OPTIONS[@]}" "$SSH_HOST" true >> "$RUN_DIR/ssh-readiness.log" 2>&1; do
	if ! vm_running || (( SECONDS >= DEADLINE )); then
		printf 'Owned guest did not become SSH-ready; inspect ssh-readiness.log and serial.log.\n' >&2
		exit 1
	fi
	sleep 1
done
if ! vm_running; then
	printf 'Owned QEMU exited before the SSH-ready boundary.\n' >&2
	exit 1
fi
BOOT_READY=true
INCOMING_DIR="pulse-e2e-incoming/$RUN_ID"
printf -v INCOMING_COMMAND 'mkdir -p pulse-e2e-incoming && mkdir -- %q' "$INCOMING_DIR"
timeout 10s ssh "${SSH_OPTIONS[@]}" "$SSH_HOST" "$INCOMING_COMMAND"
timeout 120s scp "${SSH_OPTIONS[@]}" "$RUN_DIR/sandbox.bundle" "$SSH_HOST:$INCOMING_DIR/sandbox.bundle"
REMOTE_ARGS=(--sandbox-bundle "$INCOMING_DIR/sandbox.bundle" --sandbox-commit "$SANDBOX_COMMIT"
	--backend-branch "$BACKEND_BRANCH" --output-dir "pulse-e2e-results/$RUN_ID")
[[ -z $FRONTEND_BRANCH ]] || REMOTE_ARGS+=(--frontend-branch "$FRONTEND_BRANCH")
# Quote arguments for the guest's Bash login shell, never eval them locally.
printf -v REMOTE_COMMAND '%q ' "${REMOTE_ARGS[@]}"
RUN_STARTED=true
timeout --signal=TERM --kill-after=15s 20m ssh "${SSH_OPTIONS[@]}" "$SSH_HOST" \
	"bash -s -- $REMOTE_COMMAND" < "$SCRIPT_DIR/run-checkout.sh"
