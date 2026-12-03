import { test, expect, describeIfFeature, fromScenario } from './fixtures.js';
import { hasFeature, getServiceUrl } from './config.js';
import { login } from './helpers/auth.js';
import { fixtureLayer, fixtureTableLayer, mapConfig, openMapViewer, openLayersDrawer, selectLayerNode, layerToolbarButton, FIXTURE_LAYER_NAME, FIXTURE_LAYER_TITLE } from './helpers/map.js';
import { saveFromViewer } from './helpers/details.js';

const background = () => fixtureLayer({ id: 'e2e_background', title: 'E2E background', group: 'background', search: undefined, visibility: false });

/** The next GetMap of a layer, decoded, with its CQL filter if any. */
function nextGetMap(page, layerName = FIXTURE_LAYER_NAME) {
    return page.waitForRequest((r) => /request=GetMap/i.test(r.url()) && r.url().includes(encodeURIComponent(layerName)))
        .then((r) => new URL(r.url()).searchParams.get('CQL_FILTER') ?? '');
}

/** Names of the fixture cities matching a CQL filter, as GeoServer resolves it. */
async function featureNames(cql) {
    const params = new URLSearchParams({ service: 'WFS', version: '1.1.0', request: 'GetFeature', typeName: FIXTURE_LAYER_NAME, outputFormat: 'application/json', CQL_FILTER: cql });
    const response = await fetch(`${getServiceUrl('geoserver')}/wfs?${params}`);

    return (await response.json()).features.map((feature) => feature.properties.name);
}

/** Position in the page of a point of the map, centred as `mapConfig` leaves it (EPSG:900913 1250000, 5200000, zoom 5). */
async function mapPosition(page, [lon, lat]) {
    const resolution = 156543.03392804097 / 2 ** 5;
    const box = await page.locator('.ol-viewport').boundingBox();
    const x = lon * 20037508.34 / 180;
    const y = Math.log(Math.tan((90 + lat) * Math.PI / 360)) * 6378137;

    return [box.x + box.width / 2 + (x - 1250000) / resolution, box.y + box.height / 2 - (y - 5200000) / resolution];
}

async function openFilter(page, title = FIXTURE_LAYER_TITLE) {
    await openLayersDrawer(page);
    await selectLayerNode(page, title);
    await layerToolbarButton(page, 'filter-layer').click();
    await expect(page.locator('#query-toolbar-query')).toBeVisible();
}

const layout = (page) => page.locator('.ms-map-viewer-layout');

/**
 * Picks the option of a react-widgets dropdown list. Opening the list scrolls the whole
 * viewer layout sideways (see the dedicated test below): the scroll is restored so the
 * rest of the test sees the page as laid out.
 */
async function pickFromList(page, dropdown, option) {
    await dropdown.click();
    await page.locator('.rw-list-option').filter({ visible: true }).filter({ hasText: new RegExp(`^${option.replace(/[<>=]/g, '\\$&')}$`) }).first().click();
    await layout(page).evaluate((element) => { element.scrollLeft = 0; });
}

/** Adds an attribute condition: attribute, operator and value. */
async function addCondition(page, attribute, operator, value) {
    await page.getByText('of the following conditions:').locator('xpath=ancestor::*[.//button][1]').locator('button:has(.glyphicon-plus)').click();
    const row = page.locator('.filter-field-row').filter({ has: page.locator('.filter-field-attribute') }).filter({ visible: true }).last();
    await pickFromList(page, row.locator('.filter-field-attribute .rw-dropdownlist'), attribute);
    await pickFromList(page, row.locator('.filter-field-operator .rw-dropdownlist'), operator);
    const input = row.locator('.filter-field-value input').first();
    await input.fill(value);
    await input.press('Tab');

    return row;
}

