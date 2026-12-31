import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

const nonRoot = { skip: process.getuid?.() === 0 ? 'Guest runners require a non-root user' : false }

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'pulse-guest-test-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const root = join(home, 'sandbox')
  const bin = join(home, 'bin')
  mkdirSync(join(root, 'scripts'), { recursive: true })
  mkdirSync(join(root, 'e2e'))
  mkdirSync(join(root, 'node_modules/@playwright/test'), { recursive: true })
  mkdirSync(bin)
  copyFileSync(new URL('./run-guest.sh', import.meta.url), join(root, 'scripts/run-guest.sh'))
  for (const file of ['package.json', 'package-lock.json', 'playwright.config.ts', 'e2e/fixture.ts', 'node_modules/@playwright/test/cli.js']) {
    writeFileSync(join(root, file), '{}\n')
  }
  const realGit = spawnSync('bash', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim()
  const env = {
    ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}`, REAL_GIT: realGit,
    GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null',
    GIT_AUTHOR_NAME: 'E2E fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
    GIT_COMMITTER_NAME: 'E2E fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
  }
  const git = (cwd, ...args) => {
    const result = spawnSync(realGit, args, { cwd, env, encoding: 'utf8' })
    assert.equal(result.status, 0, result.stdout + result.stderr)
    return result.stdout.trim()
  }
  const repository = (name, files) => {
    const path = join(home, `${name} source`)
    mkdirSync(path)
    for (const [file, contents] of Object.entries(files)) {
      mkdirSync(join(path, file, '..'), { recursive: true })
      writeFileSync(join(path, file), contents)
    }
    git(path, 'init', '--initial-branch=master')
    git(path, 'add', '.')
    git(path, 'commit', '-m', `${name} fixture`)
    const commit = git(path, 'rev-parse', 'HEAD')
    const bundle = join(home, `${name} source.bundle`)
    git(path, 'bundle', 'create', bundle, 'HEAD')
    return { path, bundle, commit }
  }
  const backend = repository('backend', { 'input.txt': 'committed backend', '_GUI/web/dist/old.js': 'bundled asset' })
  const frontend = repository('frontend', { 'input.txt': 'committed frontend' })
  env.REMOTE_BACKEND = backend.path
  env.REMOTE_FRONTEND = frontend.path
  const stubs = {
    git: `#!/usr/bin/env bash
set -euo pipefail
if [[ $1 == clone && $2 == --single-branch ]]; then
  printf '%s %s\n' "$6" "$4" >> "$HOME/network-clones"
  case $6 in
    https://github.com/undg/pulse-remote.git) SOURCE=$REMOTE_BACKEND ;;
    https://github.com/undg/pulse-remote-web.git) SOURCE=$REMOTE_FRONTEND ;;
    *) exit 98 ;;
  esac
  exec "$REAL_GIT" clone --single-branch --branch "$4" -- "$SOURCE" "$7"
fi
exec "$REAL_GIT" "$@"
`,
    node: `#!/usr/bin/env bash
set -euo pipefail
case $1 in
  scripts/check-browser.mjs) touch "$HOME/preflight" ;;
  node_modules/@playwright/test/cli.js)
    [[ $2 == test && -f $PULSE_REMOTE_BINARY ]]
    touch "$PULSE_E2E_RUN_DIR/tests-started"
    exit "\${TEST_STATUS:-0}"
    ;;
  *) exit 99 ;;
esac
`,
    pnpm: `#!/usr/bin/env bash
set -euo pipefail
printf '%s\n' "$*" >> "$PULSE_E2E_RUN_DIR/frontend-build.log"
case $1 in
  install) [[ $2 == --frozen-lockfile ]] ;;
  build)
    [[ \${FRONTEND_STATUS:-0} == 0 ]] || exit "$FRONTEND_STATUS"
    mkdir dist; cp input.txt dist/new.js
    ;;
  *) exit 99 ;;
esac
`,
    make: `#!/usr/bin/env bash
