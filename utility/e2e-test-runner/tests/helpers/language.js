import { expect } from '@playwright/test';
import { supports } from '../adapter.js';

/**
 * Switches the language of the application.
 *
 * With the language selector of the top bar the page stays as it is. Without it
 * (`languageSelector` unsupported) the current page is loaded again with the `locale`
 * parameter, which the application reads at startup: what is not saved is lost, so call it
 * once the state the test checks is saved.
 *
 * @param {import('@playwright/test').Page} page
 * @param {object} language
 * @param {string} language.code locale code, e.g. `it-IT`
 * @param {string} language.label name of the language in the selector, e.g. `Italiano`
 */
async function switchLanguage(page, { code, label }) {
    if (supports('languageSelector')) {
        await page.locator('#mapstore-langselector').click();
        await page.getByRole('menuitem').filter({ has: page.locator(`img[alt="${label}"]`) }).click();
        await expect(page.locator('#mapstore-langselector img')).toHaveAttribute('alt', label);
        return;
    }
    const url = new URL(page.url());
    url.searchParams.set('locale', code);
    // A change of the query alone would keep the application loaded in the old language.
    await page.goto('about:blank');
    await page.goto(url.toString());
    await expect(page.locator('html')).toHaveAttribute('lang', code, { timeout: 30000 });
}

/** Italian, the second language of the default configuration. */
const ITALIAN = { code: 'it-IT', label: 'Italiano' };

export { switchLanguage, ITALIAN };
