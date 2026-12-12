import { test, expect, describeIfFeature, fromScenario } from './fixtures.js';
import { config, hasFeature, getServiceUrl } from './config.js';
import { login } from './helpers/auth.js';
import { openAppTarget, resolveAppUrl } from './helpers/navigation.js';
import { fixtureLayer, fixtureTableLayer, mapConfig, openLayersDrawer, FIXTURE_LAYER_NAME, FIXTURE_LAYER_TITLE } from './helpers/map.js';
import { viewerContextPayload } from './helpers/content.js';
import { findShapes } from './helpers/pixels.js';

// Shared links and external pages open MapStore with the map view in the URL (GET) or
// posted to rest/config/setParams (POST), which stores them and redirects to the page.
//
// The parameters are applied when the first layer of the map loads, so the map needs a
// layer that actually loads: a background on the local GeoServer. e2e_empty has no feature,
// so it draws nothing over the layers added by the links.

/** Catalog service of the local GeoServer WMS (profiles/geoserver/localConfig.e2e.geoserver.patch.json). */
const WMS_SERVICE = 'local_geoserver_wms';

/** Fill of the default GeoServer point style of e2e_points: one square per city. */
const POINT_FILL = '#ff0000';

/** Stroke of the default point style MapStore gives to a vector layer. */
const VECTOR_POINT_STROKE = '#3075e9';

const ROME = { lon: 12.4964, lat: 41.9028 };
const GENOA = { lon: 8.9463, lat: 44.4056 };

/** Radius of the sphere of Web Mercator (EPSG:3857), in metres. */
const EARTH_RADIUS = 6378137;

/** Web Mercator coordinates of a point given in degrees. */
function toMercator(lon, lat) {
    return [EARTH_RADIUS * lon * Math.PI / 180, EARTH_RADIUS * Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360))];
}

function emptyBackground(overrides = {}) {
    return fixtureTableLayer('e2e_empty', { id: 'e2e_background', title: 'E2E background', group: 'background', search: undefined, ...overrides });
}

function linkedMap(data, layers = []) {
    return data.map({ data: mapConfig([emptyBackground(), ...layers]) });
}

/** The zoom level select in the status bar. */
function zoomSelect(page) {
    return page.locator('select').first();
}

/**
 * Opens a link as a new visit: from outside the application, so the page is loaded with
 * the parameters instead of reaching them through an in-app hash change.
 */
async function openLink(page, target) {
    await page.goto('about:blank');
    await openAppTarget(page, target);
    await expect(page.locator('.ms-drawer-menu-button')).toBeVisible({ timeout: 30000 });
}

async function expectZoom(page, zoom) {
    await expect(page.locator('.ms-drawer-menu-button')).toBeVisible({ timeout: 30000 });
    await expect.poll(async() => Number(await zoomSelect(page).inputValue()), { timeout: 20000 }).toBe(zoom);
}

/**
 * Reads the current view of the map from the share dialog, which writes it in the link
 * when "Add center and zoom" is checked, then closes the dialog.
 *
 * @returns {Promise<{lon: number, lat: number, zoom: number, link: string}>}
 */
async function currentView(page) {
    await page.locator('button:has(.glyphicon-share-alt)').first().click();
    const dialog = page.locator('[role="dialog"]').filter({ has: page.getByRole('tab', { name: 'Permalink' }) }).last();
    await dialog.getByRole('tab', { name: 'Link', exact: true }).click();
    await dialog.getByRole('checkbox', { name: 'Add center and zoom to sharing link' }).check();
    const input = dialog.getByRole('tabpanel', { name: 'Link', exact: true }).getByRole('textbox');
    await expect(input).toHaveValue(/[?&]center=[-\d.]+,[-\d.]+&zoom=[\d.]+/);
    const link = await input.inputValue();
    await dialog.getByRole('checkbox', { name: 'Add center and zoom to sharing link' }).uncheck();
    await dialog.locator('button:has(.glyphicon-1-close)').first().click();
    await expect(dialog).toHaveCount(0);
    const params = new URL(link.replace('#/', '')).searchParams;
    const [lon, lat] = params.get('center').split(',').map(Number);

    return { lon, lat, zoom: Number(params.get('zoom')), link };
}

