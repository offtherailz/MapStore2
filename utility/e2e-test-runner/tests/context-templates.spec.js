import { writeFile } from 'node:fs/promises';
import { test, expect, describeIfFeature, fromScenario } from './fixtures.js';
import { hasFeature } from './config.js';
import { login, ensureSignedIn } from './helpers/auth.js';
import { openAppTarget } from './helpers/navigation.js';
import { fixtureLayer, mapConfig, FIXTURE_LAYER_TITLE } from './helpers/map.js';
import { contextPayload } from './helpers/content.js';
import { errors } from './helpers/geostory.js';
import { CREATOR, wizardNext, findCard, editContext, saveContext, createContextInWizard, enableAllPlugins } from './helpers/context.js';

/** Context offering map templates from its menu, with a TOC to see what they load. */
function templatesContext(templateIds) {
    const payload = contextPayload({ plugins: [
        { name: 'BrandNavbar', cfg: { containerPosition: 'header' } },
        { name: 'OmniBar' },
        { name: 'BurgerMenu' },
        { name: 'MapTemplates' },
        { name: 'DrawerMenu' },
        { name: 'TOC' }
    ] });
    payload.templates = templateIds.map((id) => ({ id }));

    return payload;
}

/** On the plugins step, opens the map templates configuration of the Map Templates plugin. */
async function openTemplatesConfiguration(page) {
    await page.locator(`${CREATOR} .ms2-transfer-right .mapstore-side-card-container`)
        .filter({ has: page.locator('.mapstore-side-card-title').getByText('Map Templates', { exact: true }) })
        .locator('button:has(.glyphicon-1-map)').click();
    const templates = page.getByRole('dialog').filter({ hasText: 'Enabled map templates' });
    await expect(templates).toBeVisible();

    return templates;
}

/** Entry of a template in the Map Templates panel of a context. */
function templateEntry(page, name) {
    return page.locator('.map-templates-panel .mapstore-side-card').filter({ hasText: name });
}

/**
 * Opens Options > Map Templates in a context. The menu keeps re-rendering while open: a
 * click can land during a re-render, so the opening is retried.
 */
async function openMapTemplates(page, templateName) {
    await expect(async() => {
        if (!await page.locator('a').filter({ hasText: 'Map Templates' }).first().isVisible()) {
            await page.locator('#ms-burger-menu-container').click();
        }
        await page.locator('a').filter({ hasText: 'Map Templates' }).first().click({ force: true, timeout: 2000 });
        await expect(templateEntry(page, templateName)).toBeVisible({ timeout: 3000 });
    }).toPass({ timeout: 20000 });
}

/** Replaces the map with a template: the panel asks for a confirmation first. */
async function replaceWithTemplate(page, templateName) {
    await templateEntry(page, templateName).locator('button:has(.glyphicon-transfer)').click();
    const confirm = page.getByRole('dialog').filter({ hasText: 'Replace map content' });
    await confirm.getByRole('button', { name: 'Replace', exact: true }).click();
    await expect(confirm).toHaveCount(0);
}

