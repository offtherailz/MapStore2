import { test, expect, describeIfFeature, fromScenario, COUNTER_CHECK } from './fixtures.js';
import { hasFeature, getServiceUrl } from './config.js';
import { login } from './helpers/auth.js';
import { moveAwayFromTooltips, openAppTarget } from './helpers/navigation.js';
import { fixtureLayer, fixtureTableLayer, mapConfig, openMapViewer, openLayersDrawer, selectLayerNode, layerToolbarButton, scaleDenominator, FIXTURE_LAYER_NAME, FIXTURE_LAYER_TITLE } from './helpers/map.js';
import { viewerContextPayload } from './helpers/content.js';
import { countColor, findShapes } from './helpers/pixels.js';

/** Fill of the default GeoServer point style of e2e_points: one square per city. */
const POINT_FILL = '#ff0000';

/** Default graticule of an OpenLayers map: dotted orange lines, labels in black. */
const GRID_LINE = '#ff8519';
const GRID_LABEL = '#000000';
/** Pixels of the map viewer close to GRID_LINE with no graticule drawn: map controls. */
const GRID_HIDDEN = 50;

/** Scale denominator below which the map shows a single city. */
const CITY_SCALE = 150000;

const GRATICULE = { id: 'e2e_graticule', type: 'graticule', title: 'E2E graticule', visibility: true, labels: true, frame: true };

/**
 * Pixel probes of the graticule of the open map viewer, whose background is hidden: the
 * pixels of the grid lines over the whole map, the black pixels of the x axis labels in
 * the band along the bottom edge, those of the y axis labels in the strip between the
 * frame of the grid and the right toolbar, which covers the rest of them, and a toggle of
 * the layer visibility in the table of contents.
 */
async function graticuleProbe(page) {
    const viewport = page.locator('.ol-viewport');
    const box = await viewport.boundingBox();
    const bottomBand = { x: box.x + 60, y: box.y + box.height - 20, width: box.width - 280, height: 18 };
    const toolbar = await page.locator('#mapstore-sidebar-menu-container').boundingBox();
    const rightStrip = { x: toolbar.x - 18, y: box.y + 50, width: 18, height: box.height - 80 };
    await openLayersDrawer(page);
    const visibility = page.locator('.ms-node-layer').filter({ hasText: GRATICULE.title }).locator('.ms-visibility-check');

    return {
        grid: async() => countColor(await viewport.screenshot({ mask: [page.locator('.ms-side-panel, [class*="drawer"]')], maskColor: '#ff00ff' }), GRID_LINE, 60),
        xLabels: async() => countColor(await page.screenshot({ clip: bottomBand }), GRID_LABEL, 80),
        yLabels: async() => countColor(await page.screenshot({ clip: rightStrip }), GRID_LABEL, 80),
        toggle: () => visibility.click()
    };
}

const background = () => fixtureLayer({ id: 'e2e_background', title: 'E2E background', group: 'background', search: undefined, visibility: false });

/** Reads the ISO metadata linked by e2e_points (see profiles/geoserver/seed-geoserver.sh). */
const METADATA_OPTIONS = {
    xmlNamespaces: { gmd: 'http://www.isotc211.org/2005/gmd', gco: 'http://www.isotc211.org/2005/gco' },
    extractors: [{
        properties: {
            title: '/gmd:MD_Metadata/gmd:identificationInfo/gmd:MD_DataIdentification/gmd:citation/gmd:CI_Citation/gmd:title/gco:CharacterString',
            'abstract': '/gmd:MD_Metadata/gmd:identificationInfo/gmd:MD_DataIdentification/gmd:abstract/gco:CharacterString'
        }
    }]
};

/**
 * Adds the fixture layer from the WMTS of the tile cache of GeoServer and identifies Rome.
 *
 * @param {object} expected `format`: FORMAT parameter of the GetFeatureInfo request, `null` when it has none
 */
