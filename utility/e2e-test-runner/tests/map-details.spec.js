import { test, expect, fromScenario, GLOBAL_STATE, testDetails } from './fixtures.js';
import { login } from './helpers/auth.js';
import { openAppTarget } from './helpers/navigation.js';
import { openMapViewer } from './helpers/map.js';
import { openViewerDetails, editOpenDetails, saveFromViewer, detailsPanel } from './helpers/details.js';
import { viewerContextPayload } from './helpers/content.js';

function romeMap() {
    return { version: 2, map: { projection: 'EPSG:900913', center: { x: 12.5, y: 41.9, crs: 'EPSG:4326' }, zoom: 6, layers: [] } };
}

/** Side bar button opening the details of the map ("About this content"). */
function aboutButton(page) {
    return page.locator('button:has(.glyphicon-sheet)').first();
}

/** Opens the About tab of the properties panel in edit mode. */
async function editAbout(page) {
    await openViewerDetails(page);
    const panel = await editOpenDetails(page);
    await panel.getByRole('tab', { name: 'About' }).click();

    return panel;
}

async function writeDetails(panel, text) {
    const editor = panel.locator('.public-DraftEditor-content');
    await editor.click();
    await editor.press('ControlOrMeta+a');
    if (text) {
        await editor.pressSequentially(text, { delay: 10 });
    } else {
        await editor.press('Delete');
    }
}

/** Turns the edit mode of the open properties panel off. */
async function stopEditing(page) {
    const edit = detailsPanel(page).locator('button:has(.glyphicon-edit)');
    await expect(edit).toHaveClass(/btn-success/);
    await edit.click();
    await expect(edit).not.toHaveClass(/btn-success/);
    await expect(detailsPanel(page).locator('.public-DraftEditor-content')).toHaveCount(0);
}

async function closePanel(page) {
    await detailsPanel(page).locator('button:has(.glyphicon-1-close)').first().click();
}

test.describe('Map details', () => {
    test.beforeEach(async({ page }) => {
        await login(page);
    });

    test('Details are written and read from the side bar', testDetails(fromScenario('Maps/Options/Details — Add details'), GLOBAL_STATE), async({ page, data }) => {
        const map = await data.map({ data: romeMap() });
        const text = 'Details of the map written by the E2E suite';

        await openMapViewer(page, map.id);
        await writeDetails(await editAbout(page), text);
        await saveFromViewer(page);
        // Saved, the details stay readable in the panel.
        await expect(detailsPanel(page).getByText(text).first()).toBeVisible();
        await closePanel(page);

        // Once written, the details get their own button in the side bar.
        await expect(aboutButton(page)).toBeVisible();
        await aboutButton(page).click();
        await expect(page.getByText(text).first()).toBeVisible({ timeout: 15000 });
    });

    test('Details set to open at startup show in a modal when the map opens', testDetails(fromScenario('Maps/Options/Details — Settings details'), GLOBAL_STATE), async({ page, data }) => {
        const map = await data.map({ data: romeMap() });
        const text = 'Details shown at startup';

        await openMapViewer(page, map.id);
        const panel = await editAbout(page);
        await writeDetails(panel, text);
        await panel.getByRole('tab', { name: 'Settings' }).click();
        await panel.getByRole('checkbox', { name: 'Show as modal' }).check();
        await panel.getByRole('checkbox', { name: 'Show at startup' }).check();
        await stopEditing(page);
        await saveFromViewer(page);

        await openAppTarget(page, '#/');
        await openMapViewer(page, map.id);
        await expect(page.getByRole('dialog').filter({ hasText: text })).toBeVisible({ timeout: 20000 });
    });

    test('Details are edited', fromScenario('Maps/Options/Details — Edit details'), async({ page, data }) => {
        const map = await data.map({ data: romeMap() });
        await data.details(map, '<p>Original details</p>');

        await openMapViewer(page, map.id);
        await test.step('Edit the text of the About tab and save', async() => {
            await writeDetails(await editAbout(page), 'Edited details');
            await saveFromViewer(page);
        });

        await test.step('Disable the edit mode: the panel shows the new details', async() => {
            await stopEditing(page);
            await expect(detailsPanel(page).getByText('Edited details')).toBeVisible();
            await expect(detailsPanel(page).getByText('Original details')).toHaveCount(0);
            await closePanel(page);
        });

        await test.step('Click on About this content: the details are the new ones', async() => {
            await aboutButton(page).click();
            await expect(page.getByText('Edited details').first()).toBeVisible({ timeout: 15000 });
            await expect(page.getByText('Original details')).toHaveCount(0);
        });
    });

    test('Details are removed', fromScenario('Maps/Options/Details — Delete details'), async({ page, data }) => {
        const map = await data.map({ data: romeMap() });
        await data.details(map, '<p>Details to remove</p>');

        await openMapViewer(page, map.id);
        await expect(aboutButton(page)).toBeVisible({ timeout: 15000 });
        await writeDetails(await editAbout(page), '');
        await saveFromViewer(page);

        await openMapViewer(page, map.id);
        await expect(aboutButton(page)).toHaveCount(0);
    });

    test('Details of a map in a context are written there and open at startup', testDetails(fromScenario('Maps/Options/Details — Add details on context map (@GH-12441)'), GLOBAL_STATE), async({ page, api, data }) => {
        // The plugins of the map viewer, Details, ResourceDetails and Save among them.
        const context = await data.context({ data: await viewerContextPayload(page) });
        const map = await data.map({ data: romeMap() });
        await api.setAttribute(map.id, 'context', String(context.id));
        const text = 'Details of the context map';
        const contextMap = `#/context/${context.name}/${map.id}`;

        await test.step('Open the map context', async() => {
            await openAppTarget(page, contextMap);
            await expect(page.locator('.ms-brand-navbar')).toContainText(map.name, { timeout: 30000 });
            await expect(aboutButton(page)).toHaveCount(0);
        });

        const preview = page.locator('.ms-details-preview');
        await test.step('Open the properties, edit, enter a text in About, Show at startup in Settings, Save', async() => {
            const panel = await editAbout(page);
            await writeDetails(panel, text);
            await panel.getByRole('tab', { name: 'Settings' }).click();
            await panel.getByRole('checkbox', { name: 'Show at startup' }).check();
            await saveFromViewer(page);
            await closePanel(page);
        });

        // Details set to show at startup open as soon as they are saved.
        await test.step('The details are visible', async() => {
            await expect(preview).toContainText(text, { timeout: 15000 });
            await expect(aboutButton(page)).toHaveClass(/\bactive\b/);
        });

        await test.step('Click on X: the details button stays in the side bar', async() => {
            // The close button sits in the header of the panel holding the details.
            await preview.locator('xpath=ancestor::*[.//span[contains(@class, "glyphicon-1-close")]][1]').locator('button:has(.glyphicon-1-close)').first().click();
            await expect(preview).toHaveCount(0);
            await expect(aboutButton(page)).toBeVisible();
            await expect(aboutButton(page)).not.toHaveClass(/\bactive\b/);
        });

        await test.step('Click on About this content: the details are visible', async() => {
            await aboutButton(page).click();
            await expect(preview).toContainText(text, { timeout: 15000 });
        });

        await test.step('Go back to the homepage and open the context again: the details show at startup', async() => {
            await openAppTarget(page, '#/');
            await expect(preview).toHaveCount(0);
            await openAppTarget(page, contextMap);
            await expect(preview).toContainText(text, { timeout: 30000 });
        });
    });
});
