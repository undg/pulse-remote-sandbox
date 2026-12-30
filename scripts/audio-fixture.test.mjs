import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { AudioFixture } from '../e2e/audio.ts'

test('fixture declares A at creation instead of repairing a restored B route afterward', { timeout: 15_000 }, async t => {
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
const sink = process.argv.includes('--device=e2e-output-a') ? 53 : 63
save({ streams: [{ index: 73, sink, properties: { 'application.name': name } }] })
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
  // Early moves can return success without changing routing, even by index.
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
  assert.deepEqual(moves, [])
})

test('setup establishes output volumes after stream startup changes the sink state', { timeout: 20_000 }, async t => {
  const directory = mkdtempSync(join(tmpdir(), 'pulse-audio-baseline-'))
  const bin = join(directory, 'bin')
  const stateFile = join(directory, 'state.json')
  mkdirSync(bin)
  writeFileSync(stateFile, JSON.stringify({ sinks: [], streams: [] }))
  const stateHelpers = `
const fs = require('node:fs')
const stateFile = ${JSON.stringify(stateFile)}
const read = () => JSON.parse(fs.readFileSync(stateFile, 'utf8'))
const channels = value => ({ left: { value }, right: { value } })
const save = state => {
  fs.writeFileSync(stateFile + '.tmp', JSON.stringify(state))
  fs.renameSync(stateFile + '.tmp', stateFile)
}
`
  writeFileSync(join(bin, 'paplay'), `#!/usr/bin/env node
${stateHelpers}
const name = process.argv.find(arg => arg.startsWith('--client-name=')).slice('--client-name='.length)
const index = name.endsWith('A') ? 73 : 74
process.on('SIGTERM', () => {
  const state = read()
  state.streams = state.streams.filter(stream => stream.index !== index)
  save(state)
  process.exit(0)
})
const state = read()
state.streams.push({ index, sink: 53, volume: channels(32768), mute: false, properties: { 'application.name': name } })
// Reproduce a late 51% sink baseline becoming visible as playback starts.
state.sinks.find(sink => sink.index === 53).volume = channels(33423)
save(state)
setInterval(() => {}, 1000)
`, { mode: 0o755 })
  writeFileSync(join(bin, 'pactl'), `#!/usr/bin/env node
${stateHelpers}
const args = process.argv.slice(2)
const state = read()
if (args[0] === 'info') {
  console.log('Server Name: PulseAudio (on PipeWire)')
} else if (args[0] === 'load-module') {
  const name = args.find(arg => arg.startsWith('sink_name=')).slice('sink_name='.length)
  const index = name.endsWith('a') ? 53 : 63
  const description = args.find(arg => arg.startsWith('sink_properties=')).split('device.description=')[1]
  state.sinks.push({ index, name, description, volume: channels(65536), mute: false })
  save(state)
  console.log(index)
} else if (args[0] === 'unload-module') {
  state.sinks = state.sinks.filter(sink => String(sink.index) !== args[1])
  save(state)
} else if (args[0] === '--format=json' && args[1] === 'list') {
  console.log(JSON.stringify(args[2] === 'sinks' ? state.sinks : state.streams))
} else if (['set-sink-volume', 'set-sink-mute', 'set-sink-input-volume', 'set-sink-input-mute'].includes(args[0])) {
  const items = args[0].startsWith('set-sink-input-') ? state.streams : state.sinks
  const item = items.find(item => item.name === args[1] || String(item.index) === args[1])
  if (!item) process.exit(99)
  if (args[0].endsWith('-volume')) item.volume = channels(Math.round(parseFloat(args[2]) * 65536 / 100))
  else item.mute = args[2] === '1'
  save(state)
} else {
  process.exit(99)
}
`, { mode: 0o755 })
  const originalPath = process.env.PATH
  process.env.PATH = `${bin}:${originalPath}`
  const audio = new AudioFixture()
  t.after(async () => {
    try {
      await audio.cleanup()
      assert.deepEqual(JSON.parse(readFileSync(stateFile, 'utf8')), { sinks: [], streams: [] })
    } finally {
      process.env.PATH = originalPath
      rmSync(directory, { recursive: true, force: true })
    }
  })

  await audio.setup()

  const state = JSON.parse(readFileSync(stateFile, 'utf8'))
  for (const sink of state.sinks) {
    assert.deepEqual(Object.values(sink.volume).map(channel => channel.value), [32768, 32768])
    assert.equal(sink.mute, false)
  }
  assert.deepEqual(state.streams.map(stream => stream.sink), [53, 53])
})
