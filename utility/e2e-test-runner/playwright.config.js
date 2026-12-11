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

/**
 * Run described to the reporters that keep it with the results: E2E_RUN_NAME names the
 * run, E2E_TARGET_VERSION is the version of the application under test, E2E_RUNNER_REF
 * the commit of the suites.
 */
const run = {
    name: process.env.E2E_RUN_NAME ?? envName,
    target: baseURL,
    targetVersion: process.env.E2E_TARGET_VERSION ?? '',
    runnerRef: process.env.E2E_RUNNER_REF ?? '',
    features: process.env.E2E_FEATURES ?? '',
    knownIssues: process.env.E2E_KNOWN_ISSUES ?? ''
};

// Where the reporters of E2E_REPORTERS write, and what they are told about the run.
const REPORTER_DEFAULTS = {
    'allure-playwright': {
        resultsDir: path.join(reports, 'allure-results'),
        // The steps of the tests only: the actions of Playwright would show what is typed,
        // passwords included.
        detail: false,
        environmentInfo: Object.fromEntries(Object.entries(run).filter(([, value]) => value))
    },
    'playwright-ctrf-json-reporter': {
        outputDir: reports,
        outputFile: 'ctrf-report.json',
        buildName: run.name,
        appVersion: run.targetVersion,
        commit: run.runnerRef,
        testEnvironment: run.target
    }
};

/**
 * Reporters added to the ones of the runner: E2E_REPORTERS lists their packages, which
 * the project installs; E2E_REPORTER_OPTIONS is a JSON object of options by package.
 */
const reporterOptions = JSON.parse(process.env.E2E_REPORTER_OPTIONS ?? '{}');
const extraReporters = (process.env.E2E_REPORTERS ?? '')
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean)
    .map((name) => [name, { ...REPORTER_DEFAULTS[name], ...reporterOptions[name] }]);

// E2E_LEVEL limits a run by what the tests do to the instance: `readonly` leaves out every
// test that is not tagged @readonly, `owndata` the ones tagged @global.
const LEVEL_EXCLUDES = {
    readonly: [/^(?!.*@readonly)/s],
    owndata: [/@global/]
};
if (process.env.E2E_LEVEL && !LEVEL_EXCLUDES[process.env.E2E_LEVEL]) {
    throw new Error(`E2E_LEVEL must be one of: ${Object.keys(LEVEL_EXCLUDES).join(', ')}`);
}

export default defineConfig({
    testDir: path.join(__dirname, 'tests'),
    // Clears fixtures left behind by an interrupted run: suites must be re-runnable.
    globalSetup: path.join(__dirname, 'tests', 'globalSetup.js'),
    metadata: {
        envName,
        envFile: envFile ?? 'process.env',
        run
    },
    fullyParallel: false,
    forbidOnly: !!process.env.CI,
    retries: process.env.CI ? 2 : 0,
    workers: process.env.CI ? 1 : 1,
    // A counter-check repeats a test with an expectation that is wrong on purpose and
    // must fail: it proves that the test checks something. E2E_COUNTERCHECKS=1 runs them,
    // when a test is written or reviewed; the other runs leave them out.
    grepInvert: [
        ...(process.env.E2E_COUNTERCHECKS ? [] : [/@countercheck/]),
        ...(LEVEL_EXCLUDES[process.env.E2E_LEVEL] ?? [])
    ],
    reporter: [
        ['html', { outputFolder: path.join(reports, 'html'), open: 'never' }],
        ['json', { outputFile: path.join(reports, 'results.json') }],
        ['junit', { outputFile: path.join(reports, 'junit.xml') }],
        ['list'],
        ...extraReporters
    ],
    use: {
        baseURL,
        // MapStore follows the language of the browser and the suites assert English texts.
        locale: 'en-US',
        // E2E_TRACE=on and E2E_VIDEO=on record every test, to review a run step by step.
        trace: process.env.E2E_TRACE ?? 'on-first-retry',
        screenshot: 'only-on-failure',
        video: process.env.E2E_VIDEO ?? 'on-first-retry',
        // E2E_SLOWMO=<milliseconds> waits after every action, to follow a headed run.
        launchOptions: { slowMo: Number(process.env.E2E_SLOWMO ?? 0) },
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
