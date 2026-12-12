import { test, expect, describeIfFeature, fromScenario, fromGuide } from './fixtures.js';
import { hasFeature } from './config.js';
import { login } from './helpers/auth.js';
import { openAppTarget, moveAwayFromTooltips } from './helpers/navigation.js';
import { saveFromViewer } from './helpers/details.js';
import {
    FIXTURE_FEATURES,
    FIXTURE_LAYER_TITLE,
    fixtureLayer,
    mapConfig,
    openMapViewer,
    openLayersDrawer,
    selectLayerNode,
    layerToolbarButton
} from './helpers/map.js';

/** Adds a group from the layers toolbar: to the root, or into the selected group. */
async function addGroup(page, name) {
    await page.locator('button.toc-toolbar-button:has(.glyphicon-add-folder)').click();
    const dialog = page.getByRole('dialog').filter({ hasText: 'Group name' });
    await dialog.getByRole('textbox').fill(name);
    await dialog.getByRole('button', { name: 'Add' }).click();
    await expect(dialog).toHaveCount(0);
    await moveAwayFromTooltips(page);
}

async function selectGroup(page, group) {
    const header = group.locator('.ms-node-header').first();
    await header.locator('.ms-node-title').first().click();
    await expect(group.locator('.ms-drop-node, .ms-node-header').first()).toBeVisible();
    await expect(page.locator('button.toc-toolbar-button:has(.glyphicon-add-folder)')).toBeVisible();
    await moveAwayFromTooltips(page);
}

/** Clears the selection of the table of contents: a click on a selected node deselects it. */
async function deselectAll(page) {
    const selected = page.locator('.ms-node.selected, .ms-node .selected');
    if (await selected.count() > 0) {
        await selected.first().locator('.ms-node-title').first().click();
    }
    await expect(selected).toHaveCount(0);
    await moveAwayFromTooltips(page);
}

/** Adds a layer of the local GeoServer WMS from the catalog, where the selection of the table of contents tells. */
async function addFromCatalog(page, table) {
    await page.locator('button.toc-toolbar-button:has(.glyphicon-add-layer)').click();
    const catalog = page.locator('.ms-catalog-panel');
    await catalog.getByRole('textbox', { name: 'Search' }).fill(table);
    await page.keyboard.press('Enter');
    await catalog.locator('.ms-catalog-card').filter({ hasText: `e2e:${table}` }).locator('button:has(.glyphicon-plus)').first().click();
    await catalog.locator('button:has(.glyphicon-1-close)').first().click();
    await expect(catalog).toHaveCount(0);
    await expect(page.locator('.ms-node-layer').filter({ hasText: table })).toHaveCount(1, { timeout: 20000 });
}

/**
 * Table of contents behaviour, exercised on a map created through the API so each test
 * starts from the same layer tree.
 */
