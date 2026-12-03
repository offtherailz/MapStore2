/**
 * GeoStory helpers.
 *
 * A story opens in view mode; the editing tools only exist after switching to edit mode.
 */

import { expect } from '@playwright/test';
import { resolveAppUrl } from './navigation.js';

/** Response of the request that reads the data of a story. */
function storyDataResponse(page, id) {
    const url = new RegExp(`/rest/geostore/data/${id}$`);

    return page.waitForResponse((response) => url.test(response.url()) && response.request().method() === 'GET');
}

/** Error notifications and alerts shown on the page. */
function errors(page) {
    return page.locator('.notification-error, .alert-danger').filter({ visible: true });
}

/**
 * Loads the application on a story and waits for its data.
 *
 * The story page is a hash route of the application: reached from another page of the
 * application it does not reload it, and a story opened again on the same URL is not
 * read again. A story reached that way is also read a second time, half a second after a
 * login (epics/geostory.js reloadGeoStoryOnLoginLogout), which replaces the edits made in
 * between. The application is therefore always loaded from a blank page.
 */
async function navigateToStory(page, id) {
    const response = storyDataResponse(page, id);
    await page.goto('about:blank');
    await page.goto(resolveAppUrl(`#/geostory/${id}`));

    return response;
}

/**
 * Opens a story and waits until it is loaded.
 *
 * A story that cannot be read shows the same empty state as an empty story, so the
 * story is loaded only once its data were read without error; it is ready to be edited
 * once it shows its sections, or the empty state when it has none.
 *
 * @param {import('@playwright/test').Page} page
 * @param {number} id resource id of a GEOSTORY
 */
async function openGeostory(page, id) {
    const response = await navigateToStory(page, id);
    expect(response.status(), `status of the data of story ${id}`).toBe(200);
    await expect(page.locator('.ms-brand-navbar')).toBeVisible({ timeout: 30000 });
    await expect(page.getByText('This story is empty').or(page.locator('.ms-section')).first()).toBeVisible({ timeout: 30000 });
}

/**
 * Opens a story the current visitor cannot read and checks the error it gets.
 *
 * @param {number} status HTTP status of the data of the story
 * @param {string} message message of the error notification
 */
async function expectGeostoryDenied(page, id, status, message) {
    const response = await navigateToStory(page, id);
    expect(response.status(), `status of the data of story ${id}`).toBe(status);
    await expect(errors(page)).toHaveText([new RegExp(`Error\\s*${message}`)], { timeout: 20000 });
    await expect(page.locator('.ms-section')).toHaveCount(0);
}

/** Switches a story opened with openGeostory from view mode to edit mode. */
async function enterEditMode(page) {
    await page.locator('button:has(.glyphicon-pencil)').first().click();
    await expect(page.locator('button:has(.glyphicon-plus)').first()).toBeVisible({ timeout: 15000 });
}

/**
 * Adds a section through the add bar.
 *
 * @param {string} type section glyph suffix, e.g. 'title', 'paragraph', 'media'
 */
async function addSection(page, type) {
    const sections = page.locator('.ms-section');
    const before = await sections.count();
    // Right after the story or its edit mode opens, the add bar can drop the click: it is
    // repeated until the story holds one more section.
    await expect(async() => {
        if (!await page.locator('.add-bar-popover').isVisible()) {
            await page.locator('button:has(.glyphicon-plus)').last().click({ timeout: 2000 });
        }
        await page.locator(`.add-bar-popover button:has(.glyphicon-story-${type}-section)`).click({ timeout: 2000 });
        await expect(sections).toHaveCount(before + 1, { timeout: 3000 });
    }).toPass({ timeout: 20000 });
}

/**
 * Saves the story resource through the top toolbar. The confirmation of a previous save
 * can still be on screen, so the save is the upload of the story data.
 */
async function saveGeostory(page) {
    const saved = page.waitForResponse((r) => /\/rest\/geostore\/data\/\d+/.test(r.url()) && r.request().method() === 'PUT');
    await page.locator('.ms-brand-navbar button:has(.glyphicon-floppy-disk)').first().click();
    expect((await saved).ok()).toBe(true);
    await expect(page.getByText('Saved successfully')).toBeVisible({ timeout: 20000 });
}

export { openGeostory, expectGeostoryDenied, errors, enterEditMode, addSection, saveGeostory };