describeIfFeature('geoserverIntegration', 'Context map templates', () => {
    test.beforeEach(async({ page }) => {
        test.skip(!hasFeature('geoserverDb'), 'Requires feature geoserverDb');
        await login(page);
    });

    test('A map template uploaded in the creator replaces the map of the context', fromScenario('Context/Plugins/Map_Template — Add a Map Template (@GH-11660)'), async({ page, api, data }) => {
        const templateName = data.name('template');
        const templateFile = test.info().outputPath('template.json');
        await writeFile(templateFile, JSON.stringify(mapConfig([fixtureLayer()])));

        const context = await test.step('Create a context with all plugins, uploading and enabling a map template', () => createContextInWizard(page, api, data, async() => {
            await enableAllPlugins(page);
            const templates = await openTemplatesConfiguration(page);

            await templates.locator('.ms2-transfer-left button:has(.glyphicon-upload)').click();
            const upload = page.getByRole('dialog').filter({ hasText: 'Upload Map Template' });
            // The first drop zone takes the map, the second one the thumbnail.
            await upload.locator('input[type="file"]').first().setInputFiles(templateFile);
            await expect(upload.getByText('template.json')).toBeVisible();
            await upload.getByPlaceholder('Type a name...').fill(templateName);
            await upload.getByRole('button', { name: 'Save' }).click();
            await expect(upload).toHaveCount(0, { timeout: 15000 });
            const found = await api.findResources('TEMPLATE', templateName);
            expect(found, `template ${templateName} found through the API`).toHaveLength(1);
            const [template] = found;
            data.track({ id: template.id, name: templateName, category: 'TEMPLATE' });

            const available = templates.locator('.ms2-transfer-left .mapstore-side-card-title').getByText(templateName, { exact: true });
            await expect(available).toBeVisible({ timeout: 15000 });
            await available.click();
            await templates.getByRole('button', { name: '>', exact: true }).click();
            await expect(templates.locator('.ms2-transfer-right .mapstore-side-card-title')).toHaveText([templateName]);
            await templates.locator('button:has(.glyphicon-1-close)').first().click();
            await expect(templates).toHaveCount(0);
        }));

        await test.step('Open the context, Options > Map Templates: the template is listed', async() => {
            await openAppTarget(page, `#/context/${context.name}`);
            await expect(page.locator('.ol-viewport')).toBeVisible({ timeout: 30000 });
            await openMapTemplates(page, templateName);
            await expect(templateEntry(page, templateName).locator('.mapstore-side-card-title')).toHaveText(templateName);
        });

        await test.step('Replace: the layer of the template is in the TOC and the templates stay listed', async() => {
            await replaceWithTemplate(page, templateName);
            await page.locator('button.ms-drawer-menu-button:has(.glyphicon-1-layer)').click();
            await expect(page.locator('.ms-node-layer').filter({ hasText: FIXTURE_LAYER_TITLE })).toBeVisible({ timeout: 20000 });
            await expect(templateEntry(page, templateName)).toBeVisible();
            await expect(errors(page)).toHaveCount(0);
        });
    });

    test('The description of a map template edited in the creator shows in the context', fromScenario('Context/Plugins/Map_Template — Edit a Map Tempalte'), async({ page, api, data }) => {
        const template = await api.createResource({
            name: data.name('template'),
            description: 'E2E template description',
            category: 'TEMPLATE',
            data: mapConfig([fixtureLayer()])
        });
        data.track({ ...template, category: 'TEMPLATE' });
        await api.setAttribute(template.id, 'format', 'json');
        const context = await data.context({ data: templatesContext([template.id]) });
        const pageErrors = [];
        page.on('pageerror', (error) => pageErrors.push(error.message));

        await test.step('Edit the context up to the plugins step, open the map templates', async() => {
            await editContext(page, await findCard(page, context.name));
            await wizardNext(page);
            await wizardNext(page);
            const templates = await openTemplatesConfiguration(page);
            await expect(templates.locator('.ms2-transfer-right .mapstore-side-card-title')).toHaveText([template.name]);
        });

        await test.step('Edit the description of the template and save: no error', async() => {
            await page.locator('.mapstore-side-card').filter({ hasText: template.name }).locator('button:has(.glyphicon-pencil)').click();
            const dialog = page.getByRole('dialog').filter({ hasText: 'Edit properties' });
            await dialog.getByPlaceholder('Type a description...').fill('E2E edited template description');
            await dialog.getByRole('button', { name: 'Save' }).click();
            await expect(dialog).toHaveCount(0, { timeout: 15000 });
            await expect(errors(page)).toHaveCount(0);
            await expect.poll(async() => (await api.findResources('TEMPLATE', template.name))[0]?.description, { timeout: 15000 })
                .toBe('E2E edited template description');
            expect(pageErrors).toEqual([]);
        });

        await test.step('Close the templates, Next and Save', async() => {
            await page.locator('[role="dialog"]').filter({ hasText: 'Enabled map templates' }).locator('button:has(.glyphicon-1-close)').first().click();
            await wizardNext(page);
            await saveContext(page);
        });

        await test.step('Open the context, Options > Map Templates: the template shows the new description', async() => {
            // A context opened in the page where the creator saved it bounces back home.
            await page.reload();
            await ensureSignedIn(page);
            await openAppTarget(page, `#/context/${context.name}`);
            await expect(page.locator('.ol-viewport')).toBeVisible({ timeout: 30000 });
            await openMapTemplates(page, template.name);
            // Template cards take no click (components/maptemplates/MapTemplatesPanel.jsx):
            // the template is found by its title.
            await expect(templateEntry(page, template.name).locator('.mapstore-side-card-title')).toHaveText(template.name);
            await expect(templateEntry(page, template.name).locator('.mapstore-side-card-desc')).toHaveText('E2E edited template description');
        });
    });
});
