import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const script = fileURLToPath(new URL('./run-checkout.sh', import.meta.url))

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'pulse-checkout-test-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const remote = join(home, 'remote')
  const bin = join(home, 'bin')
  mkdirSync(join(remote, 'scripts'), { recursive: true })
  mkdirSync(bin)
  for (const name of ['package.json', 'package-lock.json']) writeFileSync(join(remote, name), '{}\n')
  writeFileSync(join(remote, 'scripts/run-guest.sh'), `#!/usr/bin/env bash
set -euo pipefail
[[ -L node_modules && -f node_modules/@playwright/test/cli.js ]]
printf '%s\\n' "$@" > "$HOME/guest-args"
printf '%s\\n' "$PWD" > "$HOME/checkout-path"
exit "${'${GUEST_STATUS:-0}'}"
`)
  writeFileSync(join(bin, 'git'), `#!/usr/bin/env bash
set -euo pipefail
case $1 in
  clone)
    printf '%s\\n' "$@" > "$HOME/git-args"
    printf '%s\\n' "${'${@: -1}'}" > "$HOME/clone-path"
    [[ ${'${CLONE_STATUS:-0}'} == 0 ]] || exit "$CLONE_STATUS"
    cp -r -- "$HOME/remote" "${'${@: -1}'}"
    ;;
  rev-parse) printf 'fixture-commit\\n' ;;
  *) exit 99 ;;
esac
`)
  writeFileSync(join(bin, 'npm'), '#!/usr/bin/env bash\nprintf attempted > "$HOME/install-attempt"\nexit 99\n')
  chmodSync(join(bin, 'git'), 0o755)
  chmodSync(join(bin, 'npm'), 0o755)
  const hash = text => createHash('sha256').update(text).digest('hex')
  const key = hash(['package.json', 'package-lock.json']
    .map(name => `${hash(readFileSync(join(remote, name)))}  ${name}\n`).join(''))
  const cache = join(home, '.local/share/pulse-remote-e2e', key)
  mkdirSync(join(cache, 'node_modules/@playwright/test'), { recursive: true })
  writeFileSync(join(cache, 'node_modules/@playwright/test/cli.js'), '')
  writeFileSync(join(cache, 'image-versions.txt'), 'fixture image versions\n')
  writeFileSync(join(cache, 'ready'), '')
  return {
    home, cache, remote,
    run: (args = [], env = {}) => spawnSync('bash', [script, ...args], {
      cwd: home,
      encoding: 'utf8',
      env: { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}`, ...env },
      timeout: 10_000,
    }),
  }
}

const nonRoot = { skip: process.getuid?.() === 0 ? 'Guest runners require a non-root user' : false }

test('uses prepared dependencies, forwards branches, and removes only its checkout', nonRoot, t => {
  const { home, run } = fixture(t)
  const output = join(home, 'results with spaces')
  const result = run(['--frontend-branch', 'feat/web', '--output-dir', output,
    '--sandbox-branch', 'feat/tests', '--backend-branch', 'feat/backend'])
  assert.equal(result.status, 0, result.stdout + result.stderr)
  assert.deepEqual(readFileSync(join(home, 'guest-args'), 'utf8').trim().split('\n'), [
    '--backend-branch', 'feat/backend', '--output-dir', `${output}/guest`, '--frontend-branch', 'feat/web',
  ])
  assert.ok(readFileSync(join(home, 'git-args'), 'utf8').includes('\nfeat/tests\n'))
  assert.equal(existsSync(readFileSync(join(home, 'checkout-path'), 'utf8').trim()), false)
  assert.equal(existsSync(join(home, 'install-attempt')), false)
  assert.equal(readFileSync(join(output, 'image-versions.txt'), 'utf8'), 'fixture image versions\n')
  assert.ok(existsSync(join(home, 'remote/package.json')))
})

test('preserves the guest failure status and logs while cleaning its checkout', nonRoot, t => {
  const { home, run } = fixture(t)
  const output = join(home, 'failed-run')
  const result = run(['--output-dir', output], { GUEST_STATUS: '7' })
  assert.equal(result.status, 7, result.stdout + result.stderr)
  assert.match(readFileSync(join(output, 'checkout.log'), 'utf8'), /exit status: 7/)
  assert.equal(existsSync(readFileSync(join(home, 'checkout-path'), 'utf8').trim()), false)
})

test('rejects a changed dependency manifest rather than installing at runtime', nonRoot, t => {
  const { home, remote, run } = fixture(t)
  writeFileSync(join(remote, 'package-lock.json'), '{"changed":true}\n')
  const result = run(['--output-dir', 'missing-cache'])
  assert.equal(result.status, 1, result.stdout + result.stderr)
  assert.match(result.stdout, /Missing prepared dependencies/)
  assert.equal(existsSync(join(home, 'install-attempt')), false)
  assert.equal(existsSync(join(home, 'guest-args')), false)
  assert.equal(existsSync(dirname(readFileSync(join(home, 'clone-path'), 'utf8').trim())), false)
})

test('rejects dependencies that have not passed image preparation', nonRoot, t => {
  const { cache, run } = fixture(t)
  rmSync(join(cache, 'ready'))
  const result = run()
  assert.equal(result.status, 1, result.stdout + result.stderr)
  assert.match(result.stdout, /Missing prepared dependencies/)
})

test('never overwrites an existing artifact directory', nonRoot, t => {
  const { home, run } = fixture(t)
  const output = join(home, 'existing')
  mkdirSync(output)
  writeFileSync(join(output, 'checkout.log'), 'keep this log')
  const result = run(['--output-dir', output])
  assert.notEqual(result.status, 0)
  assert.equal(readFileSync(join(output, 'checkout.log'), 'utf8'), 'keep this log')
  assert.equal(existsSync(join(home, 'git-args')), false)
})

test('keeps clone failure evidence and removes the private work directory', nonRoot, t => {
  const { home, run } = fixture(t)
  const result = run(['--output-dir', 'clone-failure'], { CLONE_STATUS: '23' })
  assert.equal(result.status, 23, result.stdout + result.stderr)
  assert.match(readFileSync(join(home, 'clone-failure/checkout.log'), 'utf8'), /exit status: 23/)
  assert.equal(existsSync(dirname(readFileSync(join(home, 'clone-path'), 'utf8').trim())), false)
})

test('help and malformed arguments do not start a checkout', t => {
  const { home, run } = fixture(t)
  for (const args of [['--help'], ['--backend-branch', 'feat/test', '-h']]) {
    const result = run(args)
    assert.equal(result.status, 0, result.stdout + result.stderr)
    assert.match(result.stdout, /Usage:/)
  }
  for (const args of [['--output-dir'], ['--output-dir', ''], ['--output-dir', '--help'], ['--unknown']]) {
    const result = run(args)
    assert.equal(result.status, 2, result.stdout + result.stderr)
  }
  assert.equal(existsSync(join(home, 'git-args')), false)
})
