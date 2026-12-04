/**
 * Application context helpers.
 *
 * The context creator is a four step wizard. Its buttons share their labels with other
 * buttons of the page, so every locator is scoped to the creator page.
 */

import { expect } from '@playwright/test';
import { homeUrlPattern, openAppTarget, moveAwayFromTooltips } from './navigation.js';
import { ensureSignedIn } from './auth.js';

const CREATOR = '#page-context-creator';
const STEPS = ['General Settings', 'Configure Map', 'Configure Plugins', 'Theme'];

/**
 * Resolves once the creator has loaded the list of the plugins: it sets up the wizard
 * again with it, clearing what was typed in the fields before.
 */
function creatorLoaded(page) {
    return page.waitForResponse((r) => r.url().includes('pluginsConfig.json'));
}

/** Opens the creator through the homepage menu: a hash jump alone bounces back home. */
async function openContextCreator(page) {
    const ready = creatorLoaded(page);
    await page.getByRole('button', { name: 'Add Resource' }).click();
    await page.getByRole('menuitem', { name: 'Create context' }).click();
    await expect(page.locator(CREATOR)).toBeVisible({ timeout: 30000 });
    await ready;
}

/**
 * Fills the mandatory fields of the first step. Both are required: the wizard refuses to
 * advance while either is empty.
 */
async function fillGeneralSettings(page, name, windowTitle = name) {
    await page.getByPlaceholder('Enter app context name...').fill(name);
    await page.getByPlaceholder('Enter window title...').fill(windowTitle);
}

/** Name of the active step: the stepper shows it in bold. */
function activeStep(page) {
    return page.getByRole('button').locator('strong').filter({ hasText: new RegExp(`^(${STEPS.join('|')})$`) }).innerText();
}

/**
 * Advances the wizard to the next step. A click on Next is lost while the step is still
 * validating its fields, so it is repeated until the next step is the active one.
 */
async function wizardNext(page) {
    const current = await activeStep(page);
    const next = STEPS[STEPS.indexOf(current) + 1];
    await expect(async() => {
        if (await activeStep(page) === current) {
            await page.locator(CREATOR).getByRole('button', { name: 'Next' }).click({ timeout: 2000 });
        }
        expect(await activeStep(page)).toBe(next);
    }).toPass({ timeout: 20000 });
}

/** Searches a resource from the homepage and returns its card. */
async function findCard(page, name) {
    await openAppTarget(page, '#/');
    await page.getByPlaceholder('Search...').first().fill(name);
    const searched = page.waitForResponse((response) => response.url().includes('extjs/search/list')
        && (response.request().postData() ?? '').includes(name));
    await page.keyboard.press('Enter');
    await searched;

    return page.locator('.ms-resource-card').filter({ hasText: name });
}

/** Opens the context creator on an existing context, from its card. */
async function editContext(page, card) {
    const ready = creatorLoaded(page);
    await card.locator(':is(button, a):has(.glyphicon-pencil)').first().click();
    await expect(page.locator(CREATOR)).toBeVisible({ timeout: 30000 });
    await ready;
}

/** Saves the context from the last step of the wizard, which then goes back home. */
async function saveContext(page) {
    await page.locator(CREATOR).getByRole('button', { name: /^save$/i }).click();
    await expect(page.getByText('Saved successfully')).toBeVisible({ timeout: 20000 });
    await expect(page).toHaveURL(homeUrlPattern(), { timeout: 20000 });
}

/**
 * Creates a context through the creator: name, default map, the plugins chosen by
 * `configurePlugins` on the plugins step, default theme. The context is adopted by the data
 * factory, and the application is loaded again: a context opened in the page where the
 * creator saved it bounces back home.
 *
 * @param {() => Promise<void>} configurePlugins runs on the plugins step
 * @returns {Promise<{id: number, name: string}>}
 */
async function createContextInWizard(page, api, data, configurePlugins) {
    // A context name ends up in the URL, so it stays free of the usual separators.
    const name = `E2E_context${Math.random().toString(36).slice(2, 8)}`;

    await openContextCreator(page);
    await fillGeneralSettings(page, name);
    await wizardNext(page);
    await wizardNext(page);
    await configurePlugins();
    await wizardNext(page);
    await saveContext(page);

    const found = await api.findResources('CONTEXT', name);
    expect(found, `context ${name} found through the API`).toHaveLength(1);
    const [resource] = found;
    data.track({ id: resource.id, name, category: 'CONTEXT' });
    await page.reload();
    await ensureSignedIn(page);

    return { id: resource.id, name };
}

/**
 * Titles of the plugin cards of one column of the plugins step. Cards nest the cards of
 * their children (e.g. "Attribute Table" under "List of layers"): they are listed too.
 *
 * @param {'available'|'enabled'} side
 */
function pluginTitles(page, side) {
    return page.locator(`${CREATOR} .ms2-transfer-${side === 'available' ? 'left' : 'right'} .mapstore-side-card-title`);
}

/** Moves the named plugins from the available column to the enabled one. */
async function enablePlugins(page, names) {
    for (const name of names) {
        await page.locator(`${CREATOR} .ms2-transfer-left .mapstore-side-card-title`).getByText(name, { exact: true }).click();
        await page.locator(CREATOR).getByRole('button', { name: '>', exact: true }).click();
        await expect(pluginTitles(page, 'enabled').getByText(name, { exact: true })).toBeVisible();
    }
}

/**
 * Ticks a child plugin (e.g. "Language" under "Brand Navbar") in the enabled column: a
 * child moves there with its parent, but stays off until ticked.
 */
async function activateChildPlugin(page, name) {
    const head = page.locator(`${CREATOR} .ms2-transfer-right .ms-head`)
        .filter({ has: page.locator('.mapstore-side-card-title').getByText(name, { exact: true }) });
    await head.locator('button:has(.glyphicon-unchecked)').click();
    await expect(head.locator('button:has(.glyphicon-check)')).toBeVisible();
}

/** Moves every available plugin to the enabled column. */
async function enableAllPlugins(page) {
    await page.locator(CREATOR).getByRole('button', { name: '>>', exact: true }).click();
    await expect(pluginTitles(page, 'available')).toHaveCount(0);
}

/**
 * Checks that the Import button of the creator does nothing past the first step: it looks
 * disabled and a click only shows its tooltip, never the import overlay.
 */
async function expectImportDisabled(page) {
    const importButton = page.locator(CREATOR).getByRole('button', { name: 'Import', exact: true });
    await expect(importButton).toHaveClass(/disabled/);
    await importButton.click({ force: true });
    await expect(page.getByText('To import a context, go to Step 1')).toBeVisible();
    await expect(page.getByText('Drop a previously exported context.json file')).toBeHidden();
    await moveAwayFromTooltips(page);
}

export {
    CREATOR,
    STEPS,
    openContextCreator,
    fillGeneralSettings,
    wizardNext,
    findCard,
    editContext,
    saveContext,
    createContextInWizard,
    pluginTitles,
    enablePlugins,
    activateChildPlugin,
    enableAllPlugins,
    expectImportDisabled
};

