import { inflateRawSync } from 'zlib';
import { test, expect, describeIfFeature, fromScenario } from './fixtures.js';
import { hasFeature } from './config.js';
import { login } from './helpers/auth.js';
import { supports } from './adapter.js';
import { fixtureLayer, mapConfig, FIXTURE_FEATURES, FIXTURE_LAYER_TITLE } from './helpers/map.js';
import { openDashboard, addWidget, wizardNext, saveWidget, selectComboByLabel, chooseChartType, pickFixtureLayer } from './helpers/dashboard.js';
import { findShapes } from './helpers/pixels.js';

async function saveWithTitle(page, title) {
    await page.getByText('Title', { exact: true }).locator('xpath=following::input[1]').fill(title);
    await saveWidget(page);
}

/**
 * Files of a zip archive, read from its central directory.
 *
 * @param {Buffer} zip
 * @returns {Object<string, Buffer>} content of each file, by name
 */
function unzip(zip) {
    const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    const count = zip.readUInt16LE(end + 10);
    const files = {};
    let entry = zip.readUInt32LE(end + 16);
    for (let i = 0; i < count; i++) {
        const method = zip.readUInt16LE(entry + 10);
        const size = zip.readUInt32LE(entry + 20);
        const nameLength = zip.readUInt16LE(entry + 28);
        const extraLength = zip.readUInt16LE(entry + 30);
        const commentLength = zip.readUInt16LE(entry + 32);
        const local = zip.readUInt32LE(entry + 42);
        const name = zip.toString('utf8', entry + 46, entry + 46 + nameLength);
        const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
        const content = zip.subarray(start, start + size);
        files[name] = method === 8 ? inflateRawSync(content) : content;
        entry += 46 + nameLength + extraLength + commentLength;
    }

    return files;
}

/**
 * Records of a dBase table, the attributes of a Shapefile.
 *
 * @param {Buffer} dbf
 * @returns {object[]} one object per record, by field name, values trimmed
 */
function dbfRecords(dbf) {
    const count = dbf.readUInt32LE(4);
    const headerLength = dbf.readUInt16LE(8);
    const recordLength = dbf.readUInt16LE(10);
    const fields = [];
    for (let offset = 32; dbf[offset] !== 0x0d; offset += 32) {
        fields.push({ name: dbf.toString('latin1', offset, offset + 11).replace(/\0.*$/, ''), length: dbf[offset + 16] });
    }

    return Array.from({ length: count }, (_, i) => {
        // Each record starts with its deletion flag.
        let offset = headerLength + i * recordLength + 1;
        return Object.fromEntries(fields.map(({ name, length }) => {
            const value = dbf.toString('latin1', offset, offset + length).trim();
            offset += length;
            return [name, value];
        }));
    });
}

/** Colour of the circles of the default style of the fixture layer. */
const CITY_COLOR = '#3075e9';

/** Population of Rome, the only fixture city inside the area drawn by {@link filterOnRome}. */
const ROME_POPULATION = 2748000;
/** Population of all the fixture cities: Roma, Milano, Napoli, Firenze and Genova. */
const TOTAL_POPULATION = 2748000 + 1352000 + 913000 + 361000 + 561000;

/**
 * Opens the filter of the widget being built and searches with a rectangle drawn around
 * Rome on the map that opens next to it, which leaves the other fixture cities out.
 */
async function filterOnRome(page) {
    await page.locator('button:has(.glyphicon-filter)').filter({ visible: true }).first().click();
    await expect(page.getByText('Attribute filter')).toBeVisible();
    await expect(page.getByText('Area of interest')).toBeVisible();
    const map = page.locator('.ol-viewport').filter({ visible: true }).first();
    await expect(map).toBeVisible({ timeout: 20000 });
    const area = page.locator('.panel').filter({ hasText: 'Area of interest' }).last();
    await area.getByText('Filter type', { exact: true }).locator('xpath=following::*[@role="combobox"][1]').click();
    await page.locator('.rw-list-option').filter({ visible: true }).filter({ hasText: /^Rectangle$/ }).click();
    // The map zooms on the layer: the five cities are drawn once it has settled, in the
    // same place on two screenshots in a row. Rome is the second southernmost, after Naples.
    let cities = [];
    await expect.poll(async() => {
        const previous = JSON.stringify(cities);
        cities = findShapes(await map.screenshot(), CITY_COLOR).sort((a, b) => a.y - b.y);
        return cities.length === FIXTURE_FEATURES.length && JSON.stringify(cities) === previous;
    }, { timeout: 30000 }).toBe(true);
    const rome = cities[FIXTURE_FEATURES.length - 2];
    const box = await map.boundingBox();
    await page.mouse.click(box.x + rome.x - 30, box.y + rome.y - 30);
    await page.mouse.click(box.x + rome.x + 30, box.y + rome.y + 30);
    await page.locator('#query-toolbar-query').click();
}

