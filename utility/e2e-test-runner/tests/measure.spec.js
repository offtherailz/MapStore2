import { test, expect, fromScenario } from './fixtures.js';
import { login } from './helpers/auth.js';
import { openMapViewer } from './helpers/map.js';
import { moveAwayFromTooltips } from './helpers/navigation.js';
import { applyAndSave, savedAnnotations } from './helpers/annotations.js';
import { mapPixels } from './helpers/pixels.js';

/** Line of a measure while the measure tool draws it. */
const MEASURING_YELLOW = '#ffcc33';
/** Line of a length measure kept as a layer or an annotation. */
const MEASURE_ORANGE = '#ff9548';

function romeMap() {
    return { version: 2, map: { projection: 'EPSG:900913', center: { x: 12.5, y: 41.9, crs: 'EPSG:4326' }, zoom: 6, layers: [] } };
}

/** Measure toolbar: it appears under the search bar when the tool is on. */
async function openMeasure(page) {
    await page.locator('button:has(.glyphicon-1-ruler)').first().click();
    await expect(page.locator('button:has(.glyphicon-1-measure-length)')).toBeVisible();
}

/** The measure toolbar: the innermost element holding both its first tool and its close button. */
function measureToolbar(page) {
    return page.locator('div')
        .filter({ has: page.locator('button:has(.glyphicon-1-measure-length)') })
        .filter({ has: page.locator('button:has(.glyphicon-1-close)') })
        .last();
}

function measureButton(page, glyph) {
    return measureToolbar(page).locator(`button:has(.glyphicon-${glyph})`).first();
}

/** Point in the map at an offset from the centre of the viewport. */
async function mapPoint(page, dx, dy) {
    const box = await page.locator('.ol-viewport').boundingBox();

    return [box.x + box.width / 2 + dx, box.y + box.height / 2 + dy];
}

async function drawLine(page) {
    await page.mouse.click(...await mapPoint(page, -100, -50));
    await page.mouse.dblclick(...await mapPoint(page, 100, 50));
}

async function drawPolygon(page) {
    await page.mouse.click(...await mapPoint(page, -100, -80));
    await page.mouse.click(...await mapPoint(page, 100, -80));
    await page.mouse.dblclick(...await mapPoint(page, 0, 80));
}

/**
 * The labels the measure tool draws on the map, e.g. "406,694.36 m". Scoped to the map:
 * the scale bar of the footer has the same format.
 */
function measureLabels(page, unit = '(m|km)(²)?') {
    return page.locator('.ol-viewport').getByText(new RegExp(`^[\\d,.]+ ${unit}$`));
}

function measureLabel(page, unit) {
    return measureLabels(page, unit).first();
}

