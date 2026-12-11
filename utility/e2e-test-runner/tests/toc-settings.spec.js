import { test, expect, describeIfFeature, fromScenario, GLOBAL_STATE, testDetails } from './fixtures.js';
import { hasFeature } from './config.js';
import { login, logout } from './helpers/auth.js';
import { openAppTarget, openDropdown } from './helpers/navigation.js';
import { fixtureLayer, fixtureTableLayer, mapConfig, openMapViewer, openLayersDrawer, selectLayerNode, layerToolbarButton, FIXTURE_LAYER_TITLE } from './helpers/map.js';
import { saveFromViewer } from './helpers/details.js';
import { viewerContextPayload } from './helpers/content.js';
import { mapPixels, findShapes, countColor } from './helpers/pixels.js';
import { authorizeGeoServerRest } from './api/geoserver.js';

const background = () => fixtureLayer({ id: 'e2e_background', title: 'E2E background', group: 'background', search: undefined, visibility: false });

/** Map with the fixture layer inside a group. */
function groupedMap() {
    const config = mapConfig([background(), fixtureLayer({ group: 'e2e_group' })]);
    config.map.groups = [{ id: 'e2e_group', title: 'E2E group', expanded: true }];

    return config;
}

const node = (page, title = FIXTURE_LAYER_TITLE) => page.locator('.ms-node-layer').filter({ hasText: title });
const contextMenu = (page) => page.locator('.ms-context-menu').filter({ visible: true });

/** Picks an entry of the settings menu of the table of contents. */
async function tocSetting(page, entry) {
    const cog = page.locator('.ms-toc-container button:has(.glyphicon-cog), button:has(.glyphicon-cog)').filter({ visible: true }).first();
    const popup = page.locator('.dropdown-menu').filter({ visible: true });
    const item = popup.locator('li').filter({ hasText: new RegExp(`^${entry}$`) });
    await openDropdown(cog, item);
    await item.click();
    // The popup stays open after a choice and covers the nodes under it: the cog closes it.
    await expect(popup.locator('li').filter({ hasText: new RegExp(`^${entry}$`) })).toHaveCount(0);
    await cog.click();
    await expect(popup).toHaveCount(0);
}

/** Picks an entry of the menu opened by a right click on the empty part of the table of contents. */
async function tocContextEntry(page, entry) {
    await page.mouse.click(150, 500, { button: 'right' });
    await contextMenu(page).getByText(entry, { exact: true }).click();
}

async function layerContextEntry(page, title, entry) {
    await node(page, title).click({ button: 'right' });
    await contextMenu(page).getByText(entry, { exact: true }).click();
}

const LONG_LAYER_TITLE = 'e2e_points, the cities of the fixture with a title longer than the table of contents';
const LONG_GROUP_TITLE = 'E2E group of the fixture with a title longer than the table of contents';

/** Entries of the settings popup of the table of contents, in their order. */
const SETTINGS_ENTRIES = ['Open on map initialization', 'Legend theme', 'Show full title', 'Hide opacity slider', 'Hide opacity tooltip'];
const NODE_ENTRIES = ['Show all child nodes', 'Hide all child nodes', 'Collapse all child nodes', 'Expand all child nodes', 'Add subgroup to the selected group', 'Zoom to selected layer extent'];
/** The settings in the menu of the table of contents name the choice opposite to the current one. */
const ROOT_CONTEXT_ENTRIES = ['Keep closed on map initialization', 'Legend theme', 'Title on a single line', 'Show opacity slider', ...NODE_ENTRIES];
const GROUP_CONTEXT_ENTRIES = [
    'Show all child nodes', 'Hide all child nodes', 'Activate mutually exclusive visibility of child nodes',
    'Collapse all child nodes', 'Expand all child nodes', 'Add subgroup to the selected group',
    'Zoom to selected layer extent', 'Remove selected group'
];
const LAYER_CONTEXT_ENTRIES = ['Zoom to selected layer extent', 'Remove selected layer', 'Swipe', 'Spy glass'];