set -euo pipefail
[[ $1 == build && $GOTOOLCHAIN == local && $GOMAXPROCS == 2 && $GOFLAGS == -p=2 ]]
[[ \${MAKE_STATUS:-0} == 0 ]] || exit "$MAKE_STATUS"
cp input.txt "$PULSE_E2E_RUN_DIR/backend-input-used.txt"
cp -r _GUI/web/dist "$PULSE_E2E_RUN_DIR/built-assets"
mkdir -p build/bin
touch build/bin/pulse-remote-server
`,
  }
  for (const name of ['go', 'npm', 'pactl', 'paplay', 'chromium']) {
    stubs[name] = '#!/usr/bin/env bash\nprintf unexpected > "$HOME/unexpected-install-or-tool"\nexit 99\n'
  }
  for (const [name, contents] of Object.entries(stubs)) writeFileSync(join(bin, name), contents, { mode: 0o755 })
  const output = join(home, 'results')
  return {
    home, root, backend, frontend, output, git,
    run: (args = [], overrides = {}) => spawnSync('bash', [join(root, 'scripts/run-guest.sh'), '--output-dir', output, ...args], {
      cwd: home, env: { ...env, ...overrides }, encoding: 'utf8', timeout: 10_000,
    }),
  }
}

test('builds exact local BE/FE bundle commits, replaces stale assets and preserves dirty sources', nonRoot, t => {
  const { home, backend, frontend, output, git, run } = fixture(t)
  for (const source of [backend, frontend]) {
    writeFileSync(join(source.path, 'input.txt'), 'staged input')
    git(source.path, 'add', 'input.txt')
    writeFileSync(join(source.path, 'input.txt'), 'unstaged input')
    writeFileSync(join(source.path, 'untracked.txt'), 'keep this file')
  }
  const result = run(['--backend-bundle', 'backend source.bundle', '--backend-commit', backend.commit,
    '--frontend-bundle', 'frontend source.bundle', '--frontend-commit', frontend.commit])
  assert.equal(result.status, 0, result.stdout + result.stderr)
  assert.deepEqual(readdirSync(join(output, 'built-assets')), ['new.js'])
  assert.equal(readFileSync(join(output, 'built-assets/new.js'), 'utf8'), 'committed frontend')
  assert.equal(readFileSync(join(output, 'backend-input-used.txt'), 'utf8'), 'committed backend')
  for (const [name, source] of [['backend', backend], ['frontend', frontend]]) {
    assert.equal(readFileSync(join(output, `${name}-commit.txt`), 'utf8').trim(), source.commit)
    assert.match(readFileSync(join(output, `${name}-source.txt`), 'utf8'), /host-provided Git bundle/)
    assert.ok(existsSync(join(output, `${name}-bundle.sha256`)))
    assert.equal(existsSync(join(output, `${name}-branch.txt`)), false)
    assert.equal(readFileSync(join(source.path, 'input.txt'), 'utf8'), 'unstaged input')
    assert.equal(git(source.path, 'show', ':input.txt'), 'staged input')
    assert.equal(git(source.path, 'rev-parse', 'HEAD'), source.commit)
    assert.ok(existsSync(join(source.path, 'untracked.txt')))
  }
  assert.equal(readFileSync(join(output, 'frontend-build.log'), 'utf8'), 'install --frozen-lockfile\nbuild\n')
  assert.equal(existsSync(join(home, 'network-clones')), false)
  assert.equal(existsSync(join(home, 'unexpected-install-or-tool')), false)
  assert.ok(existsSync(join(backend.path, '_GUI/web/dist/old.js')))
  assert.equal(existsSync(join(frontend.path, 'dist')), false)
  assert.equal(readdirSync(output).some(name => name.startsWith('work.')), false)
})

test('keeps GitHub defaults, bundled UI and independently mixed source selections', nonRoot, async t => {
  for (const mode of ['github-bundled', 'local-bundled', 'github-frontend', 'local-be-github-fe', 'github-be-local-fe']) {
    await t.test(mode, t => {
      const { home, backend, frontend, output, run } = fixture(t)
      const localBackend = mode === 'local-bundled' || mode === 'local-be-github-fe'
      const localFrontend = mode === 'github-be-local-fe'
      const override = !mode.endsWith('bundled')
      const args = []
      if (localBackend) args.push('--backend-bundle', backend.bundle, '--backend-commit', backend.commit)
      if (localFrontend) args.push('--frontend-bundle', frontend.bundle, '--frontend-commit', frontend.commit)
      else if (override) args.push('--frontend-branch', 'master')
      const result = run(args)
      assert.equal(result.status, 0, result.stdout + result.stderr)
      const expected = []
      if (!localBackend) expected.push('https://github.com/undg/pulse-remote.git master')
      if (override && !localFrontend) expected.push('https://github.com/undg/pulse-remote-web.git master')
      const fetched = existsSync(join(home, 'network-clones')) ? readFileSync(join(home, 'network-clones'), 'utf8').trim().split('\n') : []
      assert.deepEqual(fetched, expected)
      assert.deepEqual(readdirSync(join(output, 'built-assets')), [override ? 'new.js' : 'old.js'])
      assert.equal(readFileSync(join(output, 'backend-commit.txt'), 'utf8').trim(), backend.commit)
      if (override) assert.equal(readFileSync(join(output, 'frontend-commit.txt'), 'utf8').trim(), frontend.commit)
      else assert.match(readFileSync(join(output, 'frontend-commit.txt'), 'utf8'), new RegExp(backend.commit))
      assert.equal(existsSync(join(output, 'frontend-build.log')), override)
    })
  }
})

test('bundle failures preserve diagnostics and never fall back or start builds/tests', nonRoot, async t => {
  for (const [name, failure] of [['backend', 'corrupt'], ['backend', 'absent commit'], ['frontend', 'corrupt'], ['frontend', 'absent commit']]) {
    await t.test(`${name}: ${failure}`, t => {
      const context = fixture(t)
      const { home, backend, frontend, output, run } = context
      const source = context[name]
      if (failure === 'corrupt') writeFileSync(source.bundle, 'not a bundle')
      const args = ['--backend-bundle', backend.bundle, '--backend-commit', name === 'backend' && failure === 'absent commit' ? '0'.repeat(40) : backend.commit]
      if (name === 'frontend') args.push('--frontend-bundle', frontend.bundle, '--frontend-commit', failure === 'absent commit' ? '0'.repeat(40) : frontend.commit)
      const result = run(args)
      assert.equal(result.status, 128, result.stdout + result.stderr)
      assert.match(readFileSync(join(output, 'run.log'), 'utf8'), /Run exit status: 128/)
      assert.equal(readFileSync(join(output, `${name}-requested-commit.txt`), 'utf8').trim(), failure === 'absent commit' ? '0'.repeat(40) : source.commit)
      assert.equal(existsSync(join(output, 'tests-started')), false)
      assert.equal(existsSync(join(output, 'backend-input-used.txt')), false)
      assert.equal(existsSync(join(home, 'network-clones')), false)
      assert.equal(readdirSync(output).some(file => file.startsWith('work.')), false)
    })
  }
})

test('frontend/backend build failures preserve verified provenance without starting tests', nonRoot, async t => {
  for (const [name, overrides, status] of [['frontend', { FRONTEND_STATUS: '13' }, 13], ['backend', { MAKE_STATUS: '23' }, 23]]) {
    await t.test(name, t => {
      const { backend, frontend, output, run } = fixture(t)
      const result = run(['--backend-bundle', backend.bundle, '--backend-commit', backend.commit,
        '--frontend-bundle', frontend.bundle, '--frontend-commit', frontend.commit], overrides)
      assert.equal(result.status, status, result.stdout + result.stderr)
      assert.equal(readFileSync(join(output, 'backend-commit.txt'), 'utf8').trim(), backend.commit)
      assert.equal(readFileSync(join(output, 'frontend-commit.txt'), 'utf8').trim(), frontend.commit)
      assert.equal(existsSync(join(output, 'tests-started')), false)
      assert.equal(readdirSync(output).some(file => file.startsWith('work.')), false)
    })
  }
})

test('retains build provenance and test failure status while removing private checkouts', nonRoot, t => {
  const { backend, output, run } = fixture(t)
  const result = run(['--backend-bundle', backend.bundle, '--backend-commit', backend.commit], { TEST_STATUS: '7' })
  assert.equal(result.status, 7, result.stdout + result.stderr)
  assert.equal(readFileSync(join(output, 'backend-commit.txt'), 'utf8').trim(), backend.commit)
  assert.match(readFileSync(join(output, 'run.log'), 'utf8'), /Run exit status: 7/)
  assert.ok(existsSync(join(output, 'tests-started')))
  assert.equal(readdirSync(output).some(file => file.startsWith('work.')), false)
})

test('help bypasses runtime prerequisites and invalid bundle options fail before preflight', nonRoot, t => {
  const { home, backend, run } = fixture(t)
  const help = run(['--backend-bundle', '/missing', '--help'])
  assert.equal(help.status, 0, help.stdout + help.stderr)
  for (const name of ['backend', 'frontend']) {
    for (const args of [
      [`--${name}-bundle`, backend.bundle], [`--${name}-commit`, backend.commit],
      [`--${name}-bundle`, backend.bundle, `--${name}-commit`, 'bad'],
      [`--${name}-branch`, 'master', `--${name}-bundle`, backend.bundle, `--${name}-commit`, backend.commit],
      [`--${name}-bundle`, backend.bundle, `--${name}-commit`, backend.commit, `--${name}-branch`, 'master'],
      [`--${name}-bundle`], [`--${name}-bundle`, ''],
    ]) {
      const result = run(args)
      assert.equal(result.status, 2, result.stdout + result.stderr)
    }
  }
  assert.equal(existsSync(join(home, 'preflight')), false)
})
