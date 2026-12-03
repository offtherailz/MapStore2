import { test, expect, fromScenario } from './fixtures.js';
import { getServiceUrl, hasFeature } from './config.js';
import { login } from './helpers/auth.js';
import { FIXTURE_FEATURES, openMapViewer, openLayersDrawer } from './helpers/map.js';
import { moveAwayFromTooltips, openAppTarget } from './helpers/navigation.js';
import { annotationLayer } from './helpers/content.js';
import { trianglePixels } from './helpers/annotations.js';
import { findShapes, mapPixels } from './helpers/pixels.js';

function romeMap(layers = []) {
    return { version: 2, map: { projection: 'EPSG:900913', center: { x: 12.5, y: 41.9, crs: 'EPSG:4326' }, zoom: 6, layers } };
}

/** The fixture cities as a WMS layer: the only kind of layer a WMC file holds. */
function wmsLayer() {
    return { id: 'e2e_wms', type: 'wms', url: `${getServiceUrl('geoserver')}/wms`, name: 'e2e:e2e_points', title: 'E2E WMS layer', visibility: true };
}

/** Fill colour of the triangle of the annotations layer of helpers/content.js. */
const ANNOTATION_FILL = '#dddddd';
/** Colour of the default GeoServer point style, drawing the cities of the WMS layer. */
const POINT_RED = '#ff0000';
/** Stroke colour of the default style of an imported vector file. */
const VECTOR_STROKE = '#0000ff';

/** Cities of the fixture drawn on the map, as squares of the default point style. */
async function drawnCities(page) {
    return findShapes(await page.locator('.ol-viewport').screenshot(), POINT_RED, { tolerance: 20, minSize: 25 }).length;
}

/** Layers of a WMC document: name, title and service URL of each. */
function wmcLayers(wmc) {
    return [...wmc.matchAll(/<(?:\w+:)?Layer\b[\s\S]*?<\/(?:\w+:)?Layer>/g)].map(([layer]) => ({
        name: layer.match(/<(?:\w+:)?Name>([^<]*)</)?.[1],
        title: layer.match(/<(?:\w+:)?Title>([^<]*)</)?.[1],
        url: layer.match(/<(?:\w+:)?Server\b[\s\S]*?href="([^"]*)"/)?.[1]
    }));
}

/**
 * Serves `configs/new.json`, the configuration a new map starts from, changed by `patch`.
 */
async function routeNewMapConfig(page, patch) {
    await page.route('**/configs/new.json*', async(route) => {
        const response = await route.fetch();
        await route.fulfill({ response, json: patch(await response.json()) });
    });
}

async function readDownload(download) {
    return Buffer.concat(await (await download.createReadStream()).toArray()).toString();
}

/** Exports the open map in the given format and returns the file content. */
async function exportMap(page, format) {
    await page.locator('button:has(.glyphicon-download)').first().click();
    const panel = page.locator('.export-panel');
    await panel.getByRole('button', { name: format }).click();
    const download = page.waitForEvent('download');
    await panel.getByRole('button', { name: 'Export' }).click();

    return readDownload(await download);
}

/** Imports a file through the import panel, accepting the replacement of the map. */
async function importFile(page, file) {
    await page.locator('button:has(.glyphicon-upload)').first().click();
    await expect(page.getByText('Drop your map context or vector files here')).toBeVisible();
    await page.locator('input[type="file"]').setInputFiles(file);
}

async function tocLayer(page, title) {
    await openLayersDrawer(page);

    return page.locator('.ms-node-layer').filter({ hasText: title });
}