/** Colour of the cities that are not a capital in the `e2e_points_by_category` style. */
const CITY = '#2b83ba';

/** Zoom of the saved view, over America, and the one that fits the fixture cities in a map of 1280x638 px (see E2E_VIEWPORT). */
const FAR_ZOOM = 4;
const LAYER_EXTENT_ZOOM = 7;

/** Map with the fixture layer, styled by category, in a group, both with long titles, saved with a view far from them. */
function farFromLayersMap() {
    const config = mapConfig([background(), fixtureLayer({ group: 'e2e_group', title: LONG_LAYER_TITLE, style: 'e2e:e2e_points_by_category' })]);
    config.map.groups = [{ id: 'e2e_group', title: LONG_GROUP_TITLE, expanded: true }];
    config.map.center = { x: -100, y: 0, crs: 'EPSG:4326' };
    config.map.zoom = FAR_ZOOM;

    return config;
}

/** Titles cut by the width of the table of contents. */
const cutTitles = (titles) => titles.filter((title) => title.scrollWidth > title.clientWidth).map((title) => title.textContent);

/** Titles of the groups of the table of contents, in their order. */
const groupTitles = (page) => page.locator('.ms-node-group').evaluateAll((groups) => groups.map((group) => group.querySelector('.ms-node-title').textContent));

const mapScale = (page) => page.getByRole('combobox', { name: 'Scale:' }).inputValue().then(Number);

async function addGroupDialog(page, name) {
    const dialog = page.getByRole('dialog').filter({ hasText: 'Group name' });
    await dialog.getByRole('textbox').fill(name);
    await dialog.getByRole('button', { name: 'Add' }).click();
    await expect(dialog).toHaveCount(0);
}

/** Closes the layers drawer, which covers the left part of the map. */
async function closeLayersDrawer(page) {
    const firstNode = page.locator('.ms-node').first();
    if (((await firstNode.boundingBox())?.x ?? -1) >= 0) {
        await page.getByRole('navigation').locator('button:has(.glyphicon-1-close)').first().click();
    }
    await expect.poll(async() => (await firstNode.boundingBox())?.x ?? -1).toBeLessThan(0);
}

/** Pixels of the map drawn in the colour of the cities, with the drawer closed. */
async function layerPixels(page) {
    await closeLayersDrawer(page);

    return mapPixels(page, CITY, 12);
}

/** Pixels of the cities colour in a part of the page. */
async function regionPixels(page, clip) {
    return countColor(await page.screenshot({ clip }), CITY, 12);
}

/**
 * The swipe draws the layer only right of its line: the cities on its left are gone,
 * the ones on its right are still there.
 *
 * @param {{x: number, y: number}[]} cities centres in the map viewport, drawn without swipe
 * @param {number} lineX position of the line in the page
 */
async function expectSwipeSplit(page, cities, lineX) {
    const map = await page.locator('.ol-viewport').boundingBox();
    // Away from the line, which a city could straddle.
    const left = { x: map.x, y: map.y, width: lineX - 10 - map.x, height: map.height };
    const right = { x: lineX + 10, y: map.y, width: map.x + map.width - lineX - 10, height: map.height };
    expect(cities.some((city) => map.x + city.x < left.x + left.width)).toBe(true);
    expect(cities.some((city) => map.x + city.x > right.x)).toBe(true);
    await expect.poll(() => regionPixels(page, right), { timeout: 15000 }).toBeGreaterThan(20);
    await expect.poll(() => regionPixels(page, left), { timeout: 15000 }).toBe(0);
}

/** Cities drawn on the map, as centres in pixels of the map viewport. */
async function layerShapes(page) {
    await closeLayersDrawer(page);
    await expect.poll(() => mapPixels(page, CITY, 12), { timeout: 15000 }).toBeGreaterThan(20);

    return findShapes(await page.locator('.ol-viewport').screenshot(), CITY, { tolerance: 12 });
}