/** Waits for the map to be centred on a point, to two decimals, after its animation. */
async function expectCentredOn(page, { lon, lat }) {
    await expect.poll(async() => {
        const view = await currentView(page);

        return [view.lon.toFixed(2), view.lat.toFixed(2)];
    }, { timeout: 20000 }).toEqual([lon.toFixed(2), lat.toFixed(2)]);
}

/** Waits for a GetMap of a layer, answered with an image, and returns its parameters. */
function layerDrawn(page, layer) {
    return page.waitForResponse((response) => /REQUEST=GetMap/i.test(response.url())
        && new URL(response.url()).searchParams.get('LAYERS') === layer
        && response.status() === 200
        && /^image\//.test(response.headers()['content-type'] ?? ''), { timeout: 30000 })
        .then((response) => new URL(response.url()).searchParams);
}

/**
 * Shapes drawn on the map in a colour. The panels and the buttons over the map are masked,
 * since some of them share the colours of the features.
 */
async function mapShapes(page, color) {
    const screenshot = await page.locator('.ol-viewport').first().screenshot({
        mask: [page.locator('.ms-side-panel, [class*="drawer"], .ms-node-layer, button, #mapstore-navbar-container')],
        maskColor: '#ff00ff'
    });

    return findShapes(screenshot, color);
}

/** Number of shapes drawn on the map in a colour, see mapShapes. */
async function drawnShapes(page, color) {
    return (await mapShapes(page, color)).length;
}

/** Colour of the pin that marks a point on the 2D map. */
const MARKER_BLUE = '#3388cc';

/** Height of that pin, whose tip is on the marked point. */
const MARKER_HEIGHT = 41;

/**
 * Zoom level the 2D map takes for a box in degrees: the one whose resolution is the nearest
 * to the resolution the box fits the map exactly at. The level above it cuts the box.
 *
 * @param {number[]} box [west, south, east, north]
 */
async function nearestZoomTo(page, [west, south, east, north]) {
    const { width, height } = await page.locator('.ol-viewport').first().boundingBox();
    const [minx, miny] = toMercator(west, south);
    const [maxx, maxy] = toMercator(east, north);
    const fit = Math.max((maxx - minx) / width, (maxy - miny) / height);
    const resolution = (zoom) => 2 * Math.PI * EARTH_RADIUS / 256 / Math.pow(2, zoom);
    const below = Math.floor(Math.log2(resolution(0) / fit));

    return fit - resolution(below + 1) < resolution(below) - fit ? below + 1 : below;
}

/**
 * Coordinates under the pointer, from the mouse position of the footer (turned on), shown
 * in degrees, minutes and seconds.
 */
async function pointerCoordinates(page) {
    const text = await page.locator('.ms-flex-box').filter({ has: page.locator('button:has(.glyphicon-mouse)') }).last().innerText();
    const degrees = (label) => {
        const [, d, m, sec] = text.match(new RegExp(`${label}:\\s*(-?\\d+)° (\\d+)' ([\\d.]+)''`)) ?? [];
        expect(d, `${label} in "${text}"`).toBeDefined();

        return Number(d) + Number(m) / 60 + Number(sec) / 3600;
    };

    return { lat: degrees('Lat'), lon: degrees('Lng') };
}

async function expectNodes(page, titles) {
    await openLayersDrawer(page);
    await expect(page.locator('.ms-node-layer')).toHaveText(titles.map((title) => new RegExp(title)));
}

describeIfFeature('geoserverIntegration', 'Opening MapStore from a link', () => {
    test.beforeEach(async({ page }) => {
        test.skip(!hasFeature('geoserverDb'), 'Requires feature geoserverDb');
        await login(page);
    });

    test('Center and zoom in the URL set the map view', async({ page, data }) => {
        const map = await linkedMap(data);

        await openAppTarget(page, `#/viewer/${map.id}?center=12.4964,41.9028&zoom=10`);
        await expectZoom(page, 10);
        const view = await currentView(page);
        expect(view.lon).toBeCloseTo(ROME.lon, 3);
        expect(view.lat).toBeCloseTo(ROME.lat, 3);
    });

    test('Layers, filters and a background of a catalog service are added from the URL', fromScenario('Maps — Map viewer query parameter API'), async({ page, data }) => {
        const map = await linkedMap(data);
        const addLayers = `addLayers=${FIXTURE_LAYER_NAME};${WMS_SERVICE}`;
        const filter = `layerFilters=name='Roma'`;
        const background = `background=e2e:e2e_areas;${WMS_SERVICE}`;

        await test.step('Open a map with addLayers of a catalog service: the layer is in the TOC and drawn', async() => {
            const drawn = layerDrawn(page, FIXTURE_LAYER_NAME);
            await openLink(page, `#/viewer/${map.id}?${addLayers}`);
            expect((await drawn).get('CQL_FILTER')).toBeNull();
            await expectNodes(page, [FIXTURE_LAYER_TITLE]);
            await expect.poll(() => drawnShapes(page, POINT_FILL), { timeout: 20000 }).toBe(5);
        });

        await test.step('Add layerFilters: the layer is drawn filtered, one city only', async() => {
            const drawn = layerDrawn(page, FIXTURE_LAYER_NAME);
            await openLink(page, `#/viewer/${map.id}?${addLayers}&${filter}`);
            expect((await drawn).get('CQL_FILTER')).toBe("name='Roma'");
            await expectNodes(page, [FIXTURE_LAYER_TITLE]);
            await expect.poll(() => drawnShapes(page, POINT_FILL), { timeout: 20000 }).toBe(1);
        });

        await test.step('Add background: the layer of the link becomes the selected background', async() => {
            const drawn = layerDrawn(page, 'e2e:e2e_areas');
            await openLink(page, `#/viewer/${map.id}?${addLayers}&${filter}&${background}`);
            await drawn;
            await expect(page.locator('.ms-background-selector-preview img')).toHaveAttribute('alt', 'e2e_areas');
        });

        await test.step('Add mapInfo and mapInfoFilter: the identify opens on the filtered feature', async() => {
            const drawn = layerDrawn(page, FIXTURE_LAYER_NAME);
            await openLink(page, `#/viewer/${map.id}?${addLayers}&${filter}&${background}&mapInfo=${FIXTURE_LAYER_NAME}&mapInfoFilter=name='Roma'`);
            expect((await drawn).get('CQL_FILTER')).toBe("name='Roma'");
            await expect(page.getByText(/Results for FeatureType 'http:\/\/e2e:e2e_points'[\s\S]*\bname = Roma\b/)).toBeVisible({ timeout: 30000 });
            await expect(page.locator('.ms-background-selector-preview img')).toHaveAttribute('alt', 'e2e_areas');
            await expectNodes(page, [FIXTURE_LAYER_TITLE]);
        });
    });

    test('Several layers, each with its filter, and a background are added from the URL', fromScenario('Maps — Map viewer query parameter API'), async({ page, data }) => {
        const map = await linkedMap(data);
        const points = layerDrawn(page, FIXTURE_LAYER_NAME);
        const events = layerDrawn(page, 'e2e:e2e_events');
        const background = layerDrawn(page, 'e2e:e2e_areas');

        // The filters follow the order of the layers: e2e_events is not filtered.
        await openLink(page, `#/viewer/${map.id}?addLayers=${FIXTURE_LAYER_NAME};${WMS_SERVICE},e2e:e2e_events;${WMS_SERVICE}`
            + `&mapInfo=${FIXTURE_LAYER_NAME}&mapInfoFilter=name='Napoli'&layerFilters=name='Napoli';&background=e2e:e2e_areas;${WMS_SERVICE}`);

        await test.step('The background is the one of the link', async() => {
            await background;
            await expect(page.locator('.ms-background-selector-preview img')).toHaveAttribute('alt', 'e2e_areas');
        });

        await test.step('The layers of the link are in the TOC and drawn, with their filter', async() => {
            expect((await points).get('CQL_FILTER')).toBe("name='Napoli'");
            expect((await events).get('CQL_FILTER')).toBeNull();
            await expect(page.getByText(/Results for FeatureType 'http:\/\/e2e:e2e_points'[\s\S]*\bname = Napoli\b/)).toBeVisible({ timeout: 30000 });
            await expectNodes(page, ['e2e_events', FIXTURE_LAYER_TITLE]);
        });
    });

    test('A layer of a CSW catalog is added from the URL', fromScenario('Maps — Map viewer query parameter API'), async({ page, data }) => {
        const map = await linkedMap(data);
        const drawn = layerDrawn(page, FIXTURE_LAYER_NAME);

        await openLink(page, `#/viewer/${map.id}?addLayers=${FIXTURE_LAYER_NAME};local_geoserver_csw`);
        await expectNodes(page, [FIXTURE_LAYER_TITLE]);
        // The record of the catalog resolves to the WMS layer, which is drawn.
        await drawn;
    });

    test('A point in the URL of a context opens the feature info there', fromScenario('Maps — Map viewer query parameter API'), async({ page, data }) => {
        const context = await data.context({ data: await viewerContextPayload(page, { layers: [emptyBackground(), fixtureLayer()] }) });

        await openLink(page, `#/context/${context.name}?featureInfo=${ROME.lon},${ROME.lat}`);
        await expect(page.getByText(/Results for FeatureType 'http:\/\/e2e:e2e_points'[\s\S]*\bname = Roma\b/)).toBeVisible({ timeout: 30000 });
        await expect(page.getByText('Lat: 41.903 - Long: 12.496')).toBeVisible();
    });

    test('A WFS layer of the URL actions is added to the TOC and drawn', fromScenario('Maps — Map viewer query parameter API'), async({ page, data }) => {
        const map = await linkedMap(data);
        const actions = [{
            type: 'CATALOG:ADD_LAYERS_FROM_CATALOGS',
            layers: [FIXTURE_LAYER_NAME],
            sources: [{ type: 'wfs', url: `${getServiceUrl('geoserver')}/wfs?request=GetCapabilities&service=WFS` }]
        }];

        await openLink(page, `#/viewer/${map.id}?actions=${encodeURIComponent(JSON.stringify(actions))}`);
        await expectNodes(page, [FIXTURE_LAYER_TITLE]);
        await expect.poll(() => drawnShapes(page, VECTOR_POINT_STROKE), { timeout: 30000 }).toBe(5);
    });

    test('A search with a filter in the URL actions centres the map on the feature', fromScenario('Maps — Map viewer query parameter API'), async({ page, data }) => {
        const map = await linkedMap(data);
        const actions = [
            { type: 'SEARCH:SCHEDULE_SEARCH_WITH_FILTER', cql_filter: "name='Genova'", layer: FIXTURE_LAYER_NAME },
            { type: 'CATALOG:ADD_LAYERS_FROM_CATALOGS', layers: [FIXTURE_LAYER_NAME], sources: [{ type: 'WMS', url: `${getServiceUrl('geoserver')}/wms` }] }
        ];
        const before = await test.step('The saved map is centred on Italy', async() => {
            await openLink(page, `#/viewer/${map.id}`);

            return currentView(page);
        });
        expect(before.zoom).toBe(5);

        await openLink(page, `#/viewer/${map.id}?actions=${encodeURIComponent(JSON.stringify(actions))}`);
        await expect(page.getByText(/Results for FeatureType 'http:\/\/e2e:e2e_points'[\s\S]*\bname = Genova\b/)).toBeVisible({ timeout: 30000 });
        // The zoom is read from the footer first: reading the view opens the share dialog.
        await expect.poll(async() => Number(await zoomSelect(page).inputValue()), { timeout: 20000 }).toBeGreaterThan(before.zoom);
        await expectCentredOn(page, GENOA);
    });

    test('mapInfo on a layer of the map centres the map on the filtered feature', fromScenario('Maps — Map viewer query parameter API'), async({ page, data }) => {
        const map = await linkedMap(data, [fixtureLayer()]);

        await openLink(page, `#/viewer/${map.id}?mapInfo=${FIXTURE_LAYER_NAME}&mapInfoFilter=name='Genova'`);
        await expect(page.getByText(/Results for FeatureType 'http:\/\/e2e:e2e_points'[\s\S]*\bname = Genova\b/)).toBeVisible({ timeout: 30000 });
        await expect(page.getByText('Lat: 44.406 - Long: 8.946')).toBeVisible();
        await expectCentredOn(page, GENOA);
    });

    test('A bounding box in the URL zooms the map to it', fromScenario('Maps — Map viewer query parameter for Cesium map'), async({ page, data }) => {
        const map = await linkedMap(data);

        // Around Rome: much smaller than the saved view.
        await openAppTarget(page, `#/viewer/${map.id}?bbox=12.40,41.85,12.60,41.95`);
        await expect(page.locator('.ms-drawer-menu-button')).toBeVisible({ timeout: 30000 });
        await expect.poll(async() => Number(await zoomSelect(page).inputValue()), { timeout: 20000 }).toBeGreaterThan(9);
        const view = await currentView(page);
        expect(view.lon).toBeCloseTo(12.50, 2);
        expect(view.lat).toBeCloseTo(41.90, 1);
        expect(view.zoom).toBe(await nearestZoomTo(page, [12.40, 41.85, 12.60, 41.95]));
    });

    test('Parameters posted by an external page open the map view', async({ page, data }) => {
        const map = await linkedMap(data);
        const action = new URL('rest/config/setParams', resolveAppUrl('#/')).toString();

        // The external page: a plain form posting to MapStore, as an embedding site does.
        await page.goto('about:blank');
        await page.setContent(`<form method="post" action="${action}">
            <input name="page" value="${resolveAppUrl(`#/viewer/${map.id}`)}">
            <input name="center" value="12.4964,41.9028">
            <input name="zoom" value="9">
            <button type="submit">Open</button>
        </form>`);
        await page.getByRole('button', { name: 'Open' }).click();

        await expect(page).toHaveURL(new RegExp(`#/viewer/${map.id}\\?queryParamsID=`), { timeout: 30000 });
        await expectZoom(page, 9);
        expect(page.url().startsWith(config.baseURL.replace(/\/?$/, '/'))).toBe(true);
    });

    test('Camera parameters in the URL open the map in 3D at that center', fromScenario('Maps — Map viewer query parameter for Cesium map'), async({ page, data }) => {
        test.skip(!hasFeature('cesium'), 'Requires feature cesium');
        const map = await linkedMap(data);

        await openAppTarget(page, `#/viewer/${map.id}?center=${GENOA.lon},${GENOA.lat}&zoom=12&heading=0&pitch=-1.5707963267948966&roll=0`);
        const canvas = page.locator('.cesium-widget canvas');
        await expect(canvas).toBeVisible({ timeout: 30000 });
        // Looking straight down, the centre of the view is the point of the URL. The camera
        // flies there, so the coordinates under the pointer are read until it lands.
        await page.locator('button:has(.glyphicon-mouse)').click();
        const box = await canvas.boundingBox();
        let nudge = 0;
        await expect.poll(async() => {
            nudge = 1 - nudge;
            await page.mouse.move(box.x + box.width / 2 + nudge, box.y + box.height / 2);
            const { lat, lon } = await pointerCoordinates(page);

            return [lon.toFixed(2), lat.toFixed(2)];
        }, { timeout: 30000 }).toEqual([GENOA.lon.toFixed(2), GENOA.lat.toFixed(2)]);
    });

    test('A marker in the URL centres the map on it at the given zoom', fromScenario('Maps — Map viewer query parameter for Cesium map'), async({ page, data }) => {
        const map = await linkedMap(data);

        await openAppTarget(page, `#/viewer/${map.id}?marker=${ROME.lon},${ROME.lat}&zoom=8`);
        await expectZoom(page, 8);
        const view = await currentView(page);
        expect(view.lon).toBeCloseTo(ROME.lon, 2);
        expect(view.lat).toBeCloseTo(ROME.lat, 2);

        // One pin is drawn, with its tip on the point of the URL, at the centre of the map.
        await expect.poll(async() => (await mapShapes(page, MARKER_BLUE)).length, { timeout: 20000 }).toBe(1);
        const [pin] = await mapShapes(page, MARKER_BLUE);
        const { width, height } = await page.locator('.ol-viewport').first().boundingBox();
        expect(Math.abs(pin.x - width / 2), `pin at x ${pin.x}`).toBeLessThanOrEqual(2);
        expect(Math.abs(pin.y - (height - MARKER_HEIGHT) / 2), `pin at y ${pin.y}`).toBeLessThanOrEqual(3);
    });

    test('Layers added from the URL are identified with a filter', fromScenario('Maps — Map viewer query parameter for Cesium map', 'Maps — Map viewer query parameter API'), async({ page, data }) => {
        const map = await linkedMap(data);

        const drawn = layerDrawn(page, FIXTURE_LAYER_NAME);
        await openLink(page, `#/viewer/${map.id}?addLayers=${FIXTURE_LAYER_NAME}&mapInfo=${FIXTURE_LAYER_NAME}&mapInfoFilter=name='Napoli'`);
        await drawn;
        await expect(page.getByText(/Results for FeatureType 'http:\/\/e2e:e2e_points'[\s\S]*\bname = Napoli\b/)).toBeVisible({ timeout: 30000 });
        await expectNodes(page, [FIXTURE_LAYER_TITLE]);
    });

    test('A point in the URL opens the feature info there', fromScenario('Maps — Map viewer query parameter for Cesium map'), async({ page, data }) => {
        const map = await linkedMap(data, [fixtureLayer()]);

        // The simplified syntax takes longitude first.
        await openLink(page, `#/viewer/${map.id}?featureInfo=${ROME.lon},${ROME.lat}`);
        await expect(page.getByText(/Results for FeatureType 'http:\/\/e2e:e2e_points'[\s\S]*\bname = Roma\b/)).toBeVisible({ timeout: 30000 });
        await expect(page.getByText('Lat: 41.903 - Long: 12.496')).toBeVisible();
    });

    test('A background of a catalog service in the URL replaces the saved one', fromScenario('Maps — Map viewer query parameter for Cesium map'), async({ page, data }) => {
        const map = await linkedMap(data);
        await openLink(page, `#/viewer/${map.id}`);
        await expect(page.locator('.ms-background-selector-preview img')).toHaveAttribute('alt', 'E2E background');

        const drawn = layerDrawn(page, 'e2e:e2e_areas');
        await openLink(page, `#/viewer/${map.id}?background=e2e:e2e_areas;${WMS_SERVICE}`);
        await drawn;
        await expect(page.locator('.ms-background-selector-preview img')).toHaveAttribute('alt', 'e2e_areas');
    });

    test('A GeoJSON file in the URL actions is added as a layer', fromScenario('Maps — Geojson layer from URL params'), async({ page, data }) => {
        const map = await linkedMap(data);
        const geojson = `${getServiceUrl('geoserver')}/wfs?service=WFS&version=1.1.0&request=GetFeature&typeName=${FIXTURE_LAYER_NAME}&outputFormat=application/json&srsName=EPSG:4326`;
        const actions = [{ type: 'CATALOG:ADD_LAYERS_FROM_CATALOGS', layers: ['E2E GeoJSON from URL'], sources: [{ type: 'GEOJSON', url: geojson }] }];

        await openLink(page, `#/viewer/${map.id}?actions=${encodeURIComponent(JSON.stringify(actions))}`);
        await expectNodes(page, ['E2E GeoJSON from URL']);
        // The five cities of the file, drawn with the default vector style.
        await expect.poll(() => drawnShapes(page, VECTOR_POINT_STROKE), { timeout: 30000 }).toBe(5);
    });

    test('Layers of a link followed inside the application are added once', async({ page, data }) => {
        // The parameters are applied twice when the viewer is reached by a hash change,
        // so the layer is added two times. To be fixed in the query parameters handling.
        test.fail();
        const map = await linkedMap(data);

        await openAppTarget(page, `#/viewer/${map.id}`);
        await expect(page.locator('.ms-drawer-menu-button')).toBeVisible({ timeout: 30000 });
        await page.evaluate((hash) => { window.location.hash = hash; }, `#/viewer/${map.id}?addLayers=${FIXTURE_LAYER_NAME}`);
        await openLayersDrawer(page);
        await expect(page.locator('.ms-node-layer').filter({ hasText: FIXTURE_LAYER_TITLE }).first()).toBeVisible({ timeout: 30000 });
        // Lets a second addition happen before counting.
        await page.waitForTimeout(3000);
        await expect(page.locator('.ms-node-layer').filter({ hasText: FIXTURE_LAYER_TITLE })).toHaveCount(1);
    });
});