async function wmtsFeatureInfo(page, data, expected) {
    const map = await data.map({ data: mapConfig([]) });
    const catalog = page.locator('.ms-catalog-panel');
    const identify = page.locator('#identify-container');
    let featureInfo;

    await test.step('Open a new map', () => openMapViewer(page, map.id));

    await test.step('Add the WMTS of the tile cache of GeoServer as a Catalog', async() => {
        await page.locator('button.ms-drawer-menu-button:has(.glyphicon-1-layer)').click();
        await moveAwayFromTooltips(page);
        await page.locator('button.toc-toolbar-button:has(.glyphicon-add-layer)').click();
        await expect(catalog).toBeVisible({ timeout: 15000 });
        await catalog.locator('.ms-catalog-service-btn:has(.glyphicon-plus)').click();
        await catalog.locator('select').first().selectOption({ label: 'WMTS' });
        await catalog.getByRole('textbox').nth(0).fill('E2E WMTS');
        await catalog.getByRole('textbox').nth(1).fill(`${getServiceUrl('geoserver')}/gwc/service/wmts`);
        await catalog.getByRole('button', { name: 'Save' }).click();
        await expect(catalog.locator('.Select-value-label').first()).toHaveText('E2E WMTS');
    });

    await test.step('Add a layer on map', async() => {
        await catalog.getByRole('textbox', { name: 'Search' }).fill(FIXTURE_LAYER_NAME);
        await page.keyboard.press('Enter');
        const record = catalog.locator('.ms-catalog-card').filter({ has: page.getByText(FIXTURE_LAYER_NAME, { exact: true }) });
        await expect(record).toHaveCount(1, { timeout: 20000 });
        const tile = page.waitForResponse((response) => /gwc\/service\/wmts/i.test(response.url()) && /GetTile/i.test(response.url()) && response.ok(), { timeout: 30000 });
        await record.locator('button:has(.glyphicon-plus)').first().click();
        await expect(page.locator('.ms-node-layer').filter({ hasText: FIXTURE_LAYER_TITLE })).toBeVisible({ timeout: 15000 });
        await tile;
        await catalog.locator('button:has(.glyphicon-1-close)').first().click();
        await page.getByRole('navigation').locator('button:has(.glyphicon-1-close)').first().click();
    });

    await test.step('Click a feature on map', async() => {
        // The map shows the five cities as red squares: from the north, Rome is the fourth.
        const viewport = page.locator('.ol-viewport');
        let cities = [];
        await expect.poll(async() => {
            cities = findShapes(await viewport.screenshot(), POINT_FILL).sort((first, second) => first.y - second.y);

            return cities.length;
        }, { timeout: 20000 }).toBe(5);
        const box = await viewport.boundingBox();
        const response = page.waitForResponse((r) => /request=GetFeatureInfo/i.test(r.url()), { timeout: 20000 });
        await page.mouse.click(box.x + cities[3].x, box.y + cities[3].y);
        featureInfo = await response;
    });

    await test.step(`Check: the WMTS GetFeatureInfo request has the FORMAT ${expected.format} and is answered`, async() => {
        const params = new URL(featureInfo.url()).searchParams;
        expect(params.get('service')).toBe('WMTS');
        expect(params.get('layer')).toBe(FIXTURE_LAYER_NAME);
        expect(params.get('format')).toBe(expected.format);
        expect(featureInfo.status()).toBe(200);
    });

    await test.step('Check: the GFI opens on Rome and no error occurs', async() => {
        await expect(identify).toHaveClass(/identify-active/, { timeout: 20000 });
        await expect(identify.getByText('Roma').first()).toBeVisible({ timeout: 20000 });
        await expect(page.locator('.notification-error')).toHaveCount(0);
    });
}