describeIfFeature('geoserverIntegration', 'Map table of contents', () => {
    test.beforeEach(async({ page }) => {
        test.skip(!hasFeature('geoserverDb'), 'Requires feature geoserverDb');
        await login(page);
    });

    test('Saved map opens with its layer in the table of contents', async({ page, data }) => {
        const map = await data.map({ data: mapConfig() });

        await openMapViewer(page, map.id);
        await openLayersDrawer(page);

        const node = page.locator('.ms-node-layer').filter({ hasText: FIXTURE_LAYER_TITLE });
        await expect(node).toBeVisible();
        await expect(node).toContainText('100 %');
    });

    test('Layer visibility can be switched off and on', async({ page, data }) => {
        const map = await data.map({ data: mapConfig() });

        await openMapViewer(page, map.id);
        await openLayersDrawer(page);
        const node = await selectLayerNode(page);
        const visibility = node.locator('.ms-visibility-check');

        await expect(visibility).toHaveClass(/active/);

        await test.step('Switch the layer off', async() => {
            await visibility.click();
            await expect(visibility).not.toHaveClass(/active/);
        });

        await test.step('Switch the layer back on', async() => {
            await visibility.click();
            await expect(visibility).toHaveClass(/active/);
        });
    });

    test('Layer title can be changed from the settings panel', async({ page, data }) => {
        const map = await data.map({ data: mapConfig() });
        const newTitle = 'Fixture points renamed';

        await openMapViewer(page, map.id);
        await openLayersDrawer(page);
        await selectLayerNode(page);

        await test.step('Open the layer settings', async() => {
            await layerToolbarButton(page, 'wrench').click();
            await expect(page.locator('input.form-control').filter({ hasNot: page.locator('.searchInput') })
                .first()).toBeVisible({ timeout: 15000 });
        });

        await test.step('Replace the title and verify the table of contents follows', async() => {
            // The first "Title" of the General tab is the label of the title field.
            const titleInput = page.getByText('Title', { exact: true }).first().locator('xpath=following::input[1]');
            await expect(titleInput).toHaveValue(FIXTURE_LAYER_TITLE);
            await titleInput.fill(newTitle);
            await expect(page.locator('.ms-node-layer').filter({ hasText: newTitle })).toBeVisible({ timeout: 15000 });
        });
    });

    test('Attribute table lists the features of the fixture layer', fromScenario('Maps/TOC/Attribute_Table — View Attribute Table'), async({ page, data }) => {
        const map = await data.map({ data: mapConfig() });

        await openMapViewer(page, map.id);
        await openLayersDrawer(page);
        await selectLayerNode(page);
        await layerToolbarButton(page, 'features-grid').click();

        await test.step('Verify every fixture feature is listed once', async() => {
            const grid = page.locator('.feature-grid-container');
            await expect(grid).toBeVisible({ timeout: 30000 });
            await expect(page.locator('.react-grid-Row')).toHaveCount(FIXTURE_FEATURES.length, { timeout: 30000 });

            for (const feature of FIXTURE_FEATURES) {
                await expect(grid.getByText(feature, { exact: true })).toBeVisible();
            }
        });
    });

    test('Layer can be removed from the map', async({ page, data }) => {
        const map = await data.map({ data: mapConfig() });

        await openMapViewer(page, map.id);
        await openLayersDrawer(page);
        await selectLayerNode(page);
        await layerToolbarButton(page, 'trash').click();

        await test.step('Confirm the removal', async() => {
            await page.getByRole('dialog').filter({ hasText: 'Do you really want to delete this layer?' })
                .getByRole('button', { name: 'Delete' }).click();
            await expect(page.locator('.ms-node-layer').filter({ hasText: FIXTURE_LAYER_TITLE })).toHaveCount(0);
        });
    });

    test('A group is removed with the layers it holds', fromGuide('toc.md', 'Group Settings and Toolbar'), async({ page, api, data }) => {
        const config = mapConfig([fixtureLayer({ group: 'e2e_group' }), fixtureLayer({ id: 'e2e_kept', title: 'E2E kept layer' })]);
        config.map.groups = [{ id: 'e2e_group', title: 'E2E group', expanded: true }];
        const map = await data.map({ data: config });
        const group = page.locator('.ms-node-group').filter({ hasText: 'E2E group' });
        const layers = page.locator('.ms-node-layer');

        await openMapViewer(page, map.id);
        await openLayersDrawer(page);
        await expect(layers).toHaveCount(2);

        await test.step('Select the group and remove it', async() => {
            await selectGroup(page, group.first());
            await layerToolbarButton(page, 'trash').click();
            await page.getByRole('dialog').getByRole('button', { name: /^(Delete|Remove|OK|Yes)$/ }).click();
        });

        await test.step('Check: the group and its layer are gone, the other layer stays', async() => {
            await expect(group).toHaveCount(0);
            await expect(layers).toHaveText([/E2E kept layer/]);
        });

        await test.step('Check: the saved map holds the other layer only', async() => {
            await saveFromViewer(page);
            const saved = (await api.getData(map.id)).map;
            expect(saved.layers.filter((layer) => layer.group !== 'background').map((layer) => layer.title)).toEqual(['E2E kept layer']);
            expect((saved.groups ?? []).map((item) => item.id)).not.toContain('e2e_group');
        });
    });

    test('The title and the description of a group are set in its settings and shown as tooltip', fromGuide('toc.md', 'Group Settings and Toolbar'), async({ page, api, data }) => {
        const config = mapConfig([fixtureLayer({ group: 'e2e_group' })]);
        config.map.groups = [{ id: 'e2e_group', title: 'E2E group', expanded: true }];
        const map = await data.map({ data: config });
        const group = (title) => page.locator('.ms-node-group').filter({ has: page.locator(':scope > div .ms-node-title', { hasText: new RegExp(`^${title}$`) }) });
        const field = (label) => page.getByText(label, { exact: true }).first().locator('xpath=following::*[self::input or self::textarea][1]');

        await openMapViewer(page, map.id);
        await openLayersDrawer(page);
        await selectGroup(page, group('E2E group').first());
        await layerToolbarButton(page, 'wrench').click();

        await test.step('Set title, description and the tooltip of the group', async() => {
            await expect(field('Title')).toHaveValue('E2E group');
            await field('Title').fill('E2E renamed group');
            await field('Description').fill('E2E group description');
            const tooltip = page.getByText('Tooltip', { exact: true }).first().locator('xpath=following::*[contains(@class,"Select-control")][1]');
            await tooltip.locator('.Select-arrow-zone').click();
            await page.locator('.Select-menu-outer').getByText('Title and Description', { exact: true }).click();
            await page.locator('.ms-close:has(.glyphicon-1-close)').filter({ visible: true }).first().click();
        });

        await test.step('Check: the table of contents shows the new title and the tooltip on hover', async() => {
            await expect(group('E2E renamed group')).toHaveCount(1);
            await expect(group('E2E group')).toHaveCount(0);
            await group('E2E renamed group').locator('.ms-node-title').first().hover();
            await expect(page.locator('.tooltip').filter({ hasText: 'E2E group description' })).toBeVisible();
        });

        await test.step('Check: the saved map keeps them', async() => {
            await saveFromViewer(page);
            const saved = (await api.getData(map.id)).map.groups.find((item) => item.id === 'e2e_group');
            expect(saved).toMatchObject({ title: 'E2E renamed group', description: 'E2E group description', tooltipOptions: 'both' });
        });
    });

    test('A layer is moved to another group and gets a tooltip from its settings', fromGuide('layer-settings.md', 'General information'), async({ page, api, data }) => {
        // A group is offered by the settings when it holds a layer.
        const config = mapConfig([
            fixtureLayer({ group: 'e2e_first', description: 'E2E layer description' }),
            fixtureLayer({ id: 'e2e_other', title: 'E2E other layer', group: 'e2e_second' })
        ]);
        config.map.groups = [{ id: 'e2e_first', title: 'E2E first', expanded: true }, { id: 'e2e_second', title: 'E2E second', expanded: true }];
        const map = await data.map({ data: config });
        const group = (title) => page.locator('.ms-node-group').filter({ has: page.locator(':scope > div .ms-node-title', { hasText: new RegExp(`^${title}$`) }) });
        const select = (label) => page.getByText(label, { exact: true }).first().locator('xpath=following::*[contains(@class,"Select-control")][1]');
        const pick = async(label, option) => {
            await select(label).locator('.Select-arrow-zone').click();
            await page.locator('.Select-menu-outer').getByText(option, { exact: true }).click();
        };

        await openMapViewer(page, map.id);
        await openLayersDrawer(page);
        await expect(group('E2E first').locator('.ms-node-layer')).toHaveCount(1);
        await selectLayerNode(page);
        await layerToolbarButton(page, 'wrench').click();

        await test.step('Choose the other group and the description as tooltip, below the layer', async() => {
            await pick('Group', 'E2E second');
            await pick('Tooltip', 'Description');
            await pick('Placement', 'Bottom');
            await page.locator('.ms-close:has(.glyphicon-1-close)').filter({ visible: true }).first().click();
        });

        await test.step('Check: the layer is listed in the other group and shows the tooltip on hover', async() => {
            await expect(group('E2E second').locator('.ms-node-layer')).toHaveCount(2);
            await expect(group('E2E first').locator('.ms-node-layer')).toHaveCount(0);
            await page.locator('.ms-node-layer').filter({ hasText: FIXTURE_LAYER_TITLE }).locator('.ms-node-title').first().hover();
            const tooltip = page.locator('.tooltip').filter({ hasText: 'E2E layer description' });
            await expect(tooltip).toBeVisible();
            await expect(tooltip).toHaveClass(/bottom/);
        });

        await test.step('Check: the saved map keeps the group and the tooltip', async() => {
            await saveFromViewer(page);
            const saved = (await api.getData(map.id)).map.layers.find((layer) => layer.title === FIXTURE_LAYER_TITLE);
            expect(saved).toMatchObject({ group: 'e2e_second', tooltipOptions: 'description', tooltipPlacement: 'bottom' });
        });
    });

    test('A layer without its WFS linked service offers no attribute table and no filter', fromGuide('layer-settings.md', 'General information'), async({ page, data }) => {
        const map = await data.map({ data: mapConfig() });
        const tools = ['features-grid', 'filter-layer'];

        await openMapViewer(page, map.id);
        await openLayersDrawer(page);
        await selectLayerNode(page);
        for (const glyph of tools) {
            await expect(layerToolbarButton(page, glyph)).toBeVisible();
        }

        await test.step('Switch the WFS linked service off in the settings of the layer', async() => {
            await layerToolbarButton(page, 'wrench').click();
            const panel = page.locator('.mapstore-switch-panel').filter({ hasText: 'WFS linked service' });
            await panel.locator('.m-slider').first().click();
            await expect(panel.locator('input[type="checkbox"]').first()).not.toBeChecked();
            await page.locator('.ms-close:has(.glyphicon-1-close)').filter({ visible: true }).first().click();
        });

        await test.step('Check: the toolbar of the layer keeps the settings and loses the two tools', async() => {
            await expect(layerToolbarButton(page, 'wrench')).toBeVisible();
            for (const glyph of tools) {
                await expect(layerToolbarButton(page, glyph)).toHaveCount(0);
            }
        });
    });

    test('Layers can be filtered by title', async({ page, data }) => {
        const map = await data.map({ data: mapConfig() });

        await openMapViewer(page, map.id);
        await openLayersDrawer(page);
        const filter = page.getByPlaceholder('Filter layers');

        await test.step('A non matching filter empties the layer list', async() => {
            await filter.fill('no-such-layer');
            await expect(page.locator('.ms-node-layer').filter({ hasText: FIXTURE_LAYER_TITLE })).toHaveCount(0);
        });

        await test.step('A matching filter brings the layer back', async() => {
            await filter.fill(FIXTURE_LAYER_TITLE);
            await expect(page.locator('.ms-node-layer').filter({ hasText: FIXTURE_LAYER_TITLE })).toBeVisible();
        });
    });

    test('Groups and subgroups are created, filled from the catalog and kept in their order', fromScenario('Maps/TOC — Create groups on TOC'), async({ page, api, data }) => {
        const map = await data.map({ data: mapConfig() });
        const groupNode = (title) => page.locator('.ms-node-group').filter({ has: page.locator(':scope > div .ms-node-title', { hasText: new RegExp(`^${title}$`) }) });
        /** Titles of the groups of the tree and the titles of their layers, in order. */
        const tree = () => page.locator('.ms-layers-tree').evaluate((root) => {
            const walk = (list) => [...list.children].filter((item) => item.matches('.ms-node')).map((item) => {
                const title = item.querySelector('.ms-node-title').textContent;
                const children = item.querySelector(':scope > div > ul') || item.querySelector(':scope > ul');

                return item.matches('.ms-node-group') ? { [title]: children ? walk(children) : [] } : title;
            });

            return walk(root.querySelector('ul'));
        });

        await openMapViewer(page, map.id);
        await openLayersDrawer(page);

        await test.step('Create a group: test 1', async() => {
            await addGroup(page, 'test 1');
            await expect(groupNode('test 1')).toHaveCount(1);
        });

        await test.step('Add a layer without selecting a group: it is at the root, not in a new default group', async() => {
            await addFromCatalog(page, 'e2e_events');
            // The layers of the default group are listed at the root, with no group node.
            await expect.poll(tree).toEqual(['e2e_events', FIXTURE_LAYER_TITLE, { 'test 1': [] }]);
        });

        await test.step('Select the group and add a layer: it is added to the group', async() => {
            await selectGroup(page, groupNode('test 1'));
            await addFromCatalog(page, 'e2e_multigeom');
            await expect.poll(tree).toEqual(['e2e_events', FIXTURE_LAYER_TITLE, { 'test 1': ['e2e_multigeom'] }]);
        });

        await test.step('Create the groups test 3 and test 2, then a subgroup of test 2 with a layer', async() => {
            await deselectAll(page);
            await addGroup(page, 'test 3');
            await addGroup(page, 'test 2');
            await selectGroup(page, groupNode('test 2'));
            await addGroup(page, 'test 2 sub');
            await selectGroup(page, groupNode('test 2 sub'));
            await addFromCatalog(page, 'e2e_areas');
            await expect(groupNode('test 2').locator('.ms-node-layer').filter({ hasText: 'e2e_areas' })).toHaveCount(1);
            await expect(groupNode('test 2 sub').locator('.ms-node-layer').filter({ hasText: 'e2e_areas' })).toHaveCount(1);
        });

        const before = await tree();

        await test.step('Drag test 2 between test 1 and test 3', async() => {
            // New groups are added below the others.
            expect(before).toEqual(['e2e_events', FIXTURE_LAYER_TITLE, { 'test 1': ['e2e_multigeom'] }, { 'test 3': [] }, { 'test 2': [{ 'test 2 sub': ['e2e_areas'] }] }]);
            await deselectAll(page);
            const handle = groupNode('test 2').locator('.grab-handle').first();
            const target = groupNode('test 3').locator('.ms-node-header').first();
            await handle.dragTo(target, { targetPosition: { x: 40, y: 2 } });
            await expect.poll(tree).toEqual(['e2e_events', FIXTURE_LAYER_TITLE, { 'test 1': ['e2e_multigeom'] }, { 'test 2': [{ 'test 2 sub': ['e2e_areas'] }] }, { 'test 3': [] }]);
        });

        await test.step('Save the map: test 2 is still between test 1 and test 3', async() => {
            const moved = await tree();
            await saveFromViewer(page);
            const saved = (await api.getData(map.id)).map;
            expect(saved.groups.map((group) => group.title)).toEqual(['Default', 'test 1', 'test 2 sub', 'test 2', 'test 3']);
            const groupId = (title) => saved.groups.find((group) => group.title === title).id;
            const layerGroup = (name) => saved.layers.find((layer) => layer.name === name).group;
            expect(layerGroup('e2e:e2e_multigeom')).toBe(groupId('test 1'));
            expect(layerGroup('e2e:e2e_areas')).toBe(groupId('test 2 sub'));
            expect(groupId('test 2 sub').startsWith(`${groupId('test 2')}.`)).toBe(true);

            await openAppTarget(page, '#/');
            await openMapViewer(page, map.id);
            await openLayersDrawer(page);
            // The empty group test 3 is not shown again: see the test of the empty groups.
            await expect.poll(tree).toEqual(moved.filter((item) => !item['test 3']));
        });
    });

    test('A group without layers is kept by the saved map', fromScenario('Maps/TOC — Create groups on TOC'), async({ page, data }) => {
        // getLayersByGroup (utils/LayersUtils.js) builds the groups of the table of contents
        // from the groups of the layers only: a group saved in map.groups without layers
        // is not shown when the map is opened again.
        test.fail();
        const config = mapConfig();
        config.map.groups = [{ id: 'Default', title: 'Default', expanded: true }, { id: 'Default.e2e_empty', title: 'E2E empty group', expanded: true }];
        const map = await data.map({ data: config });

        await openMapViewer(page, map.id);
        await openLayersDrawer(page);
        await expect(page.locator('.ms-node-group .ms-node-title').filter({ hasText: /^E2E empty group$/ })).toHaveCount(1);
    });
});
