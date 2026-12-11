/**
 * Shared fixtures for the E2E suites.
 *
 * Specs import `test` and `expect` from here instead of `@playwright/test`, so they
 * get an authenticated GeoStore client and a data factory whose objects are always
 * removed, even when the test fails halfway through.
 */

import { readFileSync } from 'node:fs';
import { test as base, expect } from '@playwright/test';
import { supports } from './adapter.js';
import { createGeoStoreClient, uniqueName } from './api/geostore.js';
import { getIdentity, hasFeature } from './config.js';
import { contextPayload } from './helpers/content.js';

/**
 * @typedef {object} DataFactory
 * @property {(overrides?: object) => Promise<object>} map
 * @property {(overrides?: object) => Promise<object>} dashboard
 * @property {(overrides?: object) => Promise<object>} geostory
 * @property {(overrides?: object) => Promise<object>} context
 * @property {(overrides?: object) => Promise<object>} user `{ id, name, password, role }`
 * @property {(overrides?: object) => Promise<object>} group
 * @property {(overrides?: object) => Promise<object>} tag
 * @property {(resource: object, options?: object) => Promise<object>} thumbnail attach a generated thumbnail
 * @property {(resource: object, html: string, options?: object) => Promise<object>} details attach a details page
 * @property {(resource: object) => Promise<void>} publish make a resource readable by everyone
 * @property {(label: string) => string} name unique fixture name, not persisted
 * @property {(resource: object) => void} track adopt a resource created by the UI
 * @property {(user: {id: number, name: string}) => void} trackUser adopt a user created by the UI
 * @property {(group: {id: number, groupName: string}) => void} trackGroup adopt a group created by the UI
 * @property {(range: {id: number}) => void} trackIPRange adopt an IP range created by the UI
 * @property {(tag: {id: number, name: string}) => void} trackTag adopt a tag created by the UI
 */

/** 1x1 PNG, the smallest image a thumbnail can hold. */
const THUMBNAIL_DATA_URI = 'data:image/png;base64,'
    + 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

