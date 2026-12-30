# pulse-remote-vm

A QEMU/KVM Arch Linux VM for remote audio E2E testing.

| Account | Username | Password |
| ------- | -------- | -------- |
| root    | `pr`     | `pr`     |
| user    | `pr`     | `pr`     |

Full setup guide: https://undg.dev/posts/2026-06-04-qemu-kvm-create-arch-linux-vm-for-audio-e2e-testing/

## Quick Start

```bash
make base-start      # Start VM with GUI and audio
make snapshot-fresh  # Create or reset VM to fresh state
make snapshot-start  # Start headless with serial console
```

Run `make help` for all commands.

## Local E2E implementation (in progress)

The first real host run booted a fresh overlay, built the backend, collected
failure artifacts, and stopped the VM. It exposed a fixture-baseline issue;
its correction, repeatability, and remaining failure paths still need acceptance.

Tests live in this repository and run inside the guest, using Playwright Test,
headless system Chromium, PipeWire, and independent `pactl` JSON assertions.
No standalone PulseAudio matrix, host speaker checks, or CI runner is required.

### Prepare the image once

As the normal guest user, run `bash scripts/prepare-guest.sh` to upgrade Arch and
install build/browser/audio prerequisites. Reboot after kernel/bootloader updates
and verify boot. Then run `bash scripts/prepare-tests.sh` to install the pinned E2E
dependencies into `~/.local/share/pulse-remote-e2e/`, keyed by the exact package
manifest and lockfile. Preparation checks the shell runner, types, test discovery,
and sandboxed Chromium from a disposable checkout linked to that cache. It records
installed package versions; it does not run another system upgrade.

The current setup is being validated in an existing overlay first; these scripts
do not modify, replace, or freeze disk images.

Keep SSH and backend host forwards bound to localhost. The agent does not connect
to the guest; the user runs host/guest commands and returns diagnostics.
The host runner requires noninteractive sudo permission for `poweroff` for the
disposable test user. SSH authentication remains unchanged.

### Freeze a separate candidate image

Shut down the prepared guest cleanly and wait for its QEMU process to exit. Then,
from this repository:

```bash
bash scripts/freeze-image.sh --source arch-snapshot.qcow2 --output arch-e2e-base.qcow2
```

This flattens the prepared overlay and its backing chain into a **new standalone**
read-only file. It preserves both original images, refuses existing output, checks
the source and converted image, and uses QEMU's normal locks. Never use `-U` to
bypass a running image's lock. This is a candidate until fresh-overlay validation
succeeds; do not replace or delete the previous images.

### Run from the host

Requires Linux/KVM, QEMU, `qemu-img`, OpenSSH, coreutils, iproute2 (`ss`), and
util-linux (`flock`). Run as the normal image owner. Configure the existing
`pulse-remote-vm` SSH alias for `pr@localhost:2222`, an installed identity, and a
trusted guest host key. Keep that key in the prepared image; do not disable host
verification for disposable overlays. Publish the selected sandbox branch first.

```bash
bash scripts/run-host.sh --sandbox-branch master --backend-branch master
```

`--frontend-branch NAME` selects a frontend override. `--base-image FILE` chooses
a different read-only candidate; relative paths resolve from the caller's working
directory. No other VM may occupy ports 2222 or 8449.

The runner creates a unique overlay, starts headless QEMU with one NIC and
localhost-only forwards, and waits for SSH readiness (bounded to 90 seconds).
It sends the checkout bootstrap over SSH; the selected test revision is fetched
from GitHub. Guest work is bounded to 20 minutes, without suite retries.

On success or failure it collects the exact guest run's artifacts, requests a
clean shutdown, and removes only its owned overlay after QEMU stops. Failed
shutdown falls back to bounded TERM/KILL and fails the run; unconfirmed shutdown
retains the overlay instead of deleting a potentially open image. No host audio
forwarding is used. Occupied ports or failed QEMU startup never trigger guest
bootstrap or shutdown commands against an existing VM.

Artifacts remain under `guest-artifacts/host.*/`: `host.log`, SSH readiness log,
serial log, base-image hash/metadata, host-script hashes, and guest logs/reports
under `guest/`. Collection or shutdown failure cannot produce a passing exit.

The current routing issue still produces a genuine failing test and nonzero
exit. After the fixture correction, the expected report is five passes and one
routing failure, pending a fresh-VM rerun. Confirm actual counts, artifacts, and
VM shutdown; do not assume every nonzero exit is the known issue.
Acceptance requires two fresh-overlay runs and a missing-prerequisite failure
check. Those real-host checks are still pending.

### Run inside the prepared guest

From this repository, run:

```bash
bash scripts/run-checkout.sh --sandbox-branch master --backend-branch master
```

The sandbox branch must be pushed and contain the runner. Each invocation fetches
a private test checkout, checks for its exact prepared dependency cache, and links
that cache without installing E2E packages. Missing or changed dependencies fail
with an image-preparation error rather than downloading at runtime. Sandbox
checkout/build failures retain `checkout.log` and the resolved test commit when
available. `--output-dir DIR` requires a new directory and preserves existing runs.

For development in an already prepared checkout, `bash scripts/run-guest.sh`
runs that checkout directly instead of fetching tests.

To test a frontend branch instead of the backend's bundled web assets:

```bash
bash scripts/run-checkout.sh --sandbox-branch my-test-branch --backend-branch my-backend-branch --frontend-branch my-web-branch
```

The runner fetches branches from the `undg` GitHub repositories, records resolved
commits, builds the backend, and runs tests serially. Frontend overrides replace
bundled assets before compilation; they never invoke `make pull/web` or commit
changes. Frontend dependencies are installed from that branch's lockfile when an
override is selected. System packages and browser binaries are not downloaded by
the runner. Fresh test checkouts reuse the image's prepared E2E dependencies;
changing the manifest or lockfile requires preparing the new cache before freezing
an updated image. Real GitHub fresh-checkout execution still requires guest
validation after publishing these scripts.

Each invocation creates private source checkouts and removes only those checkouts
on exit. Logs and test artifacts remain under `~/pulse-e2e-results/run.*/` (the
checkout runner keeps build/browser artifacts in its `guest/` subdirectory):

- `run.log` and `backend.log`
- Backend/frontend revisions, test source hashes, and test checkout provenance
- Per-test audio state and browser logs
- Screenshot and Playwright trace on test failure

Playwright refuses to reuse an existing server on port 8448. Audio fixtures use
two named null sinks and independently named continuous silence players. Numeric
IDs are discovered at runtime; assertions poll observable state without sleeps.
Fixture cleanup kills its own players and unloads its own modules. An existing
E2E sink causes failure instead of silently taking ownership of another run.

The six smoke scenarios cover initial devices/applications, output volume/mute,
application volume/mute isolation, drag-and-drop routing, external state updates,
and playback lifecycle. The earlier overlay run reported five passes and one
routing failure; the first fresh-overlay run exposed three additional setup
failures. Fixture baseline correction is awaiting a fresh-VM rerun.
See [known E2E findings](docs/known-issues.md): direct movement by
sink name also fails in this guest, while numeric movement succeeds. The assertion
remains enabled; application/audio-stack fixes are outside this task. Full host
lifecycle automation is authored but still requires real-host verification.

Agent-side checks: `npm run test:scripts`, `npm run check:types`,
`npm run test:e2e -- --list`, and Bash syntax checks on each script individually.
The script tests exercise cache/checkout lifecycle, image-publication safety,
port ownership, status propagation, and artifact/shutdown handling using stubs.
They do not prove actual image conversion, KVM boot, or fresh GitHub integration.
