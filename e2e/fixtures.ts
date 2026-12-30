import { writeFile } from 'node:fs/promises'
import { test as base, expect, type Page } from '@playwright/test'
import { AudioFixture, pactl } from './audio'

export const test = base.extend<{ audio: AudioFixture }>({
  audio: async ({ page }, use, testInfo) => {
    const audio = new AudioFixture()
    const browserLog: string[] = []
    const pageErrors: string[] = []
    page.on('console', message => browserLog.push(`${message.type()}: ${message.text()}`))
    page.on('websocket', socket => {
      socket.on('framesent', event => browserLog.push(`ws:sent ${event.payload.toString()}`))
    })
    page.on('pageerror', error => {
      pageErrors.push(error.stack ?? error.message)
      browserLog.push(`pageerror: ${error.stack ?? error.message}`)
    })
    try {
      await audio.setup()
      for (const kind of ['sinks', 'sink-inputs']) {
        const snapshotPath = testInfo.outputPath(`initial-pactl-${kind}.json`)
        await writeFile(snapshotPath, await pactl('--format=json', 'list', kind))
        await testInfo.attach(`initial-pactl-${kind}.json`, { path: snapshotPath, contentType: 'application/json' })
      }
      await use(audio)
      expect(pageErrors, 'No uncaught browser exceptions').toEqual([])
    } finally {
      try {
        const browserLogPath = testInfo.outputPath('browser.log')
        await writeFile(browserLogPath, browserLog.join('\n'))
        await testInfo.attach('browser.log', { path: browserLogPath, contentType: 'text/plain' })
        for (const kind of ['sinks', 'sink-inputs']) {
          let snapshot: string
          try { snapshot = await pactl('--format=json', 'list', kind) }
          catch (error) { snapshot = JSON.stringify({ error: String(error) }) }
          const snapshotPath = testInfo.outputPath(`pactl-${kind}.json`)
          await writeFile(snapshotPath, snapshot)
          await testInfo.attach(`pactl-${kind}.json`, { path: snapshotPath, contentType: 'application/json' })
        }
      } finally {
        await audio.cleanup()
      }
    }
  },
})

export { expect } from '@playwright/test'

// Fixture-owned device labels are stable selectors across tested application revisions.
export function slider(page: Page, label: string) {
  return page.locator(`[title=${JSON.stringify(label)}]`).getByRole('slider')
}

export function muteToggle(page: Page, label: string) {
  // The app's existing mute test ID has no device label. Scope it to the
  // nearest volume-control grid, not a sink's nested application controls.
  return slider(page, label).locator(
    'xpath=ancestor::div[button[@data-testid="btn-mute-toggle"]][1]/button[@data-testid="btn-mute-toggle"]',
  )
}

export function dragHandle(page: Page, label: string) {
  return slider(page, label).locator(
    'xpath=ancestor::div[button[@data-testid="btn-mute-toggle"]][1]/preceding-sibling::div[1]',
  ).getByRole('button')
}
