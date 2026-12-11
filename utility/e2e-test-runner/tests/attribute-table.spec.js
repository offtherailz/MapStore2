import { test, expect, describeIfFeature, fromScenario, describedAs, COUNTER_CHECK, GLOBAL_STATE, testDetails } from './fixtures.js';
import { hasFeature } from './config.js';
import { login } from './helpers/auth.js';
import { moveAwayFromTooltips, openAppTarget, openDropdown } from './helpers/navigation.js';
import {
    fixtureLayer,
    fixtureTableLayer,
    mapConfig,
    openMapViewer,
    openLayersDrawer,
    selectLayerNode,
    layerToolbarButton,
    scaleDenominator,
    importFile,
    FIXTURE_FEATURES,
    FIXTURE_LAYER_TITLE
} from './helpers/map.js';
import { viewerContextPayload } from './helpers/content.js';
import { insertFeature, deleteFeatures, findFeatures } from './api/wfs.js';
import { mapPixels, countColor, findShapes } from './helpers/pixels.js';

const background = () => fixtureLayer({ id: 'e2e_background', title: 'E2E background', group: 'background', search: undefined, visibility: false });

const grid = (page) => page.locator('.feature-grid-container');
const rows = (page) => page.locator('.react-grid-Row');
const row = (page, text) => rows(page).filter({ hasText: text });
const toolbar = (page, id) => page.locator(`#${id}`);

/** Opens the attribute table of a layer of the open map. */
async function openAttributeTable(page, title) {
    await openLayersDrawer(page);
    await selectLayerNode(page, title);
    await layerToolbarButton(page, 'features-grid').click();
    await expect(grid(page)).toBeVisible({ timeout: 30000 });
    await expect(rows(page).first().or(page.getByText('No Features Available')).first()).toBeVisible({ timeout: 30000 });
}

/**
 * Horizontal centre of a column. The grid renders its cells out of the column order, so
 * columns are found by the position of their header.
 */
async function columnX(page, column) {
    const header = page.locator('.react-grid-HeaderCell').filter({ hasText: new RegExp(`^${column}$`) }).first();
    const box = await header.boundingBox();

    return box.x + box.width / 2;
}

/** Quick filter cell of a column, below its header. */
async function filterCell(page, column) {
    // Bringing a filter into view scrolls its row alone: it is put back under the columns.
    await page.locator('.react-grid-HeaderRow').evaluateAll((headerRows) => {
        const { scrollLeft } = document.querySelector('.react-grid-Canvas');
        headerRows.forEach((headerRow) => { headerRow.scrollLeft = scrollLeft; });
    });
    const x = await columnX(page, column);
    const cells = page.locator('.react-grid-HeaderRow').nth(1).locator('.react-grid-HeaderCell');
    const count = await cells.count();

    for (let index = 0; index < count; index++) {
        const box = await cells.nth(index).boundingBox();
        if (box && box.x <= x && x <= box.x + box.width) {
            return cells.nth(index);
        }
    }
    throw new Error(`No quick filter for column ${column}`);
}

/** Types in the quick filter of a column. */
async function quickFilter(page, column, text) {
    const cell = await filterCell(page, column);
    await cell.locator('input[type="text"]').last().fill(text);
}

/** Picks the operator of a quick filter: '=', '>', 'isNull'... */
async function quickFilterOperator(page, column, operator) {
    const cell = await filterCell(page, column);
    await cell.locator('.rw-dropdownlist').click();
    await page.locator('.rw-list-option').filter({ visible: true }).filter({ hasText: new RegExp(`^${operator.replace(/[<>]/g, '\\$&')}$`) }).first().click();

    return cell;
}

/** Double clicks the cell of a column in a row, which starts editing it. */
async function openCell(page, rowLocator, column) {
    const x = await columnX(page, column);
    const editor = page.locator('.rdg-editor-container input');

    // Selecting an unselected row re-renders it and can swallow the double click.
    for (let attempt = 0; attempt < 3 && !await editor.first().isVisible(); attempt++) {
        const box = await rowLocator.boundingBox();
        await page.mouse.dblclick(x, box.y + box.height / 2);
        await editor.first().waitFor({ timeout: 2000 }).catch(() => {});
    }
    await expect(editor.first()).toBeVisible();
}

/** Edits a cell of a row in edit mode: double click, new value, Enter. */
async function editCell(page, rowText, column, value) {
    await openCell(page, row(page, rowText), column);
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type(String(value));
    await page.keyboard.press('Enter');
}

/** Ticks the selection box of a row. */
async function selectRow(rowLocator) {
    await rowLocator.locator('.react-grid-checkbox-container').first().click();
    await expect(rowLocator.locator('input[type="checkbox"]').first()).toBeChecked();
}

async function saveChanges(page) {
    // The table reloads its features after a save.
    const reload = page.waitForResponse((r) => r.request().method() === 'POST' && /GetFeature/.test(r.request().postData() ?? ''));
    await toolbar(page, 'fg-save-feature').click();
    const confirm = page.getByRole('button', { name: /^(Save|Yes|Confirm)$/ });
    if (await confirm.last().isVisible().catch(() => false)) {
        await confirm.last().click();
    }
    await expect(toolbar(page, 'fg-save-feature')).toBeHidden({ timeout: 20000 });
    await reload;
}

/** Deletes the selected rows, confirming it. */
async function removeSelected(page, count) {
    await toolbar(page, 'fg-remove-features').click();
    const dialog = page.locator('.modal-dialog, [role="dialog"]').filter({ hasText: `delete ${count} features` });
    await dialog.getByRole('button', { name: 'Delete' }).click();
}

/** Fill of the polygons in the default style of GeoServer. */
const POLYGON_FILL = '#aaaaaa';

/** Colour of the ring drawn around the features selected in the table. */
const HIGHLIGHT = '#3075e9';

/** Position in the page of a point of the map, given the one at the centre of the viewport. */
async function mapPosition(page, [lon, lat], [centerLon, centerLat], zoom) {
    const mercator = (x, y) => [x * 20037508.34 / 180, Math.log(Math.tan((90 + y) * Math.PI / 360)) * 6378137];
    const resolution = 156543.03392804097 / 2 ** zoom;
    const box = await page.locator('.ol-viewport').boundingBox();
    const [x, y] = mercator(lon, lat);
    const [centerX, centerY] = mercator(centerLon, centerLat);

    return [box.x + box.width / 2 + (x - centerX) / resolution, box.y + box.height / 2 - (y - centerY) / resolution];
}

/** Button of the table that filters by the features picked on the map, and clears that filter. */
const mapSelection = (page) => page.locator('.featuregrid-geometry-filter');

/** Names of the fixture cities listed by the table, sorted. */
const cities = (page) => rows(page).evaluateAll((elements, names) => elements
    .map((element) => names.find((name) => element.textContent.includes(name)))
    .sort(), FIXTURE_FEATURES);

/** Notes of the first row of e2e_types, wider than their column. */
const LONG_NOTES = 'A long note that does not fit in the width of its column, so the attribute table has to cut it and show it whole in a tooltip';

const closeTable = (page) => grid(page).locator('button:has(.glyphicon-1-close)').last().click();
const header = (page, column) => page.locator('.react-grid-HeaderCell').filter({ hasText: new RegExp(`^${column}$`) }).first();
const columnWidth = async(page, column) => Math.round((await header(page, column).boundingBox()).width);

/** Editor of the cell being edited: a date and time picker for the temporal columns. */
const cellEditor = (page) => page.locator('.rdg-editor-container');

/** Day of the month shown by an open calendar. */
const calendarDay = (page, day) => page.locator('.rw-calendar-grid td:not(.rw-off-range)').filter({ hasText: new RegExp(`^${day}$`) }).first();

/** Fills the value of a date or time quick filter and applies it. */
async function quickFilterDate(page, column, value) {
    const cell = await filterCell(page, column);
    const input = cell.locator('input.rw-input');
    await input.fill(value);
    await input.press('Enter');
}

