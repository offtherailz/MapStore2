import { test, expect, describeIfFeature, fromScenario, COUNTER_CHECK } from './fixtures.js';
import { hasFeature, getServiceUrl } from './config.js';
import { login } from './helpers/auth.js';
import { moveAwayFromTooltips, openAppTarget } from './helpers/navigation.js';
import { FIXTURE_LAYER_NAME, FIXTURE_LAYER_TITLE, fixtureLayer, fixtureTableLayer, openMapViewer, openLayersDrawer, selectLayerNode, layerToolbarButton, scaleDenominator } from './helpers/map.js';
import { saveFromViewer } from './helpers/details.js';
import { routeLocalConfig } from './helpers/localConfig.js';
import { countColor, decodePng, findShapes } from './helpers/pixels.js';

// The 3D Tiles fixture of the geoserver profile (scripts/make-3dtiles-fixture.mjs): one
// tile near Pisa with two boxes, a building of 100 m and, 150 m east of it, a shed of 10 m.
// Each box is a feature with the attributes below. The proxy of the stack serves the
// tileset on the origin of MapStore.
const TILESET_URL = new URL('/e2e-www/e2e_3dtiles/tileset.json', process.env.BASE_URL ?? 'http://localhost:8081/').href;
const TILE_URL = new URL('building.b3dm', TILESET_URL).href;
/** The same boxes with normals, which take the light of the scene. */
const LIT_TILESET_URL = new URL('tileset-lit.json', TILESET_URL).href;
const BUILDING = { lon: 10.4, lat: 43.72, attributes: { name: 'E2E building', height: 100, category: 'residential' } };
const SHED = { attributes: { name: 'E2E shed', height: 10, category: 'commercial' } };
/** Distance in pixels of the shed from the building, seen from above at the zoom of the maps of this suite. */
const SHED_OFFSET = 68;

/** Colour the boxes are drawn with, without a style: their material has no texture and takes no light. */
const BOX_GREY = '#e4e4e4';
/** Colours of the boxes and of the white ground under a green imagery layer at half opacity. */
const DRAPED_GREEN = '#a8f3a8';
const GROUND_GREEN = '#80ff80';
const BLUE = '#0000ff';
const RED = '#ff0000';
const WHITE = '#ffffff';
/** Fill of a new rule of the style editor, before a colour is picked. */
const RULE_GREY = '#c8c8c8';

const background = () => fixtureLayer({ id: 'e2e_background', title: 'E2E background', group: 'background', search: undefined });

function tilesLayer(overrides = {}) {
    return { id: 'e2e_tiles', type: '3dtiles', url: TILESET_URL, title: 'E2E tiles', visibility: true, ...overrides };
}

/**
 * Vector layer with a polygon over the east quarter of the building and the shed, a third
 * of what the boxes cover on screen, for the views to clip and mask the tiles with. It is
 * hidden, so it does not cover the boxes. Its west side is 25 m east of the centre of the
 * building: Cesium does not classify the tiles for a mask whose side is right under the camera.
 */
function clipLayer() {
    const [west, east, south, north] = [BUILDING.lon + 0.0003, BUILDING.lon + 0.0035, BUILDING.lat - 0.0015, BUILDING.lat + 0.0015];

    return {
        id: 'e2e_clip',
        type: 'vector',
        title: 'E2E clip area',
        visibility: false,
        features: [{
            type: 'Feature',
            id: 'e2e_east',
            properties: { name: 'east' },
            geometry: { type: 'Polygon', coordinates: [[[west, south], [east, south], [east, north], [west, north], [west, south]]] }
        }]
    };
}

/**
 * Map over the building: seen from above at this zoom the building is a square of about
 * 50 px in the middle of the map and the shed one of about 20 px on its right.
 */
function tilesMap(layers = [tilesLayer()]) {
    return { version: 2, map: { projection: 'EPSG:900913', center: { x: BUILDING.lon, y: BUILDING.lat, crs: 'EPSG:4326' }, zoom: 16, layers: [background(), ...layers] } };
}

/** The map of `tilesMap` with no layer, 20 km away from the building and zoomed out: the boxes would be a pixel. */
function farMap() {
    const config = tilesMap([]);
    config.map.center = { x: BUILDING.lon + 0.2, y: BUILDING.lat + 0.1, crs: 'EPSG:4326' };
    config.map.zoom = 11;

    return config;
}

function globe(page) {
    return page.locator('.cesium-widget');
}

/**
 * State of the Cesium scene: the tilesets it draws, whether the imagery of the globe is
 * loaded and the camera. The CesiumMap component keeps the Cesium viewer as its `map`; it
 * is reached through the React instance of its container.
 */
function sceneState(page) {
    return page.evaluate(() => {
        const container = document.getElementById('map');
        const key = Object.keys(container).find((name) => /^__react(InternalInstance|Fiber)\$/.test(name));
        let instance = container[key];
        while (instance && !instance.stateNode?.map?.scene) {
            instance = instance.return;
        }
        const { scene } = instance.stateNode.map;
        const tilesets = [];
        for (let i = 0; i < scene.primitives.length; i++) {
            const primitive = scene.primitives.get(i);
            if (primitive.msId) {
                tilesets.push({ id: primitive.msId, loaded: primitive.tilesLoaded });
            }
        }
        const { longitude, latitude, height } = scene.camera.positionCartographic;

        return {
            tilesets,
            globeLoaded: scene.globe.tilesLoaded,
            imagery: scene.imageryLayers.length,
            camera: { longitude: longitude * 180 / Math.PI, latitude: latitude * 180 / Math.PI, height }
        };
    });
}

/** Reads how many tilesets the scene holds, how many of them are loaded, and its imagery layers. */
function sceneLayers(page) {
    return async() => {
        const { tilesets, imagery } = await sceneState(page);

        return { tilesets: tilesets.length, loaded: tilesets.filter(({ loaded }) => loaded).length, imagery };
    };
}

/** Centre of the globe, where the maps of this suite put the building. */
async function globeCentre(page) {
    const box = await globe(page).boundingBox();

    return [box.x + box.width / 2, box.y + box.height / 2];
}

/** Size in pixels of the part of the globe that holds the two boxes, around the centre of the building. */
const BOX_CLIP = { width: 240, height: 160 };
const BOX_AREA = BOX_CLIP.width * BOX_CLIP.height;
/** Pixels of the two boxes in that part, seen from above at the zoom of the maps of this suite. */
const BOX_PIXELS = 2624;

/**
 * Pixels drawn in a colour in the part of the globe that holds the two boxes. The panels
 * of the viewer open beside it, so their swatches are not counted.
 */
async function boxPixels(page, color = BOX_GREY, tolerance = color === BOX_GREY ? 10 : 40) {
    const [x, y] = await globeCentre(page);

    return countColor(await page.screenshot({ clip: { x: x - 80, y: y - 80, ...BOX_CLIP } }), color, tolerance);
}

/**
 * Pixels of each box drawn on the globe, the bigger first, for the maps whose camera is not
 * over the building. Only the part of the globe that the layers drawer, the search bar and
 * the toolbars leave free is read: the borders of the panels have the grey of the boxes.
 */
async function drawnBoxes(page) {
    const box = await globe(page).boundingBox();
    const clip = { x: box.x + 305, y: box.y + 60, width: box.width - 405, height: box.height - 120 };

    return findShapes(await page.screenshot({ clip }), BOX_GREY, { tolerance: 10, minSize: 100 })
        .map(({ size }) => size)
        .sort((first, second) => second - first);
}

/**
 * Waits for the globe to draw the building and the shed, and nothing else in their grey,
 * with the given pixels each, within 5%.
 *
 * @param {number[]} expected pixels of the building and of the shed
 */
async function expectDrawnBoxes(page, expected) {
    await expect.poll(async() => {
        const drawn = await drawnBoxes(page);
        const close = drawn.length === expected.length && drawn.every((size, index) => Math.abs(size - expected[index]) <= expected[index] * 0.05);

        return close ? expected : drawn;
    }, { timeout: 30000, message: 'pixels of the building and of the shed drawn on the globe' }).toEqual(expected);
}

/**
 * Waits for the pixels of the boxes drawn in a colour to get to a number, within a tolerance
 * for the pixels on the edges.
 */
async function expectBoxPixels(page, expected, { color, colorTolerance, tolerance = 30 } = {}) {
    await expect.poll(async() => {
        const drawn = await boxPixels(page, color, colorTolerance);

        return Math.abs(drawn - expected) <= tolerance ? expected : drawn;
    }, { timeout: 20000, message: `pixels of the boxes drawn in ${color ?? BOX_GREY}, within ${Math.round(tolerance)}` }).toBe(expected);
}

/**
 * Waits for the pixels of the boxes drawn in a colour to stop changing and returns them:
 * the tiles and the styles are applied a few frames after the scene gets them.
 */
async function settledBoxPixels(page, color, tolerance) {
    let pixels = -1;
    await expect.poll(async() => {
        const previous = pixels;
        pixels = await boxPixels(page, color, tolerance);

        return pixels === previous;
    }, { timeout: 20000, intervals: [500], message: 'the pixels of the boxes stop changing' }).toBe(true);

    return pixels;
}

