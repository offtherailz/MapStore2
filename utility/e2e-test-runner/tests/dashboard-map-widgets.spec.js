import { test, expect, describeIfFeature, fromScenario } from './fixtures.js';
import { hasFeature } from './config.js';
import { login, ensureSignedIn } from './helpers/auth.js';
import { fixtureLayer, fixtureTableLayer, mapConfig, FIXTURE_LAYER_NAME, FIXTURE_LAYER_TITLE } from './helpers/map.js';
import { openDashboard, addWidget, wizardNext, saveWidget, saveDashboard } from './helpers/dashboard.js';
import { countColor } from './helpers/pixels.js';
import { deleteFeatures, findFeatures } from './api/wfs.js';

/** Square of the default style of the fixture layer. */
const LAYER_RED = '#ff0000';
/** The same square at half opacity on a white background. */
const FADED_RED = '#ff8080';
/** Square of the "city" rule of the e2e_points_by_category style. */
const CITY_BLUE = '#2b83ba';
/** Circle of the "capital" rule of the e2e_points_by_category style. */
const CAPITAL_RED = '#d7191c';

/** Saved layer filter that keeps only the capital. */
const CAPITAL_ONLY = {
    groupFields: [{ id: 1, logic: 'OR', index: 0 }],
    filterFields: [{ rowId: 1, groupId: 1, attribute: 'category', operator: '=', value: 'capital', type: 'string', exception: null }],
    spatialField: { method: null, operation: 'INTERSECTS', geometry: null, attribute: 'geom' },
    disabled: false
};

const background = () => fixtureLayer({ id: 'e2e_background', title: 'E2E background', group: 'background', search: undefined });

/** Saved map centred on Rome, with the given layers over the background. */
function romeMapData(layers = [fixtureLayer()]) {
    const config = mapConfig([background(), ...layers]);
    config.map.center = { x: 12.4964, y: 41.9028, crs: 'EPSG:4326' };
    config.map.zoom = 10;

    return config;
}


async function saveWithTitle(page, title) {
    await page.getByText('Title', { exact: true }).locator('xpath=following::input[1]').fill(title);
    await saveWidget(page);
}

/** Starts a map widget on a saved map and moves to its options. */
async function startMapWidget(page, mapName) {
    await addWidget(page, 'Map');
    await page.getByText(mapName, { exact: true }).first().click();
    await wizardNext(page);
    await expect(page.getByText('Configure map options')).toBeVisible({ timeout: 20000 });
}

/** The plus button of the builder toolbar, between the dashboard and the side bar. */
async function builderToolbarPlus(page) {
    let found;
    await expect.poll(async() => {
        for (const button of await page.locator('button:has(.glyphicon-plus)').filter({ visible: true }).all()) {
            const box = await button.boundingBox();
            if (box && box.x > 700 && box.x < 1200 && box.y < 150) {
                found = button;
                return true;
            }
        }
        return false;
    }, { timeout: 15000 }).toBe(true);

    return found;
}

const mapCard = (page) => page.locator('.mapstore-widget-card').filter({ has: page.locator('.ol-viewport') }).first();

