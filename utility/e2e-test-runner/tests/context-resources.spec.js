import { test, expect, fromScenario, GLOBAL_STATE, testDetails } from './fixtures.js';
import { login, logout } from './helpers/auth.js';
import { openAppTarget, moveAwayFromTooltips } from './helpers/navigation.js';
import {
    CREATOR,
    STEPS,
    openContextCreator,
    wizardNext,
    findCard,
    editContext,
    saveContext,
    pluginTitles,
    enableAllPlugins,
    expectImportDisabled
} from './helpers/context.js';
import { contextPayload, viewerContextPayload } from './helpers/content.js';
import { errors } from './helpers/geostory.js';
import {
    detailsPanel,
    openCardDetails,
    openViewerDetails,
    editOpenDetails,
    saveFromViewer,
    saveDetails,
    editPermissions,
    addPermissions,
    permissionRow,
    setPermission
} from './helpers/details.js';

const MEMBER_PASSWORD = 'E2ePassword!1';

async function signOut(page) {
    await openAppTarget(page, '#/');
    await logout(page);
}

/** Collects the uncaught errors of the page, which the "no error" checks expect empty. */
function collectPageErrors(page) {
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    return pageErrors;
}

/** As admin, gives the edit permission on a context to a new group with one member. */
async function shareWithEditingGroup(page, api, data, context) {
    const group = await data.group();
    const member = await data.user({ password: MEMBER_PASSWORD });
    await api.addUserToGroup(member.id, group.id);

    const card = await findCard(page, context.name);
    await openCardDetails(page, card);
    await editPermissions(page);
    await addPermissions(page, [group.groupName]);
    await setPermission(page, group.groupName, 'Edit');
    await saveDetails(page);

    return { group, member };
}

/** Vector layer stored in the context itself, so the import needs no external service. */
const IMPORTED_LAYER = {
    id: 'e2e_imported_layer',
    type: 'vector',
    title: 'E2E imported layer',
    visibility: true,
    features: [{ type: 'Feature', id: 'rome', geometry: { type: 'Point', coordinates: [12.4964, 41.9028] }, properties: { name: 'Roma' } }]
};