/** Switches the viewer to 3D and waits for the globe. */
async function enter3D(page) {
    await page.locator('button:has(.glyphicon-3d)').click();
    await expect(globe(page).locator('canvas')).toBeVisible({ timeout: 30000 });
    await moveAwayFromTooltips(page);
}

/**
 * Waits for the tilesets of the scene and for its background: until the imagery of the
 * globe is loaded, the globe is drawn with the tiles of the lower zoom levels.
 *
 * @param {number} [count] tilesets expected in the scene
 */
async function sceneLoaded(page, count = 1) {
    await expect.poll(async() => {
        const { tilesets, globeLoaded } = await sceneState(page);

        return globeLoaded && tilesets.length === count && tilesets.every(({ loaded }) => loaded);
    }, { timeout: 30000 }).toBe(true);
}

async function open3D(page, data, config = tilesMap()) {
    const map = await data.map({ data: config });
    await openMapViewer(page, map.id);
    await enter3D(page);
    await sceneLoaded(page);

    return map;
}

const VIEWS_PANEL = '[class*="map-views"]';

function viewsButton(page, glyph) {
    return page.locator(`${VIEWS_PANEL} button:has(.glyphicon-${glyph})`).first();
}

/** Expands a section of the settings of a view. */
async function openViewSection(page, title) {
    await page.locator('.ms-map-views-section').filter({ hasText: title }).first().locator('button').first().click();
}

/** Opens a map from outside the application, with the layers to add from catalog sources in the URL. */
async function openWithLayers(page, map, layers, sources) {
    const actions = [{ type: 'CATALOG:ADD_LAYERS_FROM_CATALOGS', layers, sources }];
    await page.goto('about:blank');
    await openAppTarget(page, `#/viewer/${map.id}?actions=${encodeURIComponent(JSON.stringify(actions))}`);
}

/** Sources of two tilesets, the second being the same tileset as another service, and of the local WMS. */
const urlSources = () => [
    { type: '3dtiles', url: TILESET_URL },
    { type: '3dtiles', url: `${TILESET_URL}?copy=2` },
    { type: 'WMS', url: `${getServiceUrl('geoserver')}/wms` }
];

/** Red of the pixel in the middle of the roof of the building: how much light the roof gets. */
async function topBrightness(page) {
    const [x, y] = await globeCentre(page);
    const { pixels } = decodePng(await page.screenshot({ clip: { x, y, width: 1, height: 1 } }));

    return pixels[0];
}

/**
 * Red of the roof, out of 255, under each light. The flashlight shines from the camera, right
 * above the roof. Over the building the sun of 21 June at 11:00 UTC is within a degree of its
 * highest of the year, and the one of 00:00 UTC is under the horizon, where the roof is left
 * with the ambient light: the sun of any other time lights the roof between these two.
 */
const ROOF = { flashlight: 229, noon: 203, night: 105 };
const ROOF_TOLERANCE = 8;

/** Waits for the roof of the building to be lit as expected. */
async function expectRoof(page, expected) {
    await expect.poll(async() => {
        const drawn = await topBrightness(page);

        return Math.abs(drawn - expected) <= ROOF_TOLERANCE ? expected : drawn;
    }, { timeout: 15000, message: 'red of the roof of the building' }).toBe(expected);
}

/** Time of the clock of the scene, which sets the position of the sun, and whether it runs. */
function sceneClock(page) {
    return page.evaluate(() => {
        const container = document.getElementById('map');
        const key = Object.keys(container).find((name) => /^__react(InternalInstance|Fiber)\$/.test(name));
        let instance = container[key];
        while (instance && !instance.stateNode?.map?.scene) {
            instance = instance.return;
        }
        const { clock } = instance.stateNode.map;

        return { time: clock.currentTime.toString(), running: clock.shouldAnimate };
    });
}

/**
 * WMS layer with no feature, drawn as a half transparent green all over the globe: the
 * white ground and the grey boxes get two different greens under it.
 */
function greenLayer() {
    return fixtureTableLayer('e2e_empty', {
        id: 'e2e_overlay',
        title: 'E2E overlay',
        search: undefined,
        opacity: 0.5,
        transparent: false,
        params: { BGCOLOR: '0x00ff00', TRANSPARENT: false }
    });
}

/** Messages the page logs as errors, and its uncaught exceptions. */
function collectErrors(page) {
    const errors = [];
    page.on('console', (message) => message.type() === 'error' && errors.push(message.text()));
    page.on('pageerror', (error) => errors.push(error.message));

    return errors;
}

/**
 * Where the camera goes when the tileset is added from its 3D Tiles service to a 2D map, and
 * the pixels of the building and of the shed seen from there.
 */
const CATALOG_VIEW = { longitude: 10.4012, height: 610.35, boxes: [50276, 5548] };

/** The same for the record of the CSW service, added to the globe with the catalog open. */
const CSW_VIEW = { longitude: 10.4012, height: 1331.7, boxes: [8447, 1154] };

