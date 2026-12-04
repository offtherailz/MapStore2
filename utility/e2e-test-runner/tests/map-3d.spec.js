import { test, expect, describeIfFeature, fromScenario } from './fixtures.js';
import { hasFeature, getServiceUrl } from './config.js';
import { login, ensureSignedIn } from './helpers/auth.js';
import { FIXTURE_LAYER_NAME, fixtureLayer, openMapViewer, openLayersDrawer, selectLayerNode, layerToolbarButton } from './helpers/map.js';
import { saveFromViewer } from './helpers/details.js';
import { countColor, decodePng, findShapes } from './helpers/pixels.js';
import { routeLocalConfig } from './helpers/localConfig.js';

const RED = '#ff0000';
const WHITE = '#ffffff';
/** Colour of the lines drawn by the 3D measure tools. */
const MEASURE_LINE = '#ffcc33';

const background = () => fixtureLayer({ id: 'e2e_background', title: 'E2E background', group: 'background', search: undefined });

function map3d(layers = [], { center = { x: 12.5, y: 41.9 }, zoom = 6 } = {}) {
    return { version: 2, map: { projection: 'EPSG:900913', center: { ...center, crs: 'EPSG:4326' }, zoom, layers: [background(), ...layers] } };
}

/**
 * State of the Cesium scene, as the globe shows it: the labels drawn by the measure tools
 * (they are drawn in the canvas, not in the DOM), the viewer settings applied to the scene,
 * the camera and whether the visible tiles are loaded. The CesiumMap component keeps the
 * Cesium viewer as its `map`; it is reached through the React instance of its container.
 */
function globeState(page) {
    return page.evaluate(() => {
        const container = document.getElementById('map');
        const key = Object.keys(container).find((name) => /^__react(InternalInstance|Fiber)\$/.test(name));
        let instance = container[key];
        while (instance && !instance.stateNode?.map?.scene) {
            instance = instance.return;
        }
        const { scene } = instance.stateNode.map;
        const labels = [];
        const collect = (collection) => {
            for (const primitive of collection._primitives ?? []) {
                if (primitive._labels) {
                    labels.push(...primitive._labels.filter((label) => label.show).map((label) => label.text));
                } else {
                    collect(primitive);
                }
            }
        };
        collect(scene.primitives);
        const { longitude, latitude, height } = scene.camera.positionCartographic;

        return {
            labels,
            tilesLoaded: scene.globe.tilesLoaded,
            skyAtmosphere: scene.skyAtmosphere?.show,
            groundAtmosphere: scene.globe.showGroundAtmosphere,
            fog: scene.fog.enabled,
            depthTestAgainstTerrain: scene.globe.depthTestAgainstTerrain,
            collisionDetection: scene.screenSpaceCameraController.enableCollisionDetection,
            camera: { longitude: longitude * 180 / Math.PI, latitude: latitude * 180 / Math.PI, height }
        };
    });
}

async function open3D(page, data, config) {
    const map = await data.map({ data: config });
    await openMapViewer(page, map.id);
    await page.locator('button:has(.glyphicon-3d)').click();
    await expect(page.locator('.cesium-widget canvas')).toBeVisible({ timeout: 30000 });
    // The globe loads its imagery after the canvas appears.
    await expect.poll(async() => (await globeState(page)).tilesLoaded, { timeout: 30000 }).toBe(true);

    return map;
}

function globe(page) {
    return page.locator('.cesium-widget');
}

async function globePixels(page, color, tolerance = 30) {
    return countColor(await globe(page).screenshot(), color, tolerance);
}

/** Colour of the pin the search draws on its result. */
const SEARCH_PIN = '#c8334a';

/** Height of that pin, whose tip is on the result. */
const SEARCH_PIN_HEIGHT = 41;

/** Search pins and red squares of the cities of the fixture layer drawn on the globe. */
async function searchPins(page) {
    const screenshot = await globe(page).screenshot();

    return { pins: findShapes(screenshot, SEARCH_PIN, { tolerance: 30 }), cities: findShapes(screenshot, RED, { tolerance: 30 }) };
}

/**
 * Waits for the search pin to be drawn with its tip on the only city in view: the pin is
 * centred half its height above the square of the city.
 */
