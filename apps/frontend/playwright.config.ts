import { defineConfig, devices } from '@playwright/test'

/**
 * 真实环境 E2E：默认复用已运行的 Vite 开发服务器（5173）与后端（3000）。
 * 需要 Conductor（8080）与 PostgreSQL 可用；不启动内置 webServer，避免误连测试替身。
 */
export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://127.0.0.1:5173',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
})
