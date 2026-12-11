import { test, expect, describeIfFeature, fromScenario, READ_ONLY, testDetails } from './fixtures.js';
import { config, getIdentity, hasFeature } from './config.js';
import { openAppTarget } from './helpers/navigation.js';
import { logout } from './helpers/auth.js';
import { routeLocalConfig } from './helpers/localConfig.js';

const ACCOUNT_MENU = 'button.dropdown-toggle.btn-success';

const LOGOUT_ISSUE = { annotation: { type: 'issue', description: 'https://github.com/geosolutions-it/geostore/issues/604' } };
const REFRESH_COOKIE_ISSUE = { annotation: { type: 'issue', description: 'https://github.com/geosolutions-it/geostore/issues/606' } };

/** How often MapStore asks the backend to refresh the token: well within a short token lifetime. */
const TOKEN_REFRESH_INTERVAL = 5000;

/**
 * Signs in with the Keycloak button of the login dialog: MapStore redirects to the login
 * page of Keycloak, which redirects back once the credentials are accepted.
 */
async function keycloakLogin(page, { username, password }) {
    // OpenID providers hide the account info unless their configuration asks for it.
    await routeLocalConfig(page, (served) => ({
        ...served,
        tokenRefreshInterval: TOKEN_REFRESH_INTERVAL,
        authenticationProviders: served.authenticationProviders.map((provider) => provider.type === 'openID'
            ? { ...provider, showAccountInfo: true }
            : provider)
    }));
    await openAppTarget(page, '#/');
    await page.locator('#mapstore-login-menu').click();
    await page.getByRole('menuitem', { name: 'Login' }).click();
    await page.getByRole('button', { name: 'Keycloak' }).click();
    await page.locator('#username').fill(username);
    await page.locator('#password').fill(password);
    await page.locator('#kc-login').click();
    await expect(page.locator(ACCOUNT_MENU)).toBeVisible({ timeout: 30000 });
}

/** Role shown by the user details dialog of the account menu. */
async function accountRole(page) {
    await page.locator(ACCOUNT_MENU).click();
    await page.getByRole('menuitem', { name: 'Account Info' }).click();
    const details = page.locator('.ms-user-details-table');
    await expect(details).toBeVisible();
    const role = await details.getByText('Role').locator('xpath=ancestor::*[contains(@class,"row")][1]').innerText();
    await page.getByRole('dialog').filter({ hasText: 'User Details' }).getByRole('button').first().click();

    return role;
}

/**
 * Signs out from the account menu and waits for the backend to end the session: MapStore
 * shows the anonymous menu before its logout request is answered.
 */
async function signOut(page) {
    const loggedOut = page.waitForResponse((response) => response.request().method() === 'DELETE'
        && response.url().includes('rest/geostore/session/logout'));

    await logout(page);
    expect((await loggedOut).status()).toBe(204);
}

/**
 * Records the access tokens the page sends to the backend, oldest first, so a test can
 * tell when MapStore got a new one.
 */
function trackAccessTokens(page) {
    const tokens = [];

    page.on('request', (request) => {
        const [scheme, token] = (request.headers().authorization ?? '').split(' ');

        if (scheme === 'Bearer' && token && tokens[tokens.length - 1] !== token) {
            tokens.push(token);
        }
    });

    return tokens;
}

/** Seconds between the issue and the expiry of a JWT access token. */
function tokenLifetime(token) {
    const { exp, iat } = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());

    return exp - iat;
}

/**
 * Starts the OpenID login the way the Keycloak button does. Keycloak shows its login form
 * only when it holds no session for the browser: otherwise it sends the user straight back.
 */
async function expectKeycloakAsksCredentials(page, { provider = 'keycloak' }) {
    await page.goto(new URL(`rest/geostore/openid/${provider}/login`, config.baseURL).href);
    await expect(page.locator('#username')).toBeVisible();
    await expect(page.locator('#kc-login')).toBeVisible();
}

function refreshTokenCookies(page) {
    return page.context().cookies().then((cookies) => cookies.filter(({ name }) => name === 'refresh_token'));
}

/** Tests on token expiry wait for a whole token lifetime, so they need short lived tokens. */
const MAX_TOKEN_LIFETIME = 60;

