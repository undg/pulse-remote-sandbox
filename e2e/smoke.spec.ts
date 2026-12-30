import { test, expect, slider, muteToggle, dragHandle } from './fixtures'
import { pactl, volume } from './audio'

test('initial page shows both outputs and independently named applications', async ({ page, audio }) => {
  await page.goto('/')
  for (const label of [audio.outputA.label, audio.outputB.label, audio.appA, audio.appB]) {
    await expect(slider(page, label)).toHaveAttribute('aria-valuenow', '50')
  }
})

test('output volume and mute reach the audio server without changing the other output', async ({ page, audio }) => {
  await page.goto('/')
  const output = slider(page, audio.outputA.label)
  await expect(output).toHaveAttribute('aria-valuenow', '50')

  // A real keyboard interaction avoids geometry-dependent slider clicks.
  await output.focus()
  await output.press('ArrowRight')
  await expect.poll(async () => volume(await audio.sink(audio.outputA.name)), {
    message: 'Both output channels reach 51% in pactl',
  }).toEqual([51, 51])
  await expect(output).toHaveAttribute('aria-valuenow', '51')

  const mute = muteToggle(page, audio.outputA.label)
  await mute.click()
  await expect.poll(async () => (await audio.sink(audio.outputA.name)).mute).toBe(true)
  await expect(mute).toHaveAttribute('aria-pressed', 'true')
  await mute.click()
  await expect.poll(async () => (await audio.sink(audio.outputA.name)).mute).toBe(false)
  await expect(mute).toHaveAttribute('aria-pressed', 'false')
  const other = await audio.sink(audio.outputB.name)
  expect(volume(other)).toEqual([50, 50])
  expect(other.mute).toBe(false)
})

test('application volume and mute do not change the second application', async ({ page, audio }) => {
  await page.goto('/')
  const app = slider(page, audio.appA)
  await expect(app).toHaveAttribute('aria-valuenow', '50')
  await app.focus()
  await app.press('ArrowRight')
  await expect.poll(async () => volume(await audio.stream(audio.appA))).toEqual([51, 51])

  const mute = muteToggle(page, audio.appA)
  await mute.click()
  await expect.poll(async () => (await audio.stream(audio.appA)).mute).toBe(true)
  await expect(mute).toHaveAttribute('aria-pressed', 'true')
  await mute.click()
  await expect.poll(async () => (await audio.stream(audio.appA)).mute).toBe(false)

  const other = await audio.stream(audio.appB)
  expect(volume(other)).toEqual([50, 50])
  expect(other.mute).toBe(false)
  expect(volume(await audio.sink(audio.outputA.name))).toEqual([50, 50])
})

test('dragging an application moves its playback to the second output', async ({ page, audio }) => {
  await page.goto('/')
  await expect(slider(page, audio.appA)).toHaveAttribute('aria-valuenow', '50')
  const target = await audio.sink(audio.outputB.name)
  const source = await audio.sink(audio.outputA.name)

  await dragHandle(page, audio.appA).dragTo(slider(page, audio.outputB.label))
  await expect.poll(async () => (await audio.stream(audio.appA)).sink, {
    message: 'Dragged application is routed to the second sink in pactl',
  }).toBe(target.index)
  const destination = page.locator('main section > div').filter({
    has: slider(page, audio.outputB.label),
  })
  await expect(destination.locator(`[title=${JSON.stringify(audio.appA)}]`).getByRole('slider'))
    .toHaveAttribute('aria-valuenow', '50')
  expect((await audio.stream(audio.appB)).sink).toBe(source.index)
})

test('external volume and mute changes update the open UI without a reload', async ({ page, audio }) => {
  await page.goto('/')
  const output = slider(page, audio.outputA.label)
  const mute = muteToggle(page, audio.outputA.label)
  await expect(output).toHaveAttribute('aria-valuenow', '50')

  await pactl('set-sink-volume', audio.outputA.name, '65%')
  await expect(output).toHaveAttribute('aria-valuenow', '65')
  await pactl('set-sink-mute', audio.outputA.name, '1')
  await expect(mute).toHaveAttribute('aria-pressed', 'true')
  await pactl('set-sink-mute', audio.outputA.name, '0')
  await expect(mute).toHaveAttribute('aria-pressed', 'false')
  await expect(slider(page, audio.outputB.label)).toHaveAttribute('aria-valuenow', '50')
})

test('stopping and starting playback removes and restores its UI entry', async ({ page, audio }) => {
  await page.goto('/')
  await expect(slider(page, audio.appB)).toHaveAttribute('aria-valuenow', '50')

  await audio.stop(audio.appB)
  await expect(slider(page, audio.appB)).toHaveCount(0)
  await expect(slider(page, audio.appA)).toHaveAttribute('aria-valuenow', '50')
  await audio.start(audio.appB)
  await expect(slider(page, audio.appB)).toHaveAttribute('aria-valuenow', '50')
})
