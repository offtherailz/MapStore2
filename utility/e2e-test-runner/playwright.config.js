import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';
import { loadE2EEnv } from './loadEnv.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const { envFile, envName } = loadE2EEnv();
const baseURL = process.env.BASE_URL ?? 'http://localhost:8081/';
// Reports of a run; E2E_REPORTS_DIR keeps the ones of several runs apart.
const reports = path.resolve(process.cwd(), process.env.E2E_REPORTS_DIR ?? 'reports');
// Window size, `<width>x<height>`. The suites place the map and pick pixels for a map of
// 1280x638 px, the one of MapStore in a 1280x720 window: a project with a taller header
// gives the window the height of that header more.
const [width, height] = (process.env.E2E_VIEWPORT ?? '1280x720').split('x').map(Number);
if (!(width > 0 && height > 0)) {
    throw new Error(`E2E_VIEWPORT must be <width>x<height>, not "${process.env.E2E_VIEWPORT}"`);
}

export default defineConfig({
    testDir: path.join(__dirname, 'tests'),
    // Clears fixtures left behind by an interrupted run: suites must be re-runnable.
    globalSetup: path.join(__dirname, 'tests', 'globalSetup.js'),
    metadata: {
        envName,
        envFile: envFile ?? 'process.env'
    },
    fullyParallel: false,
    forbidOnly: !!process.env.CI,
    retries: process.env.CI ? 2 : 0,
    workers: process.env.CI ? 1 : 1,
    reporter: [
        ['html', { outputFolder: path.join(reports, 'html'), open: 'never' }],
        ['json', { outputFile: path.join(reports, 'results.json') }],
        ['list']
    ],
    use: {
        baseURL,
        // MapStore follows the language of the browser and the suites assert English texts.
        locale: 'en-US',
        // E2E_TRACE=on and E2E_VIDEO=on record every test, to review a run step by step.
        trace: process.env.E2E_TRACE ?? 'on-first-retry',
        screenshot: 'only-on-failure',
        video: process.env.E2E_VIDEO ?? 'on-first-retry',
        actionTimeout: 15000,
        navigationTimeout: 30000
    },
    timeout: 60000,
    outputDir: path.join(reports, 'test-results'),
    projects: [
        {
            name: 'chromium',
            use: { ...devices['Desktop Chrome'], viewport: { width, height } }
        }
    ]
});