async function applyAndSave(page) {
    const apply = page.locator('#query-toolbar-query');
    // A reset applies itself: the apply button is then disabled.
    if (await apply.isEnabled()) {
        await apply.click();
    }
    await page.locator('#query-toolbar-save').click();
}

/**
 * Localizes a text from the flag next to its input: one translation per language, by the
 * name of the language, then Close.
 */
async function localize(page, input, translations) {
    await input.locator('xpath=following::a[.//span[contains(@class,"glyphicon-flag")]][1]').click();
    const popup = page.locator('.modal-dialog').filter({ hasText: 'Localize text' });
    await expect(popup).toBeVisible();
    for (const [language, text] of Object.entries(translations)) {
        await popup.getByPlaceholder(language, { exact: true }).fill(text);
    }
    await popup.getByRole('button', { name: 'Close' }).click();
    await expect(popup).toHaveCount(0);
}

/** Switches the language of the application from the selector of the top bar. */
async function changeLanguage(page, language) {
    await page.locator('#mapstore-langselector').click();
    await page.getByRole('menuitem').filter({ has: page.locator(`img[alt="${language}"]`) }).click();
    await expect(page.locator('#mapstore-langselector img')).toHaveAttribute('alt', language);
}

describeIfFeature('geoserverIntegration', 'Filter layer', () => {
    test.beforeEach(async({ page }) => {
        test.skip(!hasFeature('geoserverDb'), 'Requires feature geoserverDb');
        await login(page);
    });

    test('An attribute filter is applied, changed and removed', fromScenario(
        'Maps/TOC/Filter_a_layer — Add a filter',
        'Maps/TOC/Filter_a_layer — Edit a filter',
        'Maps/TOC/Filter_a_layer — Remove a layer filter'
    ), async({ page, api, data }) => {
        const map = await data.map({ data: mapConfig([background(), fixtureLayer()]) });

        await openMapViewer(page, map.id);
        await openFilter(page);

        await test.step('Add a filter', async() => {
            await addCondition(page, 'name', '=', 'Roma');
            const getMap = nextGetMap(page);
            await applyAndSave(page);
            expect(await getMap).toContain('Roma');
        });

        await test.step('Edit the filter', async() => {
            await page.locator('#reset').click();
            await addCondition(page, 'name', '=', 'Milano');
            const getMap = nextGetMap(page);
            await applyAndSave(page);
            const cql = await getMap;
            expect(cql).toContain('Milano');
            expect(cql).not.toContain('Roma');
        });

        await test.step('The filter is saved with the map', async() => {
            await page.locator('#toc-query-close-button').click();
            await saveFromViewer(page);
            const layer = (await api.getData(map.id)).map.layers.find((item) => item.name === FIXTURE_LAYER_NAME && item.group !== 'background');
            expect(JSON.stringify(layer.layerFilter)).toContain('Milano');
        });

        await test.step('Remove the filter: the map no longer filters the layer', async() => {
            const indicator = page.locator('.ms-node-layer').filter({ hasText: FIXTURE_LAYER_TITLE }).locator('.glyphicon-filter');
            const scale = page.getByRole('combobox', { name: 'Scale:' });
            await openLayersDrawer(page);
            await expect(indicator).toBeVisible();
            // Baseline: a new view of the map is asked with the filter.
            let getMap = nextGetMap(page);
            await scale.selectOption('6');
            expect(await getMap).toContain('Milano');

            await openFilter(page);
            await page.locator('#reset').click();
            await applyAndSave(page);
            await page.locator('#toc-query-close-button').click();
            await openLayersDrawer(page);
            await expect(indicator).toHaveCount(0);
            // Tiles of a view not asked before: the browser cache cannot answer them.
            getMap = nextGetMap(page);
            await scale.selectOption('7');
            expect(await getMap).toBe('');
        });
    });

    test('The filter lists the attributes by their alias, in the current language', fromScenario('Maps/TOC/Filter_a_layer — Alias support for Filter Layer (@GH-9144)'), async({ page, data }) => {
        const map = await data.map({ data: mapConfig([background(), fixtureLayer()]) });
        const attribute = () => page.locator('.filter-field-row').filter({ has: page.locator('.filter-field-attribute') }).filter({ visible: true }).last();

        await openMapViewer(page, map.id);

        await test.step('Fields tab: change the alias of category and localize it', async() => {
            await openLayersDrawer(page);
            await selectLayerNode(page);
            await layerToolbarButton(page, 'wrench').click();
            await page.locator('a:has(.glyphicon-list)').filter({ visible: true }).first().click();
            const alias = page.locator('input[value="category"]').locator('xpath=following::input[1]');
            await alias.fill('E2E kind');
            await localize(page, alias, { English: 'E2E kind (en)', Italiano: 'E2E tipo' });
            await page.locator('.ms-close:has(.glyphicon-1-close)').filter({ visible: true }).first().click();
        });

        await test.step('Filter layer: the attribute is listed and picked by its alias in the current language', async() => {
            await openFilter(page);
            await page.getByText('of the following conditions:').locator('xpath=ancestor::*[.//button][1]').locator('button:has(.glyphicon-plus)').click();
            await attribute().locator('.filter-field-attribute .rw-dropdownlist').click();
            await expect(page.locator('.rw-list-option').filter({ visible: true })).toHaveText(['id', 'name', 'E2E kind (en)', 'population']);
            await page.locator('.rw-list-option').filter({ visible: true }).filter({ hasText: /^E2E kind \(en\)$/ }).click();
            await layout(page).evaluate((element) => { element.scrollLeft = 0; });
            await expect(attribute().locator('.filter-field-attribute div.rw-input')).toHaveText('E2E kind (en)');
            await page.locator('#toc-query-close-button').click();
        });

        await test.step('Change the language: the attribute is listed by its alias in the new language', async() => {
            await changeLanguage(page, 'Italiano');
            await openFilter(page);
            // The condition left unapplied is gone: a new one is added, from the first group of the attribute filter.
            await page.locator('#query-form-panel button:has(.glyphicon-plus)').first().click();
            await attribute().locator('.filter-field-attribute .rw-dropdownlist').click();
            await expect(page.locator('.rw-list-option').filter({ visible: true })).toHaveText(['id', 'name', 'E2E tipo', 'population']);
        });
    });

    test('A time attribute is filtered by a range', fromScenario('Maps/TOC/Filter_a_layer — Time range filtering for Filter Layer tool (@GH-9915)'), async({ page, data }) => {
        const events = fixtureTableLayer('e2e_events');
        const map = await data.map({ data: mapConfig([background(), events]) });

        await openMapViewer(page, map.id);
        await openFilter(page, 'e2e_events');
        await page.getByText('of the following conditions:').locator('xpath=ancestor::*[.//button][1]').locator('button:has(.glyphicon-plus)').click();
        const row = page.locator('.filter-field-row').filter({ has: page.locator('.filter-field-attribute') }).filter({ visible: true }).last();
        await pickFromList(page, row.locator('.filter-field-attribute .rw-dropdownlist'), 'event_time');
        await pickFromList(page, row.locator('.filter-field-operator .rw-dropdownlist'), '><');
        // The range is picked from the calendar, here through one of its shortcuts.
        await row.locator('.filter-field-value button.rw-btn-calendar').click();
        await page.getByRole('button', { name: 'This month' }).click();
        await layout(page).evaluate((element) => { element.scrollLeft = 0; });
        const getMap = nextGetMap(page, 'e2e:e2e_events');
        await applyAndSave(page);
        const month = new Date().toISOString().slice(0, 7);
        expect(await getMap).toMatch(new RegExp(`event_time.*${month}`));

        await test.step('Pick another range from the date range button and apply: the filter follows', async() => {
            // A range offers no "Tomorrow": the single dates do. The next days are picked instead.
            await row.locator('.filter-field-value button.rw-btn-calendar').click();
            await page.getByRole('button', { name: '7 days from now' }).click();
            await layout(page).evaluate((element) => { element.scrollLeft = 0; });
            const day = (offset) => {
                const date = new Date(Date.now() + offset * 24 * 3600 * 1000);

                return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
            };
            const next = nextGetMap(page, 'e2e:e2e_events');
            await applyAndSave(page);
            const cql = await next;
            expect(cql).toMatch(new RegExp(`event_time.*${day(0)}.*${day(7)}`));
        });
    });

    test('The features are filtered by the geometries of another layer', fromScenario(
        'Maps/TOC/Filter_a_layer — Add Layer Filter',
        'Maps/TOC/Filter_a_layer — Add Layer Filter filter'
    ), async({ page, api, data }) => {
        const map = await data.map({ data: mapConfig([background(), fixtureLayer(), fixtureTableLayer('e2e_multigeom')]) });

        await openMapViewer(page, map.id);
        await openFilter(page);
        const panel = page.locator('.panel').filter({ hasText: 'Layer filter' }).last();
        // A click on the switch label reaches its input twice and leaves it unchanged.
        await panel.locator('.panel-heading label.mapstore-switch-btn input').evaluate((input) => input.click());
        await expect(panel.getByText('Target layer')).toBeVisible({ timeout: 20000 });
        await panel.locator('.Select-arrow-zone').first().click();
        await page.locator('.Select-option').filter({ hasText: /^e2e_multigeom$/ }).click();
        await pickFromList(page, panel.getByText('Operation', { exact: true }).locator('xpath=following::*[@role="combobox"][1]'), 'Intersects');

        await test.step('A condition on the target layer', async() => {
            await panel.locator('button:has(.glyphicon-plus)').first().click();
            const row = panel.locator('.filter-field-row').filter({ has: page.locator('.filter-field-attribute') }).last();
            await pickFromList(page, row.locator('.filter-field-attribute .rw-dropdownlist'), 'name');
            await pickFromList(page, row.locator('.filter-field-operator .rw-dropdownlist'), '=');
            await row.locator('.filter-field-value input').first().fill('Roma area');
            await row.locator('.filter-field-value input').first().press('Tab');
        });

        const getMap = nextGetMap(page);
        await page.locator('#query-toolbar-query').click();
        const cql = await getMap;
        expect(cql).toMatch(/INTERSECTS/i);
        expect(cql).toMatch(/queryCollection\('e2e:e2e_multigeom'/);
        expect(cql).toContain('Roma area');
        // GeoServer resolves the filter to the city inside the area.
        expect(await featureNames(cql)).toEqual(['Roma']);

        await test.step('Save the filter: the layer keeps it, also in the saved map', async() => {
            const indicator = page.locator('.ms-node-layer').filter({ hasText: FIXTURE_LAYER_TITLE }).locator('.glyphicon-filter');
            await page.locator('#query-toolbar-save').click();
            await page.locator('#toc-query-close-button').click();
            await openLayersDrawer(page);
            await expect(indicator).toBeVisible();
            await saveFromViewer(page);
            const layer = (await api.getData(map.id)).map.layers.find((item) => item.name === FIXTURE_LAYER_NAME && item.group !== 'background');
            expect(layer.layerFilter.crossLayerFilter).toMatchObject({ operation: 'INTERSECTS', collectGeometries: { queryCollection: { typeName: 'e2e:e2e_multigeom' } } });
            expect(JSON.stringify(layer.layerFilter.crossLayerFilter)).toContain('Roma area');
        });
    });

    test('An area drawn on the map and a layer filter are combined', fromScenario('Maps/TOC/Filter_a_layer — Cascading search (@GH-11461 @GH-11532)'), async({ page, data }) => {
        const map = await data.map({ data: mapConfig([background(), fixtureLayer(), fixtureTableLayer('e2e_multigeom')]) });
        const panel = page.locator('.panel').filter({ hasText: 'Layer filter' }).last();

        await openMapViewer(page, map.id);
        await openFilter(page);

        await test.step('Draw a rectangle around Rome and Naples', async() => {
            const area = page.locator('.panel').filter({ hasText: 'Area of interest' }).last();
            await pickFromList(page, area.getByText('Filter type', { exact: true }).locator('xpath=following::*[@role="combobox"][1]'), 'Rectangle');
            // The corners are right of the filter panel, which covers the left of the map:
            // Florence, just north of the first corner, stays out.
            const [romeX, romeY] = await mapPosition(page, [12.4964, 41.9028]);
            const [naplesX, naplesY] = await mapPosition(page, [14.2681, 40.8518]);
            await page.mouse.click(romeX - 15, romeY - 15);
            await page.mouse.click(naplesX + 15, naplesY + 15);
            await expect(page.locator('#query-toolbar-query')).toBeEnabled();
            const getMap = nextGetMap(page);
            await page.locator('#query-toolbar-query').click();
            expect((await featureNames(await getMap)).sort()).toEqual(['Napoli', 'Roma']);
        });

        await test.step('Target layer e2e_multigeom, Intersects, with the condition name = Roma area', async() => {
            await panel.locator('.panel-heading label.mapstore-switch-btn input').evaluate((input) => input.click());
            await panel.locator('.Select-arrow-zone').first().click();
            await page.locator('.Select-option').filter({ hasText: /^e2e_multigeom$/ }).click();
            await pickFromList(page, panel.getByText('Operation', { exact: true }).locator('xpath=following::*[@role="combobox"][1]'), 'Intersects');
            await panel.locator('button:has(.glyphicon-plus)').first().click();
            const row = panel.locator('.filter-field-row').filter({ has: page.locator('.filter-field-attribute') }).last();
            await pickFromList(page, row.locator('.filter-field-attribute .rw-dropdownlist'), 'name');
            await pickFromList(page, row.locator('.filter-field-operator .rw-dropdownlist'), '=');
            await row.locator('.filter-field-value input').first().fill('Roma area');
            await row.locator('.filter-field-value input').first().press('Tab');
        });

        await test.step('Apply: only the cities in the area and in the target features are left', async() => {
            const getMap = nextGetMap(page);
            await page.locator('#query-toolbar-query').click();
            const cql = await getMap;
            expect(cql).toMatch(/queryCollection\('e2e:e2e_multigeom'/);
            // The drawn area is a condition on the layer and, cascading, on the target features too.
            expect(cql.match(/INTERSECTS/gi)).toHaveLength(3);
            expect(await featureNames(cql)).toEqual(['Roma']);
        });
    });

    test('Choosing a filter operator does not move the map sideways', async({ page, data }) => {
        // The operator list scrolls the viewer layout by about the width of the drawer,
        // shifting the map and the side bar. To be fixed in the filter layout.
        test.fail();
        const map = await data.map({ data: mapConfig([background(), fixtureLayer()]) });

        await openMapViewer(page, map.id);
        await openFilter(page);
        await page.getByText('of the following conditions:').locator('xpath=ancestor::*[.//button][1]').locator('button:has(.glyphicon-plus)').click();
        const row = page.locator('.filter-field-row').filter({ has: page.locator('.filter-field-attribute') }).filter({ visible: true }).last();
        await row.locator('.filter-field-attribute .rw-dropdownlist').click();
        await page.locator('.rw-list-option').filter({ visible: true }).filter({ hasText: /^name$/ }).click();
        await row.locator('.filter-field-operator .rw-dropdownlist').click();
        await page.locator('.rw-list-option').filter({ visible: true }).filter({ hasText: /^=$/ }).click();
        expect(await layout(page).evaluate((element) => element.scrollLeft)).toBe(0);
    });
});
