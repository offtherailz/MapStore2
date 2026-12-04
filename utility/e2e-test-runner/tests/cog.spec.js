import { test, expect, describeIfFeature, fromScenario } from './fixtures.js';
import { hasFeature } from './config.js';
import { login, ensureSignedIn } from './helpers/auth.js';
import { openAppTarget } from './helpers/navigation.js';
import { openMapViewer, openLayersDrawer, selectLayerNode, layerToolbarButton, scaleDenominator } from './helpers/map.js';
import { viewerContextPayload } from './helpers/content.js';
import { saveFromViewer } from './helpers/details.js';
import { routeLocalConfig } from './helpers/localConfig.js';
import { countColor, decodePng, findShapes } from './helpers/pixels.js';

const WWW = new URL('/e2e-www/', process.env.BASE_URL ?? 'http://localhost:8081/').href;

/**
 * Cloud Optimized GeoTIFF served by the proxy of the stack: 256x256 pixels of three Byte
 * bands in EPSG:3857, over longitude 10..11 and latitude 43..44. Band 1 is the column of
 * the pixel, band 2 its row, band 3 a checkerboard of 30 and 230 in cells of 64 pixels.
 */
const COG_URL = `${WWW}e2e_cog.tif`;
const COG_TITLE = 'e2e_cog';
const COG_EXTENT = [1113195, 5311972, 1224514, 5465442];
const COG_PIXEL_SIZE = [434.83984375, 599.4921875];

/** FlatGeobuf copy of the fixture points, served next to the COG. */
const FGB_URL = `${WWW}e2e_points.fgb`;

/** Pixel of the COG the maps of this suite are centred on, and its value in each band. */
const SAMPLE = { column: 76, row: 40, bands: [76, 40, 230] };

/** Corner of the COG where bands 1 and 2 are at their maximum and band 3 is 30. */
const YELLOW = '#ffff1e';

/** Colour of the default highlight of the identified feature. */
const HIGHLIGHT = '#3388ff';

/** Colour of the outline of the points of a vector layer with no style of its own. */
const POINT_STROKE = '#3075e9';

const SERVICE_TYPES = [{ name: 'csw', label: 'CSW' }, { name: 'wms', label: 'WMS' }];

/** COG layer, as the catalog adds it with the metadata of the file. */
function cogLayer(overrides = {}) {
    const [minx, miny, maxx, maxy] = COG_EXTENT;

    return {
        id: 'e2e_cog',
        type: 'cog',
        name: COG_TITLE,
        title: COG_TITLE,
        url: COG_URL,
        visibility: true,
        bbox: { crs: 'EPSG:3857', bounds: { minx, miny, maxx, maxy } },
        sources: [{ url: COG_URL, nodata: 0 }],
        sourceMetadata: {
            crs: 'EPSG:3857',
            extent: COG_EXTENT,
            width: 256,
            height: 256,
            tileWidth: 128,
            tileHeight: 128,
            origin: [minx, maxy, 0],
            resolution: [COG_PIXEL_SIZE[0], -COG_PIXEL_SIZE[1], 0],
            samples: 3,
            fileDirectory: { PhotometricInterpretation: 2 }
        },
        ...overrides
    };
}

/**
 * Map centred on the centre of the sample pixel. From zoom 10 on the full resolution of the
 * file is drawn, and at zoom 12 one of its pixels covers about 11x16 pixels of the screen.
 */
function cogMap(layers = [cogLayer()], zoom = 12) {
    const center = {
        x: COG_EXTENT[0] + (SAMPLE.column + 0.5) * COG_PIXEL_SIZE[0],
        y: COG_EXTENT[3] - (SAMPLE.row + 0.5) * COG_PIXEL_SIZE[1],
        crs: 'EPSG:3857'
    };

    return { version: 2, map: { projection: 'EPSG:900913', center, zoom, layers } };
}

/** Identify panel; it carries `identify-active` while it is open. */
const identifyPanel = (page) => page.locator('#identify-container');

