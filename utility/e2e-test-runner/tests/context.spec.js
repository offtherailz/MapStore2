import { test, expect, fromScenario, GLOBAL_STATE, READ_ONLY, testDetails } from './fixtures.js';
import { hasFeature } from './config.js';
import { login, ensureSignedIn } from './helpers/auth.js';
import { openAppTarget, moveAwayFromTooltips } from './helpers/navigation.js';
import {
    CREATOR,
    STEPS,
    openContextCreator,
    fillGeneralSettings,
    wizardNext,
    findCard,
    editContext,
    saveContext,
    pluginTitles,
    enableAllPlugins
} from './helpers/context.js';
import { viewerContextPayload } from './helpers/content.js';
import { errors } from './helpers/geostory.js';
import {
    fixtureLayer,
    openLayersDrawer,
    selectLayerNode,
    layerToolbarButton,
    FIXTURE_LAYER_NAME,
    FIXTURE_LAYER_TITLE
} from './helpers/map.js';
import { EXTENSION_TEXT, extensionZip } from './helpers/extension.js';
import { createExtensionsClient } from './api/extensions.js';

/** Card of a plugin in the plugins step of the creator. */
function pluginCard(page, name) {
    return page.locator(`${CREATOR} .mapstore-side-card`).filter({ hasText: name });
}

