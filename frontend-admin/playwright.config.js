import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 30000,
  expect: { timeout: 5000 },
  fullyParallel: false,
  retries: 0,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: 'http://localhost:3011',
    headless: true,
    actionTimeout: 5000,
  },
  webServer: {
    command: 'npx vite --port 3011 --strictPort',
    port: 3011,
    reuseExistingServer: !process.env.CI,
    timeout: 30000,
  },
});
