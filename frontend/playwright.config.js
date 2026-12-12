import { defineConfig } from '@playwright/test'
export default defineConfig({
  testDir: './tests',
  workers: 1,
  use: {
    baseURL: 'http://127.0.0.1:5197',
    channel: process.env.PW_CHANNEL || 'chrome',
    viewport: { width: 1366, height: 860 },
  },
  webServer: {
    command: 'npm run demo -- --port 5197 --strictPort',
    url: 'http://127.0.0.1:5197/api/config',
    reuseExistingServer: false,
  },
  expect: { timeout: 8000 },
})
