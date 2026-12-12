import { test, expect, fromScenario, fromGuide } from './fixtures.js';
import { login } from './helpers/auth.js';
import { openAppTarget } from './helpers/navigation.js';
import { openGeostory, enterEditMode, addSection, saveGeostory, errors } from './helpers/geostory.js';
import { detailsPanel, openViewerDetails, editOpenDetails, saveFromViewer } from './helpers/details.js';

/**
 * Writes the text content of an empty section: a click on its placeholder opens the text
 * editor. The click that closes the editor of another content is not passed to the
 * placeholder, so it is repeated until the editor opens. The editor commits the text to
 * the story when it loses the focus, e.g. on the next click.
 *
 * @param {import('@playwright/test').Locator} section
 */
async function writeContent(section, text) {
    const editor = section.locator('.public-DraftEditor-content');
    await expect(async() => {
        await section.locator('.ms-text-placeholder').click({ timeout: 2000 });
        await expect(editor).toBeVisible({ timeout: 2000 });
    }).toPass({ timeout: 20000 });
    await editor.pressSequentially(text, { delay: 20 });
    await expect(editor).toHaveText(text);
}

test.describe('GeoStory', () => {
    test.beforeEach(async({ page }) => {
        await login(page);
    });

    test('Saved geostory opens on its empty state', async({ page, data }) => {
        const story = await data.geostory();

        await openGeostory(page, story.id);

        await expect(page.getByText(story.name)).toBeVisible();
        await expect(page.getByText('This story is empty')).toBeVisible();
    });

    test('Title section can be added and survives a reload', async({ page, data }) => {
        const story = await data.geostory();
        const sectionTitle = 'E2E story section';

        await openGeostory(page, story.id);
        await enterEditMode(page);

        await test.step('Add a title section and write into it', async() => {
            await addSection(page, 'title');
            await writeContent(page.locator('.ms-section').first(), sectionTitle);
        });

        await test.step('Save the story and reload it', async() => {
            await saveGeostory(page);
            await openGeostory(page, story.id);
            await expect(page.locator('.ms-section')).toHaveText([sectionTitle]);
        });
    });

    test('Admin can create and delete a geostory from the homepage', fromScenario('GeoStory/CreateDelete — Create a GeoStory', 'GeoStory/CreateDelete — Delete a GeoStory'), async({ page, api, data }) => {
        const storyName = data.name('geostory');
        const description = 'Geostory described by the E2E suite';

        await test.step('Create a geostory', async() => {
            await page.getByRole('button', { name: 'Add Resource' }).click();
            await page.getByRole('menuitem', { name: 'Create geostory' }).click();
            await expect(page.locator('.ms-brand-navbar')).toBeVisible({ timeout: 30000 });
        });

        await test.step('Save as, enter a unique name and save', async() => {
            await page.locator('.ms-brand-navbar button:has(.glyphicon-floppy-open), '
                + '.ms-brand-navbar button:has(.glyphicon-floppy-disk)').first().click();
            await page.getByRole('textbox').fill(storyName);
            await page.getByRole('button', { name: /^(create|save)$/i }).click();
            await expect(page).toHaveURL(/#\/geostory\/\d+/, { timeout: 20000 });
        });

        await test.step('Adopt the story, so it is removed even if a later step fails', async() => {
            const [resource] = await api.findResources('GEOSTORY', storyName);
            expect(resource, `geostory ${storyName} not found through the API`).toBeTruthy();
            data.track({ id: resource.id, name: storyName, category: 'GEOSTORY' });
        });

        // The Save as dialog only asks for the name: the description is entered in the
        // properties panel of the story.
        await test.step('Enter the description in the properties and save', async() => {
            // The save button of the top bar is marked while there are changes to save.
            const save = page.locator('.ms-brand-navbar button:has(.glyphicon-floppy-disk)').first();
            await expect(save).not.toHaveClass(/ms-notification-circle/);
            await openViewerDetails(page);
            await editOpenDetails(page);
            await detailsPanel(page).locator('.ms-details-info-field').filter({ hasText: 'Description' }).locator('input').fill(description);
            await expect(save).toHaveClass(/ms-notification-circle/);
            await saveFromViewer(page);
            await expect(save).not.toHaveClass(/ms-notification-circle/);
            await expect(errors(page)).toHaveCount(0);
            const resources = await api.findResources('GEOSTORY', storyName);
            expect(resources.map((resource) => [resource.name, resource.description])).toEqual([[storyName, description]]);
        });

        await test.step('Go back to the homepage: the new geostory is listed, and can be deleted', async() => {
            await openAppTarget(page, '#/');
            const card = page.locator('.ms-resource-card').filter({ hasText: storyName });
            await expect(card).toBeVisible({ timeout: 15000 });
            await card.locator('.glyphicon-option-vertical').click();
            await page.getByRole('menuitem', { name: 'Delete' }).click();
            await page.getByRole('button', { name: 'Delete' }).click();
            await expect(page.locator('.ms-resource-card').filter({ hasText: storyName })).toHaveCount(0);
        });
    });

    test('The preview shows the story without the editing tools, and edit brings them back', fromGuide('exploring-stories.md', 'View Mode'), async({ page, data }) => {
        const story = await data.geostory();
        const builder = page.locator('.ms-geostory-builder');
        const editable = page.locator('.ms-section [contenteditable="true"]');

        await openGeostory(page, story.id);
        await enterEditMode(page);
        await addSection(page, 'title');
        await writeContent(page.locator('.ms-section').first(), 'E2E preview title');
        await expect(builder).toBeVisible();

        await test.step('Check: Show preview hides the builder and makes the text read only', async() => {
            await page.locator('button:has(.glyphicon-preview)').click();
            await expect(builder).toHaveCount(0);
            await expect(page.locator('.ms-section').getByText('E2E preview title')).toBeVisible();
            await page.locator('.ms-section').getByText('E2E preview title').click();
            await expect(editable).toHaveCount(0);
        });

        await test.step('Check: Edit story brings the builder back and the text can be edited', async() => {
            await page.locator('button:has(.glyphicon-pencil)').first().click();
            await expect(builder).toBeVisible();
            await page.locator('.ms-section').getByText('E2E preview title').click();
            await expect(editable.first()).toBeVisible();
        });
    });

    test('Paragraph section can be added', async({ page, data }) => {
        const story = await data.geostory();

        await openGeostory(page, story.id);
        await enterEditMode(page);
        await addSection(page, 'paragraph');

        await expect(page.getByText('Paragraph Section')).toBeVisible({ timeout: 15000 });
        await expect(page.getByText('Insert text here...')).toBeVisible();
    });

    test('Title and paragraph sections are kept when the story is reopened', async({ page, data }) => {
        const story = await data.geostory();
        const titleText = 'E2E story title';
        const paragraphText = 'E2E story paragraph';

        await openGeostory(page, story.id);
        await enterEditMode(page);

        await test.step('Write a title section', async() => {
            await addSection(page, 'title');
            await writeContent(page.locator('.ms-section').first(), titleText);
        });

        await test.step('Write a paragraph section', async() => {
            await addSection(page, 'paragraph');
            await expect(page.getByText('Insert text here...')).toBeVisible({ timeout: 15000 });
            await writeContent(page.locator('.ms-section').last(), paragraphText);
        });

        await test.step('Save, reopen and find both texts', async() => {
            await saveGeostory(page);
            await openGeostory(page, story.id);
            await expect(page.locator('.ms-section')).toHaveText([titleText, paragraphText]);
        });
    });

    test('Section content can be removed', async({ page, api, data }) => {
        const story = await data.geostory();

        await openGeostory(page, story.id);
        await enterEditMode(page);
        await addSection(page, 'title');
        await expect(page.getByText('Title Section')).toBeVisible({ timeout: 15000 });

        // Control: saved before the removal, the story holds the section.
        await saveGeostory(page);
        expect((await api.getData(story.id)).sections).toHaveLength(1);

        await test.step('Remove the content of the section and confirm', async() => {
            await expect(page.locator('[contenteditable="true"]')).toHaveCount(1);

            // The section toolbar sits at the right edge of the content. A title section holds
            // a single content: removing it leaves no section in the story.
            await page.getByText('Title Section').hover();
            await page.locator('button.square-button.no-border:has(.glyphicon-trash)').first().click();
            await expect(page.getByText('Do you want to remove this content from the story?')).toBeVisible();
            await page.getByRole('button', { name: 'Yes' }).click();

            await expect(page.locator('[contenteditable="true"]')).toHaveCount(0, { timeout: 15000 });
        });

        await test.step('The saved story has no section left', async() => {
            await saveGeostory(page);
            const saved = await api.getData(story.id);
            expect(saved.sections ?? []).toHaveLength(0);
        });
    });
});
