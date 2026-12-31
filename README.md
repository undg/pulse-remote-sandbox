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

## Local E2E

The default-backend workflow is verified: local committed tests are delivered to
fresh overlays, backend builds run, failure artifacts survive shutdown, an
unavailable backend branch preserves exit 128, and the frozen-image checksum
remains unchanged. At the same test commit, one fresh run passed all six scenarios
and another passed five with the documented intermittent routing failure. This is
not a consistently green suite; the routing assertion stays enabled.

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

Prepare and validate dependencies in a writable maintenance overlay first. These
two preparation scripts do not modify, replace, or freeze disk images.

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

Requires Linux/KVM, Git, QEMU, `qemu-img`, OpenSSH, coreutils, iproute2 (`ss`), and
util-linux (`flock`). Run as the normal image owner. Configure the existing
`pulse-remote-vm` SSH alias for `pr@localhost:2222`, an installed identity, and a
trusted guest host key. Keep that key in the prepared image; do not disable host
verification for disposable overlays. Commit test changes locally; no sandbox
push is required.

```bash
bash scripts/run-host.sh --backend-branch master
```

Tests come from local `HEAD` by default. `--sandbox-branch NAME` selects a local
branch instead, not a GitHub branch. A self-contained Git bundle transfers the
committed test tree and history, excluding uncommitted/untracked test changes.
The guest checks out and verifies the exact requested commit. Host/bootstrap
scripts are executed from the local working tree and their hashes are recorded.

Backend/frontend sources can also come from local repositories:

```bash
bash scripts/run-host.sh --backend-repo ../pulse-remote-go --frontend-repo ../pulse-remote-web
```

Each `--*-repo PATH` selects that repository's **committed HEAD**, creates a
self-contained bundle before VM startup, and transfers it with its full commit
SHA. Guest clones verify the exact commits before building. Staged, unstaged and
untracked changes are excluded; source working trees are never modified. Use the
desired checkout/worktree, commit its changes, and pass its path. Relative paths
resolve from the caller's directory, not from this script's directory.

| Component | Local input | GitHub input / default |
| --- | --- | --- |
| Backend | `--backend-repo PATH` | `--backend-branch NAME`; defaults to GitHub master |
| Frontend | `--frontend-repo PATH` | `--frontend-branch NAME`; absent means backend's bundled UI |

Choose one source per component: a repo option conflicts with the same component's
branch option, even `--backend-branch master`. Local and GitHub sources can be
mixed. A missing local input, corrupt bundle or absent commit fails rather than
falling back to GitHub. Local source delivery needs no push, but build dependencies
may still be fetched. Local BE/FE transport/build has real-Git automated coverage
with stubbed VM/build boundaries; actual fresh-VM acceptance is pending.

`--frontend-branch NAME` selects a GitHub frontend override. `--base-image FILE` chooses
a different read-only candidate; relative paths resolve from the caller's working
directory. No other VM may occupy ports 2222 or 8449.

The runner creates a unique overlay, starts headless QEMU with one NIC and
localhost-only forwards, and waits for SSH readiness (bounded to 90 seconds).
It uploads the bundle into a newly created guest staging directory and sends the
checkout bootstrap over SSH. Bundle delivery does not contact GitHub; only
components selected from GitHub fetch their branches there. Guest work is bounded
to 20 minutes, without suite retries.

On success or failure it collects the exact guest run's artifacts, requests a
clean shutdown, and removes only its owned overlay after QEMU stops. Failed
shutdown falls back to bounded TERM/KILL and fails the run; unconfirmed shutdown
retains the overlay instead of deleting a potentially open image. No host audio
forwarding is used. Occupied ports or failed QEMU startup never trigger guest
bootstrap or shutdown commands against an existing VM.

Artifacts remain under `guest-artifacts/host.*/`: `host.log`, SSH readiness log,
serial log, base-image hash/metadata, host-script hashes, the test bundle and any
selected backend/frontend bundles with source/commit/hash provenance, and guest
logs/reports under `guest/`. Collection or shutdown failure cannot produce a
passing exit.