async function expectPinOnCity(page) {
    await expect(async() => {
        const { pins, cities } = await searchPins(page);
        expect(pins).toHaveLength(1);
        expect(cities).toHaveLength(1);
        const [pin] = pins;
        const [city] = cities;
        expect(Math.abs(pin.x - city.x), `pin at x ${pin.x}, city at x ${city.x}`).toBeLessThanOrEqual(2);
        expect(Math.abs(city.y - pin.y - SEARCH_PIN_HEIGHT / 2), `pin at y ${pin.y}, city at y ${city.y}`).toBeLessThanOrEqual(3);
    }).toPass({ timeout: 20000 });
}

/** Point of the globe at an offset from the centre of the viewport. */
async function globePoint(page, dx, dy) {
    const box = await globe(page).boundingBox();

    return [box.x + box.width / 2 + dx, box.y + box.height / 2 + dy];
}

/** Square of the globe viewport around its centre: the whole globe and its halo at zoom 1. */
async function globeAround(page, size = 300) {
    const box = await globe(page).boundingBox();

    return page.screenshot({ clip: { x: box.x + (box.width - size) / 2, y: box.y + (box.height - size) / 2, width: size, height: size } });
}

/** Pixels of a screenshot where blue clearly dominates red, as in the sky atmosphere. */
function countBluish(png) {
    const { channels, pixels } = decodePng(png);
    let count = 0;
    for (let i = 0; i < pixels.length; i += channels) {
        if (pixels[i + 2] > pixels[i] + 15 && pixels[i + 2] > 30) {
            count++;
        }
    }

    return count;
}

const settingsDialog = (page) => page.getByRole('dialog').filter({ hasText: 'Map settings' });

async function openSettings(page) {
    await page.locator('#mapstore-sidebar button:has(.glyphicon-cog), button.btn-tray:has(.glyphicon-cog)').first().click();
    await expect(settingsDialog(page)).toBeVisible();
}

async function closeSettings(page) {
    await settingsDialog(page).locator('button:has(.glyphicon-1-close)').first().click();
    await expect(settingsDialog(page)).toHaveCount(0);
}

/** Zoom limits of the globe, in metres from the ground. */
const MIN_ZOOM_DISTANCE = 100000;
const MAX_ZOOM_DISTANCE = 5000000;

/** Sets the zoom limits of the globe in the cesium options of the Map plugin. */
function withZoomLimits(config) {
    const plugins = config.plugins.desktop.map((plugin) => plugin?.name === 'Map'
        ? { ...plugin, cfg: { ...plugin.cfg, mapOptions: { ...plugin.cfg?.mapOptions, cesium: {
            ...plugin.cfg?.mapOptions?.cesium,
            minimumZoomDistance: MIN_ZOOM_DISTANCE,
            maximumZoomDistance: MAX_ZOOM_DISTANCE
        } } } }
        : plugin);

    return { ...config, plugins: { ...config.plugins, desktop: plugins } };
}

/** Turns the mouse wheel over the centre of the globe. */
async function wheel(page, steps, deltaY) {
    await page.mouse.move(...await globePoint(page, 0, 0));
    for (let step = 0; step < steps; step++) {
        await page.mouse.wheel(0, deltaY);
        await page.waitForTimeout(100);
    }
    // The camera keeps moving for a while after the last turn.
    await page.waitForTimeout(2000);
}

/** Height of the camera, as saved with the map. */
async function savedCameraHeight(page, api, mapId) {
    await saveFromViewer(page);
    const { viewerOptions } = (await api.getData(mapId)).map;

    return viewerOptions.cameraPosition.height;
}

/** [lon, lat] of two fixture cities. */
const MILAN = [9.19, 45.4642];
const NAPLES = [14.2681, 40.8518];

/** Place search on the fixture cities, through the local WFS. */
function citiesSearch() {
    return {
        override: true,
        services: [{
            type: 'wfs',
            name: 'E2E cities',
            displayName: '${properties.name}',
            priority: 1,
            options: {
                url: `${getServiceUrl('geoserver')}/wfs`,
                typeName: FIXTURE_LAYER_NAME,
                queriableAttributes: ['name'],
                maxFeatures: 5,
                srsName: 'EPSG:4326'
            }
        }]
    };
}

