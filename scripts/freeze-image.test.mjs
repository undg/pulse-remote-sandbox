import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const script = fileURLToPath(new URL('./freeze-image.sh', import.meta.url))

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'pulse-freeze-test-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  mkdirSync(join(home, 'bin'))
  const source = join(home, 'prepared overlay.qcow2')
  const output = join(home, 'new golden.qcow2')
  writeFileSync(source, 'original overlay')
  writeFileSync(join(home, 'bin/qemu-img'), `#!/usr/bin/env bash
set -euo pipefail
printf '%s\\n' "$*" >> "$HOME/qemu-calls"
case $1 in
  check)
    [[ ${'${CHECK_STATUS:-0}'} == 0 ]] || exit "$CHECK_STATUS"
    ;;
  convert)
    printf 'flattened fixture' > "${'${@: -1}'}"
    [[ ${'${CONVERT_STATUS:-0}'} == 0 ]] || exit "$CONVERT_STATUS"
    if [[ -n ${'${RACE_OUTPUT:-}'} ]]; then printf 'concurrent user file' > "$RACE_OUTPUT"; fi
    if [[ -n ${'${RACE_DIR:-}'} ]]; then mkdir -- "$RACE_DIR"; fi
    ;;
  info) printf 'fixture metadata\\n' ;;
  *) exit 99 ;;
esac
`, { mode: 0o755 })
  return {
    home, source, output,
    run: (env = {}, args = ['--source', source, '--output', output]) => spawnSync('bash', [script, ...args], {
      cwd: home,
      env: { ...process.env, HOME: home, PATH: `${home}/bin:${process.env.PATH}`, ...env },
      encoding: 'utf8', timeout: 10_000,
    }),
  }
}

test('publishes a new read-only image without changing its source', t => {
  const { home, source, output, run } = fixture(t)
  const result = run()
  assert.equal(result.status, 0, result.stdout + result.stderr)
  assert.equal(readFileSync(source, 'utf8'), 'original overlay')
  assert.equal(readFileSync(output, 'utf8'), 'flattened fixture')
  assert.equal(statSync(output).mode & 0o777, 0o444)
  assert.equal(readdirSync(home).some(name => name.startsWith('.e2e-base.')), false)
  assert.match(readFileSync(join(home, 'qemu-calls'), 'utf8'), /convert -f qcow2 -O qcow2/)
})

test('refuses existing output before invoking image tools', t => {
  const { home, source, output, run } = fixture(t)
  writeFileSync(output, 'existing user image')
  const result = run()
  assert.equal(result.status, 1, result.stdout + result.stderr)
  assert.equal(readFileSync(output, 'utf8'), 'existing user image')
  assert.equal(readFileSync(source, 'utf8'), 'original overlay')
  assert.equal(existsSync(join(home, 'qemu-calls')), false)
})

test('failed source checks never create an output or change the source', t => {
  const { source, output, run } = fixture(t)
  const result = run({ CHECK_STATUS: '16' })
  assert.equal(result.status, 16, result.stdout + result.stderr)
  assert.equal(existsSync(output), false)
  assert.equal(readFileSync(source, 'utf8'), 'original overlay')
})

test('conversion failure removes only its partial output', t => {
  const { home, source, output, run } = fixture(t)
  const result = run({ CONVERT_STATUS: '17' })
  assert.equal(result.status, 17, result.stdout + result.stderr)
  assert.equal(existsSync(output), false)
  assert.equal(readFileSync(source, 'utf8'), 'original overlay')
  assert.equal(readdirSync(home).some(name => name.startsWith('.e2e-base.')), false)
})

test('an output created during conversion is never overwritten', t => {
  const { home, source, output, run } = fixture(t)
  const result = run({ RACE_OUTPUT: output })
  assert.notEqual(result.status, 0, result.stdout + result.stderr)
  assert.equal(readFileSync(output, 'utf8'), 'concurrent user file')
  assert.equal(readFileSync(source, 'utf8'), 'original overlay')
  assert.equal(readdirSync(home).some(name => name.startsWith('.e2e-base.')), false)
})

test('an output directory created during conversion is left untouched', t => {
  const { output, run } = fixture(t)
  const result = run({ RACE_DIR: output })
  assert.notEqual(result.status, 0, result.stdout + result.stderr)
  assert.deepEqual(readdirSync(output), [])
})

test('help and invalid arguments have no image side effects', t => {
  const { home, run } = fixture(t)
  assert.equal(run({}, ['--help']).status, 0)
  for (const args of [[], ['--source'], ['--output', ''], ['--source', '--help'], ['--unknown']]) {
    assert.equal(run({}, args).status, 2)
  }
  assert.equal(existsSync(join(home, 'qemu-calls')), false)
})
