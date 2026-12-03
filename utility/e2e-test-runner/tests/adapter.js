/**
 * Project adapter.
 *
 * A project built on MapStore runs these suites unchanged and replaces only what it does
 * differently. E2E_ADAPTER is the path of a module, relative to the working directory,
 * that exports any of:
 *
 * - `login(page, username, password)`, `logout(page)`, `ensureSignedIn(page)`:
 *   sign in and out, when it is not done with the MapStore login form (e.g. a gateway);
 * - `apiContextOptions({ username, password, baseURL })`: options of the Playwright
 *   request context used by the API clients, in place of the Basic authentication
 *   (e.g. `{ storageState }` or `{ extraHTTPHeaders }`);
 * - `beforeSetup()`, `afterSetup()`: run before and after the global setup of the runner
 *   (e.g. to publish the resources the project suites need).
 *
 * Without E2E_ADAPTER every function is the MapStore one.
 */

import path from 'node:path';
import { pathToFileURL } from 'node:url';

const adapter = process.env.E2E_ADAPTER
    ? await import(pathToFileURL(path.resolve(process.cwd(), process.env.E2E_ADAPTER)).href)
    : {};

/**
 * Options of the request context of an API client.
 *
 * @param {object} options
 * @param {string} options.username
 * @param {string} options.password
 * @param {string} options.baseURL base URL of the service the client calls
 */
async function apiContextOptions({ username, password, baseURL }) {
    const custom = await adapter.apiContextOptions?.({ username, password, baseURL });

    return {
        baseURL,
        ...(custom ?? {
            extraHTTPHeaders: {
                Authorization: `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`
            }
        })
    };
}

export { adapter, apiContextOptions };
