import { execFileSync } from 'node:child_process'
import { chromium } from '@playwright/test'

const server = execFileSync('pactl', ['info'], {
  encoding: 'utf8',
  env: { ...process.env, LC_ALL: 'C' },
  timeout: 10_000,
})
if (!server.includes('on PipeWire')) {
  throw new Error(`Expected PipeWire PulseAudio adapter, got:\n${server}`)
}
console.log(server)

// Arch's Chromium is installed in the image; no per-run browser downloads.
const browser = await chromium.launch({
  executablePath: '/usr/bin/chromium',
  headless: true,
  chromiumSandbox: true,
  timeout: 20_000,
})
try {
  const page = await browser.newPage()
  await page.setContent('<button type="button">Browser check</button>')
  await page.getByRole('button', { name: 'Browser check' }).click()
  console.log(`Playwright launched Chromium ${browser.version()}; browser interaction passed.`)
} finally {
  await browser.close()
}
