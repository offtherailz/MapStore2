import { test, expect, describeIfFeature, fromScenario } from './fixtures.js';
import { hasFeature } from './config.js';
import { login } from './helpers/auth.js';
import { openAppTarget } from './helpers/navigation.js';
import { fixtureLayer, mapConfig, openMapViewer, openLayersDrawer, selectLayerNode, layerToolbarButton, FIXTURE_LAYER_NAME, FIXTURE_LAYER_TITLE } from './helpers/map.js';
import { saveFromViewer } from './helpers/details.js';
import { viewerContextPayload } from './helpers/content.js';
import { countColor, findShapes } from './helpers/pixels.js';

// e2e:e2e_points_by_category (profiles/geoserver/seed-geoserver.sh) has a rule for the
// capital, Rome, drawn in red, and one for the other cities, drawn in blue.
const STYLE = 'e2e:e2e_points_by_category';
const CAPITAL_COLOR = '#d7191c';
const CITY_COLOR = '#2b83ba';

const background = () => fixtureLayer({ id: 'e2e_background', title: 'E2E background', group: 'background', search: undefined, visibility: false });
const classified = (overrides = {}) => fixtureLayer({ style: STYLE, ...overrides });

const node = (page) => page.locator('.ms-node-layer').filter({ hasText: FIXTURE_LAYER_TITLE });
const rules = (page) => node(page).locator('.wms-json-legend-rule');
/** The GetLegendGraphic image of the layer in the table of contents. */
const legendImage = (page) => node(page).locator('img[src*="GetLegendGraphic"]');

/** Map centred on a point, at a zoom level. */
function mapOn(layers, [x, y], zoom) {
    const config = mapConfig(layers);
    config.map.center = { x, y, crs: 'EPSG:4326' };
    config.map.zoom = zoom;

    return config;
}

async function expandLegend(page) {
    await openLayersDrawer(page);
    await node(page).locator('.ms-node-expand').click();
}

/** The next GetMap of the fixture layer, with its CQL filter ('' when none). */
function nextFilter(page) {
    return page.waitForRequest((r) => /request=GetMap/i.test(r.url()) && r.url().includes(encodeURIComponent(FIXTURE_LAYER_NAME)))
        .then((r) => new URL(r.url()).searchParams.get('CQL_FILTER') ?? '');
}

/**
 * Number of city symbols the map draws in a colour: shapes of the size of the symbols of the
 * style, with the legend icons of the table of contents masked.
 */
async function citySymbols(page, color) {
    const png = await page.locator('.ol-viewport').first().screenshot({ mask: [page.locator('.ms-legend-icon')], maskColor: '#ff00ff' });

    return findShapes(png, color, { tolerance: 20, minSize: 40 }).filter(({ size }) => size < 250).length;
}

/** The capital and city symbols drawn on the map, e.g. { capital: 1, city: 4 }. */
async function drawnCities(page) {
    return { capital: await citySymbols(page, CAPITAL_COLOR), city: await citySymbols(page, CITY_COLOR) };
}

/** Pixels of a colour in an image of the page, once it is loaded. */
async function imagePixels(image, color) {
    await expect.poll(() => image.evaluate((img) => img.complete && img.naturalWidth > 0)).toBe(true);

    return countColor(await image.screenshot(), color, 20);
}

/** Opens a tab of the settings of the fixture layer, by the glyph of the tab. */
async function openSettingsTab(page, glyph) {
    await openLayersDrawer(page);
    await selectLayerNode(page, FIXTURE_LAYER_TITLE);
    await layerToolbarButton(page, 'wrench').click();
    await page.locator(`a:has(.glyphicon-${glyph})`).filter({ visible: true }).first().click();
}

async function closeSettings(page) {
    await page.locator('.ms-side-panel .ms-close').first().click();
    await expect(page.locator('.ms-side-panel').filter({ has: page.locator('a:has(.glyphicon-eye-open)') })).toHaveCount(0);
}

