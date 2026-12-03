import { expect } from '@playwright/test';
import { config } from '../config.js';
import { adapter } from '../adapter.js';
import { openAppTarget, openDropdown } from './navigation.js';

/**
 * Logs in to MapStore2 with the given credentials, through the login form.
 *
 * @param {import('@playwright/test').Page} page
 * @param {string} username
 * @param {string} password
 */
async function formLogin(page, username = config.adminUser, password = config.adminPassword) {
    await openAppTarget(page, '#/');
    const loginEntry = page.getByRole('menuitem', { name: 'Login' });
    await openDropdown(page.locator('#mapstore-login-menu'), loginEntry);
    await loginEntry.click();
    await page.getByRole('textbox', { name: 'Username' }).click();
    await page.getByRole('textbox', { name: 'Username' }).fill(username);
    await page.getByRole('textbox', { name: 'Username' }).press('Tab');
    await page.getByRole('textbox', { name: 'Password' }).fill(password);
    await page.getByRole('textbox', { name: 'Password' }).press('Enter');
    // Waits for the outcome, so callers can assert either: a signed in user gets the
    // green account menu toggle, a rejected one an error in the login dialog.
    const signedIn = page.locator('button.dropdown-toggle.btn-success');
    const rejected = page.locator('[role="alert"].alert-danger');
    await expect(signedIn.or(rejected).first()).toBeVisible({ timeout: 15000 });
}

/**
 * Logs out of MapStore2.
 *
 * @param {import('@playwright/test').Page} page
 */
async function menuLogout(page) {
    const logoutEntry = page.locator('[role="menuitem"] .glyphicon-log-out');
    await openDropdown(page.locator('#mapstore-login-menu'), logoutEntry);
    await logoutEntry.click();
    await expect(page.locator('#mapstore-login-menu')).toBeVisible();
}

/**
 * Closes the login dialog, which stays open after a rejected login.
 *
 * @param {import('@playwright/test').Page} page
 */
async function closeLoginDialog(page) {
    const dialog = page.locator('[role="dialog"]').filter({ has: page.getByRole('heading', { name: 'Login' }) });

    await dialog.getByRole('button', { name: 'Close' }).first().click();
    await expect(dialog).toHaveCount(0);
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
    const signedIn = await page.locator('button.dropdown-toggle.btn-success')
        .waitFor({ state: 'visible', timeout: 5000 })
        .then(() => true, () => false);

    if (!signedIn) {
        await login(page);
    }
}

const ensureSignedIn = adapter.ensureSignedIn ?? ensureFormSignedIn;

export { login, logout, closeLoginDialog, ensureSignedIn };