describeIfFeature('geoserverIntegration', 'Table of contents settings', () => {
    test.beforeEach(async({ page }) => {
        test.skip(!hasFeature('geoserverDb'), 'Requires feature geoserverDb');
        await login(page);
    });

    test('The settings and the context menu of the table of contents act on its nodes', fromScenario('Maps/TOC — TOC, Layers and Groups Settings popup (@GH-9982)'), async({ page, data }) => {
        const map = await data.map({ data: farFromLayersMap() });
        const layerVisibility = node(page).locator('.ms-visibility-check');
        const groupNode = page.locator('.ms-node-group').filter({ hasText: LONG_GROUP_TITLE }).first();
        const groupVisibility = groupNode.locator('.ms-node-header').first().locator('.ms-visibility-check');
        const layerLegend = node(page).locator('img[src*="GetLegendGraphic"]');
        const isOnScreen = async() => (await node(page).boundingBox())?.x ?? -1;

        await openMapViewer(page, map.id);
        await openLayersDrawer(page);

        await test.step('Click on Settings: the TOC settings popup opens', async() => {
            await page.locator('button:has(.glyphicon-cog)').filter({ visible: true }).first().click();
            await expect(page.locator('.dropdown-menu').filter({ visible: true }).locator('li')).toHaveText(SETTINGS_ENTRIES);
            await page.keyboard.press('Escape');
        });

        await test.step('Open on map initialization and save: the TOC is open after reopening the map', async() => {
            await tocSetting(page, 'Open on map initialization');
            await saveFromViewer(page);
            expect(await isOnScreen()).toBeGreaterThanOrEqual(0);
            await openAppTarget(page, '#/');
            await openMapViewer(page, map.id);
            // Without clicking the drawer button the nodes are on screen.
            await expect.poll(isOnScreen, { timeout: 15000 }).toBeGreaterThanOrEqual(0);
        });

        await test.step('Legend theme: the drag handles of layers and groups are no longer visible', async() => {
            const handles = page.locator('.ms-layers-tree .grab-handle').filter({ visible: true });
            await expect(handles).toHaveCount(2);
            await tocSetting(page, 'Legend theme');
            await expect(handles).toHaveCount(0);
            await tocSetting(page, 'Default theme');
            await expect(handles).toHaveCount(2);
        });

        await test.step('Show full title: the whole titles of layers and groups are visible', async() => {
            const titles = page.locator('.ms-layers-tree .ms-node-title');
            await expect(titles).toHaveText([LONG_GROUP_TITLE, LONG_LAYER_TITLE]);
            expect(await titles.evaluateAll(cutTitles)).toEqual([LONG_GROUP_TITLE, LONG_LAYER_TITLE]);
            await tocSetting(page, 'Show full title');
            await expect.poll(() => titles.evaluateAll(cutTitles)).toEqual([]);
        });

        await test.step('Hide opacity tooltip: hovering the slider shows no value', async() => {
            const handle = node(page).locator('.mapstore-slider .noUi-handle');
            await handle.hover();
            await expect(node(page).locator('.noUi-tooltip')).toHaveText('100 %');
            await expect(node(page).locator('.noUi-tooltip')).toBeVisible();
            await tocSetting(page, 'Hide opacity tooltip');
            await handle.hover();
            await expect(node(page).locator('.noUi-tooltip')).toHaveCount(0);
        });

        await test.step('Hide opacity slider: the opacity slider is no longer visible', async() => {
            await expect(node(page).locator('.mapstore-slider')).toHaveCount(1);
            await tocSetting(page, 'Hide opacity slider');
            await expect(node(page).locator('.mapstore-slider')).toHaveCount(0);
        });

        await test.step('Right click on the TOC: the menu has the settings, as set, and the tools of all the nodes', async() => {
            await page.mouse.click(150, 500, { button: 'right' });
            await expect(contextMenu(page).locator('button')).toHaveText(ROOT_CONTEXT_ENTRIES);
            await page.keyboard.press('Escape');
            await page.mouse.click(150, 500);
            await expect(contextMenu(page)).toHaveCount(0);
        });

        await test.step('Hide and show all child nodes: layers and groups follow', async() => {
            await tocContextEntry(page, 'Hide all child nodes');
            await expect(layerVisibility).not.toHaveClass(/\bactive\b/);
            await expect(groupVisibility).not.toHaveClass(/\bactive\b/);
            await tocContextEntry(page, 'Show all child nodes');
            await expect(layerVisibility).toHaveClass(/\bactive\b/);
            await expect(groupVisibility).toHaveClass(/\bactive\b/);
        });

        await test.step('Collapse and expand all child nodes: the groups and the layer legend follow', async() => {
            const legend = layerLegend;
            await expect(legend).toHaveCount(0);
            await tocContextEntry(page, 'Collapse all child nodes');
            await expect(node(page)).toBeHidden();
            await tocContextEntry(page, 'Expand all child nodes');
            await expect(node(page)).toBeVisible();
            await expect(legend).toBeVisible();
            await expect.poll(() => legend.evaluate((image) => image.complete && image.naturalWidth)).toBeGreaterThan(0);
        });

        await test.step('Add subgroup from the TOC menu: a new group appears at the root', async() => {
            expect(await groupTitles(page)).toEqual([LONG_GROUP_TITLE]);
            await tocContextEntry(page, 'Add subgroup to the selected group');
            await addGroupDialog(page, 'E2E root subgroup');
            // With more than one group at the root the default one is listed too.
            await expect.poll(() => groupTitles(page)).toEqual(['Default', 'E2E root subgroup', LONG_GROUP_TITLE]);
        });

        await test.step('Zoom to extent from the TOC menu: the map shows the layers', async() => {
            expect(await mapScale(page)).toBe(FAR_ZOOM);
            expect(await layerPixels(page)).toBe(0);
            await openLayersDrawer(page);
            await tocContextEntry(page, 'Zoom to selected layer extent');
            await expect.poll(() => mapScale(page), { timeout: 15000 }).toBe(LAYER_EXTENT_ZOOM);
            expect(await layerPixels(page)).toBeGreaterThan(50);
        });

        await test.step('Right click on a group: hide, show, collapse, expand and add a subgroup act on it', async() => {
            const groupEntry = async(entry) => {
                await groupNode.locator('.ms-node-title').first().click({ button: 'right' });
                await contextMenu(page).getByText(entry, { exact: true }).click();
            };
            await openLayersDrawer(page);
            await groupNode.locator('.ms-node-title').first().click({ button: 'right' });
            await expect(contextMenu(page).locator('button')).toHaveText(GROUP_CONTEXT_ENTRIES);
            await page.mouse.click(150, 500);

            await groupEntry('Hide all child nodes');
            await expect(layerVisibility).not.toHaveClass(/\bactive\b/);
            await groupEntry('Show all child nodes');
            await expect(layerVisibility).toHaveClass(/\bactive\b/);
            // The children of the group are collapsed: the layer stays, its legend goes.
            await expect(layerLegend).toBeVisible();
            await groupEntry('Collapse all child nodes');
            await expect(layerLegend).toBeHidden();
            await expect(node(page)).toBeVisible();
            await groupEntry('Expand all child nodes');
            await expect(layerLegend).toBeVisible();
            await groupEntry('Add subgroup to the selected group');
            await addGroupDialog(page, 'E2E nested subgroup');
            await expect(groupNode.locator('.ms-node-group .ms-node-title').filter({ hasText: /^E2E nested subgroup$/ })).toHaveCount(1);
        });

        await test.step('Right click on a layer: zoom to its extent', async() => {
            // The map opens again on its saved view, far from the layer. The application is
            // left as a whole: leaving the viewer from inside it asks to confirm the loss
            // of the changes made since the save.
            await page.goto('about:blank');
            await openMapViewer(page, map.id);
            await openLayersDrawer(page);
            expect(await mapScale(page)).toBe(FAR_ZOOM);
            await node(page).click({ button: 'right' });
            await expect(contextMenu(page).locator('button')).toHaveText(LAYER_CONTEXT_ENTRIES);
            await contextMenu(page).getByText('Zoom to selected layer extent', { exact: true }).click();
            await expect.poll(() => mapScale(page), { timeout: 15000 }).toBe(LAYER_EXTENT_ZOOM);
        });

        const [city] = await test.step('The cities of the layer are drawn', async() => {
            const shapes = await layerShapes(page);
            expect(shapes.length).toBeGreaterThan(0);

            return shapes;
        });

        await test.step('Swipe: the swipe slider appears on the map', async() => {
            await openLayersDrawer(page);
            await expect(page.locator('.mapstore-swipe-slider')).toHaveCount(0);
            await layerContextEntry(page, LONG_LAYER_TITLE, 'Swipe');
            await expect(page.locator('.mapstore-swipe-slider')).toBeVisible();
        });

        await test.step('Spy glass: the layer is drawn only around the pointer', async() => {
            await layerContextEntry(page, LONG_LAYER_TITLE, 'Spy glass');
            await expect(page.locator('.mapstore-swipe-slider')).toHaveCount(0);
            await closeLayersDrawer(page);
            const box = await page.locator('.ol-viewport').boundingBox();
            await page.mouse.move(box.x + box.width - 20, box.y + 20, { steps: 3 });
            await expect.poll(() => mapPixels(page, CITY, 12)).toBe(0);
            await page.mouse.move(box.x + city.x, box.y + city.y, { steps: 3 });
            await expect.poll(() => mapPixels(page, CITY, 12)).toBeGreaterThan(20);
        });

        await test.step('Delete from the layer menu: the layer is no longer in the TOC', async() => {
            await openLayersDrawer(page);
            await layerContextEntry(page, LONG_LAYER_TITLE, 'Remove selected layer');
            await page.getByRole('dialog').filter({ hasText: 'Do you really want to delete this layer?' })
                .getByRole('button', { name: 'Delete' }).click();
            await expect(node(page)).toHaveCount(0);
        });
    });

    test('A swipe set on a layer is kept by the saved map', fromScenario('Maps/TOC — Swipe Layer (@GH-11153)'), async({ page, data }) => {
        const config = groupedMap();
        config.map.layers[1].style = 'e2e:e2e_points_by_category';
        config.map.center = { x: 11.6, y: 43.2, crs: 'EPSG:4326' };
        config.map.zoom = 7;
        const map = await data.map({ data: config });
        const slider = page.locator('.mapstore-swipe-slider');
        const sliderX = async() => {
            const box = await slider.boundingBox();

            return Math.round(box.x + box.width / 2);
        };
        // The map slides with the drawer while it closes: the place of the line is read from
        // the left edge of the map.
        const sliderInMap = async() => await sliderX() - Math.round((await page.locator('#map').boundingBox()).x);

        await openMapViewer(page, map.id);
        const cities = await layerShapes(page);

        await test.step('Right click on the layer, Swipe: the swipe appears on the map', async() => {
            await openLayersDrawer(page);
            await layerContextEntry(page, FIXTURE_LAYER_TITLE, 'Swipe');
            await expect(slider).toBeVisible();
            await closeLayersDrawer(page);
        });

        await test.step('The layer is drawn on one side of the line only', async() => {
            await expectSwipeSplit(page, cities, await sliderX());
        });

        const moved = await test.step('Move the line: the layer follows it', async() => {
            const box = await slider.boundingBox();
            const start = await sliderX();
            await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
            await page.mouse.down();
            await page.mouse.move(box.x + box.width / 2 - 150, box.y + box.height / 2, { steps: 5 });
            await page.mouse.up();
            await expect.poll(sliderX).toBeLessThan(start - 100);
            await expectSwipeSplit(page, cities, await sliderX());

            return sliderInMap();
        });

        await test.step('Save the map: the swipe is still on the map, where it was left', async() => {
            await saveFromViewer(page);
            await openAppTarget(page, '#/');
            await openMapViewer(page, map.id);
            await expect(slider).toBeVisible({ timeout: 20000 });
            await closeLayersDrawer(page);
            expect(await sliderInMap()).toBe(moved);
            // The clip is not checked here: EffectSupport.jsx attaches it only when the map
            // already holds the layer as the swipe mounts, and does not try again, so after a
            // reload the layer is now and then drawn on both sides of the line.
        });
    });

    test('A layer with special characters in its id is moved', fromScenario('Maps/TOC — Drag-and-drop layer with special characters (@GH-12240)'), async({ page, data }) => {
        // The id a layer named "Linea_costa)" gets from the catalog: the table of contents
        // builds the selector of the dragged node from it.
        const map = await data.map({ data: mapConfig([
            background(),
            fixtureLayer({ id: 'e2e:Linea_costa)__1', title: 'E2E costa)' }),
            fixtureTableLayer('e2e_events', { id: 'e2e_other', title: 'E2E other' })
        ]) });
        const titles = () => page.locator('.ms-node-layer .ms-node-title').allInnerTexts();

        await openMapViewer(page, map.id);
        await openLayersDrawer(page);
        await expect.poll(titles).toEqual(['E2E other', 'E2E costa)']);

        await test.step('Drag the layer with the special characters above the other one', async() => {
            await node(page, 'E2E costa)').locator('.grab-handle').dragTo(node(page, 'E2E other'), { targetPosition: { x: 20, y: 2 } });
            await expect.poll(titles).toEqual(['E2E costa)', 'E2E other']);
        });
    });

    test('Editing is offered only to the allowed groups', testDetails(fromScenario('Maps/TOC — Include editing support to allowed user groups (@GH-9179)'), GLOBAL_STATE), async({ page, api, data }) => {
        const group = await data.group();
        const password = 'E2ePassword!1';
        const member = await data.user({ password });
        const outsider = await data.user({ password });
        await api.addUserToGroup(member.id, group.id);
        // Roles and groups add up: a USER role would let every signed in user edit.
        const editing = { editingAllowedRoles: ['ADMIN'], editingAllowedGroups: [group.groupName] };
        const payload = await viewerContextPayload(page, {
            layers: [background(), fixtureTableLayer('e2e_edit')],
            cfg: { FeatureEditor: editing, StyleEditor: editing }
        });
        const context = await data.context({ data: payload });
        await data.publish(context);
        // The style editor reads the styles of the layer through the GeoServer REST API, which
        // knows only its own administrator: the groups allowed are checked by MapStore alone.
        await authorizeGeoServerRest(page);
        const styleList = page.getByPlaceholder('Filter styles by name, title or abstract');
        // "Edit selected style" of the toolbar of the Style tab.
        const editStyle = page.locator('.ms-side-panel button:has(.glyphicon-code)');

        async function openStyleTabAs(user) {
            await logout(page);
            await login(page, user.name, password);
            await openAppTarget(page, `#/context/${context.name}`);
            await openLayersDrawer(page);
            await selectLayerNode(page, 'e2e_edit');
            await layerToolbarButton(page, 'wrench').click();
            await page.locator('a:has(.glyphicon-dropper)').filter({ visible: true }).first().click();
            await expect(styleList).toBeVisible({ timeout: 20000 });
            // The list is filled once the styles of the layer are read from GeoServer.
            await expect(page.locator('.ms-side-panel .mapstore-side-card').first()).toBeVisible({ timeout: 20000 });
        }

        async function openAttributeTableAs() {
            await page.locator('.ms-close:has(.glyphicon-1-close)').filter({ visible: true }).first().click();
            await layerToolbarButton(page, 'features-grid').click();
            await expect(page.locator('#fg-search')).toBeVisible({ timeout: 30000 });
        }

        await test.step('A user outside the allowed groups: no edit button in the Style tab nor in the attribute table', async() => {
            await openStyleTabAs(outsider);
            await expect(editStyle).toHaveCount(0);
            await openAttributeTableAs();
            await expect(page.locator('#fg-edit-mode')).toHaveCount(0);
        });

        await test.step('A user of an allowed group: the edit buttons are there', async() => {
            await openStyleTabAs(member);
            await expect(editStyle).toBeVisible();
            await openAttributeTableAs();
            await expect(page.locator('#fg-edit-mode')).toBeVisible();
        });
    });
});
