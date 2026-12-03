#!/usr/bin/env node
/* eslint-disable no-console */
/**
 * Builds the review page of a run: every Cucumber scenario of the functional test plan
 * next to the tests that cover it (`fromScenario`), with the steps each test executed,
 * its outcome and its recordings, so a person can check scenario by scenario that the
 * test does what the scenario asks.
 *
 * Usage:
 *   node scripts/scenario-report.mjs (--features <folder of .feature files> | --plan <plan.json> ...) \
 *       --results <name>=<results.json> [--results <name>=<results.json> ...] \
 *       --out <report.html> [--title <text>]
 *
 * A plan is a JSON file `{ "scenarios": [{ "name": "<feature> — <scenario>", "steps": [...] }] }`
 * that can also tell how far the tests follow each step: a step is a string, or
 * `{ "step", "state": "covered" | "partial" | "gone", "note", "at": "<spec>:<line>" }`.
 * A scenario can carry `notApplicable` (why it has no test) and `partial` (what its tests
 * leave out). `--plan` can be repeated.
 *
 * Run the suites with E2E_TRACE=on E2E_VIDEO=on to get a video and a trace of every test.
 * The reviewer marks each scenario as checked in the page; the marks are kept in the
 * browser and can be saved to, and loaded from, a JSON file.
 */

import fs from 'node:fs';
import path from 'node:path';

function parseArgs(argv) {
    const options = { results: [], plan: [], title: 'E2E scenario review' };

    for (let index = 0; index < argv.length; index += 2) {
        const [flag, value] = [argv[index], argv[index + 1]];

        if (value === undefined) {
            throw new Error(`Missing value of ${flag}`);
        }
        if (flag === '--results') {
            const separator = value.indexOf('=');

            options.results.push(separator > 0
                ? { name: value.slice(0, separator), file: value.slice(separator + 1) }
                : { name: path.basename(path.dirname(value)), file: value });
        } else if (flag === '--plan') {
            options.plan.push(value);
        } else if (['--features', '--out', '--title'].includes(flag)) {
            options[flag.slice(2)] = value;
        } else {
            throw new Error(`Unknown option ${flag}`);
        }
    }
    if (!(options.features || options.plan.length) || !options.out || !options.results.length) {
        throw new Error('--features or --plan, --out and at least one --results are required');
    }

    return options;
}

function featureFiles(folder) {
    return fs.readdirSync(folder, { withFileTypes: true })
        .flatMap((entry) => {
            const entryPath = path.join(folder, entry.name);

            if (entry.isDirectory()) {
                return featureFiles(entryPath);
            }

            return entry.name.endsWith('.feature') ? [entryPath] : [];
        })
        .sort();
}

/** Scenarios of a feature file, each with its tags and its steps as written. */
function parseFeature(file, root) {
    const feature = path.relative(root, file).replace(/\.feature$/, '').split(path.sep).join('/');
    const scenarios = [];
    let tags = [];
    let current;

    fs.readFileSync(file, 'utf8').split(/\r?\n/).forEach((rawLine) => {
        const line = rawLine.trim();
        const scenario = line.match(/^Scenario(?: Outline| Template)?:\s*(.*)$/);

        if (scenario) {
            current = { feature, name: scenario[1].trim(), tags, steps: [] };
            scenarios.push(current);
            tags = [];
        } else if (line.startsWith('@')) {
            tags = [...tags, ...line.split(/\s+/)];
        } else if (/^(Feature|Background|Rule|Examples):/.test(line)) {
            current = undefined;
            tags = [];
        } else if (current && line && !line.startsWith('#')) {
            current.steps.push({ step: line });
        }
    });

    return scenarios;
}

/** Scenarios of a plan file, with what it tells about each step. */
function parsePlan(file) {
    return JSON.parse(fs.readFileSync(file, 'utf8')).scenarios.map((scenario) => {
        const separator = scenario.name.indexOf(' — ');

        return {
            feature: separator < 0 ? '' : scenario.name.slice(0, separator),
            name: separator < 0 ? scenario.name : scenario.name.slice(separator + 3),
            tags: scenario.tags ?? [],
            steps: (scenario.steps ?? []).map((step) => (typeof step === 'string' ? { step } : step)),
            notApplicable: scenario.notApplicable,
            partial: scenario.partial
        };
    });
}

