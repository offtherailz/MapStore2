import { expect, test } from '@playwright/test';
import { config } from '../config.js';
import { adapter, supports } from '../adapter.js';
import { openAppTarget, openDropdown } from './navigation.js';

/** The account menu toggle turns green (btn-success) only while a user is signed in. */
const ACCOUNT_MENU = 'button.dropdown-toggle.btn-success';

/** Error alert of the login dialog, shown when the credentials are rejected. */
const LOGIN_ERROR = '[role="alert"].alert-danger';

/**
 * Opens the login dialog from the homepage and submits the credentials, without waiting
 * for the outcome.
 *
 * @param {import('@playwright/test').Page} page
 * @param {string} username
 * @param {string} password
 * @param {object} [options]
 * @param {'enter'|'button'} [options.submit] press Enter in the password field, or click the Sign-in button
 */
async function submitLoginForm(page, username, password, { submit = 'enter' } = {}) {
    await openAppTarget(page, '#/');
    const loginEntry = page.getByRole('menuitem', { name: 'Login' });
    await openDropdown(page.locator('#mapstore-login-menu'), loginEntry);
    await loginEntry.click();
    await page.getByRole('textbox', { name: 'Username' }).click();
    await page.getByRole('textbox', { name: 'Username' }).fill(username);
    await page.getByRole('textbox', { name: 'Username' }).press('Tab');
    await page.getByRole('textbox', { name: 'Password' }).fill(password);

    if (submit === 'button') {
        await page.getByRole('button', { name: 'Sign-in' }).click();
    } else {
        await page.getByRole('textbox', { name: 'Password' }).press('Enter');
    }
}

/**
 * Logs in to MapStore2 with the given credentials, through the login form. Fails as soon
 * as the login dialog reports the credentials as rejected.
 *
 * @param {import('@playwright/test').Page} page
 * @param {string} username
 * @param {string} password
 * @param {object} [options] see submitLoginForm
 */
async function formLogin(page, username = config.adminUser, password = config.adminPassword, options) {
    await submitLoginForm(page, username, password, options);
    const signedIn = page.locator(ACCOUNT_MENU);
    const rejected = page.locator(LOGIN_ERROR);
    await expect(signedIn.or(rejected).first()).toBeVisible({ timeout: 15000 });

    if (await rejected.isVisible()) {
        throw new Error(`Login of "${username}" rejected: ${(await rejected.innerText()).trim()}`);
    }
}

/**
 * Submits credentials expected to be refused and waits for the error of the login dialog,
 * which stays open (see closeLoginDialog). Always uses the MapStore login form.
 *
 * @param {import('@playwright/test').Page} page
 * @param {string} username
 * @param {string} password
 * @returns {Promise<import('@playwright/test').Locator>} the error alert
 */
async function loginRejected(page, username, password) {
    await submitLoginForm(page, username, password);
    const error = page.locator(LOGIN_ERROR);
    await expect(error).toBeVisible({ timeout: 15000 });
    await expect(page.locator(ACCOUNT_MENU)).toHaveCount(0);

    return error;
}

/**
 * Logs out of MapStore2 and waits for the anonymous account menu.
 *
 * @param {import('@playwright/test').Page} page
 */
async function menuLogout(page) {
    const logoutEntry = page.locator('[role="menuitem"] .glyphicon-log-out');
    await openDropdown(page.locator('#mapstore-login-menu'), logoutEntry);
    await logoutEntry.click();
    await expect(page.locator(ACCOUNT_MENU)).toHaveCount(0);
    await expect(page.locator('#mapstore-login-menu')).toBeVisible();
}

/**
 * Closes the login dialog, which stays open after a rejected login.
 *
 * @param {import('@playwright/test').Page} page
 */
async function closeLoginDialog(page) {
    test.skip(!supports('loginForm'), 'No MapStore login dialog here');
    const dialog = page.locator('[role="dialog"]').filter({ has: page.getByRole('heading', { name: 'Login' }) });

    await dialog.getByRole('button', { name: 'Close' }).first().click();
    await expect(dialog).toHaveCount(0);
}

/**
 * Opens the menu of the signed in user and returns it. Its header is the user name.
 *
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<import('@playwright/test').Locator>}
 */
async function openAccountMenu(page) {
    const menu = page.locator('.dropdown-menu').filter({ has: page.getByRole('menuitem', { name: 'Account Info' }) });
    await openDropdown(page.locator(ACCOUNT_MENU), menu.locator('.dropdown-header'));

    return menu;
}

/**
 * Reads the name and the role shown by the Account Info dialog of the account menu, then
 * closes the dialog.
 *
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<{name: string, role: string}>}
 */
async function readAccountInfo(page) {
    const menu = await openAccountMenu(page);
    await menu.getByRole('menuitem', { name: 'Account Info' }).click();
    const details = page.locator('.ms-user-details-table');
    await expect(details).toBeVisible();
    const value = (label) => details.locator('.row').filter({ hasText: new RegExp(`^\\s*${label}:`) })
        .locator('strong').first().innerText();
    const info = { name: await value('Name'), role: await value('Role') };
    await page.getByRole('dialog').filter({ hasText: 'User Details' }).getByRole('button', { name: 'Close' }).last().click();
    await expect(details).toHaveCount(0);

    return info;
}

// A project adapter replaces the functions it signs in and out with, see adapter.js.
const login = adapter.login ?? formLogin;
const logout = adapter.logout ?? menuLogout;

/**
 * Signs in unless the session is still valid, e.g. after a page reload.
 *
 * @param {import('@playwright/test').Page} page
 */
async function ensureFormSignedIn(page) {
    await openAppTarget(page, '#/');
    await expect(page.locator('#mapstore-login-menu')).toBeVisible({ timeout: 30000 });
    const signedIn = await page.locator(ACCOUNT_MENU)
        .waitFor({ state: 'visible', timeout: 5000 })
        .then(() => true, () => false);

    if (!signedIn) {
        await login(page);
    }
}

const ensureSignedIn = adapter.ensureSignedIn ?? ensureFormSignedIn;

export {
    ACCOUNT_MENU,
    login,
    logout,
    closeLoginDialog,
    ensureSignedIn,
    formLogin,
    loginRejected,
    openAccountMenu,
    readAccountInfo
};