test.describe('Measure', () => {
    test.beforeEach(async({ page, data }, testInfo) => {
        await login(page);
        const map = await data.map({ data: romeMap() });
        testInfo.annotations.push({ type: 'map', description: String(map.id) });
        await openMapViewer(page, map.id);
        await openMeasure(page);
    });

    test('Lengths, areas and bearings are measured, in the selected unit', fromScenario('Maps/Options/Measure — Add Measure'), async({ page }) => {
        await test.step('Length, then in kilometres', async() => {
            await drawLine(page);
            await expect(measureLabel(page, 'm')).toBeVisible();
            await measureToolbar(page).getByRole('combobox').click();
            await page.getByRole('option', { name: 'km', exact: true }).click();
            await expect(measureLabel(page, 'km')).toBeVisible();
        });

        await test.step('Area', async() => {
            await measureButton(page, '1-measure-area').click();
            await drawPolygon(page);
            await expect(measureLabel(page, '(m|km)²')).toBeVisible();
        });

        await test.step('Bearing', async() => {
            await measureButton(page, '1-measure-bearing').click();
            await drawLine(page);
            await expect(page.locator('.ol-viewport').getByText(/[NS] [\d.]+° [\d.']*.*[EW]/).first()).toBeVisible();
        });

        await test.step('Closing the tool clears the measures', async() => {
            await measureButton(page, '1-close').click();
            await expect(measureLabels(page)).toHaveCount(0);
        });
    });

    test('A measure is exported as GeoJSON', fromScenario('Maps/Options/Measure — Download a measure'), async({ page }) => {
        await drawLine(page);
        const label = measureLabel(page, 'm');
        await expect(label).toBeVisible();
        const metres = Number((await label.textContent()).replace(/[^\d.]/g, ''));

        const download = page.waitForEvent('download');
        await measureButton(page, 'ext-json').click();
        const file = await download;
        const geojson = JSON.parse(Buffer.concat(await (await file.createReadStream()).toArray()).toString());
        expect(geojson.type).toBe('FeatureCollection');
        const measures = geojson.features.filter(({ properties }) => properties.measureType);
        expect(measures.map(({ geometry, properties }) => [geometry.type, properties.measureType])).toEqual([['LineString', 'length']]);
        expect(measures[0].properties.length).toBeCloseTo(metres, 0);
    });

    test('A measure is added to the map as a layer', fromScenario('Maps/Options/Measure — Add measure as layer'), async({ page }) => {
        await test.step('Draw a line', async() => {
            await drawLine(page);
            await expect(measureLabel(page, 'm')).toBeVisible();
            expect(await mapPixels(page, MEASURE_ORANGE, 12)).toBe(0);
        });

        await test.step('Add as layer: the measure is in the TOC', async() => {
            await measureButton(page, 'add-layer').click();
            await page.locator('button.ms-drawer-menu-button:has(.glyphicon-1-layer)').click();
            await moveAwayFromTooltips(page);
            await expect(page.locator('.ms-node-layer')).toHaveCount(1, { timeout: 15000 });
            await expect(page.locator('.ms-node-layer')).toHaveText(/^\s*Measurements(\d+ %)?\s*$/);
        });

        await test.step('Close the measure panel: the measure layer stays drawn on the map', async() => {
            await measureButton(page, '1-close').click();
            await expect(page.locator('button:has(.glyphicon-1-measure-length)')).toHaveCount(0);
            // The line drawn by the tool is gone, the one of the layer stays.
            await expect.poll(() => mapPixels(page, MEASURING_YELLOW, 20)).toBe(0);
            expect(await mapPixels(page, MEASURE_ORANGE, 12)).toBeGreaterThan(100);
            await expect(page.locator('.ms-node-layer')).toHaveCount(1);
        });
    });

    test('A measure is turned into an annotation and saved with the map', fromScenario('Maps/Options/Measure — Add measure as annotation (@GH-8536)'), async({ page, api }, testInfo) => {
        const mapId = testInfo.annotations.find(({ type }) => type === 'map').description;
        const warning = page.getByText(/annotation drawing interactions has been deactivated because the 'Measure' plugin/i);

        await test.step('Draw a line and add it as annotation: the annotations panel opens with the measure', async() => {
            await drawLine(page);
            await expect(measureLabel(page, 'm')).toBeVisible();
            await measureButton(page, 'comment').click();
            await expect(page.getByRole('button', { name: /Geometries/ })).toBeVisible({ timeout: 15000 });
            await page.getByRole('button', { name: /Geometries/ }).click();
            // The measured line becomes a geometry of the annotation, named after the measure.
            await expect(page.locator('input[value="length"]')).toHaveCount(1);
            await expect.poll(() => mapPixels(page, MEASURE_ORANGE, 12)).toBeGreaterThan(100);
        });

        // Only one of the two tools draws on the map: the measure tool stays on and keeps
        // measuring, while the annotation drawing waits for it to close.
        await test.step('The measure tool keeps drawing, the annotation drawing is off', async() => {
            await expect(warning).toBeVisible();
            await expect(measureLabels(page)).toHaveCount(0);
            await page.mouse.click(...await mapPoint(page, 150, -150));
            await page.mouse.dblclick(...await mapPoint(page, 300, -100));
            await expect(measureLabel(page, 'm')).toBeVisible();
            await expect(page.locator('input[value="length"]')).toHaveCount(1);
        });

        await test.step('Close the measure tool: the annotation drawing is back', async() => {
            await measureButton(page, '1-close').click();
            await expect(warning).toHaveCount(0);
            await expect(measureLabels(page)).toHaveCount(0);
        });

        await test.step('Save: the measure annotation is in the TOC, on the map and in the saved map', async() => {
            await page.getByRole('button', { name: /Properties/ }).click();
            await page.getByRole('textbox', { name: 'Title' }).fill('E2E measure annotation');
            await applyAndSave(page);
            await expect(page.locator('.ms-node-layer').filter({ hasText: 'E2E measure annotation' })).toBeVisible();
            expect(await mapPixels(page, MEASURE_ORANGE, 12)).toBeGreaterThan(100);
            const layers = await savedAnnotations(api, mapId);
            expect(layers.map(({ title }) => title)).toEqual(['E2E measure annotation']);
            const geometries = layers[0].features.filter(({ properties }) => properties.annotationType);
            expect(geometries.map(({ geometry, properties }) => [geometry.type, properties.name])).toEqual([['LineString', 'length']]);
        });
    });
});
