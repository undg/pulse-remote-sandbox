import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

const nonRoot = { skip: process.getuid?.() === 0 ? 'Host runner requires a non-root image owner' : false }

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'pulse-host-test-'))
  mkdirSync(join(home, 'scripts'))
  mkdirSync(join(home, 'bin'))
  for (const file of ['run-host.sh', 'run-checkout.sh']) {
    copyFileSync(new URL(`./${file}`, import.meta.url), join(home, 'scripts', file))
  }
  const base = join(home, 'prepared base.qcow2')
  writeFileSync(base, 'immutable base fixture')
  chmodSync(base, 0o444)
  const vm = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
  t.after(async () => {
    if (vm.exitCode === null && vm.signalCode === null) {
      vm.kill('SIGTERM')
      await once(vm, 'exit')
    }
    rmSync(home, { recursive: true, force: true })
  })
  const stubs = {
    ss: '#!/usr/bin/env bash\nprintf "%s" "${LISTENERS:-}"\n',
    'qemu-img': `#!/usr/bin/env bash
set -euo pipefail
case $1 in
  info) printf 'fixture qcow2 metadata\\n' ;;
  create) touch -- "${'${@: -1}'}" ;;
  *) exit 99 ;;
esac
`,
    'qemu-system-x86_64': `#!/usr/bin/env bash
set -euo pipefail
printf '%s\\n' "$@" > "$HOME/qemu-args"
[[ ${'${QEMU_STATUS:-0}'} == 0 ]] || exit "$QEMU_STATUS"
while [[ $# -gt 0 ]]; do
  if [[ $1 == -pidfile ]]; then printf '%s\\n' "$FIXTURE_VM_PID" > "$2"; break; fi
  shift
done
`,
    ssh: `#!/usr/bin/env bash
set -euo pipefail
if [[ $1 == -G ]]; then
  printf 'hostname localhost\\nport 2222\\nuser pr\\n'
  exit 0
fi
case "${'${@: -1}'}" in
  true) exit 0 ;;
  'sudo -n poweroff')
    touch "$HOME/poweroff-requested"
    kill -TERM "$FIXTURE_VM_PID"
    ;;
  'bash -s -- '*)
    printf '%s\\n' "${'${@: -1}'}" > "$HOME/remote-command"
    cat > "$HOME/bootstrap-script"
    mkdir -p "$HOME/remote-artifacts"
    printf 'guest diagnostic\\n' > "$HOME/remote-artifacts/checkout.log"
    exit "${'${GUEST_STATUS:-0}'}"
    ;;
  *) exit 98 ;;
esac
`,
    scp: `#!/usr/bin/env bash
set -euo pipefail
[[ ${'${SCP_STATUS:-0}'} == 0 ]] || exit "$SCP_STATUS"
cp -r -- "$HOME/remote-artifacts" "${'${@: -1}'}"
`,
  }
  for (const [name, contents] of Object.entries(stubs)) {
    writeFileSync(join(home, 'bin', name), contents, { mode: 0o755 })
  }
  return {
    home, base, vm,
    run: (extra = [], env = {}) => new Promise((resolve, reject) => {
      const child = spawn('bash', [join(home, 'scripts/run-host.sh'), '--base-image', base, ...extra], {
        cwd: home,
        env: { ...process.env, HOME: home, PATH: `${home}/bin:${process.env.PATH}`, FIXTURE_VM_PID: String(vm.pid), ...env },
        timeout: 15_000,
        killSignal: 'SIGKILL',
      })
      let output = ''
      child.stdin.end()
      child.stdout.on('data', data => { output += data })
      child.stderr.on('data', data => { output += data })
      child.on('error', reject)
      child.on('close', status => resolve({ status, output }))
    }),
    artifacts: () => join(home, 'guest-artifacts', readdirSync(join(home, 'guest-artifacts'), { withFileTypes: true })
      .find(entry => entry.isDirectory() && entry.name.startsWith('host.')).name),
  }
}

