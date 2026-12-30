import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 30_000,
  expect: { timeout: 10_000 },
  outputDir: process.env.PULSE_E2E_RUN_DIR
    ? `${process.env.PULSE_E2E_RUN_DIR}/test-results`
    : 'test-results',
  reporter: [['list']],
  use: {
    baseURL: 'http://127.0.0.1:8448',
    viewport: { width: 1280, height: 900 },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    launchOptions: {
      executablePath: '/usr/bin/chromium',
      chromiumSandbox: true,
    },
  },
  webServer: {
    command: 'bash scripts/start-server.sh',
    url: 'http://127.0.0.1:8448',
    reuseExistingServer: false,
    timeout: 20_000,
  },
})