/** Centre of the map, in page coordinates: the panels open over the map leave it uncovered. */
async function mapCenter(page) {
    const box = await page.locator('.ol-viewport, .cesium-widget').first().boundingBox();

    return [box.x + box.width / 2, box.y + box.height / 2];
}

/** Colour drawn at the centre of the map, as [red, green, blue]. */
async function centerColor(page) {
    const [x, y] = await mapCenter(page);
    const { channels, pixels } = decodePng(await page.screenshot({ clip: { x: Math.round(x) - 1, y: Math.round(y) - 1, width: 3, height: 3 } }));

    // The middle one of the 3x3 pixels.
    return Array.from(pixels.slice(4 * channels, 4 * channels + 3));
}

/**
 * Waits for the centre of the map to be drawn in a colour. A band value is drawn as it is,
 * but for the rounding of the renderer.
 *
 * @param {number[]} color [red, green, blue]
 */
async function expectCenterColor(page, color) {
    await expect.poll(async() => {
        const drawn = await centerColor(page);

        return Math.max(...drawn.map((value, channel) => Math.abs(value - color[channel]))) <= 4 ? color : drawn;
    }, { timeout: 30000, message: `centre of the map drawn in rgb(${color})` }).toEqual(color);
}

/**
 * Number of pixels of the 2D map drawn in a colour. Nothing is masked: the container of a
 * panel, as the one of identify, can span the whole map.
 *
 * @param {string} color hex colour
 * @param {number} [tolerance] maximum difference per channel
 */
async function mapPixels(page, color, tolerance) {
    return countColor(await page.locator('.ol-viewport').screenshot(), color, tolerance);
}

/** Cities of the FlatGeobuf file that are less than 250 km from the COG, as [longitude, latitude]. */
const CITIES = { Firenze: [11.2558, 43.7696], Genova: [8.9463, 44.4056] };

/**
 * Cities drawn as points on the map of `cogMap`, once at a zoom level: the ones with the
 * outline of a point within 4 pixels of where the map has their coordinates.
 */
async function drawnCities(page, zoom) {
    const mercator = ([lon, lat]) => [6378137 * lon * Math.PI / 180, 6378137 * Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360))];
    const resolution = 2 * Math.PI * 6378137 / 256 / 2 ** zoom;
    const { center } = cogMap().map;
    const viewport = page.locator('.ol-viewport');
    const { width, height } = await viewport.boundingBox();
    const shapes = findShapes(await viewport.screenshot(), POINT_STROKE);

    return Object.keys(CITIES).filter((city) => {
        const [x, y] = mercator(CITIES[city]);
        const [left, top] = [width / 2 + (x - center.x) / resolution, height / 2 - (y - center.y) / resolution];

        return shapes.some((shape) => Math.hypot(shape.x - left, shape.y - top) <= 4);
    });
}

/** Zooms the map by picking a scale in the footer of the viewer. */
async function selectScale(page, denominator) {
    await page.locator('#mapstore-scalebox select').selectOption({ label: `1 : ${denominator}` });
    await expect.poll(() => scaleDenominator(page)).toBe(denominator);
}

/** The band values of the sample pixel, as the identify panel lists them. */
const SAMPLE_INFO = new RegExp(SAMPLE.bands.map((value, index) => `band ${index + 1}\\s*${value}`).join('\\s*'));

/** Requests of the COG file, recorded from now on. */
function recordCogRequests(page) {
    const urls = [];
    page.on('request', (request) => {
        if (request.url().startsWith(COG_URL)) {
            urls.push(request.url());
        }
    });

    return urls;
}

/** Band editor of the style tab of a COG layer. */
const bandEditor = (page) => page.locator('.ms-style-band-container');
const bandSwitch = (page) => bandEditor(page).locator('.enable-band input[type="checkbox"]');

/** @param {string} label 'Red channel', 'Green channel', 'Blue channel', 'Min' or 'Max' */
const bandField = (page, label) => bandEditor(page).locator('.ms-symbolizer-field').filter({ hasText: label });

