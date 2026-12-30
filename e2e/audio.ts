import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { promisify } from 'node:util'
import { expect } from '@playwright/test'

const execute = promisify(execFile)

export interface AudioDevice {
  index: number
  name: string
  description: string
  mute: boolean
  volume: Record<string, { value: number }>
}

export interface AudioStream extends Pick<AudioDevice, 'index' | 'mute' | 'volume'> {
  sink: number
  properties: Record<string, string>
}

export async function pactl(...args: string[]): Promise<string> {
  const { stdout } = await execute('pactl', args, {
    encoding: 'utf8',
    env: { ...process.env, LC_ALL: 'C' },
    timeout: 5_000,
    maxBuffer: 4 * 1024 * 1024,
  })
  return stdout
}

export async function sinks(): Promise<AudioDevice[]> {
  const result = JSON.parse(await pactl('--format=json', 'list', 'sinks'))
  if (!Array.isArray(result)) throw new Error('pactl sinks output is not an array')
  return result
}

export async function streams(): Promise<AudioStream[]> {
  const result = JSON.parse(await pactl('--format=json', 'list', 'sink-inputs'))
  if (!Array.isArray(result)) throw new Error('pactl sink-inputs output is not an array')
  return result
}

export function volume(device: Pick<AudioDevice, 'volume'>): number[] {
  // PulseAudio's normalized volume is 65536, independently of the backend parser.
  return Object.values(device.volume).map(channel => Math.round(channel.value * 100 / 65536))
}

export class AudioFixture {
  readonly outputA = { name: 'e2e-output-a', label: 'E2E-Output-A' }
  readonly outputB = { name: 'e2e-output-b', label: 'E2E-Output-B' }
  readonly appA = 'E2E App A'
  readonly appB = 'E2E App B'
  private modules: string[] = []
  private players = new Map<string, { process: ChildProcess; stderr: string }>()

  async setup() {
    const info = await pactl('info')
    if (!info.includes('on PipeWire')) throw new Error(`Expected PipeWire, got:\n${info}`)
    const existing = await sinks()
    if (existing.some(sink => [this.outputA.name, this.outputB.name].includes(sink.name))) {
      throw new Error('E2E sinks already exist; another run or stale fixtures need investigation')
    }
    for (const output of [this.outputA, this.outputB]) {
      const module = await pactl('load-module', 'module-null-sink',
        `sink_name=${output.name}`, `sink_properties=device.description=${output.label}`)
      this.modules.push(module.trim())
      await expect.poll(async () => (await sinks()).find(sink => sink.name === output.name)?.description, {
        message: `Fixture sink has the exact expected label: ${output.label}`,
      }).toBe(output.label)
    }
    await this.start(this.appA)
    await this.start(this.appB)
    // Stream startup can change sink state; establish the baseline afterward.
    for (const output of [this.outputA, this.outputB]) {
      await pactl('set-sink-volume', output.name, '50%')
      await pactl('set-sink-mute', output.name, '0')
      await expect.poll(async () => {
        const sink = await this.sink(output.name)
        return { volume: volume(sink), mute: sink.mute }
      }, { message: `Output baseline is 50% and unmuted: ${output.label}` })
        .toEqual({ volume: [50, 50], mute: false })
    }
  }

  async start(name: string) {
    if (this.players.has(name)) throw new Error(`Player already exists: ${name}`)
    const initialOutput = await this.sink(this.outputA.name)
    const process = spawn('paplay', [
      '--raw', '--channels=2', '--format=s16le', '--rate=48000',
      `--device=${initialOutput.name}`,
      `--client-name=${name}`,
      `--stream-name=${name}`, '/dev/zero',
    ], { stdio: ['ignore', 'ignore', 'pipe'] })
    const player = { process, stderr: '' }
    this.players.set(name, player)
    process.stderr?.on('data', chunk => { player.stderr += chunk.toString() })
    await once(process, 'spawn')
    await expect.poll(async () => {
      if (process.exitCode !== null || process.signalCode !== null) {
        throw new Error(`Playback exited for ${name}: ${player.stderr}`)
      }
      return (await streams()).some(stream => stream.properties['application.name'] === name)
    }, { message: `Playback stream appears: ${name}` }).toBe(true)
    const stream = await this.stream(name)
    // Choose the initial target at creation, before default/restored routing.
    // WirePlumber move metadata can override it; node.dont-move is not enabled.
    await expect.poll(async () => (await this.stream(name)).sink, {
      message: `Playback starts on output A: ${name}`,
    }).toBe(initialOutput.index)
    await pactl('set-sink-input-volume', String(stream.index), '50%')
    await pactl('set-sink-input-mute', String(stream.index), '0')
  }

  async stop(name: string) {
    const player = this.players.get(name)
    if (!player) return
    const child = player.process
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => child.kill('SIGKILL'), 3_000)
        child.once('exit', () => { clearTimeout(timer); resolve() })
        child.once('error', error => { clearTimeout(timer); reject(error) })
        child.kill('SIGTERM')
      })
    }
    this.players.delete(name)
    await expect.poll(async () => (await streams()).some(stream =>
      stream.properties['application.name'] === name)).toBe(false)
  }

  async sink(name: string) {
    const sink = (await sinks()).find(item => item.name === name)
    if (!sink) throw new Error(`Missing sink: ${name}`)
    return sink
  }

  async stream(name: string) {
    const stream = (await streams()).find(item => item.properties['application.name'] === name)
    if (!stream) throw new Error(`Missing playback stream: ${name}`)
    return stream
  }

  async cleanup() {
    const errors: unknown[] = []
    for (const name of this.players.keys()) {
      try { await this.stop(name) } catch (error) { errors.push(error) }
    }
    for (const module of this.modules.reverse()) {
      try { await pactl('unload-module', module) } catch (error) { errors.push(error) }
    }
    if (errors.length) throw new AggregateError(errors, 'Audio fixture cleanup failed')
  }
}