describeIfFeature('cesium', '3D Tiles', () => {
    test.beforeEach(async({ page }) => {
        test.skip(!hasFeature('geoserverDb'), 'Requires feature geoserverDb');
        test.skip(!hasFeature('sampleFiles'), 'Requires feature sampleFiles');
        await login(page);
    });

    test('A tileset is added from the catalog and drawn in 3D', fromScenario('Maps/Options/Cesium — 3D Tiles layer'), async({ page, data }) => {
        const errors = collectErrors(page);
        const map = await data.map({ data: farMap() });
        await openMapViewer(page, map.id);
        const catalog = page.locator('.ms-catalog-panel');

        await test.step('Add the tileset to the catalog as a 3D Tiles service', async() => {
            await page.locator('button.ms-drawer-menu-button:has(.glyphicon-1-layer)').click();
            await moveAwayFromTooltips(page);
            await page.locator('button.toc-toolbar-button:has(.glyphicon-add-layer)').click();
            await expect(catalog).toBeVisible({ timeout: 15000 });
            await catalog.locator('.ms-catalog-service-btn:has(.glyphicon-plus)').click();
            await catalog.locator('select').first().selectOption({ label: '3D Tiles' });
            await catalog.getByRole('textbox').nth(0).fill('E2E tiles service');
            await catalog.getByRole('textbox').nth(1).fill(TILESET_URL);
            const read = page.waitForResponse((response) => response.url() === TILESET_URL && response.ok());
            await catalog.getByRole('button', { name: 'Save' }).click();
            await read;
        });

        await test.step('The service has one record, the tileset: add it to the map, which zooms to it', async() => {
            const records = catalog.locator('.ms-catalog-card');
            await expect(records).toHaveCount(1, { timeout: 20000 });
            await expect(records).toContainText('E2E tiles service');
            await expect(records).toContainText('v. 1.0');
            await expect.poll(() => scaleDenominator(page)).toBe(288896);
            await records.locator('button:has(.glyphicon-plus)').first().click();
            await expect(page.locator('.ms-node-layer').filter({ hasText: 'E2E tiles service' })).toBeVisible({ timeout: 15000 });
            // Zoom level 18 frames the two boxes.
            await expect.poll(() => scaleDenominator(page)).toBe(2257);
            await catalog.locator('button:has(.glyphicon-1-close)').first().click();
        });

        const before = await test.step('Switch to 3D: the tile is requested and the boxes are drawn, under the camera', async() => {
            const tile = page.waitForResponse((response) => response.url() === TILE_URL && response.ok(), { timeout: 30000 });
            await enter3D(page);
            await tile;
            await sceneLoaded(page);
            // The camera is over the extent of the tileset, at the height of zoom level 18.
            const { camera } = await sceneState(page);
            expect(camera.longitude).toBeCloseTo(CATALOG_VIEW.longitude, 3);
            expect(camera.latitude).toBeCloseTo(BUILDING.lat, 3);
            expect(camera.height).toBeCloseTo(CATALOG_VIEW.height, 0);
            await expectDrawnBoxes(page, CATALOG_VIEW.boxes);

            return { pixels: CATALOG_VIEW.boxes[0] + CATALOG_VIEW.boxes[1], height: camera.height };
        });

        await test.step('Zoom in: the boxes get bigger and the page logs no error', async() => {
            await page.mouse.move(...await globeCentre(page));
            await page.mouse.wheel(0, -300);
            await expect.poll(async() => (await sceneState(page)).camera.height, { timeout: 15000 }).toBeLessThan(before.height * 0.9);
            await expect.poll(async() => (await drawnBoxes(page)).reduce((sum, size) => sum + size, 0), { timeout: 15000 }).toBeGreaterThan(before.pixels * 1.2);
            expect(errors).toEqual([]);
        });
    });

    test('Tilesets in the URL actions open the map in 3D with their layers', fromScenario('Maps — Map view query parameter for 3D tiles'), async({ page, data }) => {
        const map = await data.map({ data: tilesMap([]) });
        // How many times each layer is added is checked by the next test.
        const node = (title) => page.locator('.ms-node-layer').filter({ hasText: title }).first();

        await test.step('One tileset: the map opens in 3D, the layer is in the table of contents and drawn', async() => {
            const tile = page.waitForResponse((response) => response.url() === TILE_URL && response.ok(), { timeout: 30000 });
            await openWithLayers(page, map, ['E2E tileset'], [{ type: '3dtiles', url: TILESET_URL }]);
            await expect(globe(page).locator('canvas')).toBeVisible({ timeout: 30000 });
            await tile;
            await openLayersDrawer(page);
            await expect(node('E2E tileset')).toBeVisible({ timeout: 30000 });
            await expectBoxPixels(page, BOX_PIXELS);
        });

        await test.step('Two tilesets and a WMS layer: the map opens in 3D with the three layers', async() => {
            await openWithLayers(page, map, ['E2E first tileset', 'E2E second tileset', FIXTURE_LAYER_NAME], urlSources());
            await expect(globe(page).locator('canvas')).toBeVisible({ timeout: 30000 });
            await openLayersDrawer(page);
            for (const title of ['E2E first tileset', 'E2E second tileset', FIXTURE_LAYER_TITLE]) {
                await expect(node(title)).toBeVisible({ timeout: 30000 });
            }
            await expect.poll(async() => (await sceneState(page)).tilesets.filter(({ loaded }) => loaded).length, { timeout: 30000 }).toBeGreaterThanOrEqual(2);
            // The two tilesets are the same boxes, drawn in the same place.
            await expectBoxPixels(page, BOX_PIXELS);
            // The WMS layer is on the globe, over the background of the map.
            await expect.poll(async() => (await sceneState(page)).imagery, { timeout: 30000 }).toBeGreaterThanOrEqual(2);
        });
    });

    test('The layers of the URL actions are added once', fromScenario('Maps — Map view query parameter for 3D tiles'), async({ page, data }) => {
        // The actions of the URL are run from two places that know nothing of each other
        // (readQueryParamsOnMapEpic in epics/queryparams.js): on the first layer that loads,
        // and on the first change of the view when the map is already in 3D at that moment.
        // The map of this test has no layer of its own, so its layers are never added once.
        // When the first change of the view comes from the 2D map, nothing runs the actions
        // and no layer is added. When it comes from the globe, the actions run, the WMS layer
        // they add loads and they run again: every layer is added twice. Which of the two
        // happens changes from one load of the page to the other, and cannot be chosen from
        // here; both fail on the checks of the table of contents below.
        test.fail();
        test.setTimeout(90000);
        const config = tilesMap([]);
        config.map.layers = [];
        const map = await data.map({ data: config });
        // From the top of the table of contents.
        const expected = [FIXTURE_LAYER_TITLE, 'E2E second tileset', 'E2E first tileset'];
        const listed = () => page.locator('.ms-node-layer .ms-node-title').allInnerTexts();

        await openWithLayers(page, map, ['E2E first tileset', 'E2E second tileset', FIXTURE_LAYER_NAME], urlSources());
        await expect(globe(page).locator('canvas')).toBeVisible({ timeout: 30000 });
        await page.locator('button.ms-drawer-menu-button:has(.glyphicon-1-layer)').click();

        await test.step('Check: every layer of the URL actions is in the table of contents', async() => {
            await expect.poll(async() => {
                const titles = await listed();

                return expected.filter((title) => !titles.includes(title));
            }, { timeout: 30000, message: 'layers of the URL actions missing from the table of contents' }).toEqual([]);
        });

        await test.step('Check: each layer is in the table of contents once, and drawn on the globe', async() => {
            // A second run of the actions follows the first by the time the WMS layer takes
            // to load: the table of contents is watched for that long before it is read.
            await expect.poll(async() => (await listed()).length, { timeout: 10000 }).toBeGreaterThan(expected.length).catch(() => {});
            expect(await listed(), 'layers in the table of contents, each layer of the URL actions once').toEqual(expected);
            await expect.poll(sceneLayers(page), { timeout: 30000, message: 'tilesets and imagery layers of the globe' })
                .toEqual({ tilesets: 2, loaded: 2, imagery: 1 });
            await expectBoxPixels(page, BOX_PIXELS);
        });
    });

    test('Identify shows the attributes of the clicked 3D Tiles feature', fromScenario('Maps/Options/Get_Feature_Info — GFI for 3D Tiles'), async({ page, data }) => {
        await open3D(page, data);
        await expect.poll(() => boxPixels(page), { timeout: 30000 }).toBeGreaterThan(500);
        const panel = page.locator('#identify-container');
        const [x, y] = await globeCentre(page);
        const rows = ({ name, height, category }) => new RegExp(`name\\s*${name}\\s*height\\s*${height}\\s*category\\s*${category}`);

        await test.step('Click the building: the panel shows its attributes', async() => {
            await page.mouse.click(x, y);
            await expect(panel).toHaveClass(/identify-active/, { timeout: 20000 });
            await expect(panel).toContainText('E2E tiles');
            await expect(panel).toContainText(rows(BUILDING.attributes));
            await expect(panel).not.toContainText(SHED.attributes.name);
        });

        await test.step('Click the shed: the panel shows the attributes of the shed', async() => {
            await page.mouse.click(x + SHED_OFFSET, y);
            await expect(panel).toContainText(rows(SHED.attributes), { timeout: 20000 });
            await expect(panel).not.toContainText(BUILDING.attributes.name);
        });

        await test.step('Click the ground: the panel says that the point has no information', async() => {
            await page.mouse.click(x, y + 150);
            await expect(panel).toContainText('There is no information available for this point', { timeout: 20000 });
            // 150 pixels are about 330 m south of the building.
            await expect(panel).toContainText('Lat: 43.717 - Long: 10.4');
            await expect(panel).toHaveClass(/identify-active/);
            await expect(panel).not.toContainText(SHED.attributes.name);
            await expect(panel).not.toContainText(BUILDING.attributes.name);
        });
    });

    test('A 3D Tiles layer is styled in the visual editor, with undo and rule filters', fromScenario('Maps/TOC/Layer_style — 3D Tiles Styling'), async({ page, data, api }) => {
        const map = await open3D(page, data);
        const all = await settledBoxPixels(page);
        const editor = page.locator('.ms-style-rules-editor');
        const undo = editor.locator('button:has(.glyphicon-undo)');
        const redo = editor.locator('button:has(.glyphicon-redo)');
        const filterButton = editor.locator('.ms-style-rule-head-tools button:has(.glyphicon-filter)');
        const condition = page.locator('.filter-field-row').last();
        /** Sets the condition of the rule filter; the filter popover covers the boxes, so it is closed again. */
        const setFilter = async(attribute, operator, value) => {
            await filterButton.click();
            if (!await condition.isVisible()) {
                await page.locator('#add-filter-field').click();
            }
            await condition.locator('.filter-field-attribute [role="combobox"]').click();
            await page.getByRole('option', { name: attribute, exact: true }).click();
            await condition.locator('.filter-field-operator [role="combobox"]').click();
            await page.getByRole('option', { name: operator, exact: true }).click();
            await condition.locator('.filter-field-value input').fill(String(value));
            await filterButton.click();
            await expect(condition).toBeHidden();
        };

        await test.step('Open the style of the layer: the visual editor has nothing to undo or redo', async() => {
            await openLayersDrawer(page);
            await selectLayerNode(page, 'E2E tiles');
            await layerToolbarButton(page, 'wrench').click();
            await page.locator('a:has(.glyphicon-dropper)').filter({ visible: true }).first().click();
            await expect(editor).toBeVisible({ timeout: 20000 });
            await expect(undo).toHaveClass(/\bdisabled\b/);
            await expect(redo).toHaveClass(/\bdisabled\b/);
            expect(await boxPixels(page)).toBe(all);
        });

        let unpicked;
        await test.step('Add a fill rule and pick blue: both boxes are drawn in blue', async() => {
            await editor.locator('button:has(.glyphicon-polygon-plus)').click();
            await expect(editor.locator('.ms-style-rule')).toHaveCount(1);
            // The default fill of a new rule is a darker grey.
            await expect.poll(() => boxPixels(page), { timeout: 20000 }).toBeLessThan(all / 10);
            unpicked = await settledBoxPixels(page, RULE_GREY, 5);
            expect(unpicked).toBeGreaterThan(all * 0.9);
            await editor.locator('.ms-symbolizer-field-wrapper').filter({ hasText: 'Fill color' }).locator('.ms-color-picker-swatch').click();
            const hex = page.locator('.ms-sketch-picker input').first();
            await hex.fill('0000FF');
            await hex.press('Enter');
            // The picker applies the colour when it closes.
            await page.locator('.ms-side-panel .ms-header').getByText('E2E tiles').click();
            await expect.poll(() => boxPixels(page, BLUE), { timeout: 20000 }).toBeGreaterThan(all * 0.9);
            await expect(undo).not.toHaveClass(/\bdisabled\b/);
        });
        const blue = await settledBoxPixels(page, BLUE);

        await test.step('Undo: the boxes go back to the previous colour; redo: blue again', async() => {
            await undo.click();
            await expectBoxPixels(page, unpicked, { color: RULE_GREY, colorTolerance: 5 });
            expect(await boxPixels(page, BLUE)).toBe(0);
            await expect(redo).not.toHaveClass(/\bdisabled\b/);
            await redo.click();
            await expectBoxPixels(page, blue, { color: BLUE });
        });

        // A style whose rules all have a filter draws only the features of its rules.
        let shed;
        await test.step('Filter the rule by height < 20: only the shed is drawn', async() => {
            await setFilter('height', '<', 20);
            await expect.poll(() => boxPixels(page, BLUE), { timeout: 20000 }).toBeLessThan(blue / 4);
            shed = await settledBoxPixels(page, BLUE);
            expect(shed).toBeGreaterThan(100);
            expect(await boxPixels(page)).toBe(0);
            // The building is drawn in no colour: but for the shed and its edges, only the white ground is left.
            await expectBoxPixels(page, BOX_AREA - shed, { color: WHITE, colorTolerance: 5, tolerance: 60 });
        });

        await test.step('Filter the rule by name: only the building is drawn', async() => {
            await setFilter('name', '=', BUILDING.attributes.name);
            await expectBoxPixels(page, blue - shed, { color: BLUE });
        });

        await test.step('Close the settings and save: the style stays on the map and in the saved map', async() => {
            await page.locator('.ms-side-panel .ms-close').first().click();
            await expect(editor).toHaveCount(0);
            await expectBoxPixels(page, blue - shed, { color: BLUE });
            await saveFromViewer(page);
            const { style } = (await api.getData(map.id)).map.layers.find(({ id }) => id === 'e2e_tiles');
            const filter = "((!(${name} === undefined || ${name} === null) && ${name} === 'E2E building'))";
            expect(style.format).toBe('3dtiles');
            // Only the features of the rule are shown, in its colour; white is the colour of the features of no rule.
            expect(style.body).toEqual({ show: filter, color: { conditions: [[filter, "color('#0000ff', 1)"], [true, "color('#ffffff', 1)"]] } });
        });
    });

    test('A view clips a 3D Tiles layer with a polygon of another layer', fromScenario('Maps/Options/Map_View — 3D Tiles clipping'), async({ page, data }) => {
        await open3D(page, data, tilesMap([tilesLayer(), clipLayer()]));
        const all = await settledBoxPixels(page);
        const panel = page.locator(VIEWS_PANEL).first();
        const node = panel.locator('.ms-node-layer').filter({ hasText: 'E2E tiles' }).first();
        const clipping = node.locator('.ms-map-views-layer-clipping');
        const source = clipping.locator('.form-group').filter({ hasText: 'Clipping layer source' });
        const feature = clipping.locator('.form-group').filter({ hasText: 'Clipping feature' });
        const inverse = clipping.getByLabel('Inverse clipping');

        await test.step('Add a view and open the options of the 3D Tiles layer: no clipping is set', async() => {
            await page.locator('button:has(.glyphicon-map-view)').first().click();
            await viewsButton(page, 'plus').click();
            await expect(page.locator('.ms-map-views-title')).toHaveText('Map View (1)');
            await viewsButton(page, 'pencil').click();
            await openViewSection(page, 'Layers Options');
            await node.locator('.ms-node-expand').click();
            await expect(source.locator('.Select-placeholder')).toBeVisible();
            await expect(feature.locator('.Select')).toHaveClass(/is-disabled/);
            await expect(inverse).toBeDisabled();
            expect(await boxPixels(page)).toBe(all);
        });

        let west;
        await test.step('Select the layer and its polygon: the part of the tiles inside the polygon is cut', async() => {
            await source.locator('.Select-control').click();
            await expect(page.locator('.Select-option')).toHaveText(['E2E clip area']);
            await page.locator('.Select-option').click();
            await expect(source.locator('.Select-value-label')).toHaveText('E2E clip area');
            await feature.locator('.Select-control').click();
            await expect(page.locator('.Select-option')).toHaveText(['e2e_east']);
            await page.locator('.Select-option').click();
            await expect(feature.locator('.Select-value-label')).toHaveText('e2e_east');
            await expect.poll(() => boxPixels(page), { timeout: 20000 }).toBeLessThan(all * 0.8);
            west = await settledBoxPixels(page);
            expect(west).toBeGreaterThan(all * 0.55);
        });

        await test.step('Inverse clipping: the part outside the polygon is cut instead', async() => {
            await inverse.click();
            await expect(inverse).toBeChecked();
            await expectBoxPixels(page, all - west);
        });

        await test.step('Show the clipping geometries: the polygon is outlined on the globe', async() => {
            expect(await boxPixels(page, RED)).toBe(0);
            await panel.getByLabel('Show clipping layers geometries').click();
            await expect.poll(() => boxPixels(page, RED), { timeout: 20000 }).toBeGreaterThan(50);
            await panel.getByLabel('Show clipping layers geometries').click();
            await expect.poll(() => boxPixels(page, RED), { timeout: 20000 }).toBe(0);
        });

        await test.step('Save and open the map again: the view still clips the layer with the same source', async() => {
            await viewsButton(page, 'pencil').click();
            await saveFromViewer(page);
            await page.reload();
            // The map is saved in 3D with its views active.
            await expect(globe(page).locator('canvas')).toBeVisible({ timeout: 30000 });
            await expect(page.locator('.ms-map-views-title')).toHaveText('Map View (1)');
            await sceneLoaded(page);
            await expectBoxPixels(page, all - west);
            await viewsButton(page, 'pencil').click();
            await openViewSection(page, 'Layers Options');
            await node.locator('.ms-node-expand').click();
            await expect(source.locator('.Select-value-label')).toHaveText('E2E clip area');
            await expect(feature.locator('.Select-value-label')).toHaveText('e2e_east');
            await expect(inverse).toBeChecked();
        });
    });

    test('The mask of a view hides the 3D Tiles outside the polygons of a layer', fromScenario('Maps/Options/Map_View — Mask property'), async({ page, data }) => {
        await open3D(page, data, tilesMap([tilesLayer(), clipLayer()]));
        const all = await settledBoxPixels(page);
        const panel = page.locator(VIEWS_PANEL).first();
        const title = page.locator('.ms-map-views-title');
        const maskLayer = panel.locator('.form-group').filter({ has: page.locator('label[for="map-views-mask-layer"]') });

        await test.step('Add two views and edit the second one', async() => {
            await page.locator('button:has(.glyphicon-map-view)').first().click();
            await viewsButton(page, 'plus').click();
            await expect(title).toHaveText('Map View (1)');
            await viewsButton(page, 'plus').click();
            await expect(title).toHaveText('Map View (2)');
            await viewsButton(page, 'pencil').click();
            await openViewSection(page, 'Mask');
        });

        await test.step('Enable the mask: with no mask layer, all the tiles are hidden', async() => {
            await panel.getByLabel('Enable mask').click();
            await expect(panel.getByLabel('Enable mask')).toBeChecked();
            await expect.poll(() => boxPixels(page), { timeout: 20000 }).toBe(0);
        });

        let east;
        let west;
        await test.step('Select the mask layer: only the tiles inside its polygon are drawn', async() => {
            await maskLayer.locator('.Select-control').click();
            await page.locator('.Select-option').filter({ hasText: 'E2E clip area' }).click();
            await expect(maskLayer.locator('.Select-value-label')).toHaveText('E2E clip area');
            await expect.poll(() => boxPixels(page), { timeout: 20000 }).toBeGreaterThan(all * 0.2);
            east = await settledBoxPixels(page);
            expect(east).toBeLessThan(all * 0.45);
        });

        await test.step('Inverse: only the tiles outside the polygon are drawn', async() => {
            await panel.getByLabel('Inverse', { exact: true }).click();
            await expect(panel.getByLabel('Inverse', { exact: true })).toBeChecked();
            // The masked tiles are outlined, so the two parts do not add up to the pixel: 7% of the boxes is missing.
            await expectBoxPixels(page, all - east, { tolerance: all * 0.1 });
            west = await settledBoxPixels(page);
        });

        await test.step('Go to the first view: nothing is masked; back to the second: the mask is applied', async() => {
            await viewsButton(page, 'pencil').click();
            await viewsButton(page, 'fast-backward').click();
            await expect(title).toHaveText('Map View (1)');
            await expectBoxPixels(page, all);
            await viewsButton(page, 'fast-forward').click();
            await expect(title).toHaveText('Map View (2)');
            await expectBoxPixels(page, west);
        });
    });

    test('Imagery layers above a 3D Tiles layer are drawn on its tiles', fromScenario('Maps/Options/Cesium — 3D Tiles imagery layers'), async({ page, data, api }) => {
        const map = await open3D(page, data, tilesMap([tilesLayer({ enableImageryOverlay: true }), greenLayer()]));
        const node = (title) => page.locator('.ms-node-layer').filter({ hasText: title }).first();
        const titles = () => page.locator('.ms-node-layer .ms-node-title').allInnerTexts();
        const groundPixels = () => boxPixels(page, GROUND_GREEN, 10);
        // A few pixels on the edges of the boxes are of neither colour.
        const expectDraped = async(all) => {
            await expectBoxPixels(page, all, { color: DRAPED_GREEN, colorTolerance: 10 });
            expect(await boxPixels(page)).toBe(0);
            expect(await groundPixels()).toBeGreaterThan(BOX_AREA - all * 1.1);
        };
        const expectPlain = async(all) => {
            await expect.poll(() => boxPixels(page, DRAPED_GREEN, 10), { timeout: 20000 }).toBe(0);
            await expectBoxPixels(page, all, { tolerance: all * 0.1 });
        };
        /** Sets the imagery overlay option in the display settings of the 3D Tiles layer. */
        const setImageryOverlay = async(enabled) => {
            await selectLayerNode(page, 'E2E tiles');
            await layerToolbarButton(page, 'wrench').click();
            await page.locator('a:has(.glyphicon-eye-open)').filter({ visible: true }).first().click();
            const option = page.locator('.ms-side-panel').getByLabel(/Enable imagery layers overlay/);
            await expect(option).toBeChecked({ checked: !enabled });
            await option.click();
            await expect(option).toBeChecked({ checked: enabled });
            await page.locator('.ms-side-panel .ms-close').first().click();
        };

        let all;
        await test.step('The layer above the 3D Tiles is drawn on the boxes as on the ground', async() => {
            await expect.poll(() => boxPixels(page, DRAPED_GREEN, 10), { timeout: 30000 }).toBeGreaterThan(2000);
            all = await settledBoxPixels(page, DRAPED_GREEN, 10);
            await expectDraped(all);
            await openLayersDrawer(page);
            await expect.poll(titles).toEqual(['E2E overlay', 'E2E tiles']);
        });

        await test.step('Disable the imagery overlay in the display settings of the 3D Tiles: the layer stays on the ground only', async() => {
            await setImageryOverlay(false);
            await expectPlain(all);
            expect(await groundPixels()).toBeGreaterThan(BOX_AREA - all * 1.1);
            await saveFromViewer(page);
            expect((await api.getData(map.id)).map.layers.find(({ id }) => id === 'e2e_tiles').enableImageryOverlay).toBe(false);
        });

        await test.step('Enable it again: the layer is back on the boxes', async() => {
            await setImageryOverlay(true);
            await expectDraped(all);
        });

        await test.step('Move the 3D Tiles above the layer: the layer stays on the ground only', async() => {
            await node('E2E tiles').locator('.grab-handle').dragTo(node('E2E overlay'), { targetPosition: { x: 20, y: 2 } });
            await expect.poll(titles).toEqual(['E2E tiles', 'E2E overlay']);
            await expectPlain(all);
            expect(await groundPixels()).toBeGreaterThan(BOX_AREA - all * 1.1);
        });

        await test.step('Move the layer back above the 3D Tiles: it is drawn on the boxes again', async() => {
            await node('E2E overlay').locator('.grab-handle').dragTo(node('E2E tiles'), { targetPosition: { x: 20, y: 2 } });
            await expect.poll(titles).toEqual(['E2E overlay', 'E2E tiles']);
            await expectDraped(all);
        });

        await test.step('Hide the layer in the table of contents: the boxes are drawn without it', async() => {
            await node('E2E overlay').locator('.ms-visibility-check').click();
            await expectPlain(all);
        });
    });

    test('An imagery layer hidden in the table of contents leaves the globe too', fromScenario('Maps/Options/Cesium — 3D Tiles imagery layers'), async({ page, data }) => {
        // With a 3D Tiles layer that takes the imagery above it, a hidden imagery layer leaves
        // the tiles but stays drawn on the globe. Without the imagery overlay option on the 3D
        // Tiles layer, the same layer leaves the globe as soon as it is hidden.
        test.fail();
        await open3D(page, data, tilesMap([tilesLayer({ enableImageryOverlay: true }), greenLayer()]));
        await expect.poll(() => boxPixels(page, GROUND_GREEN, 10), { timeout: 30000 }).toBeGreaterThan(BOX_AREA * 0.9);

        await openLayersDrawer(page);
        await page.locator('.ms-node-layer').filter({ hasText: 'E2E overlay' }).first().locator('.ms-visibility-check').click();
        // The tiles are drawn without the layer.
        await expect.poll(() => boxPixels(page), { timeout: 20000 }).toBeGreaterThan(2000);
        await expect.poll(() => boxPixels(page, GROUND_GREEN, 10), { timeout: 10000 }).toBe(0);
    });

    test('An imagery layer hidden and shown again is drawn on the 3D Tiles again', fromScenario('Maps/Options/Cesium — 3D Tiles imagery layers'), async({ page, data }) => {
        // Once hidden and shown again, the imagery layer is no longer drawn on the tiles, while
        // the globe gets it twice: the one left by hiding it and the one shown again.
        test.fail();
        await open3D(page, data, tilesMap([tilesLayer({ enableImageryOverlay: true }), greenLayer()]));
        await expect.poll(() => boxPixels(page, DRAPED_GREEN, 10), { timeout: 30000 }).toBeGreaterThan(2000);

        await openLayersDrawer(page);
        const visibility = page.locator('.ms-node-layer').filter({ hasText: 'E2E overlay' }).first().locator('.ms-visibility-check');
        await visibility.click();
        await expect.poll(() => boxPixels(page, DRAPED_GREEN, 10), { timeout: 20000 }).toBe(0);
        await visibility.click();
        await expect(visibility).toHaveClass(/active/);
        await expect.poll(() => boxPixels(page, DRAPED_GREEN, 10), { timeout: 10000 }).toBeGreaterThan(2000);
    });

    test('The light of the scene follows the lighting option of the map', fromScenario('Maps/Options/Cesium — Configure the light source'), async({ page, data, api }) => {
        const map = await open3D(page, data, tilesMap([tilesLayer({ url: LIT_TILESET_URL })]));
        const settings = page.getByRole('dialog').filter({ hasText: 'Map settings' });
        const lighting = settings.locator('.form-group').filter({ hasText: 'Lighting Options' });
        const dateTime = lighting.locator('.lighting-dateTime-picker input.rw-input');
        // The settings open over the building.
        const openSettings = async() => {
            await page.locator('#mapstore-sidebar button:has(.glyphicon-cog), button.btn-tray:has(.glyphicon-cog)').first().click();
            await expect(settings).toBeVisible();
        };
        const closeSettings = async() => {
            await settings.locator('button:has(.glyphicon-1-close)').first().click();
            await expect(settings).toHaveCount(0);
        };
        const selectLighting = async(option) => {
            await lighting.locator('.Select-control').click();
            await page.locator('.Select-option').filter({ hasText: option }).click();
            await expect(lighting.locator('.Select-value-label')).toHaveText(option);
        };
        /** Sets the date and time of the light, in UTC as the picker shows them, and closes the settings. */
        const setDateTime = async(text) => {
            await dateTime.fill(text);
            await dateTime.press('Enter');
            await closeSettings();
        };

        /** The clock of the scene runs, at the time of the run. */
        const expectCurrentTime = async() => {
            const clock = await sceneClock(page);
            expect(clock.running).toBe(true);
            expect(Math.abs(Date.parse(clock.time) - Date.now())).toBeLessThan(120000);
        };

        let sun;
        await test.step('Open the settings: the lighting options are listed, the sunlight is selected', async() => {
            await openSettings();
            await expect(lighting.locator('.Select-value-label')).toHaveText('Sunlight');
            await lighting.locator('.Select-control').click();
            await expect(page.locator('.Select-option')).toHaveText(['Sunlight', 'Flashlight', 'Specific UTC Date-Time']);
            await page.locator('.Select-option').filter({ hasText: 'Sunlight' }).click();
            await closeSettings();
            // The roof is lit by the sun of the time of the run, whatever that is.
            await expectCurrentTime();
            sun = await topBrightness(page);
            expect(sun).toBeGreaterThanOrEqual(ROOF.night - ROOF_TOLERANCE);
            expect(sun).toBeLessThanOrEqual(ROOF.noon + ROOF_TOLERANCE);
        });

        await test.step('Flashlight: the roof is lit from the camera, more than by any sun', async() => {
            await openSettings();
            await selectLighting('Flashlight');
            await closeSettings();
            await expectRoof(page, ROOF.flashlight);
        });

        await test.step('Sunlight: the roof is lit by the sun of the current time again', async() => {
            await openSettings();
            await selectLighting('Sunlight');
            await closeSettings();
            await expectRoof(page, sun);
            await expectCurrentTime();
        });

        await test.step('Specific UTC date and time, at night: the roof is left with the ambient light', async() => {
            await openSettings();
            await selectLighting('Specific UTC Date-Time');
            await setDateTime('Jun 21, 2024 12:00 AM');
            await expect.poll(() => sceneClock(page), { timeout: 15000 }).toEqual({ time: '2024-06-21T00:00:00Z', running: false });
            await expectRoof(page, ROOF.night);
        });

        await test.step('The same day at noon: the roof is in the light of the sun', async() => {
            await openSettings();
            await expect(dateTime).toHaveValue('Jun 21, 2024 12:00 AM');
            await setDateTime('Jun 21, 2024 11:00 AM');
            await expect.poll(() => sceneClock(page), { timeout: 15000 }).toEqual({ time: '2024-06-21T11:00:00Z', running: false });
            await expectRoof(page, ROOF.noon);
        });

        await test.step('Save: the lighting is saved with the map', async() => {
            await saveFromViewer(page);
            expect((await api.getData(map.id)).map.mapOptions.lighting).toEqual({ value: 'dateTime', dateTime: '2024-06-21T11:00:00.000Z' });
        });
    });

    test('A 3D Tiles record of a CSW service is added to the map', fromScenario('Maps/Options/Catalog — Support 3D tiles resources in CSW metadata'), async({ page, data, api }) => {
        // The record a metadata catalog returns for a 3D Tiles resource: its format tells
        // the type of the resource and its URI is the tileset.
        const CSW_URL = new URL('/e2e-www/e2e_3dtiles/csw', TILESET_URL).href;
        const RECORD = { title: 'E2E 3D Tiles record', description: 'E2E tileset described by a metadata record' };
        // The corners of a WGS84 box are read as latitude and longitude.
        const record = `
    <csw:Record xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dct="http://purl.org/dc/terms/" xmlns:ows="http://www.opengis.net/ows">
      <dc:identifier>e2e:e2e_3dtiles_record</dc:identifier>
      <dc:title>${RECORD.title}</dc:title>
      <dct:abstract>${RECORD.description}</dct:abstract>
      <dc:type>dataset</dc:type>
      <dc:format>3D Tiles</dc:format>
      <ows:BoundingBox crs="urn:ogc:def:crs:::WGS84">
        <ows:LowerCorner>43.7185 10.397</ows:LowerCorner>
        <ows:UpperCorner>43.7215 10.4035</ows:UpperCorner>
      </ows:BoundingBox>
      <dc:URI protocol="WWW:DOWNLOAD" description="access point">${TILESET_URL}</dc:URI>
    </csw:Record>`;
        // The catalogue holds that record only, and answers a search as a catalogue does:
        // with the record when no text is searched or its title or abstract contain the text.
        await page.route(`${CSW_URL}**`, async(route) => {
            const [, text = ''] = (route.request().postData() ?? '').match(/<ogc:Literal>%(.*?)%<\/ogc:Literal>/) ?? [];
            const found = `${RECORD.title} ${RECORD.description}`.toLowerCase().includes(text.toLowerCase()) ? 1 : 0;
            await route.fulfill({ contentType: 'application/xml', body: `<?xml version="1.0" encoding="UTF-8"?>
<csw:GetRecordsResponse xmlns:csw="http://www.opengis.net/cat/csw/2.0.2">
  <csw:SearchStatus timestamp="2024-01-01T00:00:00Z"/>
  <csw:SearchResults numberOfRecordsMatched="${found}" numberOfRecordsReturned="${found}" elementSet="full" nextRecord="0">${found ? record : ''}
  </csw:SearchResults>
</csw:GetRecordsResponse>` });
        });
        const map = await data.map({ data: farMap() });
        await openMapViewer(page, map.id);
        await enter3D(page);
        const catalog = page.locator('.ms-catalog-panel');
        const records = catalog.locator('.ms-catalog-card');
        /** Searches a text in the catalog and waits for the answer of the service to that search. */
        const search = async(text) => {
            const answer = page.waitForResponse((response) => response.url().startsWith(CSW_URL) && (response.request().postData() ?? '').includes(`%${text}%`));
            await catalog.getByRole('textbox', { name: 'Search' }).fill(text);
            await page.keyboard.press('Enter');
            await answer;
        };

        await test.step('Add the CSW service to the catalog', async() => {
            await page.locator('button.ms-drawer-menu-button:has(.glyphicon-1-layer)').click();
            await moveAwayFromTooltips(page);
            await page.locator('button.toc-toolbar-button:has(.glyphicon-add-layer)').click();
            await expect(catalog).toBeVisible({ timeout: 15000 });
            await catalog.locator('.ms-catalog-service-btn:has(.glyphicon-plus)').click();
            await catalog.locator('select').first().selectOption({ label: 'CSW' });
            await catalog.getByRole('textbox').nth(0).fill('E2E metadata catalog');
            await catalog.getByRole('textbox').nth(1).fill(CSW_URL);
            await catalog.getByRole('button', { name: 'Save' }).click();
        });

        await test.step('Search a text the record does not have: nothing is listed', async() => {
            await expect(records).toHaveCount(1, { timeout: 20000 });
            await search('E2E no such record');
            await expect(records).toHaveCount(0);
            await expect(catalog).toContainText('No record matched');
        });

        await test.step('Search the record: it is listed as a 3D Tiles resource', async() => {
            await search(RECORD.title);
            await expect(records).toHaveCount(1, { timeout: 20000 });
            await expect(records).toContainText(RECORD.title);
            await expect(records).toContainText(RECORD.description);
        });

        await test.step('Add the record: the layer is in the table of contents, the camera goes to its tiles and they are drawn', async() => {
            const tile = page.waitForResponse((response) => response.url() === TILE_URL && response.ok(), { timeout: 30000 });
            await records.locator('button:has(.glyphicon-plus)').first().click();
            await expect(page.locator('.ms-node-layer').filter({ hasText: RECORD.title })).toBeVisible({ timeout: 15000 });
            await tile;
            await catalog.locator('button:has(.glyphicon-1-close)').first().click();
            await sceneLoaded(page);
            // The camera flies from 20 km away to the extent of the record.
            await expect.poll(async() => (await sceneState(page)).camera.height, { timeout: 15000 }).toBeCloseTo(CSW_VIEW.height, 0);
            const { camera } = await sceneState(page);
            expect(camera.longitude).toBeCloseTo(CSW_VIEW.longitude, 3);
            expect(camera.latitude).toBeCloseTo(BUILDING.lat, 3);
            await expectDrawnBoxes(page, CSW_VIEW.boxes);
        });

        await test.step('Save: the layer is saved as a 3D Tiles layer of the tileset', async() => {
            await saveFromViewer(page);
            const saved = (await api.getData(map.id)).map.layers.find(({ type }) => type === '3dtiles');
            expect(saved).toMatchObject({ url: TILESET_URL, title: RECORD.title, visibility: true });
        });
    });
});