test.describe('Map import and export', () => {
    test.beforeEach(async({ page }) => {
        await login(page);
    });

    test('A map is exported in the MapStore format', fromScenario('Maps/Options/Export — Export a MapStore file'), async({ page, data }) => {
        const map = await data.map({ data: romeMap([annotationLayer({ title: 'E2E exported layer', point: [12.5, 41.9] })]) });

        await openMapViewer(page, map.id);
        const exported = JSON.parse(await exportMap(page, 'MapStore'));
        expect(exported.map.layers.map((layer) => layer.title)).toContain('E2E exported layer');
    });

    test('A map is exported as WMC', fromScenario('Maps/Options/Export — Export a WMC map'), async({ page, data }) => {
        // WMC holds WMS layers only: with none, the export produces no file.
        const map = await data.map({ data: romeMap([wmsLayer()]) });

        await openMapViewer(page, map.id);
        const wmc = await exportMap(page, 'WMC');
        expect(wmc).toMatch(/<(\w+:)?ViewContext/);
        expect(wmcLayers(wmc)).toEqual([{ name: 'e2e:e2e_points', title: 'E2E WMS layer', url: `${getServiceUrl('geoserver')}/wms` }]);
    });

    test('A new map without max extent is exported as WMC', fromScenario('Maps/Options/Export — Export a WMC map when maxExtent is undefined'), async({ page }) => {
        test.skip(!hasFeature('geoserverIntegration'), 'Requires feature geoserverIntegration');
        // The max extent of a new map comes from configs/new.json, the map configuration the
        // new map starts from (#12553): there it is emptied, and the map holds a WMS layer.
        await routeNewMapConfig(page, (config) => ({ ...config, map: { ...config.map, maxExtent: [], layers: [wmsLayer()] } }));

        await test.step('Create a new map', async() => {
            await openAppTarget(page, '#/');
            await page.getByRole('button', { name: 'Add Resource' }).click();
            await page.getByRole('menuitem', { name: 'Create map' }).click();
            await expect.poll(() => drawnCities(page), { timeout: 30000 }).toBeGreaterThan(0);
        });

        await test.step('Export as WMC: the file holds the layer and a max extent', async() => {
            const wmc = await exportMap(page, 'WMC');
            expect(wmc).toMatch(/<(\w+:)?ViewContext/);
            expect(wmcLayers(wmc)).toEqual([{ name: 'e2e:e2e_points', title: 'E2E WMS layer', url: `${getServiceUrl('geoserver')}/wms` }]);
            // Without a max extent in the map, the extent of the current view is written.
            const [, ...bounds] = wmc.match(/maxExtent\b[^>]*minx="([^"]+)"[^>]*miny="([^"]+)"[^>]*maxx="([^"]+)"[^>]*maxy="([^"]+)"/).map(Number);
            expect(bounds.every(Number.isFinite)).toBe(true);
            expect(bounds[2]).toBeGreaterThan(bounds[0]);
            expect(bounds[3]).toBeGreaterThan(bounds[1]);
        });
    });

    test('An exported WMC file is imported in another map', fromScenario('Maps/Options/Import — Import a map'), async({ page, data }) => {
        test.skip(!hasFeature('geoserverIntegration'), 'Requires feature geoserverIntegration');
        const source = await data.map({ data: romeMap([wmsLayer()]) });
        const target = await data.map({ data: romeMap() });

        await openMapViewer(page, source.id);
        const wmc = await exportMap(page, 'WMC');

        await openMapViewer(page, target.id);
        expect(await drawnCities(page)).toBe(0);
        // The type the import gives to the .wmc extension (MIME_LOOKUPS of utils/FileUtils.js).
        await importFile(page, { name: 'e2e-context.wmc', mimeType: 'application/vnd.wmc', buffer: Buffer.from(wmc) });
        await expect(await tocLayer(page, 'E2E WMS layer')).toBeVisible({ timeout: 20000 });
        await expect.poll(() => drawnCities(page), { timeout: 20000 }).toBe(FIXTURE_FEATURES.length);
    });

    test('An exported map is imported in another map', fromScenario('Maps/Options/Import — Import a map'), async({ page, data }) => {
        const source = await data.map({ data: romeMap([annotationLayer({ title: 'E2E imported map layer', point: [12.5, 41.9] })]) });
        const target = await data.map({ data: romeMap() });

        await openMapViewer(page, source.id);
        const exported = await exportMap(page, 'MapStore');

        await openMapViewer(page, target.id);
        expect(await trianglePixels(page, ANNOTATION_FILL)).toBe(0);
        await importFile(page, { name: 'e2e-map.json', mimeType: 'application/json', buffer: Buffer.from(exported) });
        await expect(await tocLayer(page, 'E2E imported map layer')).toBeVisible({ timeout: 20000 });
        // The annotation triangle of the imported layer is drawn.
        await expect.poll(() => trianglePixels(page, ANNOTATION_FILL), { timeout: 20000 }).toBeGreaterThan(1000);
    });

    test('Exported annotations are imported in another map', fromScenario('Maps/Options/Import — Import an annotation'), async({ page, data }) => {
        const source = await data.map({ data: romeMap([annotationLayer({ title: 'E2E imported annotation', point: [12.5, 41.9] })]) });
        const target = await data.map({ data: romeMap() });

        await openMapViewer(page, source.id);
        await (await tocLayer(page, 'E2E imported annotation')).click();
        await moveAwayFromTooltips(page);
        const download = page.waitForEvent('download');
        await page.locator('button.toc-toolbar-button:has(.glyphicon-download-comment)').click();
        const annotations = await readDownload(await download);

        await openMapViewer(page, target.id);
        expect(await trianglePixels(page, ANNOTATION_FILL)).toBe(0);
        await importFile(page, { name: 'e2e-annotations.json', mimeType: 'application/json', buffer: Buffer.from(annotations) });
        await expect(await tocLayer(page, 'E2E imported annotation')).toBeVisible({ timeout: 20000 });
        await expect.poll(() => trianglePixels(page, ANNOTATION_FILL), { timeout: 20000 }).toBeGreaterThan(1000);
    });

    test('A GeoJSON file is imported as a vector layer', fromScenario('Maps/Options/Import — Import a vector layer (@GH-10750)'), async({ page, data }) => {
        const map = await data.map({ data: romeMap() });
        const geojson = {
            type: 'FeatureCollection',
            features: [{
                type: 'Feature',
                properties: { name: 'E2E area' },
                geometry: { type: 'Polygon', coordinates: [[[12, 41], [13, 41], [13, 42], [12, 42], [12, 41]]] }
            }]
        };

        await openMapViewer(page, map.id);
        expect(await mapPixels(page, VECTOR_STROKE, 30)).toBe(0);

        await test.step('Open the import: the accepted formats and their reference system are listed', async() => {
            await page.locator('button:has(.glyphicon-upload)').first().click();
            await expect(page.getByText('Supported map context files: MapStore legacy format, WMC')).toBeVisible();
            await expect(page.getByText(
                'Supported vector layer files: shapefiles (must be contained in zip archives), KML/KMZ, GeoJSON, '
                + 'Annotations or GPX. (Reference System must be EPSG:4326 for KML/KMZ, GPX)'
            )).toBeVisible();
        });

        await test.step('Select a vector file: the layer is added and drawn', async() => {
            await page.locator('input[type="file"]').setInputFiles({ name: 'e2e_areas_import.geojson', mimeType: 'application/geo+json', buffer: Buffer.from(JSON.stringify(geojson)) });
            // Each vector file gets a style step before it is added.
            const styleDialog = page.locator('[role="dialog"]').filter({ hasText: 'Add local vector files' });
            await expect(styleDialog).toBeVisible();
            await styleDialog.getByRole('button', { name: 'Finish' }).click();
            await expect(await tocLayer(page, 'e2e_areas_import')).toBeVisible({ timeout: 20000 });
            // The outline of the default style.
            await expect.poll(() => mapPixels(page, VECTOR_STROKE, 30), { timeout: 20000 }).toBeGreaterThan(500);
        });
    });
});