/** Shows a month of 2024 in a calendar, going through its view of the months of a year. */
async function showMonthOf2024(page, calendar, month) {
    await calendar.locator('.rw-btn-view').click();
    while (Number(await calendar.locator('.rw-btn-view').innerText()) > 2024) {
        const year = await calendar.locator('.rw-btn-view').innerText();
        await calendar.locator('.rw-btn-left').click();
        await expect(calendar.locator('.rw-btn-view')).not.toHaveText(year);
    }
    await calendar.getByRole('gridcell', { name: `${month} 2024` }).click();
    await expect(calendar.locator('.rw-btn-view')).toHaveText(`${month} 2024`);
}

/** Picks the days of a month of 2024 as start and end of a range quick filter, set to the `><` operator. */
async function quickFilterDayRange(page, column, month, startDay, endDay) {
    const cell = await filterCell(page, column);
    await cell.locator('button').last().click();
    const picker = page.locator('.picker-container.range');
    for (const [tab, day] of [['Start', startDay], ['End', endDay]]) {
        await picker.locator('.range-tab').filter({ hasText: tab }).click();
        const calendar = picker.locator('.rw-calendar').filter({ visible: true }).first();
        await showMonthOf2024(page, calendar, month);
        await calendar.locator('td:not(.rw-off-range)').filter({ hasText: new RegExp(`^${day}$`) }).first().click();
    }
}

/** Whether an element is on screen and not covered: the page shows it at its centre. */
const shownAt = (locator) => locator.evaluate((element) => {
    const { left, top, width, height } = element.getBoundingClientRect();
    const [x, y] = [left + width / 2, top + height / 2];

    return x >= 0 && x <= window.innerWidth && element.contains(document.elementFromPoint(x, y));
});

/** Picks the start and the end of a range quick filter of a time column, set to the `><` operator. */
async function quickFilterTimeRange(page, column, start, end) {
    const cell = await filterCell(page, column);
    await cell.locator('button').last().click();
    const picker = page.locator('.picker-container.time');
    for (const [tab, time] of [['Start', start], ['End', end]]) {
        await picker.locator('.range-tab').filter({ hasText: tab }).click();
        await picker.locator('.dateTime-picker-hours .rw-list-option').filter({ visible: true }).filter({ hasText: new RegExp(`^${time}$`) }).click();
    }
}

/** Scrolls the table sideways until a column is in view. */
async function showColumn(page, column) {
    const left = await header(page, column).evaluate((element) => parseInt(element.style.left, 10));
    await page.locator('.react-grid-Canvas').evaluate((canvas, scrollLeft) => { canvas.scrollLeft = scrollLeft; }, Math.max(0, left - 400));
    await expect(header(page, column)).toBeInViewport({ ratio: 1 });
}

/** Leaves the cell being edited by clicking another cell of its row, which keeps the value picked. */
async function leaveCell(page, rowLocator, column = 'label') {
    const box = await rowLocator.boundingBox();
    await page.mouse.click(await columnX(page, column), box.y + box.height / 2);
    await expect(cellEditor(page)).toHaveCount(0);
}

