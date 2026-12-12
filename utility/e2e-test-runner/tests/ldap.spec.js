import { test, expect, describeIfFeature, fromScenario, READ_ONLY, testDetails } from './fixtures.js';
import { getIdentity } from './config.js';
import { ACCOUNT_MENU, login, logout, readAccountInfo } from './helpers/auth.js';

describeIfFeature('ldap', 'LDAP', () => {
    test('LDAP user can sign in and sign out', testDetails(fromScenario('Authentication — Login/logout as LDAP user'), READ_ONLY), async({ page }) => {
        // A profile may declare a dedicated ldapUser; otherwise the standard user of
        // the environment is expected to live in the LDAP store.
        const identity = getIdentity('ldapUser') ?? getIdentity('standardUser');
        test.skip(!identity, 'Requires an ldapUser identity or MS_USER_STANDARD/MS_PASSWORD_STANDARD');

        await test.step('Sign in with LDAP standard user credentials', async() => {
            await login(page, identity.username, identity.password, { submit: 'button' });
        });

        await test.step('Verify the menu of the signed in user is available and no error alert is shown', async() => {
            await expect(page.locator(ACCOUNT_MENU)).toBeVisible();
            await expect(page.locator('[role="alert"].alert-danger')).toHaveCount(0);
        });

        await test.step('Open Account Info from the user menu, read it and close it', async() => {
            await test.step(`Check: the account is "${identity.username}" with the role "User"`, async() => {
                expect(await readAccountInfo(page)).toEqual({ name: identity.username, role: 'User' });
            });
        });

        await test.step('Sign out and verify anonymous state is restored', async() => {
            await logout(page);
            await expect(page.locator(ACCOUNT_MENU)).toHaveCount(0);
        });
    });
});