/** Same key for a scenario of a feature file and for a `fromScenario` annotation. */
function scenarioKey(feature, name) {
    const normalize = (text) => text.replace(/\s+/g, ' ').trim().toLowerCase();

    return `${normalize(feature)} — ${normalize(name)}`;
}

function annotationKey(description) {
    const separator = description.indexOf(' — ');

    return separator < 0
        ? undefined
        : scenarioKey(description.slice(0, separator), description.slice(separator + 3).replace(/\s*\(@[^)]*\)\s*$/, ''));
}

function flattenSteps(steps = [], depth = 0) {
    return steps.flatMap((step) => [
        { title: step.title, depth, duration: step.duration, failed: Boolean(step.error) },
        ...flattenSteps(step.steps, depth + 1)
    ]);
}

/** Tests of a JSON report of Playwright, one entry per test with its last attempt. */
function readRun({ name, file }, outFolder) {
    const report = JSON.parse(fs.readFileSync(file, 'utf8'));
    const rootDir = report.config?.rootDir ?? '';
    const tests = [];

    function walk(suite, titles) {
        (suite.specs ?? []).forEach((spec) => {
            spec.tests.forEach((test) => {
                const attempt = test.results[test.results.length - 1];
                const attachments = (attempt?.attachments ?? [])
                    .filter((attachment) => attachment.path)
                    .map((attachment) => ({
                        name: attachment.name,
                        type: attachment.contentType,
                        // The recordings may have been moved together with the report.
                        path: path.relative(outFolder, [
                            attachment.path,
                            path.join(path.dirname(file), 'test-results', path.relative(report.config?.projects?.[0]?.outputDir ?? '', attachment.path))
                        ].find((candidate) => fs.existsSync(candidate)) ?? attachment.path)
                    }));

                tests.push({
                    run: name,
                    file: path.basename(spec.file),
                    line: spec.line,
                    title: [...titles, spec.title].join(' › '),
                    status: test.status === 'expected' ? 'passed' : test.status === 'unexpected' ? 'failed' : test.status,
                    attempts: test.results.length,
                    duration: attempt?.duration ?? 0,
                    error: attempt?.error?.message?.split('\n')[0]?.replace(/\u001b\[[0-9;]*m/g, '') ?? '',
                    scenarios: (test.annotations ?? []).filter(({ type }) => type === 'cucumber').map(({ description }) => description),
                    steps: flattenSteps(attempt?.steps),
                    attachments
                });
            });
        });
        (suite.suites ?? []).forEach((child) => walk(child, suite.file === suite.title ? titles : [...titles, child.title].filter((title) => title !== child.file)));
    }

    report.suites.forEach((suite) => walk(suite, []));

    return { name, rootDir, startTime: report.stats?.startTime, tests };
}

const PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>__TITLE__</title>
<style>
:root { --bg: #fff; --fg: #1c2024; --muted: #60646c; --line: #d9dce1; --panel: #f6f7f9;
    --passed: #18794e; --failed: #c62a2f; --flaky: #ab6400; --skipped: #60646c; --missing: #8145b5; --accent: #0b68cb; }
.na { color: var(--skipped); }
@media (prefers-color-scheme: dark) {
    :root { --bg: #111315; --fg: #edeef0; --muted: #a0a4ab; --line: #33373d; --panel: #1b1e22;
        --passed: #3dd68c; --failed: #ff9592; --flaky: #ffca16; --skipped: #a0a4ab; --missing: #d19dff; --accent: #70b8ff; }
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--fg); font: 14px/1.45 system-ui, sans-serif; }
header { position: sticky; top: 0; z-index: 2; background: var(--bg); border-bottom: 1px solid var(--line); padding: 10px 16px; }
h1 { font-size: 18px; margin: 0 0 6px; }
h2 { font-size: 15px; margin: 24px 16px 8px; }
.bar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.bar input[type=search] { flex: 1 1 220px; min-width: 0; }
input, select, button, textarea { font: inherit; color: inherit; background: var(--panel); border: 1px solid var(--line); border-radius: 4px; padding: 4px 8px; }
button { cursor: pointer; }
.counts { color: var(--muted); margin-top: 6px; }
.scenario { border: 1px solid var(--line); border-radius: 6px; margin: 8px 16px; }
.scenario > summary { display: flex; gap: 8px; align-items: baseline; padding: 8px 10px; cursor: pointer; }
.scenario > summary .name { flex: 1; min-width: 0; }
.badge { font-size: 12px; font-weight: 600; white-space: nowrap; }
.passed { color: var(--passed); } .failed { color: var(--failed); } .flaky { color: var(--flaky); }
.skipped { color: var(--skipped); } .missing { color: var(--missing); }
.checked-mark { color: var(--passed); }
.body { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 2fr); gap: 16px; padding: 10px; border-top: 1px solid var(--line); }
@media (max-width: 800px) { .body { grid-template-columns: minmax(0, 1fr); } }
h3 { font-size: 12px; text-transform: uppercase; letter-spacing: .04em; color: var(--muted); margin: 0 0 6px; }
ol, ul { margin: 0; padding-left: 20px; }
.test { background: var(--panel); border-radius: 6px; padding: 8px 10px; margin-bottom: 8px; overflow-wrap: anywhere; }
.test .meta { color: var(--muted); font-size: 12px; }
.test .error { color: var(--failed); font-family: ui-monospace, monospace; font-size: 12px; margin: 4px 0; }
.steps li.failed { font-weight: 600; }
.steps .d1 { margin-left: 16px; } .steps .d2 { margin-left: 32px; } .steps .d3 { margin-left: 48px; }
video { max-width: 100%; margin-top: 6px; border: 1px solid var(--line); }
code { font-family: ui-monospace, monospace; font-size: 12px; }
.review { grid-column: 1 / -1; display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.review textarea { flex: 1 1 260px; min-width: 0; height: 32px; }
a { color: var(--accent); }
</style>
</head>
<body>
<header>
    <h1>__TITLE__</h1>
    <div class="bar">
        <input type="search" id="search" placeholder="Filter by feature, scenario or test">
        <select id="status">
            <option value="">Every outcome</option>
            <option value="passed">Passed</option><option value="failed">Failed</option>
            <option value="flaky">Flaky</option><option value="skipped">Skipped</option>
            <option value="missing">No test</option><option value="na">Not applicable</option>
        </select>
        <select id="review">
            <option value="">Checked or not</option>
            <option value="todo">To check</option><option value="done">Checked</option>
        </select>
        <button id="save">Save the review</button>
        <label><input type="file" id="load" accept="application/json" hidden><span role="button" tabindex="0" id="loadButton" style="border:1px solid var(--line);border-radius:4px;padding:4px 8px;background:var(--panel);cursor:pointer">Load a review</span></label>
    </div>
    <div class="counts" id="counts"></div>
</header>
<main id="main"></main>
<script type="application/json" id="data">__DATA__</script>
<script>
const data = JSON.parse(document.getElementById('data').textContent);
const STORE = 'e2e-scenario-review:' + data.id;
let review = {};
try { review = JSON.parse(localStorage.getItem(STORE) ?? '{}'); } catch (error) { review = {}; }

function persist() {
    try { localStorage.setItem(STORE, JSON.stringify(review)); } catch (error) { /* the page works without storage */ }
}
function element(tag, attributes = {}, children = []) {
    const node = document.createElement(tag);
    Object.entries(attributes).forEach(([name, value]) => {
        if (name === 'text') { node.textContent = value; } else if (name === 'class') { node.className = value; } else { node.setAttribute(name, value); }
    });
    [].concat(children).forEach((child) => child && node.append(child));
    return node;
}
const LABELS = { passed: 'passed', failed: 'FAILED', flaky: 'flaky', skipped: 'skipped', missing: 'no test', na: 'not applicable' };
const STEP_MARKS = { covered: '✓', partial: '≈', gone: '∅' };
const STEP_CLASSES = { covered: 'passed', partial: 'flaky', gone: 'skipped' };

function planStepNode(step) {
    const declared = Object.keys(STEP_MARKS).includes(step.state);
    return element('li', {}, [
        declared && element('span', { class: 'badge ' + STEP_CLASSES[step.state], title: step.state, text: STEP_MARKS[step.state] + ' ' }),
        element('span', { text: step.step }),
        (step.note || step.at) && element('div', { class: 'meta', text: [step.state, step.at, step.note].filter(Boolean).join(' · ') })
    ]);
}

function testNode(test) {
    const recordings = test.attachments.map((attachment) => {
        if (attachment.name === 'video') {
            return element('video', { src: attachment.path, controls: '', preload: 'none' });
        }
        if (attachment.name === 'trace') {
            return element('div', { class: 'meta' }, [element('span', { text: 'Trace: ' }), element('code', { text: 'npx playwright show-trace ' + attachment.path })]);
        }
        return element('div', { class: 'meta' }, element('a', { href: attachment.path, text: attachment.name }));
    });
    return element('div', { class: 'test' }, [
        element('div', {}, [element('span', { class: 'badge ' + test.status, text: LABELS[test.status] + ' ' }), element('strong', { text: test.title })]),
        element('div', { class: 'meta', text: test.file + ':' + test.line + ' · run ' + test.run + ' · ' + (test.duration / 1000).toFixed(1) + ' s' + (test.attempts > 1 ? ' · ' + test.attempts + ' attempts' : '') }),
        test.error && element('div', { class: 'error', text: test.error }),
        test.steps.length
            ? element('ol', { class: 'steps' }, test.steps.map((step) => element('li', { class: 'd' + Math.min(step.depth, 3) + (step.failed ? ' failed' : ''), text: step.title })))
            : element('div', { class: 'meta', text: 'The test declares no named step: read its source.' }),
        ...recordings
    ]);
}

function scenarioNode(scenario) {
    const state = review[scenario.key] ?? {};
    const mark = element('span', { class: 'badge checked-mark', text: state.checked ? '✓ checked' : '' });
    const checkbox = element('input', { type: 'checkbox' });
    const note = element('textarea', { placeholder: 'Note of the reviewer' });
    checkbox.checked = Boolean(state.checked);
    note.value = state.note ?? '';
    const update = () => {
        review[scenario.key] = { checked: checkbox.checked, note: note.value, feature: scenario.feature, scenario: scenario.name };
        mark.textContent = checkbox.checked ? '✓ checked' : '';
        persist();
        counts();
    };
    checkbox.addEventListener('change', update);
    note.addEventListener('change', update);
    return element('details', { class: 'scenario' }, [
        element('summary', {}, [
            element('span', { class: 'badge ' + scenario.status, text: LABELS[scenario.status] }),
            element('span', { class: 'name', text: scenario.name + (scenario.tags.length ? '  ' + scenario.tags.join(' ') : '') }),
            mark
        ]),
        element('div', { class: 'body' }, [
            element('div', {}, [
                element('h3', { text: 'Scenario steps' }),
                scenario.notApplicable && element('p', { class: 'meta', text: 'Not applicable: ' + scenario.notApplicable }),
                scenario.partial && element('p', { class: 'meta', text: 'Left out by the tests: ' + scenario.partial }),
                element('ol', {}, scenario.steps.map(planStepNode))
            ]),
            element('div', {}, [element('h3', { text: 'Tests and executed steps' }), ...(scenario.tests.length ? scenario.tests.map(testNode) : [element('div', { class: 'meta', text: 'No test covers this scenario.' })])]),
            element('div', { class: 'review' }, [element('label', {}, [checkbox, element('span', { text: ' The tests do what the scenario asks' })]), note])
        ])
    ]);
}

function visible() {
    const text = document.getElementById('search').value.trim().toLowerCase();
    const status = document.getElementById('status').value;
    const reviewed = document.getElementById('review').value;
    return data.scenarios.filter((scenario) => (!status || scenario.status === status)
        && (!reviewed || (reviewed === 'done') === Boolean(review[scenario.key]?.checked))
        && (!text || scenario.search.includes(text)));
}
function counts() {
    const total = data.scenarios.length;
    const by = (status) => data.scenarios.filter((scenario) => scenario.status === status).length;
    const checked = data.scenarios.filter((scenario) => review[scenario.key]?.checked).length;
    document.getElementById('counts').textContent = total + ' scenarios: ' + by('passed') + ' passed, ' + by('failed') + ' failed, ' + by('flaky') + ' flaky, '
        + by('skipped') + ' skipped, ' + by('missing') + ' without a test, ' + by('na') + ' not applicable · ' + checked + ' checked by the reviewer · runs: ' + data.runs.join(', ');
}
function render() {
    const main = document.getElementById('main');
    main.replaceChildren();
    let feature;
    visible().forEach((scenario) => {
        if (scenario.feature !== feature) {
            feature = scenario.feature;
            main.append(element('h2', { text: feature }));
        }
        main.append(scenarioNode(scenario));
    });
    if (data.unmatched.length) {
        main.append(element('h2', { text: 'Tests that name a scenario missing from the feature files' }));
        main.append(element('ul', { style: 'margin: 0 16px 24px' }, data.unmatched.map((entry) => element('li', { text: entry }))));
    }
    counts();
}
['search', 'status', 'review'].forEach((id) => document.getElementById(id).addEventListener('input', render));
document.getElementById('save').addEventListener('click', () => {
    const link = element('a', { href: URL.createObjectURL(new Blob([JSON.stringify({ id: data.id, runs: data.runs, review }, null, 2)], { type: 'application/json' })), download: 'scenario-review.json' });
    link.click();
});
document.getElementById('loadButton').addEventListener('keydown', (event) => { if (event.key === 'Enter') { document.getElementById('load').click(); } });
document.getElementById('load').addEventListener('change', async (event) => {
    const [file] = event.target.files;
    if (file) {
        review = JSON.parse(await file.text()).review ?? {};
        persist();
        render();
    }
});
render();
</script>
</body>
</html>
`;

function scenarioStatus(tests) {
    const statuses = tests.map(({ status }) => status);

    if (!statuses.length) {
        return 'missing';
    }

    return ['failed', 'flaky', 'passed', 'skipped'].find((status) => statuses.includes(status)) ?? 'skipped';
}

function main() {
    const options = parseArgs(process.argv.slice(2));
    const outFolder = path.dirname(path.resolve(options.out));
    const runs = options.results.map((entry) => readRun(entry, outFolder));
    const tests = runs.flatMap((run) => run.tests);
    const byScenario = new Map();
    const names = new Map();

    tests.forEach((test) => {
        test.scenarios.forEach((description) => {
            const key = annotationKey(description) ?? description;

            byScenario.set(key, [...(byScenario.get(key) ?? []), test]);
            names.set(key, description);
        });
    });

    const root = options.features && path.resolve(options.features);
    const planned = options.plan.length
        ? options.plan.flatMap(parsePlan)
        : featureFiles(root).flatMap((file) => parseFeature(file, root));
    const scenarios = planned.map((scenario) => {
        const key = scenarioKey(scenario.feature, scenario.name);
        const covering = byScenario.get(key) ?? [];

        byScenario.delete(key);

        return {
            ...scenario,
            key,
            status: !covering.length && scenario.notApplicable ? 'na' : scenarioStatus(covering),
            tests: covering.map(({ scenarios: ignored, ...test }) => test),
            search: [scenario.feature, scenario.name, ...covering.map((test) => `${test.file} ${test.title}`)].join(' ').toLowerCase()
        };
    });
    const data = {
        id: runs.map((run) => `${run.name}@${run.startTime ?? ''}`).join('|'),
        runs: runs.map((run) => run.name),
        scenarios,
        unmatched: [...byScenario.keys()].map((key) => names.get(key)).sort()
    };
    const escapeHtml = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;');

    fs.mkdirSync(outFolder, { recursive: true });
    fs.writeFileSync(options.out, PAGE
        .replaceAll('__TITLE__', () => escapeHtml(options.title))
        .replace('__DATA__', () => JSON.stringify(data).replace(/</g, '\\u003c')));

    const count = (status) => scenarios.filter((scenario) => scenario.status === status).length;

    console.log(`${scenarios.length} scenarios: ${count('passed')} passed, ${count('failed')} failed, ${count('flaky')} flaky, `
        + `${count('skipped')} skipped, ${count('missing')} without a test, ${count('na')} not applicable; ${data.unmatched.length} annotations without a scenario`);
    console.log(`Report: ${options.out}`);
}

main();