/**
 * IFC model served by the proxy of the stack (web/client/test-resources/ifcModels): a flat
 * square of 1 km, the site, georeferenced in EPSG:5834 at 4468005 E 5334600 N and 515 m.
 */
const MODEL_URL = new URL('/e2e-www/e2e_model.ifc', process.env.BASE_URL ?? 'http://localhost:8081/').href;

/** Address the copy of the model with no georeferencing is served at, by the test. */
const LOCAL_MODEL_URL = new URL('e2e_model_local.ifc', MODEL_URL).href;

/** Projection of the model: Gauss-Krüger zone 4 on the Bessel ellipsoid, which MapStore does not define. */
const MODEL_CRS = {
    code: 'EPSG:5834',
    def: '+proj=tmerc +lat_0=0 +lon_0=12 +k=1 +x_0=4500000 +y_0=0 +ellps=bessel +units=m +no_defs',
    extent: [4386596, 5237914, 4613610, 6104496],
    worldExtent: [10.5, 47.27, 13.5, 55.09]
};

/** Where the georeferencing of the model puts its origin, east of Munich. */
const MODEL_ORIGIN = { longitude: 11.56996, latitude: 48.14954, height: 515, heading: 0 };

/** Centre of the map the models are added to: a model with no position is placed there, on the ground. */
const MODEL_MAP_CENTRE = { longitude: 10.4, latitude: 43.72, height: 0, heading: 0 };