async function openBandEditor(page) {
    await openLayersDrawer(page);
    await selectLayerNode(page, COG_TITLE);
    await layerToolbarButton(page, 'wrench').click();
    await page.locator('a:has(.glyphicon-dropper)').filter({ visible: true }).first().click();
    await expect(bandEditor(page)).toBeVisible({ timeout: 20000 });
}

async function enableBandStyling(page) {
    await expect(bandSwitch(page)).not.toBeChecked();
    // The checkbox of the switch is hidden under its slider.
    await bandEditor(page).locator('.enable-band .m-slider').click();
    await expect(bandSwitch(page)).toBeChecked();
}

/** @param {string} channel 'Red channel', 'Green channel' or 'Blue channel' */
async function pickBand(page, channel, band) {
    await bandField(page, channel).locator('.Select-control').click();
    await page.locator('.Select-option').filter({ hasText: band }).click();
    await expect(bandField(page, channel).locator('.Select-value-label')).toHaveText(band);
}

async function switchTo3D(page) {
    await page.locator('button:has(.glyphicon-3d)').click();
    await expect(page.locator('.cesium-widget canvas')).toBeVisible({ timeout: 30000 });
}

async function openMapSettings(page) {
    await page.locator('#mapstore-sidebar button:has(.glyphicon-cog), button.btn-tray:has(.glyphicon-cog)').first().click();
    await expect(page.getByRole('dialog').filter({ hasText: 'Map settings' })).toBeVisible();
}