const test = base.extend({
    /**
     * Every page starts with the cookie policy accepted and the guided tours turned off:
     * the cookie banner and the tour overlay both intercept clicks on what sits under them.
     */
    page: async({ page }, use) => {
        // Legacy key, still honoured by epics/cookies.js and independent of the storage prefix.
        await page.addInitScript(() => window.localStorage.setItem('cookies-policy-approved', 'true'));
        // A tour does not start once its "do not show again" flag is stored, under the key
        // `[namespace:]mapstore.plugin.tutorial.<tour id>.disabled`. The tours have many
        // ids, so every such key reads as set.
        await page.addInitScript(() => {
            const getItem = Storage.prototype.getItem;
            Storage.prototype.getItem = function(key) {
                return /mapstore\.plugin\.tutorial\..+\.disabled$/.test(key) ? 'true' : getItem.call(this, key);
            };
        });
        // The privacy panel covers the page until it is answered. With optional categories
        // configured it offers "reject" (necessary cookies only); with none, only "close".
        const privacyPanel = page.locator('section.mapstore-privacy-panel');
        await page.addLocatorHandler(privacyPanel, async(panel) => {
            await panel.locator('#privacy-reject, #privacy-close').first().click();
        });
        await use(page);
    },

    /** Administrator-level GeoStore client. */
    api: async({}, use) => {
        const client = await createGeoStoreClient();

        await use(client);
        await client.dispose();
    },

    /**
     * Test data factory. Everything it creates is deleted after the test, in reverse
     * creation order, through the API — so teardown does not depend on the UI.
     */
    data: async({ api }, use, testInfo) => {
        const bundle = testInfo.titlePath[0] ?? 'suite';
        const created = { resources: [], users: [], groups: [], tags: [], ipRanges: [] };

        const factory = {
            name: (label) => uniqueName(bundle, label),

            track: ({ id, name, category = 'MAP' }) => {
                created.resources.push({ id, name, category });
            },

            trackUser: ({ id, name }) => {
                created.users.push({ id, name });
            },

            trackGroup: ({ id, groupName }) => {
                created.groups.push({ id, groupName });
            },

            trackIPRange: ({ id }) => {
                created.ipRanges.push({ id });
            },

            trackTag: ({ id, name }) => {
                created.tags.push({ id, name });
            },

            map: async(overrides = {}) => {
                const resource = await api.createResource({
                    name: uniqueName(bundle, 'map'),
                    category: 'MAP',
                    data: { version: 2, map: { center: { x: 11, y: 43, crs: 'EPSG:4326' }, zoom: 5, layers: [] } },
                    ...overrides
                });

                created.resources.push(resource);

                return resource;
            },

            dashboard: async(overrides = {}) => {
                const resource = await api.createResource({
                    name: uniqueName(bundle, 'dashboard'),
                    category: 'DASHBOARD',
                    data: { widgets: [], layouts: {} },
                    ...overrides
                });

                created.resources.push(resource);

                return resource;
            },

            geostory: async(overrides = {}) => {
                const resource = await api.createResource({
                    name: uniqueName(bundle, 'geostory'),
                    category: 'GEOSTORY',
                    data: { type: 'cascade', sections: [] },
                    ...overrides
                });

                created.resources.push(resource);

                return resource;
            },

            context: async(overrides = {}) => {
                const resource = await api.createResource({
                    // A context name ends up in the URL, so it stays free of the usual separators.
                    name: `E2E_context${Math.random().toString(36).slice(2, 8)}`,
                    category: 'CONTEXT',
                    data: contextPayload(),
                    ...overrides
                });

                created.resources.push(resource);

                return resource;
            },

            /**
             * Creates a user. With `reuse`, the test only needs a user other than the
             * administrator, not a new account: where accounts are not created
             * (`accounts` unsupported) the configured standard user (MS_USER_STANDARD) is
             * returned instead, without an id. A test that changes or removes the user
             * never passes `reuse`.
             */
            user: async({ reuse = false, ...overrides } = {}) => {
                if (reuse && !supports('accounts')) {
                    const standardUser = getIdentity('standardUser');
                    base.skip(!standardUser, 'No standard user configured (MS_USER_STANDARD)');

                    return { name: standardUser.username, password: standardUser.password, role: 'USER' };
                }
                base.skip(!supports('accounts'), 'Users are not created in GeoStore here');
                const name = overrides.name ?? uniqueName(bundle, 'user');
                const user = await api.createUser({
                    name,
                    password: overrides.password ?? 'E2ePassword!1',
                    role: overrides.role ?? 'USER',
                    enabled: overrides.enabled ?? true
                });

                created.users.push(user);

                return user;
            },

            group: async(overrides = {}) => {
                base.skip(!supports('accounts'), 'Groups are not created in GeoStore here');
                const group = await api.createGroup({
                    groupName: overrides.groupName ?? uniqueName(bundle, 'group'),
                    ...overrides
                });

                created.groups.push(group);

                return group;
            },

            tag: async(overrides = {}) => {
                const tag = await api.createTag({ name: uniqueName(bundle, 'tag'), ...overrides });

                created.tags.push(tag);

                return tag;
            },

            /**
             * Stores a thumbnail the way MapStore does: a THUMBNAIL resource holding a data
             * URI, linked from the `thumbnail` attribute of the resource. It gets the same
             * readers as the resource, so call `publish` first for public resources.
             */
            thumbnail: async(resource, { everyone = false } = {}) => {
                const thumbnail = await api.createResource({
                    name: `${resource.name}_thumbnail`,
                    category: 'THUMBNAIL',
                    data: THUMBNAIL_DATA_URI
                });

                created.resources.push(thumbnail);
                await api.setPermissions(thumbnail.id, { everyone });
                await api.setAttribute(resource.id, 'thumbnail', `rest/geostore/data/${thumbnail.id}/raw?decode=datauri`);

                return thumbnail;
            },

            /** Stores the details page of a resource as MapStore does: a linked DETAILS resource. */
            details: async(resource, html, { everyone = false } = {}) => {
                const details = await api.createResource({
                    name: `${resource.name}_details`,
                    category: 'DETAILS',
                    data: html
                });

                created.resources.push(details);
                await api.setPermissions(details.id, { everyone });
                await api.setAttribute(resource.id, 'details', `rest/geostore/data/${details.id}`);

                return details;
            },

            publish: async(resource) => {
                await api.setPermissions(resource.id, { everyone: true });
            }
        };

        await use(factory);

        // Teardown is best effort: one failure must not hide the others.
        for (const resource of created.resources.reverse()) {
            await api.deleteResource(resource.id).catch(() => {});
        }

        for (const user of created.users.reverse()) {
            await api.deleteUser(user.id).catch(() => {});
        }

        for (const group of created.groups.reverse()) {
            await api.deleteGroup(group.id).catch(() => {});
        }

        for (const tag of created.tags.reverse()) {
            await api.deleteTag(tag.id).catch(() => {});
        }

        for (const range of created.ipRanges.reverse()) {
            await api.deleteIPRange(range.id).catch(() => {});
        }
    }
});

/**
 * Declares a group of tests that only runs when a capability is available.
 * Use it for whole spec files; use `test.skip(!hasFeature(...))` for a single test.
 *
 * @param {string} feature see KNOWN_FEATURES in config.js
 * @param {string} title
 * @param {() => void} body
 */
function describeIfFeature(feature, title, body) {
    test.describe(title, () => {
        // Callback form: in describe scope Playwright expects a predicate, not a boolean.
        test.skip(() => !hasFeature(feature), `Requires feature ${feature}`);
        body();
    });
}

/**
 * Steps of the scenarios, by scenario name without its tags, read from the plans of
 * E2E_SCENARIO_PLANS (comma-separated JSON files, see scripts/scenario-report.mjs).
 */
const scenarioSteps = new Map();
for (const file of (process.env.E2E_SCENARIO_PLANS ?? '').split(',').map((entry) => entry.trim()).filter(Boolean)) {
    for (const scenario of JSON.parse(readFileSync(file, 'utf8')).scenarios ?? []) {
        scenarioSteps.set(scenario.name, scenario.steps ?? []);
    }
}

