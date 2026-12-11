import { test, expect, describeIfFeature, fromScenario, READ_ONLY, testDetails } from './fixtures.js';
import { hasFeature, getServiceUrl } from './config.js';
import { login } from './helpers/auth.js';
import { FIXTURE_LAYER_NAME, FIXTURE_FEATURES, fixtureLayer, mapConfig, openMapViewer } from './helpers/map.js';
import { openAppTarget } from './helpers/navigation.js';
import { mapPixels, findShapes } from './helpers/pixels.js';

// Backgrounds, place search and the 3D viewer reach remote services by default (OSM
// tiles, Nominatim). Here every one of them is configured on the local GeoServer, so the
// suite exercises the same features on data this repository owns.

const BACKGROUNDS = ['E2E background one', 'E2E background two'];

/** Colour of the default GeoServer point style, used by the first background. */
const POINT_RED = '#ff0000';
/** Colour of the cities in the e2e_points_by_category style, used by the second background. */
const CITY_BLUE = '#2b83ba';
/** Colour of the marker that highlights the selected search result. */
const SEARCH_MARKER = '#cb2a44';

function backgroundLayer(id, title, visibility, overrides = {}) {
    return fixtureLayer({ id, title, group: 'background', visibility, search: undefined, bbox: undefined, ...overrides });
}

/**
 * Serves `configs/new.json`, the configuration of a new map, with two backgrounds of the
 * local GeoServer in place of the default remote ones (OSM, Sentinel...), and the view of
 * the MapStore one, where the fixture cities are all in sight.
 */
async function routeNewMapBackgrounds(page) {
    await page.route('**/configs/new.json*', async(route) => {
        const response = await route.fetch();
        const config = await response.json();
        config.map.center = { x: 1250000, y: 5370000, crs: 'EPSG:900913' };
        config.map.zoom = 5;
        config.map.layers = [
            backgroundLayer('e2e_background_one', BACKGROUNDS[0], true),
            backgroundLayer('e2e_background_two', BACKGROUNDS[1], false, { style: 'e2e:e2e_points_by_category' }),
            ...config.map.layers.filter((layer) => layer.group !== 'background')
        ];
        await route.fulfill({ response, json: config });
    });
}

/** Map with two local backgrounds and a place search on the fixture cities. */
function servicesMapConfig() {
    const config = mapConfig([
        backgroundLayer('e2e_background_one', BACKGROUNDS[0], true),
        backgroundLayer('e2e_background_two', BACKGROUNDS[1], false)
    ]);

    config.map.text_search_config = {
        override: true,
        services: [{
            type: 'wfs',
            name: 'E2E cities',
            displayName: '${properties.name}',
            subTitle: '${properties.category}',
            priority: 1,
            options: {
                url: `${getServiceUrl('geoserver')}/wfs`,
                typeName: FIXTURE_LAYER_NAME,
                queriableAttributes: ['name'],
                sortBy: 'name',
                maxFeatures: 5,
                srsName: 'EPSG:4326'
            }
        }]
    };

    return config;
}

/** Cities drawn on the map in a colour: the point symbols are squares of at least 6 px. */
async function cityShapes(page, color) {
    return findShapes(await page.locator('.ol-viewport').screenshot(), color, { tolerance: 20, minSize: 25 }).length;
}

/** The search marker is drawn over the selected result. */
async function expectSearchMarkerOnCity(page) {
    let png;
    let markers = [];
    await expect.poll(async() => {
        png = await page.locator('.ol-viewport').screenshot();
        markers = findShapes(png, SEARCH_MARKER, { tolerance: 30, minSize: 100 });
        return markers.length;
    }, { timeout: 15000 }).toBe(1);
    // The tip of the marker stands on the city, drawn just under the body of the marker.
    const [marker] = markers;
    const cities = findShapes(png, POINT_RED, { tolerance: 20, minSize: 10 });
    expect(cities.filter(({ x, y }) => Math.abs(x - marker.x) < 5 && y > marker.y && y - marker.y < 30)).toHaveLength(1);
}

/** The scale selector of the status bar: its values are zoom levels. */
function zoomSelect(page) {
    return page.getByRole('combobox', { name: 'Scale:' });
}