// The COG file is served by the proxy of the geoserver profile.
describeIfFeature('sampleFiles', 'COG layers', () => {
    test.beforeEach(async({ page }) => {
        await login(page);
    });

    test('A COG file is added as a service, zoomed to and not loaded while hidden', fromScenario('Maps/Options/Catalog — COG service and Zoom to layer option'), async({ page, api, data }) => {
        const catalog = page.locator('.ms-catalog-panel');
        const serviceType = catalog.locator('select').first();
        const node = page.locator('.ms-node-layer').filter({ hasText: COG_TITLE });

        async function openNewService(serviceTypes) {
            const context = await data.context({ data: await viewerContextPayload(page, { cfg: { Catalog: { serviceTypes } } }) });

            await openAppTarget(page, `#/context/${context.name}`);
            await page.locator('button:has(.glyphicon-folder-open)').first().click();
            await expect(catalog).toBeVisible({ timeout: 20000 });
            await catalog.locator('.ms-catalog-service-btn:has(.glyphicon-plus)').click();
            await expect(serviceType).toBeVisible();
        }

        await test.step('Without the COG type in the catalog configuration, the service type is not offered', async() => {
            await openNewService(SERVICE_TYPES);
            await expect(serviceType.locator('option')).toHaveText(['CSW', 'WMS']);
        });

        await test.step('With the COG type configured, fill the URL of the file and a title', async() => {
            await openNewService([...SERVICE_TYPES, { name: 'cog', label: 'COG' }]);
            await expect(serviceType.locator('option')).toHaveText(['CSW', 'WMS', 'COG']);
            await serviceType.selectOption({ label: 'COG' });
            await catalog.getByRole('textbox').nth(0).fill('E2E COG');
            await catalog.getByRole('textbox').nth(1).fill(COG_URL);
        });

        await test.step('Expand the advanced settings: the metadata of the file are downloaded by default', async() => {
            await catalog.getByText('Advanced settings').locator('xpath=ancestor::*[.//button][1]').locator('button').first().click();
            await expect(catalog.getByRole('checkbox', { name: /Download file metadata on save/ })).toBeChecked();
        });

        await test.step('Save and search: the file is read and listed as a record', async() => {
            const read = page.waitForResponse((response) => response.url() === COG_URL && response.status() === 206);
            await catalog.getByRole('button', { name: 'Save' }).click();
            await read;
            await expect(catalog.locator('.Select-value-label').first()).toHaveText('E2E COG');
            await catalog.locator('.ms-resources-search-field button:has(.glyphicon-search)').click();
            await expect(catalog.locator('.ms-catalog-card')).toHaveCount(1);
            await expect(catalog.locator('.ms-catalog-card')).toContainText(COG_TITLE);
        });

        /** Yellow pixels of the image when the map frames the file. */
        let framed;
        await test.step('Click on + of the record: the layer is added and the map zooms to it', async() => {
            await expect.poll(() => scaleDenominator(page)).toBe(18489335);
            expect(await mapPixels(page, YELLOW)).toBe(0);
            await catalog.locator('.ms-catalog-card').locator('button:has(.glyphicon-plus)').first().click();
            await expect(node).toBeVisible({ timeout: 15000 });
            // Zoom level 9 frames the extent of the file, one degree wide.
            await expect.poll(() => scaleDenominator(page)).toBe(1155583);
            await expect.poll(() => mapPixels(page, YELLOW), { timeout: 20000 }).toBeGreaterThan(2000);
            framed = await mapPixels(page, YELLOW);
        });

        await test.step('Select the layer and, from another zoom, click on Zoom to layer: the map frames the file again', async() => {
            await catalog.locator('button:has(.glyphicon-1-close)').first().click();
            await openLayersDrawer(page);
            await selectLayerNode(page, COG_TITLE);
            // At zoom level 5 the whole image is a few pixels.
            await selectScale(page, 18489335);
            await expect.poll(() => mapPixels(page, YELLOW)).toBeLessThan(100);
            await layerToolbarButton(page, 'zoom-to').click();
            await expect.poll(() => scaleDenominator(page)).toBe(1155583);
            await expect.poll(() => mapPixels(page, YELLOW), { timeout: 20000 }).toBe(framed);
        });

        await test.step('Hide the layer and save the map', async() => {
            await node.locator('.ms-visibility-check').click();
            await expect(node.locator('.ms-visibility-check')).not.toHaveClass(/active/);
            await expect.poll(() => mapPixels(page, YELLOW)).toBe(0);

            const name = data.name('map');
            await page.locator('.ms-brand-navbar button:has(.glyphicon-floppy-open)').click();
            await page.getByRole('dialog').getByRole('textbox').fill(name);
            await page.getByRole('button', { name: 'Create' }).click();
            await expect(page).toHaveURL(/#\/context\/[^/]+\/\d+/, { timeout: 20000 });
            const [resource] = await api.findResources('MAP', name);
            expect(resource, `map ${name} found through the API`).toBeTruthy();
            data.track({ id: resource.id, name, category: 'MAP' });
            const saved = await api.getData(resource.id);
            expect(saved.map.layers.find(({ type }) => type === 'cog')).toMatchObject({ url: COG_URL, visibility: false, sources: [{ url: COG_URL }] });
        });

        await test.step('Open the saved map: the file is not requested until the layer is shown', async() => {
            const requests = recordCogRequests(page);
            await page.reload();
            await ensureSignedIn(page);
            await openLayersDrawer(page);
            await expect(node.locator('.ms-visibility-check')).not.toHaveClass(/active/);
            await page.waitForLoadState('networkidle');
            expect(requests).toEqual([]);

            await node.locator('.ms-visibility-check').click();
            await expect.poll(() => requests.length).toBeGreaterThan(0);
            await expect.poll(() => mapPixels(page, YELLOW), { timeout: 20000 }).toBeGreaterThan(2000);
        });
    });

    test('Identify shows the band values of the clicked pixel of a COG', fromScenario('Maps/Options/Get_Feature_Info — GFI for COG layer'), async({ page, data }) => {
        const map = await data.map({ data: cogMap() });
        const panel = identifyPanel(page);
        const highlight = panel.locator('button:has(.glyphicon-map-filter)');
        /** Pixels of the map in the highlight colour. */
        const highlighted = () => mapPixels(page, HIGHLIGHT, 10);

        await openMapViewer(page, map.id);
        await expectCenterColor(page, SAMPLE.bands);

        await test.step('Click a pixel: the identify panel lists its value in each band', async() => {
            await page.mouse.click(...await mapCenter(page));
            await expect(panel).toHaveClass(/identify-active/, { timeout: 20000 });
            await expect(panel.locator('#identify-layer-select .Select-value-label')).toHaveText(COG_TITLE);
            await expect(panel).toContainText(SAMPLE_INFO);
        });

        await test.step('Click on Highlight feature: the point is highlighted on the map', async() => {
            expect(await highlighted()).toBe(0);
            await highlight.click();
            await expect(highlight).toHaveClass(/btn-success/);
            await expect.poll(highlighted).toBeGreaterThan(40);
        });

        await test.step('Click on Zoom to feature: the map zooms in on the point', async() => {
            await expect.poll(() => scaleDenominator(page)).toBe(144448);
            await panel.locator('button:has(.glyphicon-zoom-to)').click();
            // The closest zoom level of the map, 21.
            await expect.poll(() => scaleDenominator(page)).toBe(282);
            // The point is still on the map, highlighted.
            await expect.poll(highlighted).toBeGreaterThan(40);
            await expect(panel).toContainText(SAMPLE_INFO);
        });
    });

    test('Hover identify shows the band values of a COG in a popup', fromScenario('Maps/Options/Get_Feature_Info — GFI for COG layer'), async({ page, data }) => {
        // The popup says that there is no information for the point: a click hands the
        // picked pixels over as `intersectedPixelsPromise`, the only property the identify
        // of COG layers reads (utils/mapinfo/cog.js), while the mouse move event of
        // components/map/openlayers/Map.jsx still carries them as `intersectedPixels`.
        test.fail();
        const map = await data.map({ data: cogMap() });
        const popup = page.locator('.ms-map-popup');

        await openMapViewer(page, map.id);
        await expectCenterColor(page, SAMPLE.bands);
        await openMapSettings(page);
        await page.locator('select').filter({ has: page.locator('option', { hasText: 'Hover' }) }).selectOption('hover');
        await page.getByRole('dialog').filter({ hasText: 'Map settings' }).locator('button:has(.glyphicon-1-close)').first().click();

        const [x, y] = await mapCenter(page);
        await page.mouse.move(x - 40, y - 30);
        await page.mouse.move(x, y, { steps: 5 });
        await expect(popup).toBeVisible({ timeout: 20000 });
        await expect(popup).toContainText(SAMPLE_INFO, { timeout: 5000 });
    });

    test('The bands and the value range of a COG are styled', fromScenario('Maps/TOC/Layer_style — COG layers style'), async({ page, api, data }) => {
        const map = await data.map({ data: cogMap() });
        const [, row, checker] = SAMPLE.bands;
        const channels = bandEditor(page).locator('.Select');

        await openMapViewer(page, map.id);
        await expectCenterColor(page, SAMPLE.bands);

        await test.step('Open the style tab of the layer: band styling is off', async() => {
            await openBandEditor(page);
            await expect(bandSwitch(page)).not.toBeChecked();
            await expect(channels.locator('.Select-value-label')).toHaveText(['Band 1', 'Band 2', 'Band 3']);
            await expect(bandEditor(page).locator('.Select.is-disabled')).toHaveCount(3);
        });

        await test.step('Enable band styling: the channels can be changed', async() => {
            await enableBandStyling(page);
            await expect(bandEditor(page).locator('.Select.is-disabled')).toHaveCount(0);
            await expectCenterColor(page, SAMPLE.bands);
        });

        await test.step('Draw band 3 in the red channel: the colour on the map follows', async() => {
            await pickBand(page, 'Red channel', 'Band 3');
            await expectCenterColor(page, [checker, row, checker]);
        });

        await test.step('Set Min and Max: the values are stretched between them', async() => {
            const stretch = (value, min, max) => Math.round(255 * Math.min(1, Math.max(0, (value - min) / (max - min))));

            // Each field is applied on its own, after the typing is over.
            await bandField(page, 'Min').locator('input').fill('20');
            await expectCenterColor(page, [stretch(checker, 20, 255), stretch(row, 20, 255), stretch(checker, 20, 255)]);
            await bandField(page, 'Max').locator('input').fill('80');
            await expectCenterColor(page, [stretch(checker, 20, 80), stretch(row, 20, 80), stretch(checker, 20, 80)]);
        });

        await test.step('Click on X: the layer keeps the style, and the map saves it', async() => {
            await page.locator('.ms-side-panel').filter({ has: bandEditor(page) }).locator('button:has(.glyphicon-1-close)').first().click();
            await expect(bandEditor(page)).toHaveCount(0);
            await expectCenterColor(page, [255, 85, 255]);

            await saveFromViewer(page);
            const saved = (await api.getData(map.id)).map.layers.find(({ type }) => type === 'cog');
            expect(saved.style).toEqual({ format: 'openlayers', body: { color: ['array', ['band', 3], ['band', 2], ['band', 3], ['band', 4]] } });
            expect(saved.sources).toMatchObject([{ url: COG_URL, min: '20', max: '80' }]);
        });
    });

    test('The requests of COG and FlatGeobuf files carry the configured parameters', fromScenario('Maps/Options/Catalog — COG and FlatGeobuf layers params for protected storage'), async({ page, data }) => {
        const COG_SIGNATURE = '574XQctJduYVZLpxS5I3yHBaMHFIIuCbYQZ1sXpr7iA=';
        const FGB_SIGNATURE = 'm7ESsEudYbnzjGW3cD7fZNwNolPKzBbEDc2Y3tXrjEI=';
        const flatgeobuf = { id: 'e2e_fgb', type: 'flatgeobuf', url: FGB_URL, name: 'e2e_points', title: 'e2e_points', visibility: false };
        const map = await data.map({ data: cogMap([cogLayer({ visibility: false }), flatgeobuf]) });
        const visibility = (title) => page.locator('.ms-node-layer').filter({ hasText: title }).locator('.ms-visibility-check');
        /** Resolves with the first range of the file read with the given signature. */
        const signedRead = (url, signature) => page.waitForResponse((response) => response.url().startsWith(url)
            && new URL(response.url()).searchParams.get('sig') === signature && response.status() === 206);
        /** Zoom level of the scale 1:2311167, where two cities of the file are on the map. */
        const ZOOM = 8;
        const requests = [];
        page.on('request', (request) => {
            if ([COG_URL, FGB_URL].some((url) => request.url().startsWith(url))) {
                requests.push(request.url());
            }
        });

        await test.step('Add to localConfig.json a rule with a parameter for each file', async() => {
            await routeLocalConfig(page, (config) => ({
                ...config,
                requestsConfigurationRules: [
                    ...config.requestsConfigurationRules ?? [],
                    { urlPattern: '.*/e2e-www/e2e_cog\\.tif.*', params: { sig: COG_SIGNATURE } },
                    { urlPattern: '.*/e2e-www/e2e_points\\.fgb.*', params: { sig: FGB_SIGNATURE } }
                ]
            }));
            await page.reload();
            await ensureSignedIn(page);
        });

        await test.step('Open a map with both layers hidden', async() => {
            await openMapViewer(page, map.id);
            await openLayersDrawer(page);
            await expect(visibility(COG_TITLE)).not.toHaveClass(/active/);
            await expect(visibility('e2e_points')).not.toHaveClass(/active/);
            expect(requests).toEqual([]);
        });

        await test.step('Show the COG layer: its file is read with the parameter of its rule', async() => {
            const read = signedRead(COG_URL, COG_SIGNATURE);
            await visibility(COG_TITLE).click();
            await read;
            await expectCenterColor(page, SAMPLE.bands);
            expect(requests.map((url) => new URL(url).searchParams.get('sig'))).toEqual(requests.map(() => COG_SIGNATURE));
        });

        await test.step('Show the FlatGeobuf layer: its file is read with the parameter of its rule', async() => {
            const read = signedRead(FGB_URL, FGB_SIGNATURE);
            await visibility('e2e_points').click();
            await read;
            const fgbRequests = requests.filter((url) => url.startsWith(FGB_URL));
            expect(fgbRequests.length).toBeGreaterThan(0);
            expect(fgbRequests.map((url) => new URL(url).searchParams.get('sig'))).toEqual(fgbRequests.map(() => FGB_SIGNATURE));
        });

        await test.step('Zoom out to the cities around the COG: the points of the FlatGeobuf file are drawn', async() => {
            const sent = requests.length;
            await selectScale(page, 2311167);
            await expect.poll(() => drawnCities(page, ZOOM), { timeout: 20000 }).toEqual(['Firenze', 'Genova']);
            // The features of the new extent are read with the parameter too.
            const extentRequests = requests.slice(sent).filter((url) => url.startsWith(FGB_URL));
            expect(extentRequests.length).toBeGreaterThan(0);
            expect(extentRequests.map((url) => new URL(url).searchParams.get('sig'))).toEqual(extentRequests.map(() => FGB_SIGNATURE));
            // The points are the ones of the layer: they leave the map with it.
            await visibility('e2e_points').click();
            await expect.poll(() => drawnCities(page, ZOOM)).toEqual([]);
        });
    });

    test.describe('in 3D', () => {
        test.beforeEach(() => {
            test.skip(!hasFeature('cesium'), 'Requires feature cesium');
        });

        /** Opens a map of the COG on the globe, where the full resolution of the file is drawn. */
        async function openGlobe(page, data) {
            const map = await data.map({ data: cogMap([cogLayer()], 10) });

            await openMapViewer(page, map.id);
            await switchTo3D(page);
            await expectCenterColor(page, SAMPLE.bands);
        }

        test('A COG is drawn, identified and styled on the globe', fromScenario('Maps/Options/Cesium — COG layer on 3D'), async({ page, data }) => {
            const panel = identifyPanel(page);

            await test.step('Click on 3D: the COG is drawn on the globe', async() => {
                await openGlobe(page, data);
            });

            await test.step('Click a pixel: the identify panel lists its value in each band', async() => {
                await page.mouse.click(...await mapCenter(page));
                await expect(panel).toHaveClass(/identify-active/, { timeout: 20000 });
                await expect(panel.locator('#identify-layer-select .Select-value-label')).toHaveText(COG_TITLE);
                await expect(panel).toContainText(SAMPLE_INFO);
                await panel.locator('button:has(.glyphicon-1-close)').first().click();
                await expect(panel).not.toHaveClass(/identify-active/);
            });

            await test.step('Open the style tab of the layer: band styling changes the globe', async() => {
                await openBandEditor(page);
                await enableBandStyling(page);
                await bandField(page, 'Max').locator('input').fill('80');
                // Values are stretched between 0 and 80.
                await expectCenterColor(page, SAMPLE.bands.map((value) => Math.min(255, Math.round(255 * value / 80))));
            });
        });

        test('Identify lists the band values of a COG once on the globe', fromScenario('Maps/Options/Cesium — COG layer on 3D'), async({ page, data }) => {
            // The values are listed twice: the globe holds two imagery layers of the same
            // COG layer, and the identify gets the pixel of each
            // (getIntersectedPixels in components/map/cesium/Map.jsx).
            test.fail();
            const panel = identifyPanel(page);

            await openGlobe(page, data);
            await page.mouse.click(...await mapCenter(page));
            await expect(panel).toContainText(SAMPLE_INFO, { timeout: 20000 });
            await expect(panel.getByText('band 1', { exact: true })).toHaveCount(1, { timeout: 5000 });
        });

        test('A band of a COG is drawn in two channels on the globe', fromScenario('Maps/Options/Cesium — COG layer on 3D'), async({ page, data }) => {
            // The globe keeps the previous colours and the console reports "There is already
            // a dataset registered with id 'band3'": the provider of
            // components/map/cesium/plugins/COGLayer.js cannot read a band for two channels.
            test.fail();
            const [, row, checker] = SAMPLE.bands;

            await openGlobe(page, data);
            await openBandEditor(page);
            await enableBandStyling(page);
            await pickBand(page, 'Red channel', 'Band 3');
            await expect.poll(() => centerColor(page), { timeout: 10000 }).toEqual([checker, row, checker]);
        });
    });
});
