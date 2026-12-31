import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const script = fileURLToPath(new URL('./run-checkout.sh', import.meta.url))

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'pulse-checkout-test-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const source = join(home, 'source')
  const bin = join(home, 'bin')
  const temporary = join(home, 'temporary')
  const bundle = join(home, 'committed tests.bundle')
  mkdirSync(join(source, 'scripts'), { recursive: true })
  mkdirSync(join(source, 'e2e'))
  mkdirSync(bin)
  mkdirSync(temporary)
  const env = {
    ...process.env, HOME: home, TMPDIR: temporary, PATH: `${bin}:${process.env.PATH}`,
    GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null',
    GIT_AUTHOR_NAME: 'E2E fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
    GIT_COMMITTER_NAME: 'E2E fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
  }
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd: source, env, encoding: 'utf8' })
    assert.equal(result.status, 0, result.stdout + result.stderr)
    return result.stdout.trim()
  }
  for (const name of ['package.json', 'package-lock.json']) writeFileSync(join(source, name), '{}\n')
  writeFileSync(join(source, 'e2e/input.txt'), 'committed test input')
  writeFileSync(join(source, 'scripts/run-guest.sh'), `#!/usr/bin/env bash
set -euo pipefail
[[ -L node_modules && -f node_modules/@playwright/test/cli.js ]]
printf '%s\\n' "$@" > "$HOME/guest-args"
printf '%s\\n' "$PWD" > "$HOME/checkout-path"
cp e2e/input.txt "$HOME/test-input-used"
exit "${'${GUEST_STATUS:-0}'}"
`)
  writeFileSync(join(bin, 'npm'), '#!/usr/bin/env bash\nprintf attempted > "$HOME/install-attempt"\nexit 99\n', { mode: 0o755 })
  git('init', '--initial-branch=master')
  let commit
  const rebundle = () => {
    git('add', '.')
    git('commit', '-m', 'fixture inputs')
    commit = git('rev-parse', 'HEAD')
    git('bundle', 'create', bundle, 'HEAD')
  }
  rebundle()
  const hash = text => createHash('sha256').update(text).digest('hex')
  const key = hash(['package.json', 'package-lock.json']
    .map(name => `${hash(readFileSync(join(source, name)))}  ${name}\n`).join(''))
  const cache = join(home, '.local/share/pulse-remote-e2e', key)
  mkdirSync(join(cache, 'node_modules/@playwright/test'), { recursive: true })
  writeFileSync(join(cache, 'node_modules/@playwright/test/cli.js'), '')
  writeFileSync(join(cache, 'image-versions.txt'), 'fixture image versions\n')
  writeFileSync(join(cache, 'ready'), '')
  return {
    home, cache, source, bundle, temporary, rebundle,
    get commit() { return commit },
    run: (args = [], overrides = {}) => spawnSync('bash', [script,
      '--sandbox-bundle', bundle, '--sandbox-commit', commit, ...args], {
      cwd: home, encoding: 'utf8', env: { ...env, ...overrides }, timeout: 10_000,
    }),
  }
}

const nonRoot = { skip: process.getuid?.() === 0 ? 'Guest runners require a non-root user' : false }

test('uses the exact committed bundle, excludes dirty files, and reuses prepared dependencies', nonRoot, t => {
  const context = fixture(t)
  const { home, source, temporary, run } = context
  writeFileSync(join(source, 'e2e/input.txt'), 'uncommitted change')
  const output = join(home, 'results with spaces')
  const result = run(['--frontend-branch', 'feat/web', '--output-dir', output, '--backend-branch', 'feat/backend'])
  assert.equal(result.status, 0, result.stdout + result.stderr)
  assert.deepEqual(readFileSync(join(home, 'guest-args'), 'utf8').trim().split('\n'), [
    '--backend-branch', 'feat/backend', '--output-dir', `${output}/guest`, '--frontend-branch', 'feat/web',
  ])
  assert.equal(readFileSync(join(home, 'test-input-used'), 'utf8'), 'committed test input')
  assert.equal(readFileSync(join(output, 'sandbox-commit.txt'), 'utf8').trim(), context.commit)
  assert.deepEqual(readdirSync(temporary), [])
  assert.equal(existsSync(join(home, 'install-attempt')), false)
  assert.equal(readFileSync(join(output, 'image-versions.txt'), 'utf8'), 'fixture image versions\n')
  assert.equal(readFileSync(join(source, 'e2e/input.txt'), 'utf8'), 'uncommitted change')
})