describeIfFeature('geoserverIntegration', 'Map services', () => {
    test.beforeEach(async({ page }) => {
        test.skip(!hasFeature('geoserverDb'), 'Requires feature geoserverDb');
        await login(page);
    });

    test('A default background of a new map is selected and drawn', testDetails(fromScenario('Maps/Options/Backgrounds — View and select backgrounds'), READ_ONLY), async({ page }) => {
        await routeNewMapBackgrounds(page);
        const selector = page.locator('.ms-background-selector');
        const preview = selector.locator('.ms-background-selector-preview img');

        await test.step('Create a new map: the first default background is drawn', async() => {
            await openAppTarget(page, '#/');
            await page.getByRole('button', { name: 'Add Resource' }).click();
            await page.getByRole('menuitem', { name: 'Create map' }).click();
            await expect(preview).toHaveAttribute('alt', BACKGROUNDS[0], { timeout: 30000 });
            // The five cities of the fixture, as red squares.
            await expect.poll(() => cityShapes(page, POINT_RED), { timeout: 20000 }).toBe(FIXTURE_FEATURES.length);
            expect(await cityShapes(page, CITY_BLUE)).toBe(0);
        });

        await test.step('Open the background selector: the default backgrounds are listed', async() => {
            await selector.locator('.ms-background-selector-preview').click();
            const entries = selector.locator('.ms-background-selector-list li');
            await expect(entries).toHaveCount(BACKGROUNDS.length);
            await expect(entries).toHaveText(BACKGROUNDS.map((title) => new RegExp(title)));
        });

        await test.step('Select the other default background: it replaces the first one on the map', async() => {
            const entries = selector.locator('.ms-background-selector-list li');
            const getMap = page.waitForResponse((response) => /request=GetMap/i.test(response.url())
                && response.url().includes('e2e_points_by_category'));
            await entries.filter({ hasText: BACKGROUNDS[1] }).locator('.ms-text').click();
            const response = await getMap;
            expect(response.status()).toBe(200);
            expect(response.headers()['content-type']).toMatch(/^image\//);
            await expect(entries.filter({ hasText: BACKGROUNDS[1] })).toHaveClass(/active/);
            await expect(entries.filter({ hasText: BACKGROUNDS[0] })).not.toHaveClass(/active/);
            await expect(preview).toHaveAttribute('alt', BACKGROUNDS[1]);
            // The style by category draws the four cities in blue, the capital in another red.
            await expect.poll(() => cityShapes(page, CITY_BLUE), { timeout: 20000 }).toBe(FIXTURE_FEATURES.length - 1);
            expect(await cityShapes(page, POINT_RED)).toBe(0);
        });
    });

    test('Place search finds a fixture city, zooms to it and highlights it', fromScenario('Maps/Options/Search_bar — Search a Location'), async({ page, data }) => {
        const map = await data.map({ data: servicesMapConfig() });
        await openMapViewer(page, map.id);
        let zoomBefore = 0;
        // The zoom select reads 0 until the map reports its view.
        await expect.poll(async() => {
            zoomBefore = Number(await zoomSelect(page).inputValue());
            return zoomBefore;
        }).toBeGreaterThan(0);
        expect(await mapPixels(page, SEARCH_MARKER, 30)).toBe(0);

        await test.step('Enter a location in the search bar: the fixture city is offered', async() => {
            await page.getByPlaceholder('Search by location name').fill('Rom');
            const result = page.locator('[class*="search-result"]').filter({ hasText: 'Roma' }).first();
            await expect(result).toBeVisible({ timeout: 20000 });
            await expect(result).toContainText('capital');
            await result.click();
        });

        await test.step('The map is zoomed on the city and a marker highlights it', async() => {
            await expect.poll(async() => Number(await zoomSelect(page).inputValue()), { timeout: 15000 })
                .toBeGreaterThan(zoomBefore);
            await expectSearchMarkerOnCity(page);
        });
    });

    test('The map switches to the 3D viewer and back', async({ page, data }) => {
        test.skip(!hasFeature('cesium'), 'Requires feature cesium');
        const map = await data.map({ data: servicesMapConfig() });
        await openMapViewer(page, map.id);
        const toggle = page.locator('button:has(.glyphicon-3d)');

        await toggle.click();
        await expect(page.locator('.cesium-widget canvas')).toBeVisible({ timeout: 30000 });

        await toggle.click();
        await expect(page.locator('.cesium-widget canvas')).toHaveCount(0, { timeout: 30000 });
        await expect(page.locator('.ol-viewport')).toBeVisible();
    });

    test('A map saved in 3D opens in 3D, the others stay 2D', fromScenario('Maps/CreateDelete — Create a 3D map (@GH-8334 @GH-8397 @GH-9011)'), async({ page, data }) => {
        test.skip(!hasFeature('cesium'), 'Requires feature cesium');
        const map3d = await data.map({ data: servicesMapConfig() });
        const map2d = await data.map({ data: servicesMapConfig() });

        await openMapViewer(page, map3d.id);
        await page.locator('button:has(.glyphicon-3d)').click();
        await expect(page.locator('.cesium-widget canvas')).toBeVisible({ timeout: 30000 });
        await page.locator('.ms-brand-navbar button:has(.glyphicon-floppy-disk)').first().click();
        await expect(page.getByText('Saved successfully')).toBeVisible({ timeout: 20000 });

        await openMapViewer(page, map2d.id);
        await expect(page.locator('.ol-viewport')).toBeVisible({ timeout: 30000 });
        await expect(page.locator('.cesium-widget canvas')).toHaveCount(0);

        await openMapViewer(page, map3d.id);
        await expect(page.locator('.cesium-widget canvas')).toBeVisible({ timeout: 30000 });
    });
});