describeIfFeature('geoserverIntegration', 'Interoperability', () => {
    test.beforeEach(async({ page }) => {
        test.skip(!hasFeature('geoserverDb'), 'Requires feature geoserverDb');
        await login(page);
    });

    test('The metadata linked by the WMS capabilities are shown for the layer', fromScenario('Interoperability — Show metadata URL (@GH-9030)'), async({ page, data }) => {
        const payload = await viewerContextPayload(page, {
            layers: [background(), fixtureLayer(), fixtureTableLayer('e2e_edit')],
            plugins: [{ name: 'MetadataInfo', cfg: { metadataOptions: METADATA_OPTIONS } }]
        });
        const context = await data.context({ data: payload });
        const modal = page.locator('.modal-dialog-container').filter({ hasText: 'Layer metadata' });

        await openAppTarget(page, `#/context/${context.name}`);
        await openLayersDrawer(page);

        const metadataUrl = `${getServiceUrl('geoserver')}/www/e2e/e2e_points_metadata.xml`;

        await test.step('Select a layer with an ISO metadata link and click Metadata: the document is requested and shown', async() => {
            const metadata = page.waitForRequest((r) => r.url().includes('e2e_points_metadata.xml'));
            await selectLayerNode(page, FIXTURE_LAYER_TITLE);
            await layerToolbarButton(page, 'info-sign').click();
            await metadata;
            await expect(modal.getByText('E2E cities metadata')).toBeVisible({ timeout: 15000 });
            await expect(modal.getByText('Italian cities used by the E2E suites')).toBeVisible();
            await expect(modal.getByText('Metadata URL')).toBeVisible();
        });

        await test.step('Click on the Metadata URL: the document opens in a new page', async() => {
            const link = modal.getByRole('link', { name: metadataUrl });
            await expect(link).toHaveAttribute('target', '_blank');
            // GeoServer serves the document as an attachment, so the new page stays blank
            // and the document arrives as the answer to its navigation.
            const opened = page.context().waitForEvent('page');
            const navigation = page.context().waitForEvent('response', (r) => r.url() === metadataUrl && r.request().isNavigationRequest());
            await link.click();
            const popup = await opened;
            const response = await navigation;
            expect(response.request().frame().page()).toBe(popup);
            expect(response.status()).toBe(200);
            expect(response.headers()['content-disposition']).toBe('attachment; filename="e2e_points_metadata.xml"');
            await popup.close();
            await modal.locator('button:has(.glyphicon-1-close)').first().click();
            await expect(modal).toHaveCount(0);
        });

        await test.step('A layer without metadata links shows neither a Metadata URL nor the document of the other layer', async() => {
            await selectLayerNode(page, 'e2e_edit');
            await layerToolbarButton(page, 'info-sign').click();
            await expect(modal).toBeVisible({ timeout: 15000 });
            await expect(modal.getByText('Metadata URL')).toHaveCount(0);
            await expect(modal.getByText('E2E cities metadata')).toHaveCount(0);
        });
    });

    test('Cesium requests the WMS layers in version 1.1.1', fromScenario('Interoperability — Cesium and WMS requests to version 1.1.1 (@GH-10592)'), async({ page, data }) => {
        test.skip(!hasFeature('cesium'), 'Requires feature cesium');
        const map = await data.map({ data: mapConfig([background(), fixtureLayer()]) });

        const errors = page.locator('.notification-error, .alert-danger').filter({ visible: true });
        const cities = async() => findShapes(await page.locator('.cesium-widget').screenshot(), POINT_FILL).length;

        await openMapViewer(page, map.id);

        await test.step('Click on 3D: the layer is requested with WMS 1.1.1', async() => {
            const getMap = page.waitForResponse((r) => /request=GetMap/i.test(r.url()) && /version=1\.1\.1/i.test(r.url()));
            await page.locator('button:has(.glyphicon-3d)').click();
            await expect(page.locator('.cesium-widget canvas')).toBeVisible({ timeout: 30000 });
            const response = await getMap;
            expect(response.status()).toBe(200);
            expect(response.headers()['content-type']).toMatch(/^image\//);
        });

        await test.step('No error occurs and the five cities of the layer are drawn on the globe', async() => {
            await expect.poll(cities, { timeout: 30000 }).toBe(5);
            await expect(errors).toHaveCount(0);
        });

        await test.step('Hiding the layer removes the cities from the globe', async() => {
            await openLayersDrawer(page);
            await page.locator('.ms-node-layer').filter({ hasText: FIXTURE_LAYER_TITLE }).locator('.ms-visibility-check').click();
            await expect.poll(cities, { timeout: 15000 }).toBe(0);
        });
    });

    test('A graticule layer draws a grid with axis labels that follows the map', fromScenario('Maps — Graticule on map viewer'), async({ page, data }) => {
        const map = await data.map({ data: mapConfig([background(), GRATICULE]) });

        await openMapViewer(page, map.id);
        const { grid, xLabels, yLabels, toggle } = await graticuleProbe(page);

        await test.step('The graticule is visible on the map viewer, with the labels of the x and y axes', async() => {
            await expect.poll(grid, { timeout: 15000 }).toBeGreaterThan(1000);
            await expect.poll(xLabels).toBeGreaterThan(100);
            await expect.poll(yLabels).toBeGreaterThan(40);
            await toggle();
            await expect.poll(grid).toBeLessThan(GRID_HIDDEN);
            await expect.poll(xLabels).toBe(0);
            await expect.poll(yLabels).toBe(0);
            await toggle();
            await expect.poll(grid, { timeout: 15000 }).toBeGreaterThan(1000);
        });

        await test.step('Zoom in to a single city and move the map: the grid and its labels are drawn again for the new view', async() => {
            const before = await page.locator('.ol-viewport').screenshot();
            await page.mouse.move(640, 360);
            // Down to the scale of a single city.
            await expect(async() => {
                await page.mouse.wheel(0, -400);
                expect(await scaleDenominator(page)).toBeLessThan(CITY_SCALE);
            }).toPass({ timeout: 20000 });
            await page.mouse.down();
            await page.mouse.move(790, 440, { steps: 5 });
            await page.mouse.up();
            await expect.poll(async() => Buffer.compare(await page.locator('.ol-viewport').screenshot(), before) !== 0).toBe(true);
            await expect.poll(grid, { timeout: 15000 }).toBeGreaterThan(1000);
            await expect.poll(xLabels).toBeGreaterThan(100);
            await expect.poll(yLabels).toBeGreaterThan(40);
            await toggle();
            await expect.poll(grid).toBeLessThan(GRID_HIDDEN);
            await toggle();
            await expect.poll(grid, { timeout: 15000 }).toBeGreaterThan(1000);
        });
    });

    test('The graticule stays visible when the map is zoomed out to its maximum extent', fromScenario('Maps — Graticule on map viewer'), async({ page, data }) => {
        // At the minimum zoom of a Web Mercator map the graticule is not drawn at all:
        // getInterval (utils/grids/MapGridsUtils.js) picks the largest interval whose cell is
        // wider than targetSize (100 px), but the metric intervals stop at 10,000,000 m, less
        // than the 15,600,000 m 100 px span at zoom 0, so it returns -1 and no line is created.
        test.fail();
        const map = await data.map({ data: mapConfig([background(), GRATICULE]) });

        await openMapViewer(page, map.id);
        const { grid } = await graticuleProbe(page);
        await expect.poll(grid, { timeout: 15000 }).toBeGreaterThan(1000);

        await test.step('Zoom out the map up to the maximum extent', async() => {
            // The button is disabled through a class once the minimum zoom is reached.
            const zoomOut = page.locator('#zoomout-btn');
            await expect(async() => {
                if (!/\bdisabled\b/.test(await zoomOut.getAttribute('class') ?? '')) {
                    await zoomOut.click();
                }
                await expect(zoomOut).toHaveClass(/\bdisabled\b/, { timeout: 1000 });
            }).toPass({ timeout: 20000 });
        });

        await test.step('The graticule is still visible', async() => {
            await expect.poll(grid, { timeout: 15000 }).toBeGreaterThan(1000);
        });
    });

    test('WMTS GetFeatureInfo requests carry the FORMAT parameter and open the identify panel', fromScenario('Interoperability — FORMAT parameter to WMTS GetFeatureInfo requests'), ({ page, data }) =>
        wmtsFeatureInfo(page, data, { format: 'image/png' }));

    test.fail('Counter-check: WMTS GetFeatureInfo requests sent without the FORMAT parameter', COUNTER_CHECK, ({ page, data }) =>
        wmtsFeatureInfo(page, data, { format: null }));
});
