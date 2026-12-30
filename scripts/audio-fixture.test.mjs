import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { AudioFixture } from '../e2e/audio.ts'

test('fixture starts on A even when playback defaults to B and name-based movement is ineffective', { timeout: 15_000 }, async t => {
  const directory = mkdtempSync(join(tmpdir(), 'pulse-audio-fixture-'))
  const bin = join(directory, 'bin')
  const stateFile = join(directory, 'state.json')
  const commandsFile = join(directory, 'commands.jsonl')
  mkdirSync(bin)
  writeFileSync(stateFile, JSON.stringify({ streams: [] }))
  const stateHelpers = `
const fs = require('node:fs')
const stateFile = ${JSON.stringify(stateFile)}
const read = () => JSON.parse(fs.readFileSync(stateFile, 'utf8'))
const save = state => {
  fs.writeFileSync(stateFile + '.tmp', JSON.stringify(state))
  fs.renameSync(stateFile + '.tmp', stateFile)
}
`
  writeFileSync(join(bin, 'paplay'), `#!/usr/bin/env node
${stateHelpers}
const name = process.argv.find(arg => arg.startsWith('--client-name=')).slice('--client-name='.length)
process.on('SIGTERM', () => { save({ streams: [] }); process.exit(0) })
save({ streams: [{ index: 73, sink: 63, properties: { 'application.name': name } }] })
setInterval(() => {}, 1000)
`, { mode: 0o755 })
  writeFileSync(join(bin, 'pactl'), `#!/usr/bin/env node
${stateHelpers}
const args = process.argv.slice(2)
fs.appendFileSync(${JSON.stringify(commandsFile)}, JSON.stringify(args) + '\\n')
if (args[0] === '--format=json' && args[1] === 'list') {
  const result = args[2] === 'sinks'
    ? [{ index: 53, name: 'e2e-output-a' }, { index: 63, name: 'e2e-output-b' }]
    : read().streams
  console.log(JSON.stringify(result))
} else if (args[0] === 'move-sink-input') {
  // Match the observed boundary: names return success without changing routing.
  if (args[2] === '53') save({ streams: read().streams.map(stream => ({ ...stream, sink: 53 })) })
} else if (!['set-sink-input-volume', 'set-sink-input-mute'].includes(args[0])) {
  process.exit(99)
}
`, { mode: 0o755 })
  const originalPath = process.env.PATH
  process.env.PATH = `${bin}:${originalPath}`
  const audio = new AudioFixture()
  t.after(async () => {
    try {
      await audio.cleanup()
      assert.deepEqual(JSON.parse(readFileSync(stateFile, 'utf8')).streams, [])
    } finally {
      process.env.PATH = originalPath
      rmSync(directory, { recursive: true, force: true })
    }
  })

  await audio.start(audio.appA)

  assert.equal((await audio.stream(audio.appA)).sink, 53)
  const moves = readFileSync(commandsFile, 'utf8').trim().split('\n').map(line => JSON.parse(line))
    .filter(args => args[0] === 'move-sink-input')
  assert.deepEqual(moves, [['move-sink-input', '73', '53']])
})
