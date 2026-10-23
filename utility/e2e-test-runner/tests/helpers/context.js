/**
 * Application context helpers.
 *
 * The context creator is a four step wizard. Each step can raise its own guided tour,
 * whose buttons share the labels of the wizard ones, so every locator is scoped to the
 * creator page and the tour is dismissed before each interaction.
 */

import { expect } from '@playwright/test';
import { dismissTutorial, openAppTarget } from './navigation.js';

const CREATOR = '#page-context-creator';
const STEPS = ['General Settings', 'Configure Map', 'Configure Plugins', 'Theme'];

/** Opens the creator through the homepage menu: a hash jump alone bounces back home. */
async function openContextCreator(page) {
    await page.getByRole('button', { name: 'Add Resource' }).click();
    await page.getByRole('menuitem', { name: 'Create context' }).click();
    await expect(page.locator(CREATOR)).toBeVisible({ timeout: 30000 });
    await dismissTutorial(page);
}

/**
 * Fills the mandatory fields of the first step. Both are required: the wizard refuses to
 * advance while either is empty.
 */
async function fillGeneralSettings(page, name, windowTitle = name) {
    await page.getByPlaceholder('Enter app context name...').fill(name);
    await page.getByPlaceholder('Enter window title...').fill(windowTitle);
}

/** Advances the wizard, dismissing the tour of the step first. */
async function wizardNext(page) {
    await dismissTutorial(page, { timeout: 3000 });
    await page.locator(CREATOR).getByRole('button', { name: 'Next' }).click();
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
    await card.locator(':is(button, a):has(.glyphicon-pencil)').first().click();
    await expect(page.locator(CREATOR)).toBeVisible({ timeout: 30000 });
    await dismissTutorial(page);
}

/** Saves the context from the last step of the wizard, which then goes back home. */
async function saveContext(page) {
    await dismissTutorial(page, { timeout: 3000 });
    await page.locator(CREATOR).getByRole('button', { name: /^save$/i }).click();
    await expect(page.getByText('Saved successfully')).toBeVisible({ timeout: 20000 });
    await expect(page).toHaveURL(/#\/(\?.*)?$/, { timeout: 20000 });
}

export { CREATOR, STEPS, openContextCreator, fillGeneralSettings, wizardNext, findCard, editContext, saveContext };

