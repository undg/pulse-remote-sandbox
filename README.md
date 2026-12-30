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

Tests live in this repository and run inside the guest, using Playwright Test,
headless system Chromium, PipeWire, and independent `pactl` JSON assertions.
No standalone PulseAudio matrix, host speaker checks, or CI runner is required.

### Prepare the image once

As the normal guest user, run `bash scripts/prepare-guest.sh` to upgrade Arch and
install build/browser/audio prerequisites. Install the pinned test dependencies
with `npm ci --ignore-scripts`, then run `npm run check:browser`. Reboot after
kernel/bootloader updates and verify boot before freezing a prepared base image.
The current setup is being validated in an existing overlay first; this does not
prepare or modify the base automatically.

Keep SSH and backend host forwards bound to localhost. The agent does not connect
to the guest; the user runs host/guest commands and returns diagnostics.
Passwordless sudo for the disposable test user is optional; SSH authentication
remains unchanged.

### Run inside the prepared guest

From this repository, run:

```bash
bash scripts/run-guest.sh --backend-branch master
```

To test a frontend branch instead of the backend's bundled web assets:

```bash
bash scripts/run-guest.sh --backend-branch my-backend-branch --frontend-branch my-web-branch
```

The runner fetches branches from the `undg` GitHub repositories, records resolved
commits, builds the backend, and runs tests serially. Frontend overrides replace
bundled assets before compilation; they never invoke `make pull/web` or commit
changes. Frontend dependencies are installed from that branch's lockfile when an
override is selected. System packages and browser binaries are not downloaded by
the runner. The pinned E2E dependencies must already be installed in the prepared
checkout; making them available to fresh GitHub test checkouts is still part of
the pending golden-image workflow.

Each invocation creates private source checkouts and removes only those checkouts
on exit. Logs and test artifacts remain under `~/pulse-e2e-results/run.*/`:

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
and playback lifecycle. The expanded suite currently reports five passes and one
routing failure. See [known E2E findings](docs/known-issues.md): direct movement by
sink name also fails in this guest, while numeric movement succeeds. The assertion
remains enabled; application/audio-stack fixes are outside this task. Full host
lifecycle automation still requires implementation and verification.

Agent-side checks: `npm run check:types`, `npm run test:e2e -- --list`, and
Bash syntax checks on each script individually.