At test commit `f5fa617`, `host.vnLIYT` passed all six scenarios; the unchanged
repeat `host.DkddSk` passed five and failed routing. Both guests stopped and their
overlays were removed. The post-run golden-image checksum matched. Earlier
fixture startup/volume failures were corrected, not skipped. Do not assume every
nonzero exit is the documented issue; inspect the actual report and artifacts.

### Guest execution

The host invokes `scripts/run-checkout.sh` with `--sandbox-bundle FILE` and a full
`--sandbox-commit SHA`. It clones only that local bundle into a private checkout,
checks for the exact prepared dependency cache, and links it without installing
E2E packages. Missing/changed dependencies fail with an image-preparation error;
a missing bundle commit fails instead of substituting another test revision.
Checkout/build failures retain `checkout.log` and the resolved test commit when
available. `--output-dir DIR` requires a new directory and preserves existing runs.

For development in an already prepared checkout, `bash scripts/run-guest.sh`
runs that checkout directly instead of receiving a bundle.

To test a frontend branch instead of the backend's bundled web assets:

```bash
bash scripts/run-host.sh --sandbox-branch my-local-test-branch --backend-branch my-backend-branch --frontend-branch my-web-branch
```

The checkout bootstrap forwards optional `--backend-bundle`/`--backend-commit`
and `--frontend-bundle`/`--frontend-commit` pairs as absolute guest paths. The guest
runner clones those bundles or selected branches from `undg` GitHub repositories,
records source and verified commits, builds the backend, and runs tests serially.
Frontend overrides replace bundled assets before compilation; they never invoke
`make pull/web` or commit changes. Frontend dependencies use the selected revision's
lockfile when an
override is selected. System packages and browser binaries are not downloaded by
the runner. Fresh test checkouts reuse the image's prepared E2E dependencies;
changing the manifest or lockfile requires preparing the new cache before freezing
an updated image. Default backend GitHub checkout execution is verified; the
optional frontend override still needs runtime validation.

Each invocation creates private source checkouts and removes only those checkouts
on exit. Logs and test artifacts remain under `~/pulse-e2e-results/run.*/` (the
checkout runner keeps build/browser artifacts in its `guest/` subdirectory):

- `run.log` and `backend.log`
- Backend/frontend revisions, test source hashes, and test checkout provenance
- Per-test audio state before UI actions and at teardown
- Browser console/errors and outgoing WebSocket frames
- Screenshot and Playwright trace on test failure

Playwright refuses to reuse an existing server on port 8448. Audio fixtures use
two named null sinks and independently named continuous silence players. Numeric
IDs are discovered at runtime; assertions poll observable state without sleeps.
Fixture cleanup kills its own players and unloads its own modules. An existing
E2E sink causes failure instead of silently taking ownership of another run.

The six smoke scenarios cover initial devices/applications, output volume/mute,
application volume/mute isolation, drag-and-drop routing, external state updates,
and playback lifecycle. Both initial numeric moves and UI name-based moves have
left routing unchanged in observed runs; a name-only cause is unproven. Startup
now declares output A at stream creation instead of repairing its route afterward;
creation-time routing succeeded in two fresh local-bundle runs. Initial snapshots
then exposed a 51% output baseline before UI actions, so output volume/mute setup
now runs after both streams start and verifies 50%/unmuted. Both corrected fixture
baselines and volume isolation passed in two unchanged fresh-overlay runs. See
[known E2E findings](docs/known-issues.md) for actual outcomes and policy evidence.
Assertions remain enabled; application/audio-stack fixes are outside this task.

Agent-side checks: `npm run test:scripts`, `npm run check:types`,
`npm run test:e2e -- --list`, and Bash syntax checks on each script individually.
The script tests exercise cache/checkout lifecycle, image-publication safety,
port ownership, status propagation, and artifact/shutdown handling. Git bundle
creation/cloning, committed-input exclusion, and commit checks use real Git;
local BE/FE source selection uses real bundles and clones, with checks for dirty
input exclusion, mixed sources, exact commits, stale-asset replacement and failure
propagation. Build/audio/QEMU/SSH boundaries use stubs. These checks do not prove
actual image conversion, KVM boot, or live guest bundle delivery.
