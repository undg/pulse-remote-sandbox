import { execFileSync } from 'node:child_process'
import { expect } from '@playwright/test'
import { AudioFixture, pactl } from '../e2e/audio.ts'

// Diagnose the adapter and session-policy boundary without the application.
// Native metadata is a diagnostic only, never a replacement for the UI test.
const audio = new AudioFixture()
try {
  await audio.setup()
  const target = await audio.sink(audio.outputB.name)
  const stream = await audio.stream(audio.appA)
  console.log('Routing inputs:', JSON.stringify({
    stream: stream.index,
    node: stream.properties['object.id'],
    from: stream.sink,
    target: target.index,
    targetName: target.name,
  }))

  async function attempt(label, move) {
    console.log(`\n${label}`)
    try {
      await move()
      await expect.poll(async () => (await audio.stream(audio.appA)).sink, {
        timeout: 3_000,
      }).toBe(target.index)
      console.log('Actual route reached output B.')
      return true
    } catch (error) {
      console.log(`Actual sink: ${(await audio.stream(audio.appA)).sink}; expected: ${target.index}`)
      console.log(error.message.split('\n')[0])
      return false
    } finally {
      console.log(execFileSync('pw-metadata', ['-n', 'default'], {
        encoding: 'utf8', timeout: 5_000,
      }))
    }
  }

  const byName = await attempt('pactl move by sink name', () =>
    pactl('move-sink-input', String(stream.index), target.name))
  if (byName) {
    console.log('Direct CLI routing passed.')
  } else {
    const byIndex = await attempt('pactl move by numeric sink index', () =>
      pactl('move-sink-input', String(stream.index), String(target.index)))
    if (!byIndex) {
      const nodeId = stream.properties['object.id']
      if (!nodeId) throw new Error('Missing native PipeWire node ID for diagnostic')
      await attempt('Native metadata request (diagnostic, not test workaround)', () => {
        console.log(execFileSync('pw-metadata', [
          '-n', 'default', nodeId, 'target.object', String(target.index), 'Spa:Id',
        ], { encoding: 'utf8', timeout: 5_000 }))
      })
    }
    throw new Error('pactl movement by name failed; native movement does not make the E2E test pass')
  }
} finally {
  await audio.cleanup()
}