describeIfFeature('geoserverIntegration', 'Attribute table', () => {
    test.beforeEach(async({ page }) => {
        test.skip(!hasFeature('geoserverDb'), 'Requires feature geoserverDb');
        await login(page);
    });

    test.describe('Editing', () => {
        const name = `E2E edit ${Date.now()}`;

        test.beforeEach(async() => {
            await insertFeature('e2e_edit', { name, category: 'town', population: 10 }, [10.5, 44.5]);
        });

        test.afterEach(async() => {
            for (const value of [name, `${name} edited`, `${name} new`]) {
                await deleteFeatures('e2e_edit', 'name', value);
            }
        });

        test('Several attributes of a feature are edited and saved', testDetails(fromScenario(
            'Maps/TOC/Attribute_Table — Edit Attribute Table (@GH-9956 @GH-11489)',
            'Maps/TOC/Attribute_Table — Editing multiple fields in Attribute Table (@GH-10648)'
        ), GLOBAL_STATE), async({ page, data }) => {
            const map = await data.map({ data: mapConfig([background(), fixtureTableLayer('e2e_edit')]) });

            await openMapViewer(page, map.id);
            await openAttributeTable(page, 'e2e_edit');
            await quickFilter(page, 'name', name);
            await expect(rows(page)).toHaveCount(1);
            await toolbar(page, 'fg-edit-mode').click();
            await editCell(page, name, 'category', 'village');
            await editCell(page, name, 'population', 25);
            await saveChanges(page);

            await expect.poll(async() => (await findFeatures('e2e_edit', 'name', name))[0]?.properties)
                .toMatchObject({ category: 'village', population: 25 });
        });

        test('A feature is deleted', testDetails(fromScenario('Maps/TOC/Attribute_Table — Delete a feature'), GLOBAL_STATE), async({ page, data }) => {
            const map = await data.map({ data: mapConfig([background(), fixtureTableLayer('e2e_edit')]) });

            await openMapViewer(page, map.id);
            await openAttributeTable(page, 'e2e_edit');
            await quickFilter(page, 'name', name);
            await expect(rows(page)).toHaveCount(1);
            await toolbar(page, 'fg-edit-mode').click();
            await selectRow(row(page, name));
            await removeSelected(page, 1);

            await expect.poll(async() => (await findFeatures('e2e_edit', 'name', name)).length, { timeout: 20000 }).toBe(0);
        });

        test('A new feature is drawn on the map and saved with its attributes', testDetails(fromScenario('Maps/TOC/Attribute_Table — Create new geometry'), GLOBAL_STATE), async({ page, data }) => {
            const map = await data.map({ data: mapConfig([background(), fixtureTableLayer('e2e_edit')]) });

            await openMapViewer(page, map.id);
            await openAttributeTable(page, 'e2e_edit');
            await toolbar(page, 'fg-edit-mode').click();
            await toolbar(page, 'fg-add-feature').click();
            await toolbar(page, 'fg-draw-feature').click();
            await page.mouse.click(700, 250);
            // The new row gets its geometry: the toolbar offers to delete it.
            await expect(toolbar(page, 'fg-delete-geometry')).toBeVisible();
            await openCell(page, rows(page).first(), 'name');
            await page.keyboard.type(`${name} new`);
            await page.keyboard.press('Enter');
            await expect(rows(page).first()).toContainText(`${name} new`);
            await saveChanges(page);

            await expect.poll(async() => (await findFeatures('e2e_edit', 'name', `${name} new`))[0]?.geometry?.type, { timeout: 20000 }).toBe('Point');
        });
    });

    test.describe('Snapping', () => {
        const name = `E2E snap ${Date.now()}`;

        test.afterEach(async() => {
            await deleteFeatures('e2e_areas', 'name', name);
        });

        test('A polygon is drawn snapping to the vertices of its layer and of another one', testDetails(fromScenario('Maps/TOC/Attribute_Table — Support Editing with snapping (@GH-7869)'), GLOBAL_STATE), async({ page, data }) => {
            // The south east corner of the area and the south west one of the building, 0.4 degrees apart.
            const areaCorner = [10.4, 42.0];
            const buildingCorner = [10.8, 42.0];
            const center = [10.6, 41.9];
            const config = mapConfig([background(), fixtureTableLayer('e2e_areas'), fixtureTableLayer('e2e_buildings')]);
            config.map.center = { x: center[0], y: center[1], crs: 'EPSG:4326' };
            config.map.zoom = 9;
            const map = await data.map({ data: config });
            const snap = toolbar(page, 'snap-button');
            const settings = snap.locator('xpath=following-sibling::ul');
            // A menu opened while the toolbar is still rendering closes again: openDropdown retries.
            const openSettings = () => openDropdown(snap.locator('xpath=following-sibling::button'), settings.locator('input[type="number"]'));

            // A spot inside the triangle drawn below, out of the area and of the building.
            const inside = async() => {
                const [x, y] = await mapPosition(page, [10.6, 42.03], center, 9);

                return countColor(await page.screenshot({ clip: { x: x - 3, y: y - 3, width: 6, height: 6 } }), POLYGON_FILL, 10);
            };

            await openMapViewer(page, map.id);
            // The area is drawn, the spot is empty.
            await expect.poll(() => mapPixels(page, POLYGON_FILL, 10), { timeout: 20000 }).toBeGreaterThan(1000);
            expect(await inside()).toBe(0);
            await openAttributeTable(page, 'e2e_areas');
            await toolbar(page, 'fg-edit-mode').click();
            await expect(snap).toBeVisible();
            await snap.click();
            await expect(snap).toHaveClass(/active|success/);

            const tolerance = settings.locator('input[type="number"]');
            // The menu can close again while the toolbar renders: the value is typed with it open.
            await expect(async() => {
                await openSettings();
                await expect(tolerance).toHaveValue(/^(10|20)$/, { timeout: 2000 });
                await tolerance.fill('20', { timeout: 2000 });
                await expect(tolerance).toHaveValue('20', { timeout: 2000 });
            }).toPass({ timeout: 20000 });
            await page.keyboard.press('Escape');

            await toolbar(page, 'fg-add-feature').click();
            await openCell(page, rows(page).first(), 'name');
            await page.keyboard.type(name);
            await page.keyboard.press('Enter');
            await toolbar(page, 'fg-draw-feature').click();

            // Each click falls 14 pixels off the corner, out of the default tolerance and within
            // the new one: snapping moves the vertex onto the corner.
            const [areaX, areaY] = await mapPosition(page, areaCorner, center, 9);
            await page.mouse.move(areaX + 12, areaY - 8, { steps: 4 });
            await page.mouse.click(areaX + 12, areaY - 8);

            await openSettings();
            await settings.locator('.Select-control').click();
            await page.locator('.Select-option').filter({ hasText: /^e2e_buildings$/ }).click();
            await page.keyboard.press('Escape');

            const [buildingX, buildingY] = await mapPosition(page, buildingCorner, center, 9);
            await page.mouse.move(buildingX - 12, buildingY - 8, { steps: 4 });
            await page.mouse.click(buildingX - 12, buildingY - 8);
            const [apexX, apexY] = await mapPosition(page, [10.6, 42.1], center, 9);
            await page.mouse.dblclick(apexX, apexY);
            await expect(toolbar(page, 'fg-delete-geometry')).toBeVisible();
            await saveChanges(page);

            const vertices = async() => (await findFeatures('e2e_areas', 'name', name))[0]?.geometry?.coordinates?.[0]?.slice(0, 2);
            await expect.poll(vertices, { timeout: 20000 }).toEqual([areaCorner, buildingCorner]);

            await test.step('The new polygon is drawn on the map', async() => {
                await closeTable(page);
                await expect.poll(inside, { timeout: 20000 }).toBe(36);
            });
        });
    });

    test('Editing can be disabled for a layer', fromScenario('Maps/TOC/Attribute_Table — Attribute Table in read only mode (@GH-9180)'), async({ page, data }) => {
        // Centred on Torino, the feature of the layer, to identify it with a click.
        const config = mapConfig([background(), fixtureTableLayer('e2e_edit')]);
        config.map.center = { x: 7.6869, y: 45.0703, crs: 'EPSG:4326' };
        config.map.zoom = 10;
        const map = await data.map({ data: config });
        const identify = page.locator('.identify-active');
        const identifyCenter = async() => {
            const box = await page.locator('.ol-viewport').boundingBox();
            await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
            await expect(identify.getByText('name = Torino')).toBeVisible({ timeout: 20000 });
        };

        await openMapViewer(page, map.id);
        await identifyCenter();
        await expect(identify.locator('button:has(.glyphicon-pencil)')).toHaveCount(1);
        await identify.locator('.ms-close').click();

        await openLayersDrawer(page);
        await selectLayerNode(page, 'e2e_edit');
        await layerToolbarButton(page, 'wrench').click();
        await page.getByRole('checkbox', { name: /Disable editing on Attribute table/i }).check();
        await page.locator('.ms-close:has(.glyphicon-1-close)').filter({ visible: true }).first().click();

        await layerToolbarButton(page, 'features-grid').click();
        await expect(grid(page)).toBeVisible({ timeout: 30000 });
        await expect(toolbar(page, 'fg-search')).toBeVisible();
        await expect(toolbar(page, 'fg-edit-mode')).toHaveCount(0);

        await closeTable(page);
        await identifyCenter();
        await expect(identify.locator('button:has(.glyphicon-info-sign)')).toHaveCount(1);
        await expect(identify.locator('button:has(.glyphicon-pencil)')).toHaveCount(0);
    });

    test.describe('Hidden columns', () => {
        // Enough rows for the table to scroll: it then renders the rows it shows again.
        const label = `E2E scroll ${Date.now()}`;
        const ROWS = 30;

        test.beforeEach(async() => {
            for (let index = 0; index < ROWS; index++) {
                await insertFeature('e2e_types', { label, amount: index }, [10.5, 44.5]);
            }
        });

        test.afterEach(async() => {
            await deleteFeatures('e2e_types', 'label', label);
        });

        test('Hidden columns are kept with the map', testDetails(fromScenario('Maps/TOC/Attribute_Table — Configure hidden columns (@GH-9219 @GH-10570)'), GLOBAL_STATE), async({ page, data }) => {
            const map = await data.map({ data: mapConfig([background(), fixtureTableLayer('e2e_types')]) });
            const body = page.locator('.react-grid-Canvas');
            let resized;

            await openMapViewer(page, map.id);
            await openAttributeTable(page, 'e2e_types');

            await test.step('Resize a column', async() => {
                const initial = await columnWidth(page, 'label');
                const handle = await header(page, 'label').locator('.react-grid-HeaderCell__draggable').boundingBox();
                await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
                await page.mouse.down();
                await page.mouse.move(handle.x + handle.width / 2 + 120, handle.y + handle.height / 2, { steps: 6 });
                await page.mouse.up();
                await expect.poll(() => columnWidth(page, 'label')).toBeGreaterThan(initial + 100);
                resized = await columnWidth(page, 'label');
            });

            await test.step('Scroll down the attribute table: the column keeps its size', async() => {
                expect(await body.evaluate((element) => element.scrollTop)).toBe(0);
                // Scrolling reads the next page of features, and the columns are built again.
                const nextPage = page.waitForResponse((r) => r.request().method() === 'POST' && /GetFeature/.test(r.request().postData() ?? '')
                    && /startIndex="[1-9]/.test(r.request().postData() ?? ''));
                await rows(page).first().hover();
                await page.mouse.wheel(0, 600);
                await nextPage;
                await expect.poll(() => body.evaluate((element) => element.scrollTop)).toBeGreaterThan(200);
                await expect(row(page, 'Type 1')).toHaveCount(0);
                expect(await columnWidth(page, 'label')).toBe(resized);
            });

            await test.step('Hide some columns, close the panel and save the map', async() => {
                await toolbar(page, 'fg-grid-settings').click();
                await page.getByRole('checkbox', { name: 'notes' }).uncheck();
                await expect(header(page, 'notes')).toHaveCount(0);
                await toolbar(page, 'fg-grid-settings').click();
                await expect(page.getByRole('checkbox', { name: 'notes' })).toHaveCount(0);
                await page.locator('.ms-brand-navbar button:has(.glyphicon-floppy-disk)').first().click();
                await expect(page.getByText('Saved successfully')).toBeVisible({ timeout: 20000 });
                await moveAwayFromTooltips(page);
            });

            await test.step('Open the table again: the hidden column is not shown and the resized one keeps its size', async() => {
                await openAppTarget(page, '#/');
                await openMapViewer(page, map.id);
                await openAttributeTable(page, 'e2e_types');
                await expect(header(page, 'label')).toBeVisible();
                await expect(header(page, 'amount')).toBeVisible();
                await expect(header(page, 'notes')).toHaveCount(0);
                expect(await columnWidth(page, 'label')).toBe(resized);
            });
        });
    });

    test('The features are filtered by the viewport', fromScenario('Maps/TOC/Attribute_Table — Filter data with the current viewport'), async({ page, data }) => {
        // Zoomed on Rome, far from the other cities.
        const config = mapConfig([background(), fixtureLayer()]);
        config.map.center = { x: 12.4964, y: 41.9028, crs: 'EPSG:4326' };
        config.map.zoom = 11;
        const map = await data.map({ data: config });

        await openMapViewer(page, map.id);
        await openAttributeTable(page, FIXTURE_LAYER_TITLE);
        await expect(rows(page)).toHaveCount(FIXTURE_FEATURES.length);
        await toolbar(page, 'fg-viewportFilter-button').click();
        await expect(rows(page)).toHaveCount(1, { timeout: 20000 });
        await expect(row(page, 'Roma')).toBeVisible();

        await page.getByRole('combobox', { name: 'Scale:' }).selectOption('5');
        await expect(rows(page)).toHaveCount(FIXTURE_FEATURES.length, { timeout: 20000 });

        // Zooming in again leaves only Rome in view, and in the table.
        await page.getByRole('combobox', { name: 'Scale:' }).selectOption('11');
        await expect(rows(page)).toHaveCount(1, { timeout: 20000 });
        await expect(row(page, 'Roma')).toBeVisible();
    });

    test('The map shows only the features of the quick filter when synced', fromScenario('Maps/TOC/Attribute_Table — Sync map with filter'), async({ page, data }) => {
        const map = await data.map({ data: mapConfig([background(), fixtureLayer()]) });

        await openMapViewer(page, map.id);
        await openAttributeTable(page, FIXTURE_LAYER_TITLE);
        await quickFilter(page, 'name', 'Roma');
        await expect(rows(page)).toHaveCount(1);
        const getMap = page.waitForRequest((r) => /request=GetMap/i.test(r.url()) && /CQL_FILTER|FILTER=/i.test(r.url()));
        await toolbar(page, 'fg-grid-map-filter').click();
        expect(decodeURIComponent((await getMap).url())).toMatch(/roma/i);
    });

    test('The map zooms to a feature of the table', fromScenario('Maps/TOC/Attribute_Table — Zoom to feature'), async({ page, data }) => {
        const map = await data.map({ data: mapConfig([background(), fixtureLayer()]) });
        const zoom = () => page.getByRole('combobox', { name: 'Scale:' }).inputValue().then(Number);

        await openMapViewer(page, map.id);
        await openAttributeTable(page, FIXTURE_LAYER_TITLE);
        const start = await zoom();
        expect(await mapPixels(page, HIGHLIGHT, 15)).toBe(0);
        await row(page, 'Roma').locator('.glyphicon-zoom-to').click();
        await expect.poll(zoom, { timeout: 20000 }).toBeGreaterThan(start);
        // The feature is selected, and a ring is drawn around it on the map.
        await expect(row(page, 'Roma')).toHaveClass(/row-selected/);
        await expect.poll(() => mapPixels(page, HIGHLIGHT, 15), { timeout: 20000 }).toBeGreaterThan(20);
    });

    test('Features picked on the map filter the table', fromScenario('Maps/TOC/Attribute_Table — Attribute Table filter with click on map a feature/Alt + Mouse/Ctrl + click features in map'), async({ page, data }) => {
        // Rome at the centre and Florence above it, clear of the table that covers the bottom of the map.
        const rome = [12.4964, 41.9028];
        const config = mapConfig([background(), fixtureLayer()]);
        config.map.center = { x: rome[0], y: rome[1], crs: 'EPSG:4326' };
        config.map.zoom = 7;
        const map = await data.map({ data: config });

        await openMapViewer(page, map.id);
        await openAttributeTable(page, FIXTURE_LAYER_TITLE);
        const onRome = await mapPosition(page, rome, rome, 7);
        const onFlorence = await mapPosition(page, [11.2558, 43.7696], rome, 7);
        const clear = async() => {
            await mapSelection(page).locator('.glyphicon-remove-sign').click();
            await expect.poll(() => cities(page), { timeout: 20000 }).toEqual([...FIXTURE_FEATURES].sort());
        };

        await test.step('A click', async() => {
            await mapSelection(page).click();
            await page.mouse.click(...onRome);
            await expect.poll(() => cities(page), { timeout: 20000 }).toEqual(['Roma']);
            await clear();
        });

        await test.step('An area drawn holding Alt', async() => {
            await mapSelection(page).click();
            await page.keyboard.down('Alt');
            await page.mouse.move(onFlorence[0] - 30, onFlorence[1] - 30);
            await page.mouse.down();
            await page.mouse.move(onRome[0] + 30, onRome[1] + 30, { steps: 8 });
            await page.mouse.up();
            await page.keyboard.up('Alt');
            await expect.poll(() => cities(page), { timeout: 20000 }).toEqual(['Firenze', 'Roma']);
            await clear();
        });

        await test.step('Clicks holding Ctrl', async() => {
            await mapSelection(page).click();
            await page.keyboard.down('Control');
            await page.mouse.click(...onRome);
            await expect.poll(() => cities(page), { timeout: 20000 }).toEqual(['Roma']);
            await page.mouse.click(...onFlorence);
            await page.keyboard.up('Control');
            await expect.poll(() => cities(page), { timeout: 20000 }).toEqual(['Firenze', 'Roma']);
        });
    });

    test('Quick filters compare numbers and dates and find empty values', fromScenario('Maps/TOC/Attribute_Table — Time range filtering for Attribute Table quick filter (@GH-9706)'), async({ page, data }) => {
        const map = await data.map({ data: mapConfig([background(), fixtureTableLayer('e2e_events'), fixtureTableLayer('e2e_stats', { type: 'wfs', url: fixtureTableLayer('e2e_stats').search.url })]) });

        await openMapViewer(page, map.id);
        await openAttributeTable(page, 'e2e_events');
        await expect(rows(page)).toHaveCount(5);

        await test.step('Greater than a date', async() => {
            const cell = await quickFilterOperator(page, 'event_time', '>');
            const input = cell.locator('input.rw-input');
            await input.fill('01/03/2024');
            await input.press('Enter');
            await expect(rows(page)).toHaveCount(3, { timeout: 20000 });
            await expect(row(page, 'Event 3')).toBeVisible();
            await expect(row(page, 'Event 2')).toHaveCount(0);
        });

        await test.step('Greater than a number, together with the date', async() => {
            await quickFilterOperator(page, 'id', '>');
            await quickFilter(page, 'id', '4');
            await expect(rows(page)).toHaveCount(1, { timeout: 20000 });
            await expect(row(page, 'Event 5')).toBeVisible();
        });

        await test.step('Empty values', async() => {
            await grid(page).locator('button:has(.glyphicon-1-close)').last().click();
            await openAttributeTable(page, 'e2e_stats');
            await quickFilterOperator(page, 'visitors', 'isNull');
            await expect(rows(page)).toHaveCount(1, { timeout: 20000 });
            await expect(row(page, 'Liguria')).toBeVisible();
        });
    });

    test('A layer with a second geometry among its attributes opens in the table', fromScenario('Maps/TOC/Attribute_Table — Layer with additional geometries in attributes (@GH-10699)'), async({ page, data }) => {
        const map = await data.map({ data: mapConfig([background(), fixtureTableLayer('e2e_multigeom')]) });

        await openMapViewer(page, map.id);
        await openAttributeTable(page, 'e2e_multigeom');
        await expect(row(page, 'Roma area')).toBeVisible();
        await expect(page.locator('.ol-viewport')).toBeVisible();
    });

    test('All the columns of an empty layer can be reached', fromScenario('Maps/TOC/Attribute_Table — View empty layer (@GH-11855)'), async({ page, data }) => {
        const map = await data.map({ data: mapConfig([background(), fixtureTableLayer('e2e_empty')]) });
        const last = header(page, 'column_20');
        // Without features the grid has no rows: its header and the empty message scroll together.
        const content = grid(page).locator('.react-grid-Grid');

        await openMapViewer(page, map.id);
        await openAttributeTable(page, 'e2e_empty');
        const empty = page.getByText('No Features Available');
        await expect(empty).toBeVisible();
        expect(await shownAt(header(page, 'column_01'))).toBe(true);
        expect(await shownAt(last)).toBe(false);

        await test.step('Scroll horizontally with the mouse wheel over the table', async() => {
            // The message spans the whole width of the columns: the pointer goes on its visible start.
            const box = await empty.boundingBox();
            await page.mouse.move(Math.max(box.x, 0) + 100, box.y + box.height / 2);
            await expect.poll(async() => {
                await page.mouse.wheel(400, 0);

                return shownAt(last);
            }, { timeout: 15000 }).toBe(true);
        });

        await test.step('All the columns of the layer can be seen, the last one included', async() => {
            expect(await content.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);
            expect(await shownAt(header(page, 'column_01'))).toBe(false);
        });
    });

    test('The values of an attribute are suggested from another layer', fromScenario('Maps/TOC/Attribute_Table — Use another layer as input for attribute table dropdown (@GH-11143)'), async({ page, data }) => {
        const payload = await viewerContextPayload(page, {
            layers: [background(), fixtureTableLayer('e2e_edit')],
            cfg: {
                FeatureEditor: {
                    customEditorsOptions: {
                        rules: [{
                            regex: { attribute: 'category', typeName: 'e2e:e2e_edit' },
                            editor: 'CustomAutocompleteEditor',
                            editorProps: {
                                filterProps: { blacklist: [], maxFeatures: 3, queriableAttributes: ['name'], predicate: 'ILIKE', typeName: 'e2e:e2e_points' }
                            }
                        }]
                    }
                }
            }
        });
        const context = await data.context({ data: payload });

        await openAppTarget(page, `#/context/${context.name}`);
        await openAttributeTable(page, 'e2e_edit');
        await toolbar(page, 'fg-edit-mode').click();
        await toolbar(page, 'fg-add-feature').click();
        // The new feature is the first row, the only one without values. Other suites add
        // rows of their own to this layer, so the total is not known.
        await expect(rows(page).filter({ hasNotText: /[A-Za-z0-9]/ })).toHaveCount(1);
        await expect(rows(page).first()).not.toContainText(/[A-Za-z0-9]/);
        await openCell(page, rows(page).first(), 'category');
        await page.keyboard.type('Mi', { delay: 100 });
        await expect(page.locator('.rw-list-option').filter({ visible: true })).toHaveText(['Milano'], { timeout: 20000 });
        // Nothing is saved.
        await page.keyboard.press('Escape');
    });

    test('The table opens, a quick filter finds a feature and long values show a tooltip', fromScenario('Maps/TOC/Attribute_Table — View Attribute Table (@GH-9553)'), async({ page, data }) => {
        const map = await data.map({ data: mapConfig([background(), fixtureLayer(), fixtureTableLayer('e2e_types')]) });

        await openMapViewer(page, map.id);
        await openAttributeTable(page, FIXTURE_LAYER_TITLE);
        await expect(rows(page)).toHaveCount(FIXTURE_FEATURES.length);

        await quickFilter(page, 'name', 'Mil');
        await expect(rows(page)).toHaveCount(1, { timeout: 20000 });
        await expect(row(page, 'Milano')).toBeVisible();

        await closeTable(page);
        await openAttributeTable(page, 'e2e_types');
        await expect(rows(page)).toHaveCount(4);
        await expect(page.getByRole('tooltip')).toHaveCount(0);
        await page.locator('.react-grid-Cell').filter({ hasText: LONG_NOTES }).first().hover();
        await expect(page.getByRole('tooltip')).toHaveText(LONG_NOTES);
    });

    test.describe('Dates and times', () => {
        const label = `E2E types ${Date.now()}`;

        test.beforeEach(async() => {
            await insertFeature('e2e_types', { label, amount: 5, day: '2024-02-01', hour: '09:00:00', moment: '2024-02-01T09:00:00' }, [10.5, 44.5]);
        });

        test.afterEach(async() => {
            await deleteFeatures('e2e_types', 'label', label);
        });

        test('A date and a time are edited with their pickers and by typing', testDetails(fromScenario('Maps/TOC/Attribute_Table — Edit Attribute Table (@GH-9956 @GH-11489)'), GLOBAL_STATE), async({ page, data }) => {
            const map = await data.map({ data: mapConfig([background(), fixtureTableLayer('e2e_types')]) });

            await openMapViewer(page, map.id);
            await openAttributeTable(page, 'e2e_types');
            await quickFilter(page, 'label', label);
            await expect(rows(page)).toHaveCount(1);
            await toolbar(page, 'fg-edit-mode').click();

            await test.step('Date from the calendar', async() => {
                await openCell(page, row(page, label), 'day');
                await cellEditor(page).getByRole('button', { name: 'Select Date' }).click();
                await calendarDay(page, 15).click();
                await leaveCell(page, row(page, label));
                await expect(row(page, label)).toContainText('2024-02-15Z');
            });

            await test.step('Time from the list', async() => {
                await showColumn(page, 'hour');
                await openCell(page, row(page, label), 'hour');
                await cellEditor(page).getByRole('button', { name: 'Select Time' }).click();
                await page.locator('.dateTime-picker-hours .rw-list-option').filter({ hasText: /^2:30 AM$/ }).click();
                await leaveCell(page, row(page, label), 'day');
                await expect(row(page, label)).toContainText('02:30:00Z');
            });

            await test.step('Time typed in the cell', async() => {
                await openCell(page, row(page, label), 'hour');
                await page.keyboard.press('ControlOrMeta+a');
                await page.keyboard.type('11:45:00');
                await page.keyboard.press('Enter');
                await expect(row(page, label)).toContainText('11:45:00Z');
            });

            await saveChanges(page);
            await expect.poll(async() => (await findFeatures('e2e_types', 'label', label))[0]?.properties, { timeout: 20000 })
                // GeoServer writes a time in GeoJSON as that time of the first day of 1970.
                .toMatchObject({ day: '2024-02-15Z', hour: '1970-01-01T11:45:00Z', moment: '2024-02-01T09:00:00Z' });
        });
    });

    test('Quick filters compare dates, times and their ranges', fromScenario('Maps/TOC/Attribute_Table — Time range filtering for Attribute Table quick filter (@GH-9706)'), async({ page, data }) => {
        const map = await data.map({ data: mapConfig([background(), fixtureTableLayer('e2e_types')]) });
        const labels = () => rows(page).evaluateAll((elements) => elements.map((element) => /Type \d/.exec(element.textContent)?.[0]).sort());

        await openMapViewer(page, map.id);
        await openAttributeTable(page, 'e2e_types');
        await expect(rows(page)).toHaveCount(4);

        await test.step('A number', async() => {
            await quickFilterOperator(page, 'amount', '>');
            await quickFilter(page, 'amount', '20');
            await expect.poll(labels, { timeout: 20000 }).toEqual(['Type 3', 'Type 4']);
            await quickFilter(page, 'amount', '');
            await expect(rows(page)).toHaveCount(4, { timeout: 20000 });
        });

        await test.step('A date and a range of dates', async() => {
            await quickFilterOperator(page, 'day', '>');
            await quickFilterDate(page, 'day', '01/02/2024');
            await expect.poll(labels, { timeout: 20000 }).toEqual(['Type 3', 'Type 4']);

            await quickFilterOperator(page, 'day', '><');
            await quickFilterDayRange(page, 'day', 'January', '02', '03');
            await expect.poll(labels, { timeout: 20000 }).toEqual(['Type 2', 'Type 3']);
            // The field of a range cannot be typed in: another operator gives it back.
            await quickFilterOperator(page, 'day', '=');
            await quickFilterDate(page, 'day', '');
            await expect(rows(page)).toHaveCount(4, { timeout: 20000 });
        });

        await test.step('A time', async() => {
            await quickFilterOperator(page, 'hour', '>');
            await quickFilterDate(page, 'hour', '11:00:00');
            await expect.poll(labels, { timeout: 20000 }).toEqual(['Type 3', 'Type 4']);
            await quickFilterDate(page, 'hour', '');
            await expect(rows(page)).toHaveCount(4, { timeout: 20000 });
        });

        await test.step('A range of times', async() => {
            await quickFilterOperator(page, 'hour', '><');
            await quickFilterTimeRange(page, 'hour', '9:00 AM', '1:00 PM');
            await expect.poll(labels, { timeout: 20000 }).toEqual(['Type 2', 'Type 3']);
            await quickFilterOperator(page, 'hour', '=');
            await quickFilterDate(page, 'hour', '');
            await expect(rows(page)).toHaveCount(4, { timeout: 20000 });
        });

        await test.step('A range of dates with their time', async() => {
            await quickFilterOperator(page, 'moment', '><');
            // The days picked start at midnight: Type 4, on the 4th at 14:00, is out.
            await quickFilterDayRange(page, 'moment', 'January', '02', '04');
            await expect.poll(labels, { timeout: 20000 }).toEqual(['Type 2', 'Type 3']);
            await quickFilterOperator(page, 'moment', '=');
            await quickFilterDate(page, 'moment', '');
            await expect(rows(page)).toHaveCount(4, { timeout: 20000 });
        });

        await test.step('A date with its time', async() => {
            await quickFilterOperator(page, 'moment', '>');
            await quickFilterDate(page, 'moment', '01/02/2024 11:00:00');
            await expect.poll(labels, { timeout: 20000 }).toEqual(['Type 3', 'Type 4']);
            await quickFilterDate(page, 'moment', '');
            await expect(rows(page)).toHaveCount(4, { timeout: 20000 });
        });

        await test.step('A text equal to a value', async() => {
            await quickFilterOperator(page, 'label', '=');
            await quickFilter(page, 'label', 'Type 2');
            await expect.poll(labels, { timeout: 20000 }).toEqual(['Type 2']);
        });
    });

    test('A value out of the range of its attribute is reported', fromScenario('Maps/TOC/Attribute_Table — Range validation error (@GH-11812)'), async({ page, data }) => {
        const map = await data.map({ data: mapConfig([background(), fixtureTableLayer('e2e_validation')]) });

        // The GeoServer of the stack does not describe value restrictions: the range of the
        // area is added to its description of the feature type.
        await page.route(/DescribeFeatureType/i, async(route) => {
            const response = await route.fetch();
            const description = await response.json();
            if (description.featureTypes?.[0]?.typeName !== 'e2e_validation') {
                return route.fulfill({ response });
            }
            description.featureTypes[0].properties = description.featureTypes[0].properties
                .map((property) => property.name === 'area' ? { ...property, restriction: { minInclusive: 0, maxInclusive: 100000 } } : property);

            return route.fulfill({ response, json: description });
        });

        await openMapViewer(page, map.id);
        await openAttributeTable(page, 'e2e_validation');
        await toolbar(page, 'fg-edit-mode').click();
        await toolbar(page, 'fg-add-feature').click();
        // The new feature is the first row, the only one without values.
        await expect(rows(page).filter({ hasNotText: /[A-Za-z0-9]/ })).toHaveCount(1);
        const newRow = rows(page).first();
        await expect(newRow).not.toContainText(/[A-Za-z0-9]/);
        const areaCell = (value) => newRow.locator('.react-grid-Cell').filter({ hasText: new RegExp(`^${value}$`) });

        await test.step('A value in the range is accepted', async() => {
            await openCell(page, newRow, 'area');
            await page.keyboard.type('450');
            await page.keyboard.press('Enter');
            await expect(areaCell('450')).toHaveCount(1);
            await expect(areaCell('450')).not.toHaveClass(/\binvalid\b/);
            await expect(areaCell('450').locator('.glyphicon-exclamation-mark')).toHaveCount(0);
        });

        await test.step('Add -45 in the area cell: the warning mark appears and tells the range', async() => {
            await openCell(page, newRow, 'area');
            // The number editor drops a minus typed over a selection: the value is cleared first.
            await page.keyboard.press('ControlOrMeta+a');
            await page.keyboard.press('Backspace');
            await page.keyboard.type('-45');
            await page.keyboard.press('Enter');
            const area = areaCell('-45');
            const warning = area.locator('.glyphicon-exclamation-mark');
            await expect(area).toHaveCount(1);
            await expect(area).toHaveClass(/\binvalid\b/);
            await expect(warning).toHaveCount(1);
            await warning.hover();
            await expect(page.getByRole('tooltip'))
                .toHaveText(/^The value must be greater than or equal to 0 and less than or equal to 100000\.\s*The value can be null\.$/);
        });
    });

    test.describe('Non spatial layer', () => {
        const region = `E2E region ${Date.now()}`;


        test.afterEach(async() => {
            for (const value of [region, `${region} edited`]) {
                await deleteFeatures('e2e_stats', 'region', value);
            }
        });

        test('A table without geometry is browsed and edited', testDetails(fromScenario('Maps/Options/Catalog — Non-spatial Dataset (@GH-11746)'), GLOBAL_STATE), async({ page, data }) => {
            const map = await data.map({ data: mapConfig([background()]) });

            // Added from the WFS catalog, as a user does.
            await openMapViewer(page, map.id);
            await page.locator('button.ms-drawer-menu-button:has(.glyphicon-1-layer)').click();
            await page.mouse.move(640, 360);
            await page.locator('button.toc-toolbar-button:has(.glyphicon-add-layer)').click();
            const catalog = page.locator('.ms-catalog-panel');
            await catalog.locator('.Select input[role="combobox"]').first().fill('Local GeoServer WFS');
            await page.keyboard.press('Enter');
            await catalog.getByRole('textbox', { name: 'Search' }).fill('e2e_stats');
            await page.keyboard.press('Enter');
            await catalog.locator('.ms-catalog-card').filter({ hasText: 'e2e:e2e_stats' }).locator('button:has(.glyphicon-plus)').first().click();
            await catalog.locator('button:has(.glyphicon-1-close)').first().click();
            await openAttributeTable(page, 'e2e_stats');
            await expect(row(page, 'Lazio')).toBeVisible();
            await expect(toolbar(page, 'fg-viewportFilter-button')).toHaveCount(0);
            await expect(toolbar(page, 'fg-grid-map-filter')).toHaveCount(0);
            await expect(toolbar(page, 'fg-zoom-all')).toHaveCount(0);
            await expect(page.locator('.react-grid-Row .glyphicon-zoom-to')).toHaveCount(0);

            await toolbar(page, 'fg-edit-mode').click();
            await expect(toolbar(page, 'fg-draw-feature')).toHaveCount(0);
            // Beside leaving the edit mode, the only tool shown is Add New Feature.
            await expect.poll(() => grid(page).locator('button[id^="fg-"]').filter({ visible: true })
                .evaluateAll((buttons) => buttons.map((button) => button.id))).toEqual(['fg-back-view', 'fg-add-feature']);
            await expect(toolbar(page, 'fg-add-feature')).toBeEnabled();
            await toolbar(page, 'fg-add-feature').click();
            // The new row is the one without values yet.
            const newRow = rows(page).filter({ hasNotText: /[A-Za-z0-9]/ });
            await expect(newRow).toHaveCount(1);
            await openCell(page, newRow, 'region');
            await page.keyboard.type(region);
            await page.keyboard.press('Enter');
            await expect(row(page, region)).toHaveCount(1);
            await saveChanges(page);
            await expect.poll(async() => (await findFeatures('e2e_stats', 'region', region)).length, { timeout: 20000 }).toBe(1);

            // The saved row moves to the end of the table: the quick filter brings it back.
            await toolbar(page, 'fg-back-view').click();
            await quickFilter(page, 'region', region);
            await expect(rows(page)).toHaveCount(1);
            await toolbar(page, 'fg-edit-mode').click();
            await editCell(page, region, 'region', `${region} edited`);
            await saveChanges(page);
            await expect.poll(async() => (await findFeatures('e2e_stats', 'region', `${region} edited`)).length, { timeout: 20000 }).toBe(1);

            // Deleting in the same editing session as the insert sends an empty transaction:
            // the table is opened again first.
            await grid(page).locator('button:has(.glyphicon-1-close)').last().click();
            await openAttributeTable(page, 'e2e_stats');
            await quickFilter(page, 'region', `${region} edited`);
            await expect(rows(page)).toHaveCount(1);
            await toolbar(page, 'fg-edit-mode').click();
            await selectRow(row(page, `${region} edited`));
            await removeSelected(page, 1);
            await expect(row(page, `${region} edited`)).toHaveCount(0, { timeout: 20000 });
            await expect.poll(async() => (await findFeatures('e2e_stats', 'region', `${region} edited`)).length, { timeout: 20000 }).toBe(0);
        });
    });
});

/** Vector layer whose features carry their own attributes, as an imported file does. */
function vectorLayer(title, name, features) {
    return {
        type: 'vector',
        id: `e2e_${title.replace(/\W+/g, '_').toLowerCase()}`,
        name,
        title,
        visibility: true,
        features: features.map(([properties, geometry], id) => ({ type: 'Feature', id, properties, geometry }))
    };
}

const point = (coordinates) => ({ type: 'Point', coordinates });
const line = (coordinates) => ({ type: 'LineString', coordinates });

const citiesLayer = (name = 'e2e_cities') => vectorLayer('E2E vector cities', name, [
    [{ city: 'Genova', pop: 560000 }, point([8.93, 44.41])],
    [{ city: 'Pisa', pop: 90000 }, point([10.4, 43.72])],
    [{ city: 'Lucca', pop: 89000 }, point([10.5, 43.84])]
]);
const riversLayer = (name = 'e2e_rivers') => vectorLayer('E2E vector rivers', name, [
    [{ river: 'Arno', length_km: 241 }, line([[11.7, 43.87], [10.28, 43.68]])],
    [{ river: 'Serchio', length_km: 126 }, line([[10.3, 44.2], [10.27, 43.78]])]
]);

/** Titles of the attribute columns of the table, in their order. */
const columns = async(page) => (await page.locator('.react-grid-HeaderRow').first().locator('.react-grid-HeaderCell').allInnerTexts())
    .map((title) => title.trim())
    .filter(Boolean);

/** Values of a row, one per attribute column. */
const values = async(rowLocator) => (await rowLocator.locator('.react-grid-Cell').allInnerTexts())
    .map((value) => value.trim())
    .filter(Boolean);

/** Content of a GeoJSON file with the three cities of `citiesLayer`. */
const CITIES_GEOJSON = JSON.stringify({
    type: 'FeatureCollection',
    features: citiesLayer().features.map(({ properties, geometry }) => ({ type: 'Feature', properties, geometry }))
});
const CITIES_ROWS = [['Genova', '560,000'], ['Pisa', '90,000'], ['Lucca', '89,000']];

/** Values of the rows of the table, in their order. */
const listedRows = async(page) => Promise.all((await rows(page).all()).map(values));

/**
 * Distance in pixels of the feature selected in the table from the centre of the part of the
 * map that the table and the sidebar leave free. Infinity unless exactly one is drawn.
 */
async function selectedFeatureOffCentre(page) {
    const viewport = page.locator('.ol-viewport');
    const map = await viewport.boundingBox();
    const table = await grid(page).boundingBox();
    const sidebar = await page.locator('#mapstore-sidebar-menu-container').boundingBox();
    const shapes = findShapes(await viewport.screenshot(), HIGHLIGHT, { tolerance: 15 });
    if (shapes.length !== 1) {
        return Infinity;
    }

    return Math.hypot(shapes[0].x - (sidebar.x - map.x) / 2, shapes[0].y - (table.y - map.y) / 2);
}

/**
 * Imports the file of the cities in a map with no layers, then filters its attribute table
 * and zooms to Genova.
 *
 * @param {string[][]} filtered rows expected with "Pi" in the filter of the column city
 */
async function importedFileTable(page, data, filtered) {
    const map = await data.map({ data: mapConfig([]) });
    const genova = row(page, 'Genova');

    await openMapViewer(page, map.id);

    await test.step('Import the file with the import tool of the map and confirm the dialog with "Finish"', async() => {
        await importFile(page, { name: 'cities.geojson', mimeType: 'application/geo+json', buffer: Buffer.from(CITIES_GEOJSON) });
        // Each vector file gets a style step before it is added.
        const styleDialog = page.locator('[role="dialog"]').filter({ hasText: 'Add local vector files' });
        await styleDialog.getByRole('button', { name: 'Finish' }).click();
        await expect(styleDialog).toBeHidden();
    });
    await test.step('Select the layer cities in the layers drawer and open its attribute table', () => openAttributeTable(page, 'cities'));
    await test.step('Check: the table is titled cities.geojson, has the columns city and pop and lists three rows', async() => {
        await expect(grid(page).locator('.data-grid-top-toolbar-title')).toHaveText('cities.geojson');
        expect(await columns(page)).toEqual(['city', 'pop']);
        await expect.poll(() => listedRows(page)).toEqual(CITIES_ROWS);
    });

    await test.step('Type "Pi" in the filter of the column city', () => quickFilter(page, 'city', 'Pi'));
    await test.step(`Check: the table lists one row, ${filtered[0].join(' ')}`, async() => {
        await expect.poll(() => listedRows(page)).toEqual(filtered);
    });

    await test.step('Empty the filter', () => quickFilter(page, 'city', ''));
    await test.step('Check: the table lists the three rows again', async() => {
        await expect.poll(() => listedRows(page)).toEqual(CITIES_ROWS);
    });

    await test.step('Click the row of Genova', () => genova.getByText('Genova').click());
    await test.step('Check: the footer of the table reads "3 Items ( 1 Selected )"', async() => {
        await expect(grid(page).locator('.data-grid-bottom-toolbar')).toHaveText('3 Items ( 1 Selected )');
    });

    const before = await scaleDenominator(page);
    await test.step('Click "Zoom to feature" on the row of Genova', () => genova.locator('.glyphicon-zoom-to').click());
    await test.step('Check: the scale in the footer of the page has a smaller denominator than before', async() => {
        await expect.poll(() => scaleDenominator(page), { timeout: 20000 }).toBeLessThan(before);
    });
    await test.step('Check: the point of Genova is drawn at the centre of the map', async() => {
        await expect.poll(() => selectedFeatureOffCentre(page), { timeout: 20000 }).toBeLessThanOrEqual(10);
    });
}

describeIfFeature('vectorAttributeTable', 'Attribute table of vector layers', () => {
    test.beforeEach(async({ page }) => {
        await login(page);
    });

    test('The features of a vector layer are listed with their attributes', async({ page, data }) => {
        const map = await data.map({ data: mapConfig([citiesLayer()]) });

        await openMapViewer(page, map.id);
        await openAttributeTable(page, 'E2E vector cities');
        expect(await columns(page)).toEqual(['city', 'pop']);
        await expect(rows(page)).toHaveCount(3);
        expect(await values(row(page, 'Genova'))).toEqual(['Genova', '560,000']);
        expect(await values(row(page, 'Pisa'))).toEqual(['Pisa', '90,000']);
        expect(await values(row(page, 'Lucca'))).toEqual(['Lucca', '89,000']);
    });

    test('Two vector layers with the same name show their own attributes', async({ page, data }) => {
        const map = await data.map({ data: mapConfig([citiesLayer('places'), riversLayer('places')]) });

        await openMapViewer(page, map.id);
        await openAttributeTable(page, 'E2E vector cities');
        expect(await columns(page)).toEqual(['city', 'pop']);
        await expect(rows(page)).toHaveCount(3);
        await closeTable(page);

        await openAttributeTable(page, 'E2E vector rivers');
        await expect(rows(page)).toHaveCount(2);
        expect(await columns(page)).toEqual(['river', 'length_km']);
        expect(await values(row(page, 'Arno'))).toEqual(['Arno', '241']);
        expect(await values(row(page, 'Serchio'))).toEqual(['Serchio', '126']);
    });

    test('An attribute of a vector layer is edited and a feature is deleted', async({ page, data }) => {
        const map = await data.map({ data: mapConfig([citiesLayer()]) });
        const save = async() => {
            await toolbar(page, 'fg-save-feature').click();
            await expect(toolbar(page, 'fg-save-feature')).toBeHidden({ timeout: 20000 });
        };

        await openMapViewer(page, map.id);
        await openAttributeTable(page, 'E2E vector cities');
        await toolbar(page, 'fg-edit-mode').click();
        await editCell(page, 'Pisa', 'city', 'Livorno');
        await save();
        await expect(rows(page)).toHaveCount(3);
        expect(await values(row(page, 'Livorno'))).toEqual(['Livorno', '90,000']);
        expect(await values(row(page, 'Genova'))).toEqual(['Genova', '560,000']);
        expect(await values(row(page, 'Lucca'))).toEqual(['Lucca', '89,000']);
        await expect(row(page, 'Pisa')).toHaveCount(0);

        await selectRow(row(page, 'Genova'));
        await removeSelected(page, 1);
        await expect(rows(page)).toHaveCount(2, { timeout: 20000 });
        await expect(row(page, 'Genova')).toHaveCount(0);

        // The table reads the features of the layer again when it is opened.
        await closeTable(page);
        await openAttributeTable(page, 'E2E vector cities');
        await expect(rows(page)).toHaveCount(2);
        expect(await values(row(page, 'Livorno'))).toEqual(['Livorno', '90,000']);
        expect(await values(row(page, 'Lucca'))).toEqual(['Lucca', '89,000']);
    });

    test('A column filter narrows the attribute table of a vector layer', describedAs(`
        **Start**: admin logged in, a map with the vector layer "E2E vector cities" holding
        three features: Genova (pop 560000), Pisa (pop 90000), Lucca (pop 89000).

        1. Open the map and the attribute table of the layer
        2. Type "Pi" in the filter of the column \`city\`
        3. Clear the filter
        4. Type "> 100000" in the filter of the column \`pop\`

        **Expected**: after step 2 the table lists one row, Pisa. After step 3 it lists the
        three rows again. After step 4 it lists one row, Genova.
    `), async({ page, data }) => {
        const map = await data.map({ data: mapConfig([citiesLayer()]) });

        await openMapViewer(page, map.id);
        await openAttributeTable(page, 'E2E vector cities');
        await expect(rows(page)).toHaveCount(3);

        await test.step('Type "Pi" in the filter of the column city', async() => {
            await quickFilter(page, 'city', 'Pi');
            await expect(rows(page)).toHaveCount(1);
            expect(await values(rows(page).first())).toEqual(['Pisa', '90,000']);
        });

        await test.step('Clear the filter', async() => {
            await quickFilter(page, 'city', '');
            await expect(rows(page)).toHaveCount(3);
            expect(await values(row(page, 'Genova'))).toEqual(['Genova', '560,000']);
            expect(await values(row(page, 'Pisa'))).toEqual(['Pisa', '90,000']);
            expect(await values(row(page, 'Lucca'))).toEqual(['Lucca', '89,000']);
        });

        await test.step('Type "> 100000" in the filter of the column pop', async() => {
            await quickFilter(page, 'pop', '> 100000');
            await expect(rows(page)).toHaveCount(1);
            expect(await values(rows(page).first())).toEqual(['Genova', '560,000']);
        });
    });

    test('The attribute table of an imported file lists, filters and zooms to its features', describedAs(`
        **Start**: admin logged in, a map with no layers. A file \`cities.geojson\` with three
        points and the attributes \`city\` and \`pop\`: Genova (pop 560000, lon 8.93 lat 44.41),
        Pisa (pop 90000, lon 10.4 lat 43.72), Lucca (pop 89000, lon 10.5 lat 43.84).

        1. Import the file with the import tool of the map and confirm the dialog with "Finish"
        2. Select the layer \`cities\` in the layers drawer and open its attribute table
        3. Type "Pi" in the filter of the column \`city\`
        4. Empty the filter
        5. Click the row of Genova
        6. Click "Zoom to feature" on the row of Genova

        **Expected**:

        - after step 2 the table is titled \`cities.geojson\`, has the columns \`city\` and
          \`pop\` and lists three rows: Genova 560,000 / Pisa 90,000 / Lucca 89,000
        - after step 3 it lists one row: Pisa 90,000
        - after step 4 it lists the three rows again
        - after step 5 the footer of the table reads "3 Items ( 1 Selected )"
        - after step 6 the scale of the map, in the footer of the page, is larger than before
          (a smaller denominator than the one it had before the click) and the point of Genova
          is drawn at the centre of the map, in the part the table and the sidebar leave free
    `), ({ page, data }) => importedFileTable(page, data, [['Pisa', '90,000']]));

    test.fail('Counter-check: the attribute table of an imported file lists Genova with "Pi" in the filter', COUNTER_CHECK, ({ page, data }) =>
        importedFileTable(page, data, [['Genova', '560,000']]));

    test.describe('Together with a layer of a service', () => {
        test.skip(() => !hasFeature('geoserverDb'), 'Requires feature geoserverDb');

        test('The filter of a WMS layer lists its attributes after a vector layer was browsed', async({ page, data }) => {
            const map = await data.map({ data: mapConfig([background(), fixtureLayer(), citiesLayer()]) });

            await openMapViewer(page, map.id);
            await openAttributeTable(page, 'E2E vector cities');
            await expect(rows(page)).toHaveCount(3);
            await closeTable(page);

            await openLayersDrawer(page);
            await selectLayerNode(page, FIXTURE_LAYER_TITLE);
            await layerToolbarButton(page, 'filter-layer').click();
            await expect(page.locator('#query-toolbar-query')).toBeVisible();
            await page.getByText('of the following conditions:').locator('xpath=ancestor::*[.//button][1]').locator('button:has(.glyphicon-plus)').click();
            await page.locator('.filter-field-row .filter-field-attribute .rw-dropdownlist').filter({ visible: true }).last().click();
            await expect(page.locator('.rw-list-option').filter({ visible: true })).toHaveText(['id', 'name', 'category', 'population']);
        });

        test('The table of a WMS layer lists its features after a vector layer was browsed', async({ page, data }) => {
            const map = await data.map({ data: mapConfig([background(), fixtureLayer(), citiesLayer()]) });

            await openMapViewer(page, map.id);
            await openAttributeTable(page, 'E2E vector cities');
            await expect(rows(page)).toHaveCount(3);
            await closeTable(page);

            await openAttributeTable(page, FIXTURE_LAYER_TITLE);
            await expect(rows(page)).toHaveCount(FIXTURE_FEATURES.length);
            expect(await columns(page)).toEqual(['id', 'name', 'category', 'population']);
            expect(await cities(page)).toEqual([...FIXTURE_FEATURES].sort());
        });

        test('The table of a vector layer opens after the one of a WMS layer', async({ page, data }) => {
            const map = await data.map({ data: mapConfig([background(), fixtureLayer(), citiesLayer()]) });

            await openMapViewer(page, map.id);
            await openAttributeTable(page, FIXTURE_LAYER_TITLE);
            await expect(rows(page)).toHaveCount(FIXTURE_FEATURES.length);
            await closeTable(page);

            await openAttributeTable(page, 'E2E vector cities');
            await expect(rows(page)).toHaveCount(3);
            expect(await columns(page)).toEqual(['city', 'pop']);
            await expect(page.locator('.ol-viewport')).toBeVisible();
        });
    });
});