/**
 * Where the scene places each IFC model, in the order they were added: longitude, latitude
 * and heading in degrees, height in metres, read from the matrix of the model.
 */
function modelPlacements(page) {
    return page.evaluate(() => {
        const container = document.getElementById('map');
        const key = Object.keys(container).find((name) => /^__react(InternalInstance|Fiber)\$/.test(name));
        let instance = container[key];
        while (instance && !instance.stateNode?.map?.scene) {
            instance = instance.return;
        }
        const { primitives } = instance.stateNode.map.scene;
        const degrees = (radians) => radians * 180 / Math.PI;
        const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
        const placements = [];
        for (let i = 0; i < primitives.length; i++) {
            const collection = primitives.get(i);
            const model = collection.length === 2 && collection.get(1).id === 'opaquePrimitive' ? collection.get(1) : undefined;
            if (model) {
                const matrix = Array.from(model.modelMatrix);
                const [x, y, z] = matrix.slice(12, 15);
                // Geodetic coordinates of the translation, on the WGS84 ellipsoid.
                const a = 6378137;
                const e2 = 6.69437999014e-3;
                const p = Math.hypot(x, y);
                const longitude = Math.atan2(y, x);
                let latitude = Math.atan2(z, p * (1 - e2));
                let height = 0;
                for (let step = 0; step < 6; step++) {
                    const n = a / Math.sqrt(1 - e2 * Math.sin(latitude) ** 2);
                    height = p / Math.cos(latitude) - n;
                    latitude = Math.atan2(z, p * (1 - e2 * n / (n + height)));
                }
                // The heading turns the x axis of the model from east towards south.
                const east = [-Math.sin(longitude), Math.cos(longitude), 0];
                const north = [-Math.sin(latitude) * Math.cos(longitude), -Math.sin(latitude) * Math.sin(longitude), Math.cos(latitude)];
                const xAxis = matrix.slice(0, 3);
                placements.push({
                    longitude: degrees(longitude),
                    latitude: degrees(latitude),
                    height,
                    heading: degrees(Math.atan2(-dot(xAxis, north), dot(xAxis, east)))
                });
            }
        }

        return placements;
    });
}

