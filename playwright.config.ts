import { defineConfig, devices } from '@playwright/test';

// Las pruebas e2e corren contra el build de producción (vite preview),
// así la CSP y el Web Worker se comportan como en el sitio publicado.
export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? 'github' : 'list',
  use: {
    baseURL: 'http://localhost:4173',
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  // Dos builds: la edición local (VITE_AUTH=off) para casi todas las pruebas, y la
  // que exige login (puerto 4174) para e2e/login.spec.ts.
  webServer: [
    {
      command: 'npm run build && npm run preview -- --port 4173 --strictPort',
      url: 'http://localhost:4173',
      env: { VITE_AUTH: 'off' },
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
    },
    {
      command: 'npm run build -- --outDir dist-auth && npm run preview -- --outDir dist-auth --port 4174 --strictPort',
      url: 'http://localhost:4174',
      env: { VITE_AUTH: 'on' },
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
    },
  ],
});
