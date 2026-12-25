import { defineConfig } from '@playwright/test';

const PORT = 4174;

export default defineConfig({
    testDir: 'e2e',
    fullyParallel: true,
    forbidOnly: !!process.env.CI,
    retries: 0,
    reporter: process.env.CI ? 'github' : 'list',
    use: { baseURL: `http://127.0.0.1:${PORT}/`, viewport: { width: 1440, height: 900 } },
    projects: [
        { name: 'chromium', use: { browserName: 'chromium' } },
        ...(process.env.CI || process.env.ALL_BROWSERS
            ? [
                  { name: 'firefox', use: { browserName: 'firefox' as const } },
                  { name: 'webkit', use: { browserName: 'webkit' as const } }
              ]
            : [])
    ],
    webServer: { command: `node scripts/build-web.js --serve ${PORT}`, port: PORT }
});
