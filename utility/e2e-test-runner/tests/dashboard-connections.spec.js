import { test, expect, describeIfFeature, fromScenario } from './fixtures.js';
import { hasFeature } from './config.js';
import { login } from './helpers/auth.js';
import { fixtureLayer, mapConfig, FIXTURE_FEATURES, FIXTURE_LAYER_NAME, FIXTURE_LAYER_TITLE } from './helpers/map.js';
import { openDashboard, addWidget, wizardNext, saveWidget, saveDashboard, selectCombo, selectComboByLabel, chooseChartType, pickFixtureLayer } from './helpers/dashboard.js';

/** Map centred on Rome, close enough to leave the other cities out of view. */
function romeMapData() {
    const config = mapConfig([fixtureLayer({ id: 'e2e_background', title: 'E2E background', group: 'background', search: undefined }), fixtureLayer()]);
    config.map.center = { x: 12.4964, y: 41.9028, crs: 'EPSG:4326' };
    config.map.zoom = 10;

    return config;
}

/** Fills the title of the widget info step and saves the widget. */
async function saveWithTitle(page, title) {
    await page.getByText('Title', { exact: true }).locator('xpath=following::input[1]').fill(title);
    await saveWidget(page);
}

/** Adds a map widget showing the given saved map. */
async function addMapWidget(page, mapName) {
    await addWidget(page, 'Map');
    await page.getByText(mapName, { exact: true }).first().click();
    await wizardNext(page);
    await expect(page.getByText('Configure map options')).toBeVisible({ timeout: 20000 });
    await wizardNext(page);
    await saveWithTitle(page, 'E2E map widget');
    await expect(page.locator('.mapstore-widget-card .ol-viewport, .mapstore-widget-card canvas').first()).toBeVisible({ timeout: 30000 });
}

/**
 * Connects the widget being built to another one, through the plug button.
 *
 * @param {string} [target] title of the widget to connect to, clicked on the dashboard
 * when there are several candidates; without it the only candidate is used
 */
async function connect(page, target) {
    // The button shows an unplugged glyph until the widget is connected.
    await page.locator('button:has(.glyphicon-unplug)').filter({ visible: true }).first().click();
    if (target) {
        await expect(page.getByText('Select the widget to connect')).toBeVisible();
        await page.locator('.mapstore-widget-card').filter({ hasText: target }).click();
    }
    // Connected: the button shows a plug and turns green.
    await expect(page.locator('button.btn-success:has(.glyphicon-plug)').filter({ visible: true }).first()).toBeVisible();
}

/**
 * Zooms the map widget out with the mouse wheel until the connected widget shows what
 * `check` expects: the number of steps depends on the size of the widget.
 */
async function zoomOutUntil(page, check) {
    const map = page.locator('.mapstore-widget-card').filter({ hasText: 'E2E map widget' })
        .locator('.ol-viewport, canvas').first();

    await expect(async() => {
        await map.hover();
        await page.mouse.wheel(0, 600);
        await check();
    }).toPass({ timeout: 45000 });
}

/** Population of all the fixture cities: Roma, Milano, Napoli, Firenze and Genova. */
const TOTAL_POPULATION = 2748000 + 1352000 + 913000 + 361000 + 561000;

