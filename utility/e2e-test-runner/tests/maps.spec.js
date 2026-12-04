import { test, expect, fromScenario } from './fixtures.js';
import { hasFeature } from './config.js';
import { login, logout } from './helpers/auth.js';
import { supports } from './adapter.js';
import { openAppTarget, moveAwayFromTooltips } from './helpers/navigation.js';
import { FIXTURE_LAYER_NAME, FIXTURE_LAYER_TITLE } from './helpers/map.js';

const SAVE = '.ms-brand-navbar button:has(.glyphicon-floppy-disk)';
const SAVE_AS = '.ms-brand-navbar button:has(.glyphicon-floppy-open)';

/** Pending changes mark a save button with a yellow dot (plugins/ResourcesCatalog/Save.jsx). */
const PENDING_DOT = /ms-notification-circle warning/;

test.describe('Maps', () => {
    test('Admin can create and delete a map', fromScenario('Maps/CreateDelete — Create a Map', 'Maps/CreateDelete — Delete a Map (@GH-11435)'), async({ page, api, data }) => {
        const mapName = data.name('map');

        await test.step('Sign in as admin', async() => {
            await login(page);
        });

        await test.step('Open "Create map" from the Add Resource menu', async() => {
            await page.getByRole('button', { name: 'Add Resource' }).click();
            await page.getByRole('menuitem', { name: 'Create map' }).click();
        });

        await test.step('Save the new map with a unique name', async() => {
            const saveAsButton = page.locator('button:has(.glyphicon-floppy-open)');
            await expect(saveAsButton).toBeVisible();
            await saveAsButton.click();
            await page.getByRole('textbox').fill(mapName);
            await page.getByRole('button', { name: 'Create' }).click();
            await expect(page.getByText('Saved successfully')).toBeVisible();
        });

        await test.step('Adopt the saved map, so it is removed even if a later step fails', async() => {
            const [resource] = await api.findResources('MAP', mapName);
            expect(resource, `map ${mapName} not found through the API`).toBeTruthy();
            data.track({ id: resource.id, name: mapName, category: 'MAP' });
        });

        await test.step('Navigate back to homepage and verify the map appears in the grid', async() => {
            await openAppTarget(page, '#/');
            await expect(page.locator('.ms-resource-card').filter({ hasText: mapName })).toBeVisible();
        });

        await test.step('Delete the map and confirm', async() => {
            const card = page.locator('.ms-resource-card').filter({ hasText: mapName });
            await card.locator('.glyphicon-option-vertical').click();
            await page.getByRole('menuitem', { name: 'Delete' }).click();
            await expect(page.getByText('Are you sure you want to delete this resource?')).toBeVisible();
            await page.getByRole('button', { name: 'Delete' }).click();
        });

        await test.step('Verify the map is no longer in the grid', async() => {
            await expect(page.locator('.ms-resource-card').filter({ hasText: mapName })).toHaveCount(0);
        });
    });

    test('The pending changes dot follows the layers added to a new map', fromScenario('Maps/CreateDelete — Create a Map'), async({ page, api, data }) => {
        test.skip(!hasFeature('geoserverIntegration'), 'Requires feature geoserverIntegration');
        const mapName = data.name('map');
        const saveAs = page.locator(SAVE_AS).first();

        await test.step('Add Resource, Create map: the Save as button has no yellow dot', async() => {
            await login(page);
            await page.getByRole('button', { name: 'Add Resource' }).click();
            await page.getByRole('menuitem', { name: 'Create map' }).click();
            await expect(page.locator('.ms-drawer-menu-button')).toBeVisible({ timeout: 30000 });
            await expect(saveAs).toBeVisible();
            await expect(saveAs).not.toHaveClass(PENDING_DOT);
            await expect(page.locator(SAVE)).toHaveCount(0);
        });

        await test.step('Open the catalog and add a layer: the dot shows on Save as', async() => {
            await page.locator('button.ms-drawer-menu-button:has(.glyphicon-1-layer)').click();
            await moveAwayFromTooltips(page);
            await page.locator('button.toc-toolbar-button:has(.glyphicon-add-layer)').click();
            const catalog = page.locator('.ms-catalog-panel');
            await expect(catalog).toBeVisible({ timeout: 15000 });
            await expect(catalog.locator('.Select-value-label').first()).toHaveText('Local GeoServer WMS');
            await catalog.getByRole('textbox', { name: 'Search' }).fill(FIXTURE_LAYER_TITLE);
            await page.keyboard.press('Enter');
            await catalog.locator('.ms-catalog-card').filter({ hasText: FIXTURE_LAYER_NAME }).first().locator('button:has(.glyphicon-plus)').first().click();
            await expect(page.locator('.ms-node-layer').filter({ hasText: FIXTURE_LAYER_TITLE })).toBeVisible({ timeout: 15000 });
            await catalog.locator('button:has(.glyphicon-1-close)').first().click();
            await expect(saveAs).toHaveClass(PENDING_DOT);
        });

        await test.step('Save as with a name and Create: no dot on Save nor on Save as', async() => {
            await moveAwayFromTooltips(page);
            await saveAs.click();
            await page.getByRole('textbox').fill(mapName);
            await page.getByRole('button', { name: 'Create' }).click();
            await expect(page.getByText('Saved successfully')).toBeVisible();
            const [resource] = await api.findResources('MAP', mapName);
            expect(resource, `map ${mapName} not found through the API`).toBeTruthy();
            data.track({ id: resource.id, name: mapName, category: 'MAP' });
            await expect(page.locator(SAVE).first()).toBeVisible();
            await expect(page.locator(SAVE).first()).not.toHaveClass(PENDING_DOT);
            await expect(saveAs).not.toHaveClass(PENDING_DOT);
        });

        await test.step('Go back to the homepage: the new map is there, with its layer', async() => {
            await openAppTarget(page, '#/');
            await expect(page.locator('.ms-resource-card').filter({ hasText: mapName })).toBeVisible();
            const saved = await api.getData((await api.findResources('MAP', mapName))[0].id);
            expect(saved.map.layers.filter(({ group }) => group !== 'background').map(({ name }) => name)).toEqual([FIXTURE_LAYER_NAME]);
        });
    });

    test('A saved map shows its thumbnail and details in the viewer', fromScenario('Maps/Options/Details — Add details'), async({ page, data }) => {
        const map = await data.map();
        await data.publish(map);
        await data.thumbnail(map, { everyone: true });
        await data.details(map, '<p>E2E details paragraph</p>', { everyone: true });

        async function expectDetailsPanel() {
            await openAppTarget(page, `#/viewer/${map.id}`);
            await page.locator('.ms-brand-navbar button:has(.glyphicon-details)').first().click();
            const panel = page.locator('.ms-resource-detail');
            const thumbnail = panel.locator('img');
            await expect(thumbnail).toHaveAttribute('src', /rest\/geostore\/data\/\d+\/raw\?decode=datauri/, { timeout: 20000 });
            await expect.poll(() => thumbnail.evaluate((image) => image.complete && image.naturalWidth), { timeout: 15000 })
                .toBeGreaterThan(0);
            await panel.getByRole('tab', { name: 'About' }).click();
            await expect(panel.getByText('E2E details paragraph')).toBeVisible({ timeout: 15000 });
        }

        await test.step('Signed in administrator', async() => {
            await login(page);
            await expectDetailsPanel();
        });

        await test.step('Anonymous visitor of the public map', async(step) => {
            step.skip(!supports('anonymousDetails'), 'No properties panel for anonymous visitors here');
            await openAppTarget(page, '#/');
            await logout(page);
            await expectDetailsPanel();
        });
    });
});