test('forwards local application bundles as absolute paths across the sandbox checkout', nonRoot, t => {
  const context = fixture(t)
  const { home, run, bundle, commit } = context
  writeFileSync(join(home, 'backend source.bundle'), readFileSync(bundle))
  writeFileSync(join(home, 'frontend source.bundle'), readFileSync(bundle))
  const result = run(['--backend-bundle', 'backend source.bundle', '--backend-commit', commit,
    '--frontend-bundle', 'frontend source.bundle', '--frontend-commit', commit, '--output-dir', 'local-run'])
  assert.equal(result.status, 0, result.stdout + result.stderr)
  assert.deepEqual(readFileSync(join(home, 'guest-args'), 'utf8').trim().split('\n'), [
    '--backend-bundle', join(home, 'backend source.bundle'), '--backend-commit', commit,
    '--output-dir', join(home, 'local-run/guest'),
    '--frontend-bundle', join(home, 'frontend source.bundle'), '--frontend-commit', commit,
  ])
})

test('rejects incomplete or conflicting application bundle options rather than falling back to GitHub', nonRoot, t => {
  const { home, run, bundle, commit } = fixture(t)
  for (const name of ['backend', 'frontend']) {
    for (const args of [
      [`--${name}-bundle`, bundle], [`--${name}-commit`, commit],
      [`--${name}-bundle`, bundle, `--${name}-commit`, 'bad-commit'],
      [`--${name}-branch`, 'master', `--${name}-bundle`, bundle, `--${name}-commit`, commit],
      [`--${name}-bundle`, bundle, `--${name}-commit`, commit, `--${name}-branch`, 'master'],
    ]) {
      const result = run(args)
      assert.equal(result.status, 2, result.stdout + result.stderr)
    }
  }
  assert.equal(existsSync(join(home, 'guest-args')), false)
})

test('preserves guest failure status and logs while cleaning its checkout', nonRoot, t => {
  const { home, temporary, run } = fixture(t)
  const output = join(home, 'failed-run')
  const result = run(['--output-dir', output], { GUEST_STATUS: '7' })
  assert.equal(result.status, 7, result.stdout + result.stderr)
  assert.match(readFileSync(join(output, 'checkout.log'), 'utf8'), /exit status: 7/)
  assert.deepEqual(readdirSync(temporary), [])
})

test('rejects changed committed dependencies rather than installing at runtime', nonRoot, t => {
  const { home, source, temporary, rebundle, run } = fixture(t)
  writeFileSync(join(source, 'package-lock.json'), '{"changed":true}\n')
  rebundle()
  const result = run(['--output-dir', 'missing-cache'])
  assert.equal(result.status, 1, result.stdout + result.stderr)
  assert.match(result.stdout, /Missing prepared dependencies/)
  assert.equal(existsSync(join(home, 'install-attempt')), false)
  assert.equal(existsSync(join(home, 'guest-args')), false)
  assert.deepEqual(readdirSync(temporary), [])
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
  assert.equal(existsSync(join(home, 'guest-args')), false)
})

test('rejects a commit absent from the bundle before guest execution', nonRoot, t => {
  const { home, temporary, run } = fixture(t)
  const result = run(['--output-dir', 'wrong-commit', '--sandbox-commit', '0'.repeat(40)])
  assert.equal(result.status, 128, result.stdout + result.stderr)
  assert.equal(existsSync(join(home, 'guest-args')), false)
  assert.match(readFileSync(join(home, 'wrong-commit/checkout.log'), 'utf8'), /exit status: 128/)
  assert.deepEqual(readdirSync(temporary), [])
})

test('corrupt bundle failure retains evidence and removes its private checkout', nonRoot, t => {
  const { home, bundle, temporary, run } = fixture(t)
  writeFileSync(bundle, 'not a Git bundle')
  const result = run(['--output-dir', 'corrupt-bundle'])
  assert.equal(result.status, 128, result.stdout + result.stderr)
  assert.match(readFileSync(join(home, 'corrupt-bundle/checkout.log'), 'utf8'), /exit status: 128/)
  assert.deepEqual(readdirSync(temporary), [])
})

test('help and malformed arguments do not start a checkout', t => {
  const { home, run } = fixture(t)
  for (const args of [['--help'], ['--backend-branch', 'feat/test', '-h']]) {
    const result = run(args)
    assert.equal(result.status, 0, result.stdout + result.stderr)
    assert.match(result.stdout, /Usage:/)
  }
  for (const args of [['--output-dir'], ['--output-dir', ''], ['--sandbox-bundle', '--help'], ['--unknown']]) {
    const result = run(args)
    assert.equal(result.status, 2, result.stdout + result.stderr)
  }
  assert.equal(existsSync(join(home, 'guest-args')), false)
})
