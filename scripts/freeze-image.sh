#!/usr/bin/env bash

set -euo pipefail

SOURCE=
OUTPUT=

show_help() {
	cat <<EOF
Usage: ${0##*/} --source IMAGE --output IMAGE

Flatten a cleanly shut-down qcow2 guest into a NEW, standalone read-only image.
Preserves the source and its backing images. Existing output is never replaced.
Shut down the guest before running; do not use this against a running image.
Relative paths resolve from the caller's directory.

Options:
  --source IMAGE  Prepared, stopped guest image (usually arch-snapshot.qcow2)
  --output IMAGE  New golden image (for example arch-e2e-base.qcow2)
  -h, --help      Show this help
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
		--source) require_value "$@"; SOURCE=$2; shift 2 ;;
		--output) require_value "$@"; OUTPUT=$2; shift 2 ;;
		-h | --help) show_help; exit 0 ;;
		*) printf 'Unknown argument: %s. Use --help.\n' "$1" >&2; exit 2 ;;
	esac
done

if [[ -z $SOURCE || -z $OUTPUT ]]; then
	printf 'Both --source and --output are required. Use --help.\n' >&2
	exit 2
fi
command -v qemu-img >/dev/null || { printf 'Missing prerequisite: qemu-img\n' >&2; exit 1; }
SOURCE=$(realpath -e -- "$SOURCE")
OUTPUT_DIR=$(cd -- "$(dirname -- "$OUTPUT")" && pwd -P)
OUTPUT="$OUTPUT_DIR/$(basename -- "$OUTPUT")"
if [[ -e $OUTPUT || -L $OUTPUT ]]; then
	printf 'Refusing to replace existing output: %s\n' "$OUTPUT" >&2
	exit 1
fi

# Keep QEMU's normal image locking: never use -U or repair the source.
qemu-img check -f qcow2 "$SOURCE"
STAGING_FILE=$(mktemp "$OUTPUT_DIR/.e2e-base.XXXXXX")
trap 'rm -f -- "$STAGING_FILE"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
qemu-img convert -f qcow2 -O qcow2 "$SOURCE" "$STAGING_FILE"
qemu-img check -f qcow2 "$STAGING_FILE"
chmod 444 -- "$STAGING_FILE"
# Same-directory hard link publishes atomically and refuses an existing output.
ln -T -- "$STAGING_FILE" "$OUTPUT"
qemu-img info "$OUTPUT"
printf '\nFrozen standalone image: %s\nOriginal source preserved: %s\n' "$OUTPUT" "$SOURCE"