describeIfFeature('geoserverIntegration', 'Dashboard map widgets', () => {
    test.beforeEach(async({ page }) => {
        test.skip(!hasFeature('geoserverDb'), 'Requires feature geoserverDb');
        await login(page);
    });

    test('A map widget is added and identifies its features', fromScenario(
        'Dashboard/Widget/Map_Widgets — Add a Map Widget',
        'Dashboard/Widget/Map_Widgets — Identify options on Map widget'
    ), async({ page, data }) => {
        const map = await data.map({ data: romeMapData() });
        const dashboard = await data.dashboard();

        await openDashboard(page, dashboard.id);
        await startMapWidget(page, map.name);
        // Identify is on by default: its button in the builder toolbar is green.
        await expect(page.locator('button.btn-success:has(.glyphicon-info-sign)').filter({ visible: true })).toHaveCount(1);
        // The map is customized in the wizard: the layer is switched off and on again.
        const visibility = page.locator('.ms-node-layer').filter({ hasText: FIXTURE_LAYER_TITLE }).last().locator('.ms-visibility-check');
        await visibility.click();
        await expect(visibility).not.toHaveClass(/active/);
        await visibility.click();
        await expect(visibility).toHaveClass(/active/);
        await wizardNext(page);
        await saveWithTitle(page, 'E2E map widget');

        await mapCard(page).locator('.glyphicon-resize-full, .glyphicon-1-full-screen').first().click();
        const viewport = mapCard(page).locator('.ol-viewport');
        await expect(viewport).toBeVisible({ timeout: 30000 });
        // Rome is in the centre of the map: the click waits for the widget to stop growing.
        await viewport.click();
        await expect(page.getByText('Roma').first()).toBeVisible({ timeout: 20000 });
    });

    test('The layers of a map widget are managed from its table of contents', fromScenario('Dashboard/Widget/Map_Widgets — TOC on Map Widget (@GH-10237)'), async({ page, data }) => {
        // A group with two layers: the cities drawn by category, with a saved filter that
        // keeps only the capital, and the events layer.
        const config = mapConfig([
            background(),
            fixtureTableLayer('e2e_events', { id: 'e2e_other', title: 'E2E other', group: 'e2e_group' }),
            fixtureLayer({ id: 'e2e_cities', title: 'E2E cities', group: 'e2e_group', style: 'e2e:e2e_points_by_category', layerFilter: CAPITAL_ONLY })
        ]);
        config.map.groups = [{ id: 'e2e_group', title: 'E2E group', expanded: true }];
        const map = await data.map({ data: config });
        const dashboard = await data.dashboard();
        const node = (title) => page.locator('.ms-node-layer').filter({ hasText: title }).last();
        const group = page.locator('.ms-node-group').filter({ hasText: 'E2E group' }).last();
        const preview = page.locator('.ol-viewport').filter({ visible: true }).first();
        const pixels = async(color) => countColor(await preview.screenshot(), color, 12);

        await openDashboard(page, dashboard.id);
        await startMapWidget(page, map.name);

        await test.step('Enable and disable a layer', async() => {
            const visibility = node('E2E other').locator('.ms-visibility-check');
            await expect(visibility).toHaveClass(/active/);
            await visibility.click();
            await expect(visibility).not.toHaveClass(/active/);
            await visibility.click();
            await expect(visibility).toHaveClass(/active/);
        });

        await test.step('See the legend of a layer', async() => {
            await node('E2E cities').locator('.ms-node-expand').click();
            await expect(node('E2E cities').locator('img[src*="GetLegendGraphic"]')).toBeVisible({ timeout: 20000 });
        });

        await test.step('Disable and enable the filter of a layer', async() => {
            const filter = node('E2E cities').locator('button:has(.glyphicon-filter)');
            await expect(filter).toHaveClass(/active/);
            await expect.poll(() => pixels(CAPITAL_RED), { timeout: 20000 }).toBeGreaterThan(20);
            await expect.poll(() => pixels(CITY_BLUE)).toBe(0);
            await filter.click();
            await expect(filter).not.toHaveClass(/active/);
            await expect.poll(() => pixels(CITY_BLUE), { timeout: 20000 }).toBeGreaterThan(20);
            await filter.click();
            await expect(filter).toHaveClass(/active/);
            await expect.poll(() => pixels(CITY_BLUE), { timeout: 20000 }).toBe(0);
        });

        await test.step('Disable and enable a group', async() => {
            const check = group.locator('.ms-visibility-check').first();
            await check.click();
            await expect(check).not.toHaveClass(/active/);
            await expect.poll(() => pixels(CAPITAL_RED), { timeout: 20000 }).toBe(0);
            await check.click();
            await expect(check).toHaveClass(/active/);
            await expect.poll(() => pixels(CAPITAL_RED), { timeout: 20000 }).toBeGreaterThan(20);
        });

        await test.step('Collapse and expand a group', async() => {
            await group.locator('.ms-node-expand').first().click();
            await expect(node('E2E cities')).toBeHidden();
            await group.locator('.ms-node-expand').first().click();
            await expect(node('E2E cities')).toBeVisible();
        });

        await test.step('Change the position of a layer', async() => {
            const titles = page.locator('.ms-node-group .ms-node-layer .ms-node-title').filter({ visible: true });
            await expect(titles).toHaveText(['E2E cities', 'E2E other']);
            await node('E2E other').locator('.grab-handle').dragTo(node('E2E cities').locator('.ms-node-title'), { targetPosition: { x: 5, y: 2 } });
            await expect(titles).toHaveText(['E2E other', 'E2E cities']);
        });

        // Last: a lower opacity changes the colours the other steps look for.
        await test.step('Change the opacity of a layer', async() => {
            const handle = node('E2E cities').locator('.noUi-handle');
            // The handle shows the opacity in its tooltip.
            await expect(handle).toHaveText('100 %');
            const box = await handle.boundingBox();
            await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
            await page.mouse.down();
            await page.mouse.move(box.x - 150, box.y + box.height / 2, { steps: 10 });
            await page.mouse.up();
            await expect(handle).not.toHaveText('100 %');
            await expect.poll(() => pixels(CAPITAL_RED), { timeout: 20000 }).toBe(0);
        });
    });

    test('A map widget is built from an empty map', fromScenario('Dashboard/Widget/Map_Widgets — Add a new map with a map widget'), async({ page, data }) => {
        const dashboard = await data.dashboard();

        await openDashboard(page, dashboard.id);
        await addWidget(page, 'Map');
        await page.getByText('Empty Map', { exact: true }).click();
        await wizardNext(page);
        // An empty map is named before its configuration.
        await page.getByPlaceholder('Enter map name').fill('E2E empty map');
        await page.getByPlaceholder('Enter map name').locator('xpath=following::button[1]').click();
        await expect(page.getByText('Configure map options')).toBeVisible({ timeout: 20000 });
        await expect(page.getByText('Configure map options')).toBeVisible();
        await builderToolbarPlus(page).then((button) => button.click());
        await page.locator('.Select input[role="combobox"]').filter({ visible: true }).first().fill('Local GeoServer WMS');
        await page.keyboard.press('Enter');
        // The layer is selected and then added with the toolbar button.
        await page.locator('.ms-catalog-card').filter({ hasText: FIXTURE_LAYER_NAME }).first().click();
        await builderToolbarPlus(page).then((button) => button.click());
        await expect(page.locator('.ms-node-layer').filter({ hasText: FIXTURE_LAYER_TITLE }).last()).toBeVisible({ timeout: 20000 });
        // The map is customized in the wizard: the layer is switched off and on again.
        const visibility = page.locator('.ms-node-layer').filter({ hasText: FIXTURE_LAYER_TITLE }).last().locator('.ms-visibility-check');
        await visibility.click();
        await expect(visibility).not.toHaveClass(/active/);
        await visibility.click();
        await expect(visibility).toHaveClass(/active/);
        await expect.poll(async() => {
            await wizardNext(page);
            return page.getByText('Configure Widget Info').isVisible();
        }, { timeout: 15000 }).toBe(true);
        await saveWithTitle(page, 'E2E new map widget');
        await expect(mapCard(page)).toBeVisible({ timeout: 30000 });
    });

    test('A map widget shows a legend and a background selector', fromScenario('Dashboard/Widget/Map_Widgets — Background and Legend on Map Widget (@GH-11525 @GH-12431)'), async({ page, data }) => {
        // Two backgrounds: an empty one, shown first, and the fixture cities drawn by
        // category (capital in dark red, the other cities in blue). The layer over them
        // draws the cities as pure red squares.
        const config = mapConfig([
            { id: 'e2e_empty_background', type: 'empty', title: 'Empty Background', group: 'background', visibility: true },
            fixtureLayer({ id: 'e2e_categories_background', title: 'E2E categories', style: 'e2e:e2e_points_by_category', group: 'background', visibility: false, search: undefined }),
            fixtureLayer()
        ]);
        const map = await data.map({ data: config });
        const dashboard = await data.dashboard();
        const card = mapCard(page);
        const legend = card.locator('.legend-in-mapview');
        const selector = card.locator('.ms-background-selector');
        const node = legend.locator('.ms-node-layer').filter({ hasText: FIXTURE_LAYER_TITLE });
        // Pixels of the map in a colour, with the legend and the selector drawn over it left out.
        const pixels = async(color, tolerance) => countColor(
            await card.locator('.ol-viewport').screenshot({ mask: [legend, selector], maskColor: '#ff00ff' }), color, tolerance);

        await openDashboard(page, dashboard.id);

        await test.step('Enable the background selector and the legend in the widget settings', async() => {
            await startMapWidget(page, map.name);
            // The second tab of the options holds the settings of the widget.
            await page.locator('a:has(.glyphicon-wrench), [role=tab]:has(.glyphicon-wrench)').filter({ visible: true }).first().click();
            await page.getByRole('checkbox', { name: 'Show background selector' }).check();
            await page.getByRole('checkbox', { name: 'Show legend' }).check();
            await expect(page.getByRole('checkbox', { name: 'Show background selector' })).toBeChecked();
            await expect(page.getByRole('checkbox', { name: 'Show legend' })).toBeChecked();
            await wizardNext(page);
            await saveWithTitle(page, 'E2E map with legend');
        });

        await test.step('The legend is in the top-left corner and the background selector at the bottom', async() => {
            // New widgets are small: the map is maximized to show its tools.
            await card.locator('.glyphicon-resize-full, .glyphicon-1-full-screen').first().click();
            await expect(legend).toBeVisible({ timeout: 30000 });
            await expect(selector).toBeVisible();
            await expect.poll(() => pixels(LAYER_RED, 10), { timeout: 30000 }).toBeGreaterThan(0);
            const mapBox = await card.locator('.ol-viewport').boundingBox();
            const legendBox = await legend.boundingBox();
            const selectorBox = await selector.boundingBox();
            expect(legendBox.x + legendBox.width).toBeLessThan(mapBox.x + mapBox.width / 2);
            expect(legendBox.y + legendBox.height).toBeLessThan(mapBox.y + mapBox.height / 2);
            expect(selectorBox.y).toBeGreaterThan(mapBox.y + mapBox.height / 2);
        });

        await test.step('Expand the legend of the layer', async() => {
            await node.locator('.ms-node-expand').click();
            await expect(node.locator('img[src*="GetLegendGraphic"]')).toBeVisible({ timeout: 20000 });
        });

        await test.step('Move the opacity slider of the layer: its cities fade', async() => {
            const slider = node.locator('.mapstore-slider');
            const handle = slider.locator('.noUi-handle');
            const sliderBox = await slider.boundingBox();
            const handleBox = await handle.boundingBox();
            await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2);
            await page.mouse.down();
            await page.mouse.move(sliderBox.x + sliderBox.width / 2, handleBox.y + handleBox.height / 2, { steps: 5 });
            await page.mouse.up();
            await expect.poll(() => pixels(LAYER_RED, 10), { timeout: 15000 }).toBe(0);
            await expect.poll(() => pixels(FADED_RED, 30), { timeout: 15000 }).toBeGreaterThan(0);
        });

        await test.step('Disable the layer in the legend: it is no longer on the map', async() => {
            await node.locator('.ms-visibility-check').click();
            await expect(node.locator('.ms-visibility-check')).not.toHaveClass(/active/);
            await expect.poll(() => pixels(FADED_RED, 30), { timeout: 15000 }).toBe(0);
        });

        await test.step('Change the background with the background selector', async() => {
            const preview = selector.locator('.ms-background-selector-preview img');
            await expect(preview).toHaveAttribute('alt', 'Empty Background');
            expect(await pixels(CITY_BLUE, 20)).toBe(0);
            await selector.locator('.ms-background-selector-preview').click();
            await selector.locator('.ms-background-selector-list').getByText('E2E categories', { exact: true }).click();
            await expect(preview).toHaveAttribute('alt', 'E2E categories');
            await expect.poll(() => pixels(CITY_BLUE, 20), { timeout: 30000 }).toBeGreaterThan(0);
        });
    });

    test('The interactive legend of a legend widget filters the map', fromScenario('Dashboard/Widget/Map_Widgets — Interactive legend in dashboard (@GH-10235)'), async({ page, data }) => {
        // The whole of Italy: the capital is a dark red circle, the other cities blue squares.
        const map = await data.map({ data: mapConfig([fixtureLayer({ style: 'e2e:e2e_points_by_category' })]) });
        const dashboard = await data.dashboard();
        const card = page.locator('.mapstore-widget-card').filter({ hasText: 'E2E legend map' });
        const pixels = async(color) => countColor(await card.locator('.ol-viewport').screenshot(), color, 12);
        const legend = page.locator('.mapstore-widget-card').filter({ hasText: 'E2E interactive legend' });
        const rule = (name) => legend.locator('.wms-json-legend-rule').filter({ hasText: name });

        await openDashboard(page, dashboard.id);

        await test.step('Open a dashboard with a map widget', async() => {
            await startMapWidget(page, map.name);
            await wizardNext(page);
            await saveWithTitle(page, 'E2E legend map');
            await expect.poll(() => pixels(CITY_BLUE), { timeout: 30000 }).toBeGreaterThan(20);
        });

        await test.step('Enable the interactive legend in the Display tab of the layer settings', async() => {
            await card.locator('button:has(.glyphicon-option-vertical)').first().click();
            // The name of the item starts with its glyph.
            await page.getByRole('menuitem', { name: /^\W*Edit$/ }).click();
            await expect(page.getByText('Configure map options')).toBeVisible({ timeout: 20000 });
            await page.locator('.ms-node-layer').filter({ hasText: FIXTURE_LAYER_TITLE }).last().locator('.ms-node-title').click();
            await page.locator('button:has(.glyphicon-wrench)').filter({ visible: true }).first().click();
            await page.locator('a:has(.glyphicon-eye-open)').filter({ visible: true }).last().click();
            const interactive = page.getByRole('checkbox', { name: 'Enable interactive legend' });
            await expect(interactive).not.toBeChecked();
            await interactive.check();
            await expect(interactive).toBeChecked();
            // The close button of the settings replaces the wizard toolbar; the one of the
            // header would close the whole builder.
            await page.locator('.btn-group button:has(.glyphicon-1-close)').filter({ visible: true }).click();
            await expect(page.locator('.ms-node-layer').filter({ hasText: FIXTURE_LAYER_TITLE }).last()).toBeVisible();
            await wizardNext(page);
            await saveWidget(page);
        });

        await test.step('Add a legend widget and open the legend of the layer', async() => {
            await addWidget(page, 'Legend');
            await wizardNext(page);
            await saveWithTitle(page, 'E2E interactive legend');
            await legend.locator('.ms-node-layer').filter({ hasText: FIXTURE_LAYER_TITLE }).locator('.ms-node-expand').click();
            await expect(rule('Capital')).toBeVisible({ timeout: 20000 });
        });

        await test.step('Select the capital item: the map shows only the capital', async() => {
            await rule('Capital').click();
            await expect.poll(() => pixels(CITY_BLUE), { timeout: 30000 }).toBe(0);
            expect(await pixels(CAPITAL_RED)).toBeGreaterThan(20);
        });

        await test.step('Select the city item too: the map is filtered on both', async() => {
            const both = page.waitForRequest((r) => {
                const url = decodeURIComponent(r.url());
                return /request=GetMap/i.test(url) && /CQL_FILTER=[^&]*'capital'[^&]*'city'|CQL_FILTER=[^&]*'city'[^&]*'capital'/.test(url);
            });
            await rule('City').click();
            await both;
            await expect.poll(() => pixels(CITY_BLUE), { timeout: 30000 }).toBeGreaterThan(20);
            expect(await pixels(CAPITAL_RED)).toBeGreaterThan(20);
        });
    });

    test.describe('Inline editing', () => {
        const name = `E2E inline ${Date.now()}`;

        test.afterEach(async() => {
            await deleteFeatures('e2e_edit', 'name', name);
        });

        test('The map of a widget is edited in the advanced editor', fromScenario('Dashboard/Widget/Map_Widgets — Inline Advanced Map Editor'), async({ page, data }) => {
            // The feature grid makes the editor map ask the layer again after a save by
            // setting its `_v_` version (refreshLayerVersion, web/client/epics/featuregrid.js).
            // Ok sends the map to the widget through MapUtils.saveMapConfiguration
            // (web/client/plugins/mapEditor/enhancers/editor.js), which leaves `_v_` out: the
            // widget map sees the same layer and keeps its old image, without the new feature.
            test.fail();
            // Only the editable layer, centred on Rome where it has no feature yet: the
            // feature added in the centre is the only one drawn on the map.
            const config = mapConfig([fixtureTableLayer('e2e_edit')]);
            config.map.center = { x: 12.4964, y: 41.9028, crs: 'EPSG:4326' };
            config.map.zoom = 10;
            const map = await data.map({ data: config });
            const dashboard = await data.dashboard();
            const card = mapCard(page);
            const editor = page.getByRole('dialog').filter({ has: page.locator('.ol-viewport') }).last();
            const fgButton = (id) => editor.locator(`#${id}`);
            const redPixels = async(viewport) => countColor(await viewport.screenshot(), LAYER_RED, 10);

            await openDashboard(page, dashboard.id);

            await test.step('Add a map widget', async() => {
                await startMapWidget(page, map.name);
                await wizardNext(page);
                await saveWithTitle(page, 'E2E editable map');
                await expect(card.locator('.ol-viewport')).toBeVisible({ timeout: 30000 });
            });

            await test.step('Open the map editor from the settings of the widget', async() => {
                await card.locator('button:has(.glyphicon-option-vertical), button:has(.glyphicon-cog)').first().click();
                await page.getByText(/Open map editor/i).click();
                await expect(editor).toBeVisible({ timeout: 30000 });
            });

            await test.step('Select the layer in the TOC: the attribute table and settings buttons show', async() => {
                await editor.locator('button:has(.glyphicon-1-layer)').first().click();
                await editor.locator('.ms-node-layer').filter({ hasText: 'e2e_edit' }).click();
                await expect(editor.locator('button.toc-toolbar-button:has(.glyphicon-features-grid)')).toBeVisible();
                await expect(editor.locator('button.toc-toolbar-button:has(.glyphicon-wrench)')).toBeVisible();
            });

            await test.step('Add a feature in the centre of the map from the attribute table and save it', async() => {
                const viewport = editor.locator('.ol-viewport').first();
                expect(await redPixels(viewport)).toBe(0);
                await editor.locator('button.toc-toolbar-button:has(.glyphicon-features-grid)').click();
                await expect(editor.locator('.feature-grid-container')).toBeVisible({ timeout: 30000 });
                await fgButton('fg-edit-mode').click();
                await fgButton('fg-add-feature').click();
                await fgButton('fg-draw-feature').click();
                const box = await viewport.boundingBox();
                await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
                await expect(fgButton('fg-delete-geometry')).toBeVisible();
                // The name cell of the new row, the first one of the grid.
                const header = editor.locator('.react-grid-HeaderCell').filter({ hasText: /^name$/ }).first();
                const headerBox = await header.boundingBox();
                const rowBox = await editor.locator('.react-grid-Row').first().boundingBox();
                await page.mouse.dblclick(headerBox.x + headerBox.width / 2, rowBox.y + rowBox.height / 2);
                await expect(page.locator('.rdg-editor-container input').first()).toBeVisible();
                await page.keyboard.type(name);
                await page.keyboard.press('Enter');
                await expect(editor.locator('.react-grid-Row').first()).toContainText(name);
                await fgButton('fg-save-feature').click();
                const confirm = page.getByRole('button', { name: /^(Save|Yes|Confirm)$/ });
                if (await confirm.last().isVisible().catch(() => false)) {
                    await confirm.last().click();
                }
                await expect(fgButton('fg-save-feature')).toBeHidden({ timeout: 20000 });
                await expect.poll(async() => (await findFeatures('e2e_edit', 'name', name)).length, { timeout: 20000 }).toBe(1);
            });

            await test.step('The new feature is visible on the map of the editor', async() => {
                await editor.locator('.feature-grid-container button:has(.glyphicon-1-close)').last().click();
                await expect(editor.locator('.feature-grid-container')).toBeHidden();
                await expect.poll(() => redPixels(editor.locator('.ol-viewport').first()), { timeout: 30000 }).toBeGreaterThan(10);
            });

            await test.step('Close the editor with Ok: the new feature is visible on the widget', async() => {
                await editor.getByRole('button', { name: /^ok$/i }).click();
                await expect(editor).toBeHidden();
                await expect.poll(() => redPixels(card.locator('.ol-viewport')), { timeout: 30000 }).toBeGreaterThan(10);
            });
        });
    });

    test('The advanced settings of a CSW service edited in a map widget are kept', fromScenario('Dashboard/Widget/Map_Widgets — Persistence of CSW advanced settings edits in map widget'), async({ page, api, data }) => {
        const dashboard = await data.dashboard();
        const interactiveLegend = () => page.locator('input[type="checkbox"]')
            .filter({ has: page.locator('xpath=ancestor::*[self::div or self::label][1][contains(normalize-space(.), "Enable interactive legend")]') });
        const editCswService = async() => {
            await page.locator('.Select input[role="combobox"]').filter({ visible: true }).first().fill('Local GeoServer CSW');
            await page.keyboard.press('Enter');
            await expect(page.locator('.Select-value-label').filter({ visible: true }).first()).toHaveText('Local GeoServer CSW');
            await page.locator('.ms-catalog-service-btn:has(.glyphicon-pencil)').filter({ visible: true }).click();
            await page.getByText('Advanced settings').locator('xpath=ancestor::*[.//button][1]').locator('button').first().click();
            await expect(page.getByText('Enable interactive legend')).toBeVisible();
        };

        await openDashboard(page, dashboard.id);
        await addWidget(page, 'Map');
        await page.getByText('Empty Map', { exact: true }).click();
        await wizardNext(page);
        await page.getByPlaceholder('Enter map name').fill('E2E CSW map');
        await page.getByPlaceholder('Enter map name').locator('xpath=following::button[1]').click();
        await expect(page.getByText('Configure map options')).toBeVisible({ timeout: 20000 });
        await builderToolbarPlus(page).then((button) => button.click());
        await editCswService();
        await expect(interactiveLegend()).not.toBeChecked();
        await interactiveLegend().evaluate((input) => input.click());
        await expect(interactiveLegend()).toBeChecked();
        await page.getByRole('button', { name: 'Save' }).filter({ visible: true }).last().click();
        await page.locator('.ms-catalog-card').filter({ hasText: FIXTURE_LAYER_NAME }).first().click();
        await builderToolbarPlus(page).then((button) => button.click());
        await expect(page.locator('.ms-node-layer').filter({ hasText: FIXTURE_LAYER_TITLE }).last()).toBeVisible({ timeout: 20000 });
        await expect.poll(async() => {
            await wizardNext(page);
            return page.getByText('Configure Widget Info').isVisible();
        }, { timeout: 15000 }).toBe(true);
        await saveWithTitle(page, 'E2E CSW map widget');
        await expect(mapCard(page)).toBeVisible({ timeout: 30000 });
        await saveDashboard(page);
        // The dashboard keeps the services of its editor, with their edits.
        const saved = await api.getData(dashboard.id);
        expect(saved.catalogs['Local GeoServer CSW'].layerOptions).toMatchObject({ enableInteractiveLegend: true });

        // The saved dashboard, loaded again, offers the edited service to its widgets.
        await page.reload();
        await ensureSignedIn(page);
        await openDashboard(page, dashboard.id);
        await expect(mapCard(page)).toBeVisible({ timeout: 30000 });
        await mapCard(page).locator('button:has(.glyphicon-option-vertical)').first().click();
        // The name of the item starts with its glyph.
        await page.getByRole('menuitem', { name: /^\W*Edit$/ }).click();
        await expect(page.getByText('Configure map options')).toBeVisible({ timeout: 20000 });
        await builderToolbarPlus(page).then((button) => button.click());
        await editCswService();
        await expect(interactiveLegend()).toBeChecked();
    });
});