/** Waits for the scene to place the model added as number `index` where expected, within a metre and a hundredth of a degree of heading. */
async function expectModelPlacement(page, index, expected) {
    // Adding zero turns the "-0" of a rounded small negative number into "0".
    const rounded = ({ longitude, latitude, height, heading }) => ({
        longitude: Number(longitude.toFixed(5)) + 0,
        latitude: Number(latitude.toFixed(5)) + 0,
        height: Math.round(height) + 0,
        heading: Number(heading.toFixed(2)) + 0
    });
    await expect.poll(async() => {
        const placement = (await modelPlacements(page))[index];

        return placement && rounded(placement);
    }, { timeout: 30000, message: `placement of model ${index}` }).toEqual(rounded(expected));
}

/** Pixels in a colour in the square of 100 px at the centre of the globe. */
async function centrePixels(page, color) {
    const [x, y] = await globeCentre(page);

    return countColor(await page.screenshot({ clip: { x: x - 50, y: y - 50, width: 100, height: 100 } }), color);
}

/**
 * Adds an IFC model with no georeferencing and a georeferenced one to a 3D map from the
 * catalog, then identifies and moves the second.
 *
 * @param {object} expected `origin`: where the georeferenced model is placed when added
 */
async function ifcService(page, data, expected) {
    const map = await data.map({ data: {
        version: 2,
        map: {
            projection: 'EPSG:900913',
            center: { x: MODEL_MAP_CENTRE.longitude, y: MODEL_MAP_CENTRE.latitude, crs: 'EPSG:4326' },
            zoom: 14,
            layers: [background(), greenLayer()]
        }
    } });
    const catalog = page.locator('.ms-catalog-panel');
    const records = catalog.locator('.ms-catalog-card');
    const warning = page.getByText(/The model is placed on the center of the current view/);
    const identify = page.locator('#identify-container');
    const settings = page.locator('.ms-side-panel').filter({ has: page.locator('input[name="modelCenterLng"]') });
    const moved = { longitude: MODEL_ORIGIN.longitude + 0.05, latitude: MODEL_ORIGIN.latitude - 0.02, height: 800, heading: 30 };
    /** Adds the model at `url` as an IFC Model service titled `title`, and its only record to the map. */
    const addModel = async(title, url) => {
        await catalog.locator('.ms-catalog-service-btn:has(.glyphicon-plus)').click();
        await catalog.locator('select').first().selectOption({ label: 'IFC Model' });
        await catalog.getByRole('textbox').nth(0).fill(title);
        await catalog.getByRole('textbox').nth(1).fill(url);
        await catalog.getByRole('button', { name: 'Save' }).click();
        await expect(records).toHaveCount(1, { timeout: 30000 });
        await expect(records).toContainText(title);
        await expect(records).toContainText('v. IFC4');
        await records.locator('button:has(.glyphicon-plus)').first().click();
        await expect(page.locator('.ms-node-layer').filter({ hasText: title })).toBeVisible({ timeout: 15000 });
    };
    /** Types a value in a field of the position of the model. */
    const setField = (name, value) => settings.locator(`input[name="${name}"]`).fill(String(value));

    await test.step('Open the map in 3D, with the projection of the model defined in localConfig', async() => {
        await routeLocalConfig(page, (localConfig) => ({ ...localConfig, projectionDefs: [...localConfig.projectionDefs ?? [], MODEL_CRS] }));
        // The copy with no georeferencing is the model without its projected CRS and map conversion.
        await page.route(LOCAL_MODEL_URL, async(route) => {
            const model = await (await route.fetch({ url: MODEL_URL })).text();
            await route.fulfill({ contentType: 'application/octet-stream', body: model.replace(/^#\d+ = IFC(PROJECTEDCRS|MAPCONVERSION)\(.*$/gm, '') });
        });
        await page.goto('about:blank');
        await openMapViewer(page, map.id);
        await enter3D(page);
    });

    await test.step('Click on Catalog', async() => {
        await page.locator('button.ms-drawer-menu-button:has(.glyphicon-1-layer)').click();
        await moveAwayFromTooltips(page);
        await page.locator('button.toc-toolbar-button:has(.glyphicon-add-layer)').click();
        await expect(catalog).toBeVisible({ timeout: 15000 });
    });

    await test.step('Select the service of the model that is not georeferenced and add the layer', () =>
        addModel('E2E local model', LOCAL_MODEL_URL));

    await test.step('Check: a popup says that the model is at the centre of the view because it has no CRS, and the model is there', async() => {
        await expect(warning).toHaveText('The model is placed on the center of the current view because: the model has no defined CRS projection.');
        await expectModelPlacement(page, 0, MODEL_MAP_CENTRE);
        await page.locator('.notification-dismiss').last().click();
        await expect(warning).toHaveCount(0);
    });

    await test.step('Select the service of the georeferenced model and add the layer', () =>
        addModel('E2E georeferenced model', MODEL_URL));

    await test.step(`Check: the layer is visible on TOC, with no warning, and the model is at ${expected.origin.longitude}°E ${expected.origin.latitude}°N, ${expected.origin.height} m`, async() => {
        await expect(page.locator('.ms-node-layer')).toHaveText(['E2E georeferenced model', 'E2E local model', /^E2E overlay/]);
        await expectModelPlacement(page, 1, expected.origin);
        await expect(warning).toHaveCount(0);
        await catalog.locator('button:has(.glyphicon-1-close)').first().click();
    });

    await test.step('Zoom on it. Check: the camera is over the model, which covers the centre of the globe', async() => {
        await selectLayerNode(page, 'E2E georeferenced model');
        await layerToolbarButton(page, 'zoom-to').click();
        await expect.poll(async() => (await sceneState(page)).camera.latitude.toFixed(3), { timeout: 20000 }).toBe(MODEL_ORIGIN.latitude.toFixed(3));
        expect((await sceneState(page)).camera.longitude).toBeCloseTo(MODEL_ORIGIN.longitude, 2);
        // The model is white, the ground around it green.
        await expect.poll(() => centrePixels(page, WHITE), { timeout: 30000 }).toBe(10000);
    });

    await test.step('Click on it. Check: the GFI panel opens with the attributes of the site of the model', async() => {
        await page.mouse.click(...await globeCentre(page));
        await expect(identify).toHaveClass(/identify-active/, { timeout: 20000 });
        await expect(identify).toContainText('E2E georeferenced model');
        await expect(identify).toContainText(/GlobalId\s*27H\$neCQf1NwtmczxBInPR/);
        await expect(identify).toContainText(/CompositionType\s*ELEMENT/);
        await identify.locator('button:has(.glyphicon-1-close)').first().click();
    });

    await test.step('Click on Layer Settings and on Display', async() => {
        await layerToolbarButton(page, 'wrench').click();
        await page.locator('a:has(.glyphicon-eye-open)').filter({ visible: true }).first().click();
    });

    await test.step('Check: the Visibility limits can be changed, and the position of the model is the one it was added with', async() => {
        await expect(settings.getByText('Visibility limits')).toBeVisible();
        await expect(settings.getByText('Max value (excluded)')).toBeVisible();
        await expect(settings.getByText('Min value (included)')).toBeVisible();
        expect(Number(await settings.locator('input[name="modelCenterLng"]').inputValue())).toBeCloseTo(MODEL_ORIGIN.longitude, 5);
        expect(Number(await settings.locator('input[name="modelCenterLat"]').inputValue())).toBeCloseTo(MODEL_ORIGIN.latitude, 5);
        await expect(settings.locator('input[name="height"]')).toHaveValue('515');
        await expect(settings.locator('input[name="heading"]')).toHaveValue('0');
    });

    await test.step(`Change the Center to ${moved.longitude}, ${moved.latitude}`, async() => {
        await setField('modelCenterLng', moved.longitude);
        await setField('modelCenterLat', moved.latitude);
    });

    await test.step('Check: the model is at the new centre, and the ground is seen where it was', async() => {
        await expectModelPlacement(page, 1, { ...MODEL_ORIGIN, longitude: moved.longitude, latitude: moved.latitude });
        await expect.poll(() => centrePixels(page, GROUND_GREEN), { timeout: 20000 }).toBe(10000);
    });

    await test.step(`Change the Height to ${moved.height}`, () => setField('height', moved.height));

    await test.step(`Check: the model is ${moved.height} m high`, () =>
        expectModelPlacement(page, 1, { ...moved, heading: 0 }));

    await test.step(`Change Heading to ${moved.heading}`, () => setField('heading', moved.heading));

    await test.step(`Check: the model is turned by ${moved.heading}°`, () =>
        expectModelPlacement(page, 1, moved));

    await test.step('Check: the model with no georeferencing did not move', () =>
        expectModelPlacement(page, 0, MODEL_MAP_CENTRE));
}

describeIfFeature('cesium', 'IFC model', () => {
    test.beforeEach(async({ page }) => {
        test.skip(!hasFeature('geoserverDb'), 'Requires feature geoserverDb');
        test.skip(!hasFeature('sampleFiles'), 'Requires feature sampleFiles');
        await login(page);
    });

    test('IFC models are added from the catalog, placed by their georeferencing and moved', fromScenario('Maps/Options/Catalog — IFC Service'), ({ page, data }) =>
        ifcService(page, data, { origin: MODEL_ORIGIN }));

    test.fail('Counter-check: IFC models that are georeferenced are placed at the centre of the view', COUNTER_CHECK, ({ page, data }) =>
        ifcService(page, data, { origin: MODEL_MAP_CENTRE }));
});

/**
 * Point cloud of the fixture (scripts/make-3dtiles-fixture.mjs), where the boxes are: 36 red
 * points, and 36 blue points 10 m above them and 8 m to the east. Drawn wide, each blue point
 * covers part of a red one, which the lighting shades along the blue point.
 */
const CLOUD_URL = new URL('tileset-points.json', TILESET_URL).href;
const CLOUD_POINTS = 36;

/**
 * Pixels of the point cloud around the centre of the globe: the `blue` ones of the upper
 * points, the `red` ones of the lower points at their full colour, the `shaded` ones of the
 * lower points darkened by the lighting and the mean red, 0 to 255, of those (`shade`);
 * `drawn` counts every pixel with a colour, the ones on the edge of a point included.
 */
async function cloudPixels(page) {
    const [x, y] = await globeCentre(page);
    const { pixels, channels } = decodePng(await page.screenshot({ clip: { x: x - 120, y: y - 120, width: 240, height: 240 } }));
    const counts = { blue: 0, red: 0, shaded: 0, drawn: 0 };
    let shade = 0;
    for (let offset = 0; offset < pixels.length; offset += channels) {
        const [red, green, blue] = pixels.subarray(offset, offset + 3);
        if (Math.max(red, green, blue) - Math.min(red, green, blue) > 30) {
            counts.drawn++;
        }
        if (green < 10 && red < 10 && blue > 245) {
            counts.blue++;
        } else if (green < 10 && blue < 10 && red > 245) {
            counts.red++;
        } else if (green < 10 && blue < 10 && red > 10) {
            counts.shaded++;
            shade += red;
        }
    }

    return { ...counts, shade: counts.shaded ? Math.round(shade / counts.shaded) : 0 };
}

/**
 * Waits for a value of `cloudPixels` to get to the expected one, within a tolerance.
 *
 * @param {'blue'|'red'|'shaded'|'shade'|'drawn'} name
 */
async function expectCloudPixels(page, name, expected, tolerance = Math.ceil(expected * 0.05)) {
    await expect.poll(async() => {
        const value = (await cloudPixels(page))[name];

        return Math.abs(value - expected) <= tolerance ? expected : value;
    }, { timeout: 20000, message: `${name} of the point cloud, within ${tolerance}` }).toBe(expected);
}

/**
 * Sets the shading options of a point cloud layer and reads their effect on the globe.
 *
 * @param {object} expected `pointSide`: side in pixels of a point for each maximum
 * attenuation; `shade`: mean red of the shaded pixels for each lighting strength;
 * `shaded`: shaded pixels for each lighting radius
 */
async function pointCloudShading(page, data, expected) {
    const settings = page.locator('.ms-side-panel').filter({ hasText: 'Format' });
    const field = (label) => settings.locator('.form-group').filter({ hasText: label }).locator('input[type="number"]');
    const attenuation = settings.getByRole('checkbox', { name: /Enable attenuation/ });
    const lighting = settings.getByRole('checkbox', { name: /Enable lighting/ });
    const bluePixels = (side) => CLOUD_POINTS * side ** 2;

    await test.step('Open the map', () =>
        open3D(page, data, tilesMap([tilesLayer({ id: 'e2e_cloud', url: CLOUD_URL, title: 'E2E cloud' })])));

    await test.step('Select the point cloud layer on TOC, click on Settings and on Display', async() => {
        await openLayersDrawer(page);
        await selectLayerNode(page, 'E2E cloud');
        await layerToolbarButton(page, 'wrench').click();
        await page.locator('a:has(.glyphicon-eye-open)').filter({ visible: true }).first().click();
        await expect(settings.getByText('Visualization options')).toHaveCount(0);
    });

    await test.step('Change the Format to Point Cloud', async() => {
        await settings.locator('.form-group').filter({ hasText: 'Format' }).locator('.Select-control').click();
        await page.locator('.Select-option').filter({ hasText: 'Point Cloud' }).click();
    });

    await test.step('Check: the visualization options are shown, off, and the points are drawn as single pixels', async() => {
        await expect(settings.getByText('Visualization options')).toBeVisible();
        await expect(attenuation).not.toBeChecked();
        await expect(lighting).not.toBeChecked();
        await expect(lighting).toBeDisabled();
        await expect(field('Maximum attenuation')).toBeDisabled();
        await expect(field('Maximum attenuation')).toHaveValue('4');
        // A point that is not on the centre of a pixel is spread over the pixels next to it.
        await expect.poll(async() => (await cloudPixels(page)).drawn, { timeout: 20000 }).toBeGreaterThanOrEqual(2 * CLOUD_POINTS);
        expect((await cloudPixels(page)).drawn).toBeLessThanOrEqual(2 * CLOUD_POINTS * 4);
    });

    await test.step('Enable attenuation', () => attenuation.check());

    await test.step(`Check: with the maximum attenuation of 4 px the blue points are squares of ${expected.pointSide[4]} px`, async() => {
        await expect(field('Maximum attenuation')).toBeEnabled();
        await expectCloudPixels(page, 'blue', bluePixels(expected.pointSide[4]));
    });

    await test.step('Change the Max attenuation to 8', () => field('Maximum attenuation').fill('8'));

    await test.step(`Check: the blue points are squares of ${expected.pointSide[8]} px`, () =>
        expectCloudPixels(page, 'blue', bluePixels(expected.pointSide[8])));

    await test.step('Enable the lighting: the attenuation turned it on, with strength 1 and radius 1', async() => {
        await expect(lighting).toBeChecked();
        await expect(field('Lighting strength')).toHaveValue('1');
        await expect(field('Lighting radius')).toHaveValue('1');
    });

    await test.step(`Check: ${expected.shaded[1]} pixels of the red points are shaded, to a red of ${expected.shade[1]}`, async() => {
        await expectCloudPixels(page, 'shaded', expected.shaded[1]);
        await expectCloudPixels(page, 'shade', expected.shade[1], 10);
    });

    await test.step('Change the Lighting strength to 3', () => field('Lighting strength').fill('3'));

    await test.step(`Check: the same pixels are shaded to a red of ${expected.shade[3]}`, async() => {
        await expectCloudPixels(page, 'shade', expected.shade[3], 10);
        await expectCloudPixels(page, 'shaded', expected.shaded[1]);
    });

    await test.step('Change the Lighting radius to 3', () => field('Lighting radius').fill('3'));

    await test.step(`Check: ${expected.shaded[3]} pixels of the red points are shaded`, () =>
        expectCloudPixels(page, 'shaded', expected.shaded[3]));

    await test.step('Change the Lighting strength to 0. Check: no pixel of the red points is shaded', async() => {
        await field('Lighting strength').fill('0');
        await expectCloudPixels(page, 'shaded', 0, 0);
        await expectCloudPixels(page, 'blue', bluePixels(expected.pointSide[8]));
    });
}

describeIfFeature('cesium', 'Point cloud', () => {
    test.beforeEach(async({ page }) => {
        test.skip(!hasFeature('geoserverDb'), 'Requires feature geoserverDb');
        test.skip(!hasFeature('sampleFiles'), 'Requires feature sampleFiles');
        await login(page);
    });

    test('Point cloud shading options change the size and the lighting of the points', fromScenario('Maps/TOC — Point cloud shading options'), ({ page, data }) =>
        pointCloudShading(page, data, { pointSide: { 4: 4, 8: 8 }, shade: { 1: 155, 3: 59 }, shaded: { 1: 316, 3: 880 } }));

    test.fail('Counter-check: Point cloud shading draws points of 6 px with a maximum attenuation of 8 px', COUNTER_CHECK, ({ page, data }) =>
        pointCloudShading(page, data, { pointSide: { 4: 4, 8: 6 }, shade: { 1: 155, 3: 59 }, shaded: { 1: 316, 3: 880 } }));
});