describeIfFeature('geoserverIntegration', 'Dashboard widget connections', () => {
    let mapName;

    test.beforeEach(async({ page, data }) => {
        test.skip(!hasFeature('geoserverDb'), 'Requires feature geoserverDb');
        const map = await data.map({ data: romeMapData() });
        mapName = map.name;
        await login(page);
    });

    test('A table connected to the map lists the features in view', fromScenario('Dashboard/Widget_Connections — Map-Table connection'), async({ page, data }) => {
        const dashboard = await data.dashboard();

        await openDashboard(page, dashboard.id);
        await addMapWidget(page, mapName);
        await addWidget(page, 'Table');
        await pickFixtureLayer(page, FIXTURE_LAYER_TITLE);
        await wizardNext(page);
        await expect(page.getByText('Configure table options')).toBeVisible({ timeout: 15000 });
        await connect(page);
        await wizardNext(page);
        await saveWithTitle(page, 'E2E connected table');
        // Only Rome is in the view of the map.
        await expect(page.getByText('1 Item', { exact: true })).toBeVisible({ timeout: 30000 });

        // Zooming out brings the other cities in view, and in the table.
        await zoomOutUntil(page, () => expect(page.getByText(`${FIXTURE_FEATURES.length} Items`, { exact: true })).toBeVisible({ timeout: 4000 }));
    });

    test('A counter connected to the map counts the features in view', fromScenario('Dashboard/Widget_Connections — Map-Counter connection'), async({ page, data }) => {
        const dashboard = await data.dashboard();

        await openDashboard(page, dashboard.id);
        await addMapWidget(page, mapName);
        await addWidget(page, 'Counter');
        await pickFixtureLayer(page, FIXTURE_LAYER_TITLE);
        await wizardNext(page);
        await selectCombo(page, 0, 'population');
        await selectCombo(page, 1, 'SUM');
        await connect(page);
        await wizardNext(page);
        await saveWithTitle(page, 'E2E connected counter');
        await expect(page.locator('.mapstore-widget-card').getByText('2748000')).toBeVisible({ timeout: 30000 });

        // Zooming out brings the other cities in view, and in the sum.
        await zoomOutUntil(page, () => expect(page.locator('.mapstore-widget-card').getByText(String(TOTAL_POPULATION))).toBeVisible({ timeout: 4000 }));
    });

    test('A pie chart connected to the map groups the features in view', fromScenario('Dashboard/Widget_Connections — Map-Chart connections'), async({ page, data }) => {
        const dashboard = await data.dashboard();

        await openDashboard(page, dashboard.id);
        await addMapWidget(page, mapName);
        await addWidget(page, 'Chart');
        await pickFixtureLayer(page, FIXTURE_LAYER_TITLE);
        await wizardNext(page);
        await page.locator('.Select-control').filter({ hasText: 'Bar Chart' }).first().click();
        await page.locator('.Select-menu-outer').getByText('Pie Chart', { exact: true }).click();
        await selectComboByLabel(page, 'Group By', 'category');
        // "Use" labels another field too: the first one is the trace data.
        await page.locator('xpath=//*[normalize-space(text())="Use"]/following::*[contains(@class,"Select-control")][1]').first().click();
        await page.locator('.Select-menu-outer').getByText('population', { exact: true }).first().click();
        await selectComboByLabel(page, 'Operation', 'SUM');
        await connect(page);
        // Only the capital is in view: the pie has a single slice.
        await expect(page.locator('.js-plotly-plot').last().getByText('100%')).toBeVisible({ timeout: 30000 });
        await expect.poll(async() => {
            await wizardNext(page);
            return page.getByText('Configure Widget Info').isVisible();
        }, { timeout: 15000 }).toBe(true);
        await saveWithTitle(page, 'E2E connected chart');
        await expect(page.locator('.mapstore-widget-card .js-plotly-plot').last().getByText('100%')).toBeVisible({ timeout: 30000 });

        // Zooming out brings the other cities in view: the capital is no longer the whole pie.
        await zoomOutUntil(page, () => expect(page.locator('.mapstore-widget-card .js-plotly-plot').last().getByText('100%')).toHaveCount(0, { timeout: 4000 }));
    });

    test('A legend widget shows the layers of the map', fromScenario('Dashboard/Widget_Connections — Map-Legend connections'), async({ page, data }) => {
        const dashboard = await data.dashboard();
        const legend = page.locator('.mapstore-widget-card').filter({ hasText: 'E2E legend widget' });

        await openDashboard(page, dashboard.id);

        await test.step('Add a map widget', async() => {
            await addMapWidget(page, mapName);
        });

        await test.step('Add a legend widget: the legend of the map layer shows in the wizard', async() => {
            await addWidget(page, 'Legend');
            // The preview lists the layer with the rule of its default style.
            await expect(page.getByText(FIXTURE_LAYER_TITLE, { exact: true }).filter({ visible: true }).last()).toBeVisible({ timeout: 20000 });
            await expect(page.locator('img[src*="GetLegendGraphic"]').filter({ visible: true }).first()).toBeVisible({ timeout: 30000 });
            await expect(page.locator('button:has(.glyphicon-plug), button:has(.glyphicon-unplug)').filter({ visible: true }).first()).toBeEnabled();
        });

        await test.step('Name the widget and add it to the dashboard', async() => {
            await wizardNext(page);
            await saveWithTitle(page, 'E2E legend widget');
            await legend.locator('.ms-node-layer').filter({ hasText: FIXTURE_LAYER_TITLE }).locator('.ms-node-expand').click();
            await expect(legend.locator('img[src*="GetLegendGraphic"]').first()).toBeVisible({ timeout: 30000 });
        });
    });

    test('A map connected to a table follows its filters', fromScenario('Dashboard/Widget_Connections — Parent Table-Map connections (@GH-9739 @GH-11709)'), async({ page, data }) => {
        const dashboard = await data.dashboard();
        const table = page.locator('.mapstore-widget-card').filter({ hasText: 'E2E parent table' });
        const chart = page.locator('.mapstore-widget-card').filter({ hasText: 'E2E child chart' }).locator('.js-plotly-plot');
        // Quick filters of the table, in the order of its columns: id, name, category, population.
        const quickFilter = (index) => table.locator('.react-grid-HeaderRow').nth(1).locator('input[type="text"]').nth(index);
        const getMapWithFilter = (pattern) => page.waitForRequest((r) => /request=GetMap/i.test(r.url())
            && r.url().includes(encodeURIComponent(FIXTURE_LAYER_NAME))
            && pattern.test(decodeURIComponent(r.url()).replace(/\+/g, ' ')));

        await openDashboard(page, dashboard.id);

        await test.step('Add a table on the fixture layer', async() => {
            await addWidget(page, 'Table');
            await pickFixtureLayer(page, FIXTURE_LAYER_TITLE);
            await wizardNext(page);
            await wizardNext(page);
            await saveWithTitle(page, 'E2E parent table');
            await expect(table.getByText(`${FIXTURE_FEATURES.length} Items`)).toBeVisible({ timeout: 30000 });
        });

        await test.step('Add a map connected to the table', async() => {
            await addWidget(page, 'Map');
            await page.getByText(mapName, { exact: true }).first().click();
            await wizardNext(page);
            await connect(page);
            await wizardNext(page);
            await saveWithTitle(page, 'E2E child map');
        });

        await test.step('The table has the search option, and the map follows it', async() => {
            const filtered = getMapWithFilter(/CQL_FILTER=[^&]*Milano/i);
            await quickFilter(1).fill('Milano');
            await filtered;
            await expect(table.getByText('1 Item', { exact: true })).toBeVisible({ timeout: 30000 });
            await quickFilter(1).fill('');
            await expect(table.getByText(`${FIXTURE_FEATURES.length} Items`)).toBeVisible({ timeout: 30000 });
        });

        await test.step('Add a chart of the same layer connected to the table', async() => {
            await addWidget(page, 'Chart');
            await pickFixtureLayer(page, FIXTURE_LAYER_TITLE);
            await wizardNext(page);
            await chooseChartType(page, 'Bar Chart');
            await selectComboByLabel(page, 'X Attribute', 'category');
            await selectComboByLabel(page, 'Y Attribute', 'population');
            await selectComboByLabel(page, 'Operation', 'SUM');
            await connect(page, 'E2E parent table');
            await expect.poll(async() => {
                await wizardNext(page);
                return page.getByText('Configure Widget Info').isVisible();
            }, { timeout: 15000 }).toBe(true);
            await saveWithTitle(page, 'E2E child chart');
            await expect(chart.locator('.barlayer .point')).toHaveCount(2, { timeout: 30000 });
        });

        await test.step('Search a category in the table: the chart shows only it', async() => {
            await quickFilter(2).fill('capital');
            await expect(table.getByText('1 Item', { exact: true })).toBeVisible({ timeout: 30000 });
            await expect(chart.locator('.barlayer .point')).toHaveCount(1, { timeout: 30000 });
            await expect(chart.getByText('capital', { exact: true })).toBeVisible();
            await expect(chart.getByText('city', { exact: true })).toHaveCount(0);
        });

        await test.step('Clear it and search a population above one million: the map shows only those', async() => {
            await quickFilter(2).fill('');
            await expect(table.getByText(`${FIXTURE_FEATURES.length} Items`)).toBeVisible({ timeout: 30000 });
            const filtered = getMapWithFilter(/CQL_FILTER=[^&]*"population" > '1000000'/);
            await quickFilter(3).fill('> 1000000');
            // Roma and Milano.
            await expect(table.getByText('2 Items', { exact: true })).toBeVisible({ timeout: 30000 });
            await filtered;
        });
    });

    test('The embed code shows the connections of the widgets when asked to', fromScenario('Dashboard/Share — Show the connections on embed dashboard'), async({ page, data }) => {
        const dashboard = await data.dashboard();
        await data.publish(dashboard);

        await openDashboard(page, dashboard.id);
        await addMapWidget(page, mapName);
        await addWidget(page, 'Table');
        await pickFixtureLayer(page, FIXTURE_LAYER_TITLE);
        await wizardNext(page);
        await expect(page.getByText('Configure table options')).toBeVisible({ timeout: 15000 });
        await connect(page);
        await wizardNext(page);
        await saveWithTitle(page, 'E2E connected table');
        await expect(page.getByText('1 Item', { exact: true })).toBeVisible({ timeout: 30000 });
        await saveDashboard(page);

        await page.locator('button:has(.glyphicon-share-alt)').first().click();
        const dialog = page.locator('[role="dialog"]').filter({ has: page.getByRole('tab', { name: 'Embed' }) }).last();
        await dialog.getByRole('tab', { name: 'Embed' }).click();
        const code = dialog.locator('pre').filter({ hasText: '<iframe' }).first();
        await expect(code).not.toContainText('connections');
        const plain = await code.innerText();
        await dialog.getByText('Show connections').click();
        await expect(code).toContainText('connections=true');
        // The code is taken with the copy button, as whoever pastes it in a page does.
        await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
        await dialog.getByRole('tabpanel', { name: 'Embed', exact: true }).locator('button:has(.glyphicon-copy)').first().click();
        const withConnections = await page.evaluate(() => navigator.clipboard.readText());
        expect(withConnections).toContain('connections=true');

        // The connected widgets share the colour of the top border of their header, which
        // stays transparent while the connections are hidden.
        const headerBorders = async(host, embed) => {
            await host.setContent(`<!DOCTYPE html><html><body style="margin:0">${embed}</body></html>`);
            const headers = host.frameLocator('iframe').locator('.mapstore-widget-info');
            await expect(headers).toHaveCount(2, { timeout: 30000 });

            return () => headers.evaluateAll((elements) => elements.map((element) => getComputedStyle(element).borderTopColor));
        };
        const host = await page.context().newPage();
        const hidden = await headerBorders(host, plain);
        await expect.poll(hidden, { timeout: 15000 }).toEqual(['rgba(0, 0, 0, 0)', 'rgba(0, 0, 0, 0)']);
        const shown = await headerBorders(host, withConnections);
        await expect.poll(async() => {
            const [first, second] = await shown();
            return first !== 'rgba(0, 0, 0, 0)' && first === second;
        }, { timeout: 15000 }).toBe(true);
        await host.close();
    });
});