test.describe('Application context resources', () => {
    test.beforeEach(async({ page }) => {
        await login(page);
    });

    test('A view permission for everyone opens the context to anonymous visitors', fromScenario('Context/CreateDelete — Add viewing permission on context'), async({ page, data }) => {
        const context = await data.context();

        await test.step('Without permission, an anonymous visitor does not find the context', async() => {
            await signOut(page);
            await expect(await findCard(page, context.name)).toHaveCount(0);
            await login(page);
        });

        await test.step('As admin, add the view permission for everyone and save', async() => {
            const card = await findCard(page, context.name);
            await openCardDetails(page, card);
            await editPermissions(page);
            await addPermissions(page, ['everyone']);
            await expect(permissionRow(page, 'everyone').locator('.Select-value-label')).toHaveText('View');
            await saveDetails(page);
        });

        await test.step('Logout: the anonymous visitor opens the context from its card', async() => {
            await signOut(page);
            const anonymousCard = await findCard(page, context.name);
            await expect(anonymousCard).toHaveCount(1);
            await anonymousCard.locator('a').first().click();
            await expect(page).toHaveURL(new RegExp(`#/context/${context.name}$`));
            await expect(page.locator('.ol-viewport')).toBeVisible({ timeout: 30000 });
            await expect(page).toHaveTitle('E2E context');
        });
    });

    test('A group with edit permission edits the context', testDetails(fromScenario('Context/CreateDelete — Add editing permission on context'), GLOBAL_STATE), async({ page, api, data }) => {
        const context = await data.context();
        const newTitle = 'E2E title edited by a member';

        const { member } = await test.step('As admin, give the edit permission to a group', () => shareWithEditingGroup(page, api, data, context));

        await test.step('A member of the group edits the window title and saves the context', async() => {
            await signOut(page);
            await login(page, member.name, MEMBER_PASSWORD);
            await editContext(page, await findCard(page, context.name));
            await expect(page.getByPlaceholder('Enter window title...')).toHaveValue('E2E context');
            await page.getByPlaceholder('Enter window title...').fill(newTitle);
            for (let step = 1; step < STEPS.length; step++) {
                await wizardNext(page);
            }
            await saveContext(page);
        });

        await test.step('The context keeps the new window title', async() => {
            const saved = await (await api.context.get(`data/${context.id}`)).json();
            expect(saved.windowTitle).toBe(newTitle);
        });
    });

    test('A member with edit permission cannot change the permissions of the context', testDetails(fromScenario('Context/CreateDelete — Add editing permission on context'), GLOBAL_STATE), async({ page, api, data }) => {
        // A member with the Edit permission switches the properties panel of the context card
        // to edit mode (containers/ResourceDetails.jsx shows the edit button whenever
        // resource.canEdit), and the Permissions tab then offers Add Permission, the level
        // select and the remove button of every entry (components/Permissions.jsx), as it
        // does for maps, dashboards and stories.
        test.fail();
        const context = await data.context();
        const { group, member } = await shareWithEditingGroup(page, api, data, context);

        await signOut(page);
        await login(page, member.name, MEMBER_PASSWORD);

        await test.step('The member opens the Permissions tab of the properties panel', async() => {
            await openCardDetails(page, await findCard(page, context.name));
            await detailsPanel(page).getByRole('tab', { name: 'Permissions' }).click();
            await expect(permissionRow(page, group.groupName)).toHaveText(`${group.groupName}Edit`);
        });

        await test.step('In edit mode the permissions stay read only', async() => {
            await editOpenDetails(page);
            await expect(detailsPanel(page).getByRole('button', { name: /Add Permission/ })).toHaveCount(0);
            await expect(permissionRow(page, group.groupName).locator('.Select')).toHaveClass(/is-disabled/);
            await expect(detailsPanel(page).locator('.ms-permissions-row button:has(.glyphicon-trash)')).toHaveCount(0);
        });
    });

    test('A context is edited and saved through the wizard', fromScenario('Context/CreateDelete — Edit Context'), async({ page, api, data }) => {
        const context = await data.context();
        const newName = `E2E_renamed${Math.random().toString(36).slice(2, 8)}`;
        const newTitle = 'E2E edited window title';
        const pageErrors = collectPageErrors(page);

        await test.step('Edit the context name and window title', async() => {
            await editContext(page, await findCard(page, context.name));
            await expect(page.getByPlaceholder('Enter app context name...')).toHaveValue(context.name);
            await page.getByPlaceholder('Enter app context name...').fill(newName);
            await page.getByPlaceholder('Enter window title...').fill(newTitle);
        });

        await test.step('Next: the map step shows no error', async() => {
            await wizardNext(page);
            await expect(page.locator(`${CREATOR} .ol-viewport`)).toBeVisible({ timeout: 30000 });
            await expect(errors(page)).toHaveCount(0);
        });

        await test.step('Next: both plugin lists are filled', async() => {
            await wizardNext(page);
            // A context saved with the base plugins only has the map among the enabled ones.
            await expect(pluginTitles(page, 'enabled')).toHaveText(['Map']);
            for (const name of ['Catalog', 'List of layers', 'Measure', 'Identify']) {
                await expect(pluginTitles(page, 'available').getByText(name, { exact: true })).toHaveCount(1);
            }
            await expect(errors(page)).toHaveCount(0);
        });

        await test.step('Next and Save', async() => {
            await wizardNext(page);
            await saveContext(page);
        });

        await test.step('The context is saved with the new name and window title', async() => {
            const found = await api.findResources('CONTEXT', newName);
            expect(found.map(({ id }) => Number(id))).toEqual([context.id]);
            const saved = await (await api.context.get(`data/${context.id}`)).json();
            expect(saved.windowTitle).toBe(newTitle);
            await expect(await findCard(page, newName)).toHaveCount(1);
            expect(pageErrors).toEqual([]);
        });
    });

    test('A context exported from the creator is imported as a new one', fromScenario('Context/CreateDelete — Import/export Context (@GH-9248)'), async({ page, api, data }) => {
        const windowTitle = 'E2E exported window title';
        const source = await data.context({ data: contextPayload({
            windowTitle,
            layers: [IMPORTED_LAYER],
            plugins: [{ name: 'Measure' }, { name: 'Identify' }]
        }) });
        const importedName = `E2E_imported${Math.random().toString(36).slice(2, 8)}`;
        const pageErrors = collectPageErrors(page);

        await test.step('Edit a context and export it', async() => {
            await editContext(page, await findCard(page, source.name));
            await page.locator(CREATOR).getByRole('button', { name: 'Export' }).click();
            // The button opens an overlay, whose own Export button writes the file.
            await expect(page.getByText('Export this context as a file')).toBeVisible();
            const download = page.waitForEvent('download');
            await page.getByRole('button', { name: 'Export' }).last().click();
            const file = await download;
            const exported = JSON.parse(await (await file.createReadStream()).toArray().then((chunks) => Buffer.concat(chunks).toString()));
            expect(exported.windowTitle).toBe(windowTitle);
            expect(exported.mapConfig.map.layers.map(({ title }) => title)).toContain(IMPORTED_LAYER.title);
            expect(exported.plugins.desktop.map(({ name }) => name)).toEqual(expect.arrayContaining(['Measure', 'Identify']));
            await file.saveAs(test.info().outputPath('context.json'));
        });

        await test.step('New context: import the file, its window title fills the field', async() => {
            await openAppTarget(page, '#/');
            await openContextCreator(page);
            await expect(page.getByPlaceholder('Enter window title...')).toHaveValue('');
            // As for the export, an overlay takes the file.
            await page.locator(CREATOR).getByRole('button', { name: 'Import', exact: true }).click();
            await expect(page.getByText('Drop a previously exported context.json file')).toBeVisible();
            await page.locator('input[type="file"]').last().setInputFiles(test.info().outputPath('context.json'));
            await expect(page.getByPlaceholder('Enter window title...')).toHaveValue(windowTitle, { timeout: 15000 });
            await page.getByPlaceholder('Enter app context name...').fill(importedName);
        });

        await test.step('Next: the imported map shows its layer, Import is not clickable', async() => {
            await wizardNext(page);
            await page.locator(`${CREATOR} button.ms-drawer-menu-button:has(.glyphicon-1-layer)`).click();
            await expect(page.locator(`${CREATOR} .ms-node-layer`).filter({ hasText: IMPORTED_LAYER.title })).toBeVisible({ timeout: 15000 });
            await moveAwayFromTooltips(page);
            await expectImportDisabled(page);
        });

        await test.step('Next: the imported plugins are enabled, then all plugins are enabled', async() => {
            await wizardNext(page);
            await expect(pluginTitles(page, 'enabled')).toHaveText(['Identify', 'Map', 'Measure']);
            await expectImportDisabled(page);
            await enableAllPlugins(page);
            await expect(errors(page)).toHaveCount(0);
        });

        await test.step('Next: Import is not clickable, then Save', async() => {
            await wizardNext(page);
            await expectImportDisabled(page);
            await saveContext(page);
            const found = await api.findResources('CONTEXT', importedName);
            expect(found, `context ${importedName} found through the API`).toHaveLength(1);
            const [imported] = found;
            data.track({ id: imported.id, name: importedName, category: 'CONTEXT' });
        });

        await test.step('The new context is listed on the homepage', async() => {
            await expect(await findCard(page, importedName)).toHaveCount(1);
            expect(pageErrors).toEqual([]);
        });
    });

    test('A map of a context the visitor cannot open is flagged and opens without it', testDetails(fromScenario('Context/CreateDelete — Create Map Context and User permission (@GH-11140)'), GLOBAL_STATE), async({ page, api, data }) => {
        // Readable by the administrator only: no permission is ever added to the context.
        const context = await data.context({ data: await viewerContextPayload(page) });
        const group = await data.group();
        const member = await data.user({ password: MEMBER_PASSWORD });
        await api.addUserToGroup(member.id, group.id);
        const mapName = data.name('map');

        const map = await test.step('As admin, open the context and save a new map from it', async() => {
            await openAppTarget(page, `#/context/${context.name}`);
            await expect(page.locator('.ol-viewport')).toBeVisible({ timeout: 30000 });
            await page.locator('.ms-brand-navbar button:has(.glyphicon-floppy-open)').first().click();
            const dialog = page.getByRole('dialog').filter({ has: page.getByRole('button', { name: 'Create' }) });
            await dialog.getByRole('textbox').first().fill(mapName);
            await dialog.getByRole('button', { name: 'Create' }).click();
            // The viewer loads the saved map under its new URL, which drops the notification.
            await expect(page).toHaveURL(new RegExp(`#/context/${context.name}/\\d+$`), { timeout: 20000 });
            const found = await api.findResources('MAP', mapName);
            expect(found, `map ${mapName} found through the API`).toHaveLength(1);
            data.track({ id: found[0].id, name: mapName, category: 'MAP' });
            await expect(page).toHaveURL(new RegExp(`#/context/${context.name}/${found[0].id}$`));
            await expect(page.locator('.ms-brand-navbar')).toContainText(mapName);

            return found[0];
        });

        await test.step('Properties > Permissions: everyone can view, the group can edit, save', async() => {
            await openViewerDetails(page);
            await editPermissions(page);
            await addPermissions(page, ['everyone', group.groupName]);
            await expect(permissionRow(page, 'everyone').locator('.Select-value-label')).toHaveText('View');
            await setPermission(page, group.groupName, 'Edit');
            await saveFromViewer(page);
        });

        await test.step('The map is saved in the context, readable by everyone', async() => {
            const resource = await (await api.context.get(`resources/resource/${map.id}?full=true`, { headers: { Accept: 'application/json' } })).json();
            const attributes = [resource.Resource.Attributes?.attribute ?? []].flat();
            expect(String(attributes.find(({ name }) => name === 'context')?.value)).toBe(String(context.id));
            expect(await api.getPermissionGroups(map.id)).toEqual(expect.arrayContaining(['everyone', group.groupName]));
        });

        await signOut(page);
        for (const visitor of ['anonymous', 'member of the editing group']) {
            await test.step(`As ${visitor}, the card is flagged and the map opens without the context`, async() => {
                if (visitor !== 'anonymous') {
                    await login(page, member.name, MEMBER_PASSWORD);
                }
                const card = await findCard(page, mapName);
                await expect(card).toHaveCount(1);
                await expect(card).toHaveClass(/ms-resource-issue-dependency-missing/);
                await card.hover();
                await expect(page.getByRole('tooltip')).toHaveText('Missing permissions on an associated resource.');
                // The card links to the map in the default viewer, not in its context
                // (utils/GeostoreUtils.js formatViewerPath, MapStore2#11748).
                await expect(card.locator('a').first()).toHaveAttribute('href', `#/viewer/${map.id}`);
                await card.locator('a').first().click();
                await expect(page).toHaveURL(new RegExp(`#/viewer/${map.id}$`));
                await expect(page.locator('.ol-viewport')).toBeVisible({ timeout: 30000 });
                await moveAwayFromTooltips(page);
            });
        }
    });
});