/** A scenario and its steps as Markdown, for the description of the tests that cover it. */
function scenarioDescription(scenario) {
    const steps = scenarioSteps.get(scenario.replace(/\s*\(@[^)]*\)\s*$/, '')) ?? [];

    return [`**${scenario}**`, '', ...steps.map((step, index) => `${index + 1}. ${(step.step ?? step).replace(/^\*\s*/, '')}`)].join('\n');
}

// Issue tracker the `@GH-<number>` tags of the scenarios point to.
const ISSUES_URL = process.env.E2E_ISSUES_URL ?? 'https://github.com/geosolutions-it/MapStore2/issues/';

/**
 * Records the original manual scenarios a test comes from, keeping the imported
 * CucumberStudio corpus traceable without a separate tracking document.
 *
 * Each scenario is a `cucumber` annotation. Reporters also get what they know how to
 * show: an `issue` annotation with the URL of every `@GH-<number>` tag, the feature and
 * the scenario as `feature` and `story` labels (Allure groups the tests by them) and,
 * with E2E_SCENARIO_PLANS, the steps of the scenarios as `description`.
 *
 * @param {...string} scenarios e.g. 'Maps/CreateDelete — Create a Map (@GH-11458)'
 */
function fromScenario(...scenarios) {
    const annotation = [];
    const issues = new Set();
    for (const description of scenarios) {
        const [feature, ...rest] = description.split(' — ');
        annotation.push({ type: 'cucumber', description });
        if (rest.length) {
            annotation.push({ type: 'allure.label.feature', description: feature });
            annotation.push({ type: 'allure.label.story', description: rest.join(' — ') });
        }
        for (const [, number] of description.matchAll(/@GH-(\d+)/g)) {
            issues.add(number);
        }
    }
    if (scenarioSteps.size) {
        annotation.push({ type: 'description', description: scenarios.map(scenarioDescription).join('\n\n') });
    }
    for (const number of issues) {
        annotation.push({ type: 'issue', description: `${ISSUES_URL}${number}` });
    }

    return { annotation };
}

/**
 * Describes a test in plain words, next to its code: where it starts, the steps and what
 * is expected. Reporters show the text as the description of the test, so that who
 * reviews a run can compare it with what the test did.
 *
 * @param {string} text Markdown, indented as the code around it
 * @param {object} [options]
 * @param {number[]} [options.issues] numbers of the issues the test is about
 */
function describedAs(text, { issues = [] } = {}) {
    const lines = text.replace(/^\s*\n|\s+$/g, '').split('\n');
    const indent = Math.min(...lines.filter((line) => line.trim()).map((line) => line.match(/^ */)[0].length));
    return {
        annotation: [
            { type: 'description', description: lines.map((line) => line.slice(indent)).join('\n') },
            ...issues.map((number) => ({ type: 'issue', description: `${ISSUES_URL}${number}` }))
        ]
    };
}

/**
 * Records the page of the user guide a test follows, for the tests written from the
 * documentation instead of a manual scenario.
 *
 * @param {string} page file of docs/user-guide, e.g. 'navigation-toolbar.md'
 * @param {string} [section] heading of the page
 */
function fromGuide(page, section) {
    return { annotation: [{ type: 'guide', description: `docs/user-guide/${page}${section ? ` — ${section}` : ''}` }] };
}

/**
 * Details of the counter-check of a test: its steps again, with an expectation that is
 * wrong on purpose. A counter-check is declared with `test.fail`, because it must fail,
 * and a failure is its success: it shows that the test it mirrors does check what it
 * says. Share the steps of the two in a function taking the expected values.
 * Counter-checks run with E2E_COUNTERCHECKS=1.
 *
 * @example test.fail('Counter-check: the filter "Pi" lists Genova', COUNTER_CHECK, body)
 */
const COUNTER_CHECK = { tag: '@countercheck' };

/**
 * What a test does to the instance it runs on, as a tag, to choose the tests to run on an
 * instance that is not disposable (`--level`, see the testing guide).
 * - READ_ONLY: nothing is created or changed on the server.
 * - no level: the test creates resources named `E2E_…` and removes them.
 * - GLOBAL_STATE: users, groups, IP ranges, extensions, data or settings of a service, or
 *   anything the removal of the fixtures does not take away.
 */
const READ_ONLY = { tag: '@readonly' };
const GLOBAL_STATE = { tag: '@global' };

/**
 * Joins details of a test, such as the ones of `fromScenario` and a level.
 *
 * @example test('title', testDetails(fromScenario('Feature — Scenario'), GLOBAL_STATE), body)
 */
function testDetails(...parts) {
    return {
        annotation: parts.flatMap((part) => part.annotation ?? []),
        tag: parts.flatMap((part) => part.tag ?? [])
    };
}

export { test, expect, describeIfFeature, fromScenario, fromGuide, describedAs, testDetails, COUNTER_CHECK, READ_ONLY, GLOBAL_STATE, THUMBNAIL_DATA_URI };