describeIfFeature('cesium', 'Map in 3D', () => {
    test.beforeEach(async({ page }) => {
        test.skip(!hasFeature('geoserverDb'), 'Requires feature geoserverDb');
        await login(page);
    });

    test('The 3D viewer settings change the globe and are saved with the map', fromScenario('Maps/Options/Cesium — Cesium viewer settings'), async({ page, data, api }) => {
        // The whole globe is in view: the sky atmosphere is the blue halo around it.
        const map = await open3D(page, data, map3d([], { zoom: 1 }));
        const settings = page.getByRole('dialog').filter({ hasText: 'Map settings' });
        const halo = () => globeAround(page).then((png) => countBluish(png));
        const whiteGlobe = () => globeAround(page).then((png) => countColor(png, WHITE, 5));

        await test.step('Open the settings: the 3D options are listed, the sky atmosphere is on', async() => {
            await openSettings(page);
            for (const option of ['Show sky atmosphere', 'Show ground atmosphere', 'Show fog', 'Enable depth test against terrain', 'Enable terrain collision detection']) {
                await expect(settings.getByLabel(option)).toBeVisible();
            }
            await expect(settings.getByLabel('Show sky atmosphere')).toBeChecked();
            await closeSettings(page);
            expect(await globeState(page)).toMatchObject({ skyAtmosphere: true, groundAtmosphere: false, fog: false, depthTestAgainstTerrain: false });
        });
        const haloBefore = await halo();
        expect(haloBefore).toBeGreaterThan(200);

        await test.step('Disable the sky atmosphere: the halo around the globe disappears', async() => {
            await openSettings(page);
            await settings.getByLabel('Show sky atmosphere').uncheck();
            await closeSettings(page);
            await expect.poll(halo, { timeout: 15000 }).toBeLessThan(haloBefore / 10);
            // The globe itself is unchanged.
            expect(await whiteGlobe()).toBeGreaterThan(10000);
            expect((await globeState(page)).skyAtmosphere).toBe(false);
        });
        // The background WMS draws the globe white, without its tint.
        const whiteBefore = await whiteGlobe();
        expect(whiteBefore).toBeGreaterThan(10000);

        await test.step('Enable the ground atmosphere: the white globe gets tinted', async() => {
            await openSettings(page);
            await settings.getByLabel('Show ground atmosphere').check();
            await closeSettings(page);
            await expect.poll(whiteGlobe, { timeout: 15000 }).toBeLessThan(whiteBefore / 10);
            expect((await globeState(page)).groundAtmosphere).toBe(true);
        });

        // Fog shows only on the horizon of a tilted camera and the depth test only with a
        // terrain: on this globe they are checked on the Cesium scene.
        await test.step('Enable the fog: the scene draws it', async() => {
            await openSettings(page);
            await settings.getByLabel('Show fog').check();
            await closeSettings(page);
            await expect.poll(async() => (await globeState(page)).fog).toBe(true);
        });

        await test.step('Enable the depth test against terrain: the globe applies it', async() => {
            await openSettings(page);
            await settings.getByLabel('Enable depth test against terrain').check();
            await closeSettings(page);
            await expect.poll(async() => (await globeState(page)).depthTestAgainstTerrain).toBe(true);
        });

        await test.step('Open the settings again: the depth test is still enabled', async() => {
            await openSettings(page);
            await expect(settings.getByLabel('Enable depth test against terrain')).toBeChecked();
            await closeSettings(page);
        });

        await test.step('Save: the settings are stored with the map', async() => {
            await saveFromViewer(page);
            const { map: saved } = await api.getData(map.id);
            expect(saved.mapOptions).toMatchObject({
                showSkyAtmosphere: false,
                showGroundAtmosphere: true,
                enableFog: true,
                depthTestAgainstTerrain: true
            });
        });
    });

    test('Terrain collision detection is turned off', fromScenario('Maps/Options/Cesium — Cesium viewer settings'), async({ page, data }) => {
        // The option shows as active when the map has no value for it, but the first click
        // stores the negation of that missing value, true, so it stays active
        // (handleConfigUpdate in plugins/map/mapsettings/MapSettings.jsx toggles
        // `!options[key]` while the checkbox reads a missing value as true).
        test.fail();
        await open3D(page, data, map3d());
        await page.locator('#mapstore-sidebar button:has(.glyphicon-cog), button.btn-tray:has(.glyphicon-cog)').first().click();
        const collision = page.getByRole('dialog').filter({ hasText: 'Map settings' }).getByLabel('Enable terrain collision detection');
        await expect(collision).toBeChecked();
        await collision.click();
        await expect(collision).not.toBeChecked({ timeout: 3000 });
    });

    test('3D measures are drawn, labelled and exported as GeoJSON', fromScenario('Maps/Options/Measure — Export 3D Measurement', 'Maps/Options/Measure — 3D Measurement tools (@GH-8488 @GH-10000)'), async({ page, data }) => {
        await open3D(page, data, map3d());
        const toolButton = (glyph) => page.locator(`button:has(.glyphicon-${glyph})`).first();
        // Clicking the active tool turns it off: the 3D distance tool is active when the measure opens.
        const selectTool = async(glyph) => {
            if (!/\bactive\b/.test(await toolButton(glyph).getAttribute('class'))) {
                await toolButton(glyph).click();
            }
            await expect(toolButton(glyph)).toHaveClass(/\bactive\b/);
        };
        const click = async(dx, dy) => page.mouse.click(...await globePoint(page, dx, dy));
        const finish = async(dx, dy) => page.mouse.dblclick(...await globePoint(page, dx, dy));
        const labels = async() => (await globeState(page)).labels;
        // Labels added by a drawing: the static label of the measure and its segments, plus the
        // one following the cursor.
        const labelsAdded = async(before, pattern) => {
            let added = [];
            await expect.poll(async() => {
                const now = await labels();
                added = now.filter((label) => !before.includes(label));
                return added.some((label) => pattern.test(label));
            }, { timeout: 10000 }).toBe(true);

            return added.filter((label) => pattern.test(label));
        };
        const measureLine = () => globePixels(page, MEASURE_LINE);

        await test.step('Open the measure tool: the seven 3D tools are offered', async() => {
            expect(await measureLine()).toBe(0);
            await page.locator('button:has(.glyphicon-1-ruler)').first().click();
            const tools = toolButton('polyline-3d').locator('xpath=..').locator('button .glyphicon');
            await expect(tools).toHaveCount(7);
            expect(await tools.evaluateAll((glyphs) => glyphs.map((glyph) => glyph.className.replace(/.*glyphicon-/, ''))))
                .toEqual(['1-measure-length', 'polyline-3d', 'polygon-3d', 'point-coordinates', 'height-from-terrain', 'angle', 'slope']);
        });

        let metres;
        await test.step('Draw a line: the line and its length in metres are on the globe', async() => {
            await selectTool('polyline-3d');
            const before = await labels();
            await click(-100, -50);
            await finish(100, 50);
            const [length] = await labelsAdded(before, /^\d+\.\d{2} m$/);
            metres = parseFloat(length);
            // About 500 km between the two clicks at this zoom.
            expect(metres).toBeGreaterThan(100000);
            expect(await measureLine()).toBeGreaterThan(50);
        });

        await test.step('Select km: the length is shown in kilometres', async() => {
            // The unit selector of the measure toolbar, next to its tools.
            const unit = toolButton('polyline-3d').locator('xpath=ancestor::*[.//*[@role="combobox"]][1]').getByRole('combobox');
            await expect(unit.locator('.rw-input')).toHaveText('m');
            await unit.click();
            await page.getByRole('option', { name: 'km', exact: true }).click();
            await expect(unit.locator('.rw-input')).toHaveText('km');
            await expect.poll(labels).toContain(`${(metres / 1000).toFixed(2)} km`);
        });

        await test.step('Geodesic distance: a second line with its own length', async() => {
            await selectTool('1-measure-length');
            const before = await labels();
            await click(-100, 80);
            await finish(100, 120);
            const [length] = await labelsAdded(before, /^\d+\.\d{2} m$/);
            expect(parseFloat(length)).toBeGreaterThan(100000);
        });

        await test.step('Area: the polygon and its area', async() => {
            await selectTool('polygon-3d');
            const before = await labels();
            await click(-80, -80);
            await click(80, -80);
            await finish(0, 60);
            const [area] = await labelsAdded(before, /^\d+\.\d{2} m²$/);
            expect(parseFloat(area)).toBeGreaterThan(1e9);
        });

        await test.step('Point coordinates: latitude, longitude and altitude of the point', async() => {
            await selectTool('point-coordinates');
            const before = await labels();
            await click(30, 30);
            const [position] = await labelsAdded(before, /^Latitude: -?\d+\.\d{6}\nLongitude: -?\d+\.\d{6}\nAltitude: -?\d+\.\d{2} m$/);
            // The point is a few pixels south east of the centre of the map, Rome (41.9, 12.5).
            const [, lat, lon] = position.match(/Latitude: (\S+)\nLongitude: (\S+)/).map(Number);
            expect(lat).toBeGreaterThan(40.9);
            expect(lat).toBeLessThan(41.9);
            expect(lon).toBeGreaterThan(12.5);
            expect(lon).toBeLessThan(13.5);
        });

        await test.step('Height from terrain: the height of the point', async() => {
            await selectTool('height-from-terrain');
            const before = await labels();
            await click(-30, 30);
            await labelsAdded(before, /^-?\d+\.\d{2} m$/);
        });

        await test.step('Angle: the angle between the two lines', async() => {
            await selectTool('angle');
            const before = await labels();
            await click(-120, 100);
            await click(-60, 140);
            await finish(0, 100);
            const [angle] = await labelsAdded(before, /^\d+\.\d{2} °$/);
            expect(parseFloat(angle)).toBeGreaterThan(0);
            expect(parseFloat(angle)).toBeLessThan(180);
        });

        await test.step('Slope: the slope of the triangle', async() => {
            await selectTool('slope');
            const before = await labels();
            await click(120, -100);
            await click(160, -60);
            await finish(200, -100);
            const [slope] = await labelsAdded(before, /^\d+\.\d{2} °$/);
            expect(parseFloat(slope)).toBeLessThan(90);
        });

        await test.step('Export: every measure is in the GeoJSON, the length in kilometres', async() => {
            const download = page.waitForEvent('download');
            await toolButton('ext-json').click();
            const exported = JSON.parse(Buffer.concat(await (await (await download).createReadStream()).toArray()).toString());
            expect(exported.type).toBe('FeatureCollection');
            const measures = exported.features.filter(({ properties }) => properties.measureType);
            expect(measures.map(({ properties }) => properties.measureType).sort())
                .toEqual(['ANGLE_3D', 'AREA_3D', 'HEIGHT_FROM_TERRAIN', 'POINT_COORDINATES', 'POLYLINE_DISTANCE_3D', 'SLOPE', 'length']);
            const line = measures.find(({ properties }) => properties.measureType === 'POLYLINE_DISTANCE_3D');
            expect(line.properties.length).toBeCloseTo(metres, 0);
            expect(line.properties.label).toBe(`${(metres / 1000).toFixed(2)} km`);
        });

        await test.step('Deselect the measure tool: the measures leave the globe', async() => {
            await page.locator('button:has(.glyphicon-1-ruler)').first().click();
            await expect(toolButton('polyline-3d')).toHaveCount(0);
            await expect.poll(labels).toEqual([]);
            await expect.poll(measureLine).toBe(0);
        });
    });

    test('The attribute table zooms to a feature in 3D', fromScenario('Maps/Options/Cesium — Zoom to extent on 3D mode'), async({ page, data }) => {
        // Zooming to a point with the attribute table open brings the camera about 150 m above
        // the point, and the globe stays blank there: neither the background nor the point is
        // drawn. The point extent is widened from the max zoom for the map padding
        // (applyPaddingToBounds and ZOOM_TO_EXTENT_HOOK in components/map/cesium/Map.jsx,
        // changed by #13052, which this version includes).
        test.fail();
        // Centred on Milan, so that zooming to Rome moves the camera.
        await open3D(page, data, map3d([fixtureLayer()], { center: { x: 9.19, y: 45.46 } }));
        const before = await globe(page).screenshot();
        expect(countColor(before, RED)).toBeGreaterThan(20);

        await openLayersDrawer(page);
        await selectLayerNode(page, 'e2e_points');
        await layerToolbarButton(page, 'features-grid').click();
        await page.locator('.react-grid-Row').filter({ hasText: 'Roma' }).locator('.glyphicon-zoom-to').click();

        await expect.poll(async() => (await globe(page).screenshot()).equals(before), { timeout: 20000 }).toBe(false);
        // Rome is still drawn.
        await expect.poll(() => globePixels(page, RED), { timeout: 20000 }).toBeGreaterThan(5);
    });

    test('Coordinates and places are searched in 3D', fromScenario('Maps/Options/Search_bar — Search by coordinate in 3D mode'), async({ page, data }) => {
        const config = map3d([fixtureLayer()]);
        config.map.text_search_config = citiesSearch();
        await open3D(page, data, config);
        const searchBar = page.locator('#search-bar-container, .search-bar-container, [class*="search-bar"]').first();
        const camera = async() => (await globeState(page)).camera;
        const start = await camera();
        expect((await searchPins(page)).pins).toHaveLength(0);

        await test.step('Search a place: the globe flies to it', async() => {
            await page.getByPlaceholder('Search by location name').fill('Milano');
            const result = page.locator('[class*="search-result"]').filter({ hasText: 'Milano' }).first();
            await expect(result).toBeVisible({ timeout: 20000 });
            await result.click();
            await expect.poll(async() => {
                const { longitude, latitude, height } = await camera();
                return Math.abs(longitude - MILAN[0]) < 0.05 && Math.abs(latitude - MILAN[1]) < 0.05 && height < start.height / 2;
            }, { timeout: 20000 }).toBe(true);
            await test.step('Check: a pin marks Milano on the globe', () => expectPinOnCity(page));
        });

        await test.step('Back to the start, then search the coordinates of Naples: the globe zooms on them', async() => {
            await page.locator('#mapstore-zoomtomaxextent').click();
            await expect.poll(async() => (await camera()).height, { timeout: 20000 }).toBeGreaterThan(start.height / 2);
            await searchBar.locator('button:has(.glyphicon-menu-hamburger)').click();
            await page.getByRole('menuitem', { name: /Search by coordinates/ }).click();
            await page.getByPlaceholder('lat').fill(String(NAPLES[1]));
            await page.getByPlaceholder('lon').fill(String(NAPLES[0]));
            await searchBar.locator('button:has(.glyphicon-search)').click();
            await expect.poll(async() => {
                const { longitude, latitude, height } = await camera();
                return Math.abs(longitude - NAPLES[0]) < 0.05 && Math.abs(latitude - NAPLES[1]) < 0.05 && height < start.height / 2;
            }, { timeout: 20000 }).toBe(true);
            await test.step('Check: a pin marks Naples on the globe', () => expectPinOnCity(page));
        });
    });

    test('The zoom of the globe stays within the configured distances', fromScenario('Maps/Options/Cesium — UX for simple 3D navigation'), async({ page, api, data }) => {
        await routeLocalConfig(page, withZoomLimits);
        await page.reload();
        await ensureSignedIn(page);
        const map = await open3D(page, data, map3d());

        await wheel(page, 40, -500);
        expect(await savedCameraHeight(page, api, map.id)).toBeGreaterThanOrEqual(MIN_ZOOM_DISTANCE * 0.95);
        await wheel(page, 40, 500);
        expect(await savedCameraHeight(page, api, map.id)).toBeLessThanOrEqual(MAX_ZOOM_DISTANCE * 1.05);
    });

    test('Zoom to initial view brings the globe back to the saved camera', fromScenario('Maps/Options/Cesium — UX for simple 3D navigation'), async({ page, data }) => {
        // From the saved camera the five cities of the fixture are in view; close to Rome,
        // only Rome is.
        const config = map3d([fixtureLayer()]);
        config.map.viewerOptions = {
            cameraPosition: { longitude: 12.5, latitude: 42.5, height: 2500000 },
            orientation: { heading: 0, pitch: -Math.PI / 2, roll: 0 }
        };
        await open3D(page, data, config);
        // The cities are drawn as their tiles arrive: the count is read once it holds steady.
        let saved = 0;
        await expect.poll(async() => {
            const previous = saved;
            saved = await globePixels(page, RED);
            return saved > 0 && saved === previous;
        }, { timeout: 20000, intervals: [1000] }).toBe(true);

        await expect(async() => {
            await wheel(page, 3, -300);
            expect(await globePixels(page, RED)).toBeLessThan(saved / 2);
        }).toPass({ timeout: 30000 });
        await page.locator('#mapstore-zoomtomaxextent').click();
        await expect.poll(() => globePixels(page, RED), { timeout: 15000 }).toBeGreaterThan(saved * 0.8);
    });
});
