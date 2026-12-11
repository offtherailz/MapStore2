/* eslint-disable no-console */

/**
 * Prepares the instance before any suite runs:
 *
 * 1. checks that the administrator credentials are accepted, so a wrong environment
 *    fails once with a clear message instead of in every test;
 * 2. removes fixtures left behind by an interrupted run, so every run starts from the
 *    same state and the suites stay idempotent.
 *
 * Fixture cleanup failures are reported but never fatal: an instance with a read-only
 * user store (LDAP-direct profile) rejects the user and group lookups, and the suites
 * that need them are feature-gated anyway.
 */

import { adapter } from './adapter.js';
import { createGeoStoreClient, FIXTURE_PREFIX } from './api/geostore.js';
import { createExtensionsClient } from './api/extensions.js';
import { config } from './config.js';

/**
 * @returns {Promise<{status: number, id?: number}>} status of the details request
 * and, when authenticated, the id of the user
 */
async function authenticate(username, password) {
    const client = await createGeoStoreClient({ username, password });

    try {
        const user = await client.whoAmI();

        return { status: 200, id: Number(user?.id) };
    } catch (error) {
        const status = Number(/failed: (\d{3})/.exec(error.message)?.[1] ?? 0);

        if (!status) {
            throw error;
        }

        return { status };
    } finally {
        await client.dispose();
    }
}

async function checkAdministrator() {
    if (!config.adminPassword) {
        throw new Error(
            '[e2e] MS_PASSWORD is not set. MapStore has no default administrator password: '
            + 'use the one the instance was initialized with (INITIAL_ADMIN_PASSWORD).'
        );
    }

    const { status } = await authenticate(config.adminUser, config.adminPassword);

    if (status === 200) {
        return;
    }

    if (status !== 401) {
        // Some user stores (LDAP direct) do not expose the details endpoint: the
        // login suites are then the ones that tell whether the credentials work.
        console.warn(`[e2e] administrator check inconclusive (HTTP ${status}), continuing`);
        return;
    }

    throw new Error(
        `[e2e] the instance at ${config.baseURL} rejects MS_USER '${config.adminUser}' (HTTP ${status}). `
        + 'Check BASE_URL, MS_USER and MS_PASSWORD.'
    );
}

async function cleanFixtures() {
    let client;

    try {
        client = await createGeoStoreClient();
        const removed = await client.deleteFixtures(FIXTURE_PREFIX);
        const total = removed.resources + removed.users + removed.groups + removed.tags + removed.ipRanges;

        if (total > 0) {
            console.log(
                `[e2e] cleaned ${total} leftover ${FIXTURE_PREFIX}* fixtures `
                + `(${removed.resources} resources, ${removed.users} users, ${removed.groups} groups, ${removed.tags} tags, ${removed.ipRanges} IP ranges)`
            );
        }
    } catch (error) {
        console.warn(`[e2e] fixture cleanup skipped: ${error.message}`);
    } finally {
        await client?.dispose();
    }
}

async function cleanExtensions() {
    let client;

    try {
        client = await createExtensionsClient();
        const removed = await client.removeFixtures();

        if (removed > 0) {
            console.log(`[e2e] uninstalled ${removed} leftover E2E extensions`);
        }
    } catch (error) {
        console.warn(`[e2e] extension cleanup skipped: ${error.message}`);
    } finally {
        await client?.dispose();
    }
}

async function globalSetup() {
    await adapter.beforeSetup?.();
    await checkAdministrator();
    // E2E_KEEP_FIXTURES leaves the fixtures of a run that is still going on the same instance.
    // A read-only run changes nothing on the instance, leftovers included.
    if (!process.env.E2E_KEEP_FIXTURES && process.env.E2E_LEVEL !== 'readonly') {
        await cleanFixtures();
        await cleanExtensions();
    }
    await adapter.afterSetup?.();
}

export default globalSetup;