describeIfFeature('oidc', 'OpenID login', () => {
    test('A Keycloak administrator signs in and out', testDetails(fromScenario('Authentication — Login/logout as Keycloak user with admin credential'), READ_ONLY), async({ page }) => {
        const identity = getIdentity('oidcAdmin');
        test.skip(!identity, 'Requires an oidcAdmin identity');

        await keycloakLogin(page, identity);
        await page.locator(ACCOUNT_MENU).click();
        for (const manager of ['Manage Accounts', 'Manage Groups', 'Manage Tags', 'Manage IP Ranges']) {
            await expect(page.locator('.dropdown-menu li').filter({ hasText: manager }).first()).toBeVisible();
        }
        await page.keyboard.press('Escape');
        expect(await accountRole(page)).toMatch(/Admin/);
        await logout(page);
        await expect(page.locator(ACCOUNT_MENU)).toHaveCount(0);
    });

    test('A Keycloak user signs in and out', testDetails(fromScenario('Authentication — Login/logout as Keycloak user'), READ_ONLY), async({ page }) => {
        const identity = getIdentity('oidcUser');
        test.skip(!identity, 'Requires an oidcUser identity');

        await keycloakLogin(page, identity);
        await page.locator(ACCOUNT_MENU).click();
        await expect(page.locator('.dropdown-menu li').filter({ hasText: 'Manage Accounts' })).toHaveCount(0);
        await page.keyboard.press('Escape');
        expect(await accountRole(page)).toMatch(/User/);
        await logout(page);
        await expect(page.locator(ACCOUNT_MENU)).toHaveCount(0);
    });

    test('Signing out ends the Keycloak session', testDetails(LOGOUT_ISSUE, READ_ONLY), async({ page }) => {
        const identity = getIdentity('oidcUser');
        test.skip(!identity, 'Requires an oidcUser identity');

        await keycloakLogin(page, identity);
        await signOut(page);
        await expectKeycloakAsksCredentials(page, identity);
    });

    test('Signing out after a token refresh ends the Keycloak session', testDetails(LOGOUT_ISSUE, READ_ONLY), async({ page }) => {
        const identity = getIdentity('oidcUser');
        test.skip(!identity, 'Requires an oidcUser identity');
        const tokens = trackAccessTokens(page);

        await keycloakLogin(page, identity);
        await expect.poll(() => tokens.length).toBeGreaterThan(0);
        const lifetime = tokenLifetime(tokens[0]);
        test.skip(lifetime > MAX_TOKEN_LIFETIME, `Requires access tokens lasting ${MAX_TOKEN_LIFETIME} seconds at most`);
        test.setTimeout((lifetime + 60) * 1000);
        const [cookieAtLogin] = await refreshTokenCookies(page);

        // The backend grants the refresh MapStore keeps asking for only late in the token lifetime.
        await expect.poll(() => tokens.length, { timeout: lifetime * 1000 }).toBeGreaterThan(1);
        await expect(page.locator(ACCOUNT_MENU)).toBeVisible();
        const cookiesAfterRefresh = await refreshTokenCookies(page);
        expect(cookiesAfterRefresh).toHaveLength(1);
        expect(cookiesAfterRefresh[0].path).toBe(cookieAtLogin.path);
        expect(cookiesAfterRefresh[0].expires === -1).toBe(cookieAtLogin.expires === -1);

        await signOut(page);
        await expectKeycloakAsksCredentials(page, identity);
    });

    test('Signing out with an expired access token ends the Keycloak session', testDetails(LOGOUT_ISSUE, READ_ONLY), async({ page }) => {
        const identity = getIdentity('oidcUser');
        test.skip(!identity, 'Requires an oidcUser identity');
        const tokens = trackAccessTokens(page);

        await keycloakLogin(page, identity);
        await expect.poll(() => tokens.length).toBeGreaterThan(0);
        const token = tokens[tokens.length - 1];
        const lifetime = tokenLifetime(token);
        test.skip(lifetime > MAX_TOKEN_LIFETIME, `Requires access tokens lasting ${MAX_TOKEN_LIFETIME} seconds at most`);
        test.setTimeout((lifetime + 90) * 1000);
        const headers = { Authorization: `Bearer ${token}` };

        // Leaving MapStore stops its refresh timer, as closing the tab or suspending the computer does.
        await page.goto('about:blank');
        await expect.poll(
            async() => (await page.request.get('rest/geostore/users/user/details', { headers })).status(),
            { timeout: (lifetime + 30) * 1000, intervals: [2000] }
        ).not.toBe(200);

        const response = await page.request.delete('rest/geostore/session/logout', { headers });
        expect(response.status()).toBe(204);
        await expectKeycloakAsksCredentials(page, identity);
    });

    test('The refresh token cookie is removed on sign out', testDetails(REFRESH_COOKIE_ISSUE, READ_ONLY), async({ page }) => {
        const identity = getIdentity('oidcUser');
        test.skip(!identity, 'Requires an oidcUser identity');

        await keycloakLogin(page, identity);
        const cookies = await refreshTokenCookies(page);
        expect(cookies).toHaveLength(1);
        expect(cookies[0].httpOnly).toBe(true);
        expect(cookies[0].value).not.toBe('');

        await signOut(page);
        await expect.poll(() => refreshTokenCookies(page)).toEqual([]);
    });

    test('The refresh token cookie ends with the browser session and is limited to the backend path', testDetails(REFRESH_COOKIE_ISSUE, READ_ONLY), async({ page }) => {
        const identity = getIdentity('oidcUser');
        test.skip(!identity, 'Requires an oidcUser identity');
        test.skip(!hasFeature('oidcSessionCookie'), 'Requires feature oidcSessionCookie');

        await keycloakLogin(page, identity);
        const cookies = await refreshTokenCookies(page);
        expect(cookies).toHaveLength(1);
        expect(cookies[0].expires).toBe(-1);
        expect(cookies[0].path).toBe(new URL('rest/geostore', config.baseURL).pathname);
    });
});