test.describe('Application contexts', () => {
    test.beforeEach(async({ page }) => {
        await login(page);
    });

    test('Context creator opens on the general settings step', READ_ONLY, async({ page }) => {
        await openContextCreator(page);

        for (const step of STEPS) {
            await expect(page.locator(CREATOR).getByText(step)).toBeVisible();
        }

        await expect(page.getByPlaceholder('Enter app context name...')).toBeVisible();
    });

    test('Admin creates a context with a catalog layer, all plugins and the dark theme', fromScenario('Context/CreateDelete — Create a Context'), async({ page, api, data }) => {
        test.skip(!hasFeature('geoserverIntegration'), 'Requires feature geoserverIntegration');
        // A context name ends up in the URL, so it stays free of the usual separators.
        const contextName = `E2Econtext${Math.random().toString(36).slice(2, 8)}`;
        const pageErrors = [];
        page.on('pageerror', (error) => pageErrors.push(error.message));

        await test.step('New context: enter name and window title, Next', async() => {
            await openContextCreator(page);
            await fillGeneralSettings(page, contextName);
            await wizardNext(page);
        });

        await test.step('Options > Catalog: add a layer with +, no error', async() => {
            await page.locator(`${CREATOR} button.dropdown-toggle:has(.glyphicon-menu-hamburger)`).last().click();
            // The entry is found by its glyph: a project can name the catalog otherwise.
            await page.locator(`${CREATOR} .dropdown-menu :is(a, button):has(.glyphicon-folder-open)`).first().click();
            const catalog = page.locator('.ms-catalog-panel');
            await expect(catalog).toBeVisible({ timeout: 15000 });
            await catalog.getByRole('textbox', { name: 'Search' }).fill('e2e_points');
            await page.keyboard.press('Enter');
            const record = catalog.locator('.ms-catalog-card').filter({ has: page.getByText(FIXTURE_LAYER_NAME, { exact: true }) });
            await expect(record).toHaveCount(1, { timeout: 15000 });
            await record.locator('button:has(.glyphicon-plus)').click();
            await catalog.locator('button:has(.glyphicon-1-close)').first().click();
            await moveAwayFromTooltips(page);
            await page.locator(`${CREATOR} button.ms-drawer-menu-button:has(.glyphicon-1-layer)`).click();
            await expect(page.locator(`${CREATOR} .ms-node-layer`).filter({ hasText: FIXTURE_LAYER_TITLE })).toHaveCount(1, { timeout: 15000 });
            await expect(errors(page)).toHaveCount(0);
        });

        await test.step('Next: enable all plugins, no error', async() => {
            await wizardNext(page);
            await enableAllPlugins(page);
            await expect(pluginTitles(page, 'enabled').getByText('Catalog', { exact: true })).toHaveCount(1);
            await expect(errors(page)).toHaveCount(0);
        });

        await test.step('Next: select the Dark theme', async() => {
            await wizardNext(page);
            await page.locator(CREATOR).locator('.Select-control').first().click();
            await page.locator('.Select-option').filter({ hasText: 'Dark' }).click();
            await expect(page.locator(`${CREATOR} .Select-value-label`).first()).toHaveText('Dark');
        });

        await test.step('Save: the context keeps the layer, the plugins and the theme', async() => {
            await saveContext(page);
            const found = await api.findResources('CONTEXT', contextName);
            expect(found, `context ${contextName} found through the API`).toHaveLength(1);
            const [resource] = found;
            data.track({ id: resource.id, name: contextName, category: 'CONTEXT' });
            const saved = await (await api.context.get(`data/${resource.id}`)).json();
            expect(saved.mapConfig.map.layers.filter(({ name }) => name === FIXTURE_LAYER_NAME)).toHaveLength(1);
            expect(saved.plugins.desktop.map(({ name }) => name)).toEqual(expect.arrayContaining(['Catalog', 'TOC', 'Measure', 'MapTemplates']));
            expect(saved.theme.id).toBe('dark');
        });

        await test.step('The new context is listed on the homepage and opens with the dark theme', async() => {
            const card = await findCard(page, contextName);
            await expect(card).toHaveCount(1);
            const darkTheme = page.waitForResponse((response) => response.url().endsWith('/dark.css') && response.ok());
            await page.reload();
            await ensureSignedIn(page);
            await openAppTarget(page, `#/context/${contextName}`);
            await darkTheme;
            await expect(page.locator('.ol-viewport')).toBeVisible({ timeout: 30000 });
            expect(pageErrors).toEqual([]);
        });
    });

    // Opening a context from its card is asserted by the extension test below.
    test('Admin can create a context and delete it', fromScenario('Context/CreateDelete — Create a Context', 'Context/CreateDelete — Delete a Context'), async({ page, api, data }) => {
        // A context name ends up in the URL, so it stays free of the usual separators.
        const contextName = `E2Econtext${Math.random().toString(36).slice(2, 8)}`;

        await test.step('Walk through the wizard', async() => {
            await openContextCreator(page);
            await fillGeneralSettings(page, contextName);

            for (let step = 1; step < STEPS.length; step++) {
                await wizardNext(page);
            }
        });

        await test.step('Save the context', async() => {
            await page.locator(CREATOR).getByRole('button', { name: /^save$/i }).click();
            await expect(page.getByText('Saved successfully')).toBeVisible({ timeout: 20000 });
        });

        await test.step('Adopt the context, so it is removed even if a later step fails', async() => {
            const found = await api.findResources('CONTEXT', contextName);
            expect(found, `context ${contextName} found through the API`).toHaveLength(1);
            const [resource] = found;
            data.track({ id: resource.id, name: contextName, category: 'CONTEXT' });
        });

        await test.step('It shows on the homepage and can be deleted', async() => {
            await openAppTarget(page, '#/');
            const card = page.locator('.ms-resource-card').filter({ hasText: contextName });
            await expect(card).toBeVisible({ timeout: 15000 });
            await card.locator('.glyphicon-option-vertical').click();
            await page.getByRole('menuitem', { name: 'Delete' }).click();
            await page.getByRole('button', { name: 'Delete' }).click();
            await expect(page.locator('.ms-resource-card').filter({ hasText: contextName })).toHaveCount(0);
        });
    });

    test('An uploaded extension is used by a context and then removed', testDetails(fromScenario('Context/Extension — Add an extension'), GLOBAL_STATE), async({ page, api, data }) => {
        test.skip(!hasFeature('extensions'), 'Requires feature extensions');
        const extensionName = `E2EExtension${Math.random().toString(36).slice(2, 8)}`;
        const extensions = await createExtensionsClient();

        const context = await data.context();

        try {
            await test.step('Edit a context up to the plugins step and enable all plugins', async() => {
                await editContext(page, await findCard(page, context.name));
                await wizardNext(page);
                await wizardNext(page);
                await enableAllPlugins(page);
            });

            await test.step('Upload the extension in the plugins step', async() => {
                await page.locator(`${CREATOR} button:has(.glyphicon-upload)`).first().click();
                const dialog = page.locator('.modal-dialog').filter({ hasText: 'Install a MapStore plugin' });
                await dialog.locator('input[type="file"]').setInputFiles(extensionZip(extensionName));
                await expect(dialog.getByText(extensionName)).toBeVisible();
                await dialog.getByRole('button', { name: 'Install' }).click();
                await expect(pluginCard(page, extensionName)).toBeVisible({ timeout: 20000 });
                // The dialog stays open after the install.
                await dialog.getByRole('button', { name: 'Close' }).click();
                expect(await extensions.list()).toContain(extensionName);
                // Every other plugin is already enabled: the extension is the only one left.
                await expect(pluginTitles(page, 'available')).toHaveText([extensionName]);
            });

            await test.step('Enable it and save the context', async() => {
                await pluginCard(page, extensionName).locator('.mapstore-side-card-title').click();
                await page.locator(CREATOR).getByRole('button', { name: '>', exact: true }).click();
                await expect(pluginTitles(page, 'available')).toHaveCount(0);
                await expect(pluginTitles(page, 'enabled').getByText(extensionName, { exact: true })).toHaveCount(1);
                await wizardNext(page);
                await saveContext(page);

                const saved = await (await api.context.get(`data/${context.id}`)).json();
                expect(saved.plugins.desktop.map(({ name }) => name)).toContain(extensionName);
            });

            await test.step('The context opened from its card runs the extension', async() => {
                // Extensions are registered when the application starts: a context using
                // one installed in this session only opens after a reload.
                await page.reload();
                await ensureSignedIn(page);
                const card = await findCard(page, context.name);
                await expect(card).toHaveCount(1);
                await card.locator('a').first().click();
                await expect(page).toHaveURL(new RegExp(`#/context/${context.name}$`));
                await expect(page.getByText(EXTENSION_TEXT)).toBeVisible({ timeout: 30000 });
            });

            await test.step('Remove the extension from the creator', async() => {
                await openAppTarget(page, '#/');
                await openContextCreator(page);
                await fillGeneralSettings(page, `${context.name}x`);
                await wizardNext(page);
                await wizardNext(page);
                await pluginCard(page, extensionName).locator('button:has(.glyphicon-trash)').click();
                const confirm = page.locator('.modal-dialog').filter({ hasText: 'Are you sure you want to remove the extension?' });
                await confirm.getByRole('button', { name: 'Yes' }).click();
                await expect(pluginCard(page, extensionName)).toHaveCount(0, { timeout: 20000 });
                expect(await extensions.list()).not.toContain(extensionName);
            });
        } finally {
            await extensions.uninstall(extensionName).catch(() => {});
            await extensions.dispose();
        }
    });

    test('A plugin configuration edited in the creator is applied by the context', fromScenario('Context/Extension — Configure an extensions'), async({ page, api, data }) => {
        const context = await data.context({ data: await viewerContextPayload(page, { layers: [fixtureLayer()] }) });

        await test.step('Edit the configuration of the layer settings', async() => {
            await editContext(page, await findCard(page, context.name));
            await wizardNext(page);
            await wizardNext(page);
            // Plugin cards nest the cards of their children: the tools are those of the row
            // titled exactly as the plugin.
            await page.locator(`${CREATOR} .mapstore-side-card-container`)
                .filter({ has: page.locator('.mapstore-side-card-title').getByText('Layer Settings', { exact: true }) })
                .locator('button:has(.glyphicon-wrench)').click();
            await page.locator('.plugin-configuration-editor .CodeMirror').evaluate((element) => element.CodeMirror.setValue(JSON.stringify({ cfg: { initialActiveTab: 'style' }, override: {} })));
            await wizardNext(page);
            await saveContext(page);

            const saved = await (await api.context.get(`data/${context.id}`)).json();
            expect(saved.plugins.desktop.find(({ name }) => name === 'TOCItemsSettings').cfg).toMatchObject({ initialActiveTab: 'style' });
        });

        await test.step('The layer settings of the context open on the style tab', async() => {
            // Right after the creator saved, a context opened in the same page bounces back
            // home: a new page load opens it.
            await page.reload();
            await ensureSignedIn(page);
            await openAppTarget(page, `#/context/${context.name}`);
            await expect(page.locator('.ol-viewport')).toBeVisible({ timeout: 30000 });
            await openLayersDrawer(page);
            await selectLayerNode(page, FIXTURE_LAYER_TITLE);
            await layerToolbarButton(page, 'wrench').click();
            await expect(page.locator('li.active a:has(.glyphicon-dropper)').filter({ visible: true })).toBeVisible({ timeout: 15000 });
        });
    });
});