test('boots a fresh overlay, quotes branches, collects evidence, and stops its VM', nonRoot, async t => {
  const { home, base, vm, run, artifacts } = fixture(t)
  const result = await run(['--sandbox-branch', "feat/quote'branch", '--backend-branch', 'feat/backend', '--frontend-branch', 'feat/web'])
  assert.equal(result.status, 0, result.output)
  const args = readFileSync(join(home, 'qemu-args'), 'utf8')
  assert.ok(args.includes('hostfwd=tcp:127.0.0.1:2222-:22,hostfwd=tcp:127.0.0.1:8449-:8448'))
  assert.equal(args.includes(base), false, 'QEMU must boot the overlay, not the base')
  const command = readFileSync(join(home, 'remote-command'), 'utf8').trim()
  assert.ok(command.startsWith('bash -s -- '))
  const parsed = spawnSync('bash', ['-c', command.replace(/^bash -s -- /, "printf '%s\\n' ")], { encoding: 'utf8' })
  assert.equal(parsed.status, 0, parsed.stderr)
  assert.deepEqual(parsed.stdout.trim().split('\n').slice(0, 4), ['--sandbox-branch', "feat/quote'branch", '--backend-branch', 'feat/backend'])
  assert.match(parsed.stdout, /--frontend-branch\nfeat\/web/)
  assert.equal(readFileSync(join(artifacts(), 'guest/checkout.log'), 'utf8'), 'guest diagnostic\n')
  assert.ok(existsSync(join(home, 'poweroff-requested')))
  assert.equal(vm.signalCode, 'SIGTERM')
  assert.equal(existsSync(join(artifacts(), 'overlay.qcow2')), false)
  assert.equal(readFileSync(base, 'utf8'), 'immutable base fixture')
})

test('preserves failing guest status while still collecting artifacts and shutting down', nonRoot, async t => {
  const { run, artifacts, home } = fixture(t)
  const result = await run([], { GUEST_STATUS: '7' })
  assert.equal(result.status, 7, result.output)
  assert.ok(existsSync(join(artifacts(), 'guest/checkout.log')))
  assert.ok(existsSync(join(home, 'poweroff-requested')))
  assert.equal(existsSync(join(artifacts(), 'overlay.qcow2')), false)
})

test('artifact collection failure cannot turn into a passing host run', nonRoot, async t => {
  const { run, home, artifacts } = fixture(t)
  const result = await run([], { SCP_STATUS: '5' })
  assert.equal(result.status, 1, result.output)
  assert.match(result.output, /Artifact collection failed/)
  assert.ok(existsSync(join(home, 'poweroff-requested')))
  assert.ok(existsSync(join(artifacts(), 'host.log')))
})

test('refuses occupied ports before launching QEMU or sending guest commands', nonRoot, async t => {
  const { run, home } = fixture(t)
  const result = await run([], { LISTENERS: 'LISTEN 0 128 127.0.0.1:2222' })
  assert.equal(result.status, 1, result.output)
  assert.match(result.output, /already in use/)
  assert.equal(existsSync(join(home, 'qemu-args')), false)
  assert.equal(existsSync(join(home, 'remote-command')), false)
  assert.equal(existsSync(join(home, 'poweroff-requested')), false)
})

test('QEMU startup failure never sends commands to a possibly unrelated guest', nonRoot, async t => {
  const { run, home, artifacts, vm } = fixture(t)
  const result = await run([], { QEMU_STATUS: '21' })
  assert.equal(result.status, 21, result.output)
  assert.equal(existsSync(join(home, 'remote-command')), false)
  assert.equal(existsSync(join(home, 'poweroff-requested')), false)
  assert.equal(vm.exitCode, null)
  assert.equal(vm.signalCode, null)
  assert.ok(existsSync(join(artifacts(), 'overlay.qcow2')), 'Unknown shutdown state must retain the overlay')
})
