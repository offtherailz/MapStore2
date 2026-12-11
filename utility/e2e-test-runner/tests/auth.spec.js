import { test, expect, fromScenario, READ_ONLY, testDetails } from './fixtures.js';
import { config } from './config.js';
import { adapter } from './adapter.js';
import { ACCOUNT_MENU, formLogin, loginRejected, logout, openAccountMenu, readAccountInfo } from './helpers/auth.js';

/** Entries of the account menu reserved to administrators. */
const ADMIN_ENTRIES = ['Manage Accounts', 'Manage Groups', 'Manage Tags', 'Manage IP Ranges'];

/**
 * Authentication suite.
 */
test.describe('Authentication', () => {
    test.beforeEach(() => {
        test.skip(Boolean(adapter.login), 'The project signs in without the MapStore login form');
    });

    test('Admin can sign in and sign out', testDetails(fromScenario('Authentication — Login/logout as admin'), READ_ONLY), async({ page }) => {
        await test.step('Open MapStore, click Login, enter the admin credentials and click Sign-in', async() => {
            await formLogin(page, config.adminUser, config.adminPassword, { submit: 'button' });
        });

        await test.step('The admin is signed in: account menu with the user name and the managers', async() => {
            await expect(page.locator(ACCOUNT_MENU)).toBeVisible();
            const menu = await openAccountMenu(page);
            await expect(menu.locator('.dropdown-header')).toHaveText(config.adminUser);
            for (const entry of ADMIN_ENTRIES) {
                await expect(menu.getByRole('menuitem', { name: entry })).toBeVisible();
            }
            await page.keyboard.press('Escape');
            expect(await readAccountInfo(page)).toEqual({ name: config.adminUser, role: 'Admin' });
        });

        await test.step('Sign out: the anonymous menu offers Login again', async() => {
            await logout(page);
            await expect(page.locator(ACCOUNT_MENU)).toHaveCount(0);
            await page.locator('#mapstore-login-menu').click();
            await expect(page.getByRole('menuitem', { name: 'Login' })).toBeVisible();
            await expect(page.getByRole('menuitem', { name: 'Account Info' })).toHaveCount(0);
        });
    });

    test('Login fails with invalid credentials and shows an error', READ_ONLY, async({ page }) => {
        await test.step('Submit intentionally invalid credentials', async() => {
            const error = await loginRejected(page, 'wronguser', 'wrongpassword');
            await expect(error).toHaveText(/^Login Fail\s*Username or password incorrect$/);
        });

        await test.step('The visitor stays anonymous', async() => {
            await expect(page.locator(ACCOUNT_MENU)).toHaveCount(0);
        });
    });
});