describeIfFeature('geoserverIntegration', 'Dashboard widget data', () => {
    test.beforeEach(async({ page }) => {
        test.skip(!hasFeature('geoserverDb'), 'Requires feature geoserverDb');
        await login(page);
    });

    test('The data downloaded from a table widget follow its quick filter', fromScenario('Dashboard/Widget — Exporting data from Table Widget with a QuickFilters'), async({ page, data }) => {
        // The export query of a table widget is built by wfsFilterSelector
        // (web/client/selectors/layerdownload.js), which adds the quick filters only when
        // the widget also has a filter of its own: with a quick filter alone the WFS query
        // has no filter and every feature is exported.
        test.fail();
        const dashboard = await data.dashboard();
        const map = await data.map({ data: mapConfig([fixtureLayer()]) });
        const card = page.locator('.mapstore-widget-card').filter({ has: page.locator('.react-grid-Container') }).first();

        await openDashboard(page, dashboard.id);

        await test.step('Add a table widget on the fixture layer', async() => {
            await addWidget(page, 'Table');
            await pickFixtureLayer(page, FIXTURE_LAYER_TITLE);
            await wizardNext(page);
            await wizardNext(page);
            await saveWithTitle(page, 'E2E downloadable table');
            await expect(card.getByText(`${FIXTURE_FEATURES.length} Items`)).toBeVisible({ timeout: 30000 });
        });

        await test.step('Filter the table on Roma with its quick filter', async() => {
            // The quick filters of a table appear once another widget depends on it.
            await addWidget(page, 'Map');
            await page.getByText(map.name, { exact: true }).first().click();
            await wizardNext(page);
            await page.locator('button:has(.glyphicon-unplug)').filter({ visible: true }).first().click();
            await wizardNext(page);
            await saveWithTitle(page, 'E2E dependent map');
            // The quick filter of the name column, the second one of the filter row.
            await card.locator('.react-grid-HeaderRow').nth(1).locator('input[type="text"]').nth(1).fill('Roma');
            await expect(card.getByText('1 Item', { exact: true })).toBeVisible({ timeout: 30000 });
        });

        const shapefile = await test.step('Download the data of the widget as a Shapefile', async() => {
            await card.locator('button:has(.glyphicon-option-vertical)').click();
            await page.getByRole('menuitem', { name: 'Download Data' }).click();
            const panel = page.locator('.modal-dialog').filter({ hasText: 'Export Data' }).last();
            await panel.locator('.Select-control .Select-arrow-zone').first().click();
            await page.locator('.Select-option').filter({ hasText: /^Shapefile$/ }).click();
            const download = page.waitForEvent('download');
            await panel.getByRole('button', { name: 'Export' }).click();
            return Buffer.concat(await (await (await download).createReadStream()).toArray());
        });

        await test.step('The Shapefile holds only the feature of the quick filter', async() => {
            const files = unzip(shapefile);
            const dbf = Object.keys(files).find((name) => name.endsWith('.dbf'));
            expect(dbf, `no .dbf in ${Object.keys(files).join(', ')}`).toBeTruthy();
            expect(dbfRecords(files[dbf]).map((record) => record.name)).toEqual(['Roma']);
        });
    });

    test('A counter is filtered by an area drawn in its builder', fromScenario('Dashboard/Widget — Filtering capabilities for widgets'), async({ page, data }) => {
        test.skip(!supports('dashboardSpatialFilter'), 'No area filter in the widgets here');
        const dashboard = await data.dashboard();

        await openDashboard(page, dashboard.id);

        await test.step('Build a counter of the population of the fixture layer', async() => {
            await addWidget(page, 'Counter');
            await pickFixtureLayer(page, FIXTURE_LAYER_TITLE);
            await wizardNext(page);
            await selectComboByLabel(page, 'Use', 'population');
            await selectComboByLabel(page, 'Operation', 'SUM');
            await expect(page.getByText(String(TOTAL_POPULATION), { exact: true })).toBeVisible({ timeout: 30000 });
        });

        await test.step('Draw a rectangle around Rome in the filter of the widget and search', async() => {
            await filterOnRome(page);
        });

        await test.step('The preview counts only the population of Rome', async() => {
            await expect(page.getByText(String(ROME_POPULATION), { exact: true })).toBeVisible({ timeout: 30000 });
            await expect(page.getByText(String(TOTAL_POPULATION), { exact: true })).toHaveCount(0);
        });

        await test.step('Name the widget and add it', async() => {
            await wizardNext(page);
            await saveWithTitle(page, 'E2E filtered counter');
        });

        await test.step('The widget on the dashboard counts only the population of Rome', async() => {
            const card = page.locator('.mapstore-widget-card').filter({ hasText: 'E2E filtered counter' });
            await expect(card.getByText(String(ROME_POPULATION), { exact: true })).toBeVisible({ timeout: 30000 });
            await expect(card.getByText(String(TOTAL_POPULATION), { exact: true })).toHaveCount(0);
        });
    });

    test('A bar chart is filtered by an area drawn in its builder', fromScenario('Dashboard/Widget — Filtering capabilities for widgets'), async({ page, data }) => {
        test.skip(!supports('dashboardSpatialFilter'), 'No area filter in the widgets here');
        const dashboard = await data.dashboard();
        const plot = page.locator('.js-plotly-plot').last();

        await openDashboard(page, dashboard.id);

        await test.step('Build a bar chart of the population by category', async() => {
            await addWidget(page, 'Chart');
            await pickFixtureLayer(page, FIXTURE_LAYER_TITLE);
            await wizardNext(page);
            await chooseChartType(page, 'Bar Chart');
            await selectComboByLabel(page, 'X Attribute', 'category');
            await selectComboByLabel(page, 'Y Attribute', 'population');
            await selectComboByLabel(page, 'Operation', 'SUM');
            await expect(plot.getByText('capital', { exact: true })).toBeVisible({ timeout: 30000 });
            await expect(plot.getByText('city', { exact: true })).toBeVisible();
        });

        await test.step('Draw a rectangle around Rome in the filter of the widget and search', async() => {
            await filterOnRome(page);
        });

        await test.step('The preview shows only the category of Rome', async() => {
            await expect(plot.getByText('capital', { exact: true })).toBeVisible({ timeout: 30000 });
            await expect(plot.getByText('city', { exact: true })).toHaveCount(0);
        });

        await test.step('Name the widget and add it', async() => {
            await expect.poll(async() => {
                await wizardNext(page);
                return page.getByText('Configure Widget Info').isVisible();
            }, { timeout: 15000 }).toBe(true);
            await saveWithTitle(page, 'E2E filtered chart');
        });

        await test.step('The chart on the dashboard shows only the category of Rome', async() => {
            const card = page.locator('.mapstore-widget-card').filter({ hasText: 'E2E filtered chart' });
            await expect(card.locator('.js-plotly-plot').getByText('capital', { exact: true })).toBeVisible({ timeout: 30000 });
            await expect(card.locator('.js-plotly-plot').getByText('city', { exact: true })).toHaveCount(0);
        });
    });

    test('A table is filtered by an area drawn in its builder', fromScenario('Dashboard/Widget — Filtering capabilities for widgets'), async({ page, data }) => {
        test.skip(!supports('dashboardSpatialFilter'), 'No area filter in the widgets here');
        const dashboard = await data.dashboard();

        await openDashboard(page, dashboard.id);

        await test.step('Build a table of the fixture layer', async() => {
            await addWidget(page, 'Table');
            await pickFixtureLayer(page, FIXTURE_LAYER_TITLE);
            await wizardNext(page);
            await expect(page.getByText('Configure table options')).toBeVisible({ timeout: 15000 });
        });

        await test.step('Draw a rectangle around Rome in the filter of the widget and search', async() => {
            await filterOnRome(page);
        });

        await test.step('Name the widget and add it', async() => {
            await wizardNext(page);
            await saveWithTitle(page, 'E2E filtered table');
        });

        await test.step('The table on the dashboard lists only Rome', async() => {
            const card = page.locator('.mapstore-widget-card').filter({ hasText: 'E2E filtered table' });
            await expect(card.getByText('1 Item', { exact: true })).toBeVisible({ timeout: 30000 });
            await expect(card.getByText('Roma', { exact: true })).toBeVisible();
            await expect(card.getByText('Milano', { exact: true })).toHaveCount(0);
        });
    });
});