describeIfFeature('geoserverIntegration', 'Legend', () => {
    test.beforeEach(async({ page }) => {
        test.skip(!hasFeature('geoserverDb'), 'Requires feature geoserverDb');
        await login(page);
    });

    test('An open legend stays open in the saved map', fromScenario('Maps/TOC/Legend — Legend state (@GH-9552 @GH-10727)'), async({ page, data }) => {
        const map = await data.map({ data: mapConfig([background(), classified()]) });

        await test.step('The legend of the layer is opened and the map saved', async() => {
            await openMapViewer(page, map.id);
            await expect(legendImage(page)).toBeHidden();
            await expandLegend(page);
            await expect(legendImage(page)).toBeVisible();
            await saveFromViewer(page);
        });

        await test.step('Opened again from its card on the homepage, the map shows the legend open', async() => {
            await openAppTarget(page, '#/');
            const card = page.locator('.ms-resource-card').filter({ hasText: map.name });
            await expect(card).toBeVisible({ timeout: 20000 });
            await card.locator(`a[href="#/viewer/${map.id}"]`).click();
            await expect(page.locator('.ms-drawer-menu-button')).toBeVisible({ timeout: 30000 });
            await openLayersDrawer(page);
            await expect(legendImage(page)).toBeVisible({ timeout: 20000 });
        });
    });

    test('The interactive legend filters the map by its rules', fromScenario('Maps/TOC/Legend — Interactive legend (WMS, WFS and vector layers) (@GH-10026)'), async({ page, data }) => {
        const map = await data.map({ data: mapConfig([background(), classified()]) });
        const option = page.getByRole('checkbox', { name: 'Enable interactive legend' });
        const rule = (name) => rules(page).filter({ hasText: name });

        await test.step('The interactive legend is enabled in the Display tab of the layer settings', async() => {
            await openMapViewer(page, map.id);
            await openSettingsTab(page, 'eye-open');
            await expect(option).not.toBeChecked();
            await option.check();
            await closeSettings(page);
        });

        await test.step('A value of the legend filters the map on it', async() => {
            await expandLegend(page);
            await expect(rules(page)).toHaveCount(2, { timeout: 20000 });
            await expect.poll(() => drawnCities(page), { timeout: 20000 }).toEqual({ capital: 1, city: 4 });
            const filter = nextFilter(page);
            await rule('capital').click();
            expect(await filter).toMatch(/^\(?category\s*=\s*'capital'\)?$/);
            await expect(rule('capital')).toHaveClass(/active/);
            await expect.poll(() => drawnCities(page), { timeout: 20000 }).toEqual({ capital: 1, city: 0 });
        });

        await test.step('A second value of the legend adds its features to the map', async() => {
            const filter = nextFilter(page);
            await rule('city').click();
            const cql = await filter;
            expect(cql).toContain("category = 'capital'");
            expect(cql).toContain("category = 'city'");
            await expect(rule('city')).toHaveClass(/active/);
            await expect.poll(() => drawnCities(page), { timeout: 20000 }).toEqual({ capital: 1, city: 4 });
        });

        await test.step('With the layer filter disabled, the map draws every feature', async() => {
            await rule('city').click();
            await expect(rule('city')).not.toHaveClass(/active/);
            await expect.poll(() => drawnCities(page), { timeout: 20000 }).toEqual({ capital: 1, city: 0 });
            const toggle = node(page).locator('button:has(.glyphicon-filter)').first();
            await expect(toggle).toHaveClass(/active/);
            // The tooltip of the opacity slider covers the lower half of the button.
            await toggle.click({ position: { x: 8, y: 3 } });
            await expect(toggle).not.toHaveClass(/active/);
            // The map draws again the unfiltered image it already holds.
            await expect.poll(() => drawnCities(page), { timeout: 20000 }).toEqual({ capital: 1, city: 4 });
        });

        await test.step('With the layer filter on and a style without those rules, the legend warns that its filter can no longer be used', async() => {
            const toggle = node(page).locator('button:has(.glyphicon-filter)').first();
            await toggle.click({ position: { x: 8, y: 3 } });
            await expect(toggle).toHaveClass(/active/);
            await openSettingsTab(page, 'dropper');
            await page.locator('.ms-side-panel .mapstore-side-card').filter({ hasNotText: 'E2E cities by category' }).first().click();
            await closeSettings(page);
            await expect(node(page).getByText('Legend filters are incompatible with the active layer filter, or no visible features are within the map view. Click reset to clear legend filters', { exact: true }))
                .toBeVisible({ timeout: 20000 });
        });
    });

    test('The legend shows only the rules of the features in view', fromScenario('Maps/TOC/Legend — Legend filtering for WMS layers (@GH-10684 @GH-10236 @GH-10241)'), async({ page, data }) => {
        // Centred on Milan: zoomed in, the capital is out of the view.
        const map = await data.map({ data: mapOn([background(), classified()], [9.19, 45.4642], 5) });

        await test.step('With the dynamic legend of the layer on, the legend image has both rules', async() => {
            await openMapViewer(page, map.id);
            // The legend follows the view only with the dynamic legend option of the layer.
            await openSettingsTab(page, 'eye-open');
            await page.getByRole('checkbox', { name: 'Enable dynamic legend' }).check();
            await closeSettings(page);
            await expandLegend(page);
            await expect(legendImage(page)).toBeVisible({ timeout: 20000 });
            expect(decodeURIComponent(await legendImage(page).getAttribute('src'))).toMatch(/hideEmptyRules:true/);
            expect(await imagePixels(legendImage(page), CAPITAL_COLOR)).toBeGreaterThan(10);
            expect(await imagePixels(legendImage(page), CITY_COLOR)).toBeGreaterThan(10);
        });

        await test.step('Zoomed in on Milan, the legend image has only the rule of the cities', async() => {
            const before = await legendImage(page).getAttribute('src');
            await page.getByRole('combobox', { name: 'Scale:' }).selectOption('11');
            await expect.poll(() => legendImage(page).getAttribute('src'), { timeout: 20000 }).not.toBe(before);
            const bbox = new URL(await legendImage(page).getAttribute('src'), page.url()).searchParams.get('BBOX') ?? '';
            expect(bbox.split(',')).toHaveLength(4);
            await expect.poll(() => imagePixels(legendImage(page), CAPITAL_COLOR), { timeout: 20000 }).toBe(0);
            expect(await imagePixels(legendImage(page), CITY_COLOR)).toBeGreaterThan(10);
        });
    });

    test('The interactive legend draws an icon for each rule', fromScenario('Maps/TOC/Legend — Icons on the interactive legend (@GH-11814)'), async({ page, data }) => {
        const map = await data.map({ data: mapConfig([background(), classified({ enableInteractiveLegend: true })]) });

        await test.step('The layer is selected and its legend opened', async() => {
            await openMapViewer(page, map.id);
            await openLayersDrawer(page);
            await selectLayerNode(page, FIXTURE_LAYER_TITLE);
            await expandLegend(page);
            await expect(rules(page)).toHaveCount(2, { timeout: 20000 });
        });

        await test.step('Each icon is drawn in the colour of the symbol of its rule, as in the GetLegendGraphic image', async() => {
            for (const [name, color, other] of [['capital', CAPITAL_COLOR, CITY_COLOR], ['city', CITY_COLOR, CAPITAL_COLOR]]) {
                const icon = rules(page).filter({ hasText: name }).locator('.ms-legend-icon');
                await expect(icon).toBeVisible();
                expect(countColor(await icon.screenshot(), color, 20), `${name} icon in ${color}`).toBeGreaterThan(10);
                expect(countColor(await icon.screenshot(), other, 20), `${name} icon without ${other}`).toBe(0);
            }
        });
    });

    test('The floating legend follows the view and the visible layers', fromScenario('Maps/TOC/Legend — Floating Dynamic Legend Plugin (@GH-11075 @GH-12542 @GH-12543)'), async({ page, data }) => {
        const payload = await viewerContextPayload(page, {
            layers: [background(), classified({ enableInteractiveLegend: true })],
            plugins: [{ name: 'DynamicLegend' }]
        });
        payload.mapConfig.map.center = { x: 9.19, y: 45.4642, crs: 'EPSG:4326' };
        payload.mapConfig.map.zoom = 5;
        const context = await data.context({ data: payload });

        const legend = page.locator('li').filter({ hasText: FIXTURE_LAYER_TITLE }).locator('img[src*="GetLegendGraphic"]').first();

        /** Titles of the rules of the legend shown: the image has no text to read, the same request in JSON does. */
        const ruleTitles = async() => {
            const url = (await legend.getAttribute('src')).replace(/([?&]FORMAT=)[^&]*/i, '$1application%2Fjson');
            const response = await page.request.get(new URL(url, page.url()).toString());

            return (await response.json()).Legend.flatMap((entry) => entry.rules.map((rule) => rule.title));
        };

        await test.step('The legend panel shows the legend of the layer, with both rules in view', async() => {
            await openAppTarget(page, `#/context/${context.name}`);
            await page.locator('button:has(.glyphicon-align-left)').filter({ visible: true }).first().click();
            await expect(legend).toBeVisible({ timeout: 20000 });
            const src = decodeURIComponent(await legend.getAttribute('src'));
            expect(src).toMatch(/BBOX=/i);
            expect(src).toMatch(/hideEmptyRules:true/);
            expect(await imagePixels(legend, CAPITAL_COLOR)).toBeGreaterThan(10);
            expect(await imagePixels(legend, CITY_COLOR)).toBeGreaterThan(10);
            // The titles carry the number of features of each rule in the view.
            expect(await ruleTitles()).toEqual(['Capital (1)', 'City (4)']);
        });

        await test.step('Zoomed in on Milan, the legend keeps only the rule of the cities in view', async() => {
            const before = await legend.getAttribute('src');
            await page.getByRole('combobox', { name: 'Scale:' }).selectOption('11');
            await expect.poll(() => legend.getAttribute('src'), { timeout: 20000 }).not.toBe(before);
            await expect.poll(() => imagePixels(legend, CAPITAL_COLOR), { timeout: 20000 }).toBe(0);
            expect(await imagePixels(legend, CITY_COLOR)).toBeGreaterThan(10);
            expect(await ruleTitles()).toEqual(['City (1)']);
        });

        await test.step('A hidden layer leaves the legend panel', async() => {
            await openLayersDrawer(page);
            await node(page).locator('.ms-visibility-check').click();
            await expect(page.getByText('No legend to display')).toBeVisible({ timeout: 20000 });
        });
    });
});
