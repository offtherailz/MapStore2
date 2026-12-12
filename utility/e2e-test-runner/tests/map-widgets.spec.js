import { test, expect, describeIfFeature, fromScenario, THUMBNAIL_DATA_URI, GLOBAL_STATE, testDetails } from './fixtures.js';
import { hasFeature, hasKnownIssue, getServiceUrl } from './config.js';
import { login } from './helpers/auth.js';
import { fixtureLayer, fixtureTableLayer, mapConfig, openMapViewer, openLayersDrawer, selectLayerNode, layerToolbarButton, FIXTURE_LAYER_TITLE, FIXTURE_FEATURES } from './helpers/map.js';
import { wizardNext, saveWidget, selectComboByLabel, startTextWidget, commitTextWidgetBody, widgetTitleInput } from './helpers/dashboard.js';
import { viewerContextPayload } from './helpers/content.js';
import { openAppTarget } from './helpers/navigation.js';
import { insertFeature, deleteFeatures } from './api/wfs.js';
import { countColor } from './helpers/pixels.js';

const background = () => fixtureLayer({ id: 'e2e_background', title: 'E2E background', group: 'background', search: undefined, visibility: false });

// 2748000 + 1352000 + 913000 + 361000 + 561000: the population of the fixture cities.
const TOTAL_POPULATION = 5935000;


/** Opens the widget builder of a layer of the open map on the given type. */
async function newWidget(page, type, title = FIXTURE_LAYER_TITLE) {
    await openLayersDrawer(page);
    await selectLayerNode(page, title);
    await layerToolbarButton(page, 'widgets').click();
    await expect(page.getByText('Select the widget type')).toBeVisible({ timeout: 15000 });
    if (type === 'Text') {
        await startTextWidget(page);
    }
    await page.getByText(type, { exact: true }).first().click();
}

/** The card of a widget of the map, found by its title. */
function widgetCard(page, title) {
    return page.locator('.mapstore-widget-card').filter({ has: page.getByText(title, { exact: true }) });
}

/** Moves to the options step, gives the widget a title and saves it on the map. */
async function saveWithTitle(page, title) {
    // The next arrow does nothing while the preview of the widget is still loading.
    const titleInput = widgetTitleInput(page);
    await expect(async() => {
        await wizardNext(page);
        await expect(titleInput).toBeVisible({ timeout: 2000 });
    }).toPass({ timeout: 20000 });
    await titleInput.fill(title);
    await saveWidget(page);
    await expect(widgetCard(page, title)).toBeVisible({ timeout: 20000 });
}

/**
 * Types in a field of the widget builder and keeps the focus on it: the field applies what
 * was typed after a pause, and drops it when the focus moves away before.
 */
async function typeInField(field, text) {
    await field.click();
    await field.pressSequentially(text, { delay: 10 });
}

/** The input of a field of the chart trace style, found by its label. */
function symbolizerInput(page, label) {
    return page.locator('.form-group-flex').filter({ has: page.getByText(label, { exact: true }) }).locator('input').first();
}

/** Sets a colour of the chart trace style through its colour picker. */
async function pickColor(page, label, hex) {
    await page.locator('.form-group-flex').filter({ has: page.getByText(label, { exact: true }) }).locator('.ms-color-picker-swatch').click();
    const input = page.locator('.ms-sketch-picker input').first();
    await input.fill(hex);
    await input.press('Enter');
    // The picker applies the colour when it closes.
    await page.mouse.click(250, 30);
    await expect(page.locator('.ms-sketch-picker')).toHaveCount(0);
}

/** The tooltip of a chart, shown with the mouse on the middle of an element of the plot. */
async function hoverText(page, element) {
    const box = await element.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);

    return page.locator('.js-plotly-plot .hoverlayer').first().evaluate((layer) => layer.textContent);
}

/** The feature count in the footer of a table widget, e.g. "5 Items". */
function itemCount(card) {
    return card.getByText(/^\d+ Items?$/);
}

/**
 * The fixture cities listed by a table widget, each with the number of zoom buttons of its
 * row. The grid draws only the rows in view: its canvas is scrolled step by step, until
 * every city has been seen.
 *
 * @returns {Promise<Object<string, number>>} city -> zoom buttons of its row
 */
async function citiesWithZoom(card) {
    const seen = {};
    const canvas = card.locator('.react-grid-Canvas');
    await expect.poll(async() => {
        for (const row of await card.locator('.react-grid-Row').all()) {
            const text = await row.innerText();
            const city = FIXTURE_FEATURES.find((name) => text.includes(name));
            if (city) {
                seen[city] = await row.locator('.glyphicon-zoom-to').count();
            }
        }
        await canvas.evaluate((element) => {
            element.scrollTop += element.clientHeight / 2;
            element.dispatchEvent(new Event('scroll'));
        });

        return Object.keys(seen).sort();
    }, { timeout: 20000 }).toEqual([...FIXTURE_FEATURES].sort());
    await canvas.evaluate((element) => {
        element.scrollTop = 0;
        element.dispatchEvent(new Event('scroll'));
    });

    return seen;
}

/** Deletes a widget of the map through its menu. */
async function deleteWidget(page, card) {
    await card.locator('button:has(.glyphicon-option-vertical)').click();
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    await page.getByRole('dialog').filter({ hasText: 'Are you sure?' }).getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(card).toHaveCount(0, { timeout: 15000 });
}

async function openMap(page, data, layers = [fixtureLayer()]) {
    const map = await data.map({ data: mapConfig([background(), ...layers]) });
    await openMapViewer(page, map.id);

    return map;
}

describeIfFeature('geoserverIntegration', 'Widgets on map', () => {
    test.beforeEach(async({ page }) => {
        test.skip(!hasFeature('geoserverDb'), 'Requires feature geoserverDb');
        await login(page);
    });

    test('A counter is formatted and computed by a formula', fromScenario('Maps/TOC/Widget — Create a Counter (@GH-9071)'), async({ page, data }) => {
        await openMap(page, data);
        await newWidget(page, 'Counter');
        // The counter text of the preview: prefix, value and suffix.
        const preview = page.locator('div:has(> span.value)').first();

        await test.step('The sum of the population is shown with a prefix and a suffix', async() => {
            await selectComboByLabel(page, 'Use', 'population');
            await selectComboByLabel(page, 'Operation', 'SUM');
            await expect(preview).toHaveText(String(TOTAL_POPULATION), { timeout: 30000 });
            // Each field applies what was typed after a pause, and drops it when the focus
            // moves away before: the preview is awaited before moving to the next field.
            await page.getByPlaceholder('e.g.: ~').fill('~');
            await expect(preview).toHaveText(`~${TOTAL_POPULATION}`);
            await page.getByPlaceholder('e.g.: W').fill(' people');
            await expect(preview).toHaveText(`~${TOTAL_POPULATION} people`);
        });

        await test.step('A format with three decimals changes the number of the preview', async() => {
            await page.getByPlaceholder('e.g.: .2s').fill('.3f');
            await expect(preview).toHaveText(`~${TOTAL_POPULATION}.000 people`);
        });

        await test.step('A formula changes the value', async() => {
            await page.getByPlaceholder('e.g. value / 100').fill('value + 2');
            await expect(preview).toHaveText(`~${TOTAL_POPULATION + 2}.000 people`);
        });

        await test.step('The saved counter shows the same value', async() => {
            await saveWithTitle(page, 'E2E counter');
            await expect(widgetCard(page, 'E2E counter').locator('div:has(> span.value)')).toHaveText(`~${TOTAL_POPULATION + 2}.000 people`);
        });
    });

    test('Widgets follow the layer filter when it is turned on and off', fromScenario('Maps/TOC/Widget — Widget alignment when toggling on/off the layer filter'), async({ page, data }) => {
        const CAPITAL_POPULATION = 2748000;
        const layerFilter = {
            groupFields: [{ id: 1, logic: 'OR', index: 0 }],
            filterFields: [{ rowId: 1, groupId: 1, attribute: 'category', operator: '=', value: 'capital', type: 'string', exception: null }],
            spatialField: { method: null, operation: 'INTERSECTS', geometry: null, attribute: 'geom' },
            disabled: false
        };
        await openMap(page, data, [fixtureLayer({ layerFilter })]);
        const counter = widgetCard(page, 'E2E population');
        const table = widgetCard(page, 'E2E cities');
        const rows = table.locator('.react-grid-Row');

        await test.step('A counter and a table are added on the filtered layer', async() => {
            await newWidget(page, 'Counter');
            await selectComboByLabel(page, 'Use', 'population');
            await selectComboByLabel(page, 'Operation', 'SUM');
            await saveWithTitle(page, 'E2E population');
            await newWidget(page, 'Table');
            await saveWithTitle(page, 'E2E cities');
            // The layer filter keeps only Rome, the capital.
            await expect(counter.getByText(String(CAPITAL_POPULATION))).toBeVisible({ timeout: 30000 });
            await expect(itemCount(table)).toHaveText(/^1 Items?$/, { timeout: 30000 });
            await expect(rows).toHaveCount(1);
            await expect(rows).toContainText('Roma');
        });

        const toggle = page.locator('.ms-node-layer').filter({ hasText: FIXTURE_LAYER_TITLE }).locator('button:has(.glyphicon-filter)').first();
        // The tooltip of the opacity slider covers the lower half of the button.
        const clickToggle = () => toggle.click({ position: { x: 8, y: 3 } });

        await test.step('With the layer filter off, every widget counts all the cities', async() => {
            await openLayersDrawer(page);
            await expect(toggle).toHaveClass(/active/);
            await clickToggle();
            await expect(toggle).not.toHaveClass(/active/);
            await expect(counter.getByText(String(TOTAL_POPULATION))).toBeVisible({ timeout: 30000 });
            await expect(itemCount(table)).toHaveText(`${FIXTURE_FEATURES.length} Items`, { timeout: 30000 });
        });

        await test.step('With the layer filter on again, every widget is back to the capital', async() => {
            await clickToggle();
            await expect(toggle).toHaveClass(/active/);
            await expect(counter.getByText(String(CAPITAL_POPULATION))).toBeVisible({ timeout: 30000 });
            await expect(itemCount(table)).toHaveText(/^1 Items?$/, { timeout: 30000 });
            await expect(rows).toHaveCount(1);
        });
    });

    test('A chart gets a styled trace, a second trace and a second X axis', fromScenario('Maps/TOC/Widget — Create a Multivariable charts (@GH-8755)'), async({ page, data }) => {
        const GREEN = '#00ff00';
        const plot = page.locator('.js-plotly-plot').first();
        const bars = plot.locator('.barlayer .trace').first().locator('.point path');
        const fills = (chart) => chart.locator('.barlayer .trace .point path').evaluateAll((paths) => paths.map((path) => path.style.fill));
        // Side of the second X axis and whether its labels are drawn above those of the first.
        const secondXAxis = (chart) => chart.evaluate((element) => {
            const top = (selector) => Math.min(...[...element.querySelectorAll(selector)].map((label) => label.getBoundingClientRect().top));

            return { side: element._fullLayout.xaxis2.side, labelsAbove: top('.x2tick text') < top('.xtick text') };
        });

        await test.step('A bar chart of the population by category', async() => {
            await openMap(page, data);
            await newWidget(page, 'Chart');
            await selectComboByLabel(page, 'X Attribute', 'category');
            await selectComboByLabel(page, 'Y Attribute', 'population');
            await selectComboByLabel(page, 'Operation', 'SUM');
            await expect(plot.getByText('capital')).toBeVisible({ timeout: 30000 });
            expect(countColor(await plot.screenshot(), GREEN, 20)).toBe(0);
        });

        await test.step('The trace style gets a green fill', async() => {
            await pickColor(page, 'Fill color', '00FF00');
            await expect.poll(async() => countColor(await plot.screenshot(), GREEN, 20), { timeout: 10000 }).toBeGreaterThan(5000);
            await expect(bars).toHaveCount(2);
        });

        await test.step('The trace value gets a prefix, shown on the bars tooltip', async() => {
            await typeInField(page.getByPlaceholder('e.g.: ~').first(), 'EUR ');
            await expect.poll(() => hoverText(page, bars.first()), { timeout: 10000 }).toContain('capitalEUR 2.74800e+6');
        });

        await test.step('The legend is enabled in the Layout tab', async() => {
            await expect(plot.locator('.infolayer .legend .legendtext')).toHaveCount(0);
            await page.getByText('Layout', { exact: true }).first().click();
            await page.getByText('Display Legend', { exact: true }).click();
            await expect(plot.locator('.infolayer .legend .legendtext')).toHaveText(['Sum(population)']);
            await page.getByText('Traces', { exact: true }).first().click();
        });

        await test.step('A second trace counts the cities, with a classification style on the category', async() => {
            // The add button of the trace selector; the map zoom one is a square button.
            await page.locator('button.btn.btn-primary:not(.square-button):has(> .glyphicon-plus)').filter({ visible: true }).first().click();
            await selectComboByLabel(page, 'X Attribute', 'category');
            await selectComboByLabel(page, 'Y Attribute', 'population');
            await selectComboByLabel(page, 'Operation', 'COUNT');
            await expect(plot.locator('.barlayer .trace')).toHaveCount(2, { timeout: 30000 });
            await expect(plot.locator('.infolayer .legend .legendtext')).toHaveText(['Sum(population)', 'Count(population)']);
            await selectComboByLabel(page, 'Mode', 'Classification style');
            await selectComboByLabel(page, 'Classification Attribute', 'category');
            // The classified trace is drawn as one trace for each category, coloured with
            // the two ends of the Viridis ramp, and listed under the attribute in the legend.
            await expect(plot.locator('.infolayer .legend .legendtext')).toHaveText(['Sum(population)', 'category', 'capital', 'city'], { timeout: 20000 });
            await expect.poll(() => fills(plot))
                .toEqual(['rgb(0, 255, 0)', 'rgb(0, 255, 0)', 'rgb(68, 1, 84)', 'rgb(254, 232, 37)']);
        });

        await test.step('The classification style is customized with the ramp reversed', async() => {
            await page.getByText('Reverse ramp color', { exact: true }).click();
            await test.step('Check: the bars of the classified trace swap the two ends of the ramp', async() => {
                await expect.poll(() => fills(plot), { timeout: 20000 })
                    .toEqual(['rgb(0, 255, 0)', 'rgb(0, 255, 0)', 'rgb(254, 232, 37)', 'rgb(68, 1, 84)']);
            });
        });

        await test.step('The Y axis gets a prefix in the Axes tab', async() => {
            await page.getByText('Axes', { exact: true }).first().click();
            const yTicks = () => plot.locator('.ytick text').evaluateAll((texts) => texts.map((text) => text.textContent));
            expect((await yTicks()).filter((tick) => tick.startsWith('$'))).toEqual([]);
            // The Y axis comes first in the tab.
            await typeInField(page.getByPlaceholder('e.g.: ~').first(), '$');
            await expect.poll(async() => (await yTicks()).every((tick) => /^\$\d/.test(tick)), { timeout: 10000 }).toBe(true);
        });

        await test.step('A new X axis is added and given to the second trace', async() => {
            const xAxis = page.getByText('X axis', { exact: true });
            await expect(plot.locator('.g-x2title')).toHaveCount(0);
            await xAxis.locator('xpath=following::button[.//*[contains(@class,"glyphicon-plus")]][1]').click();
            await expect(page.locator('.Select-value').filter({ hasText: /^\[ X 1 \]\s*$/ })).toHaveCount(1);
            await page.getByText('Traces', { exact: true }).first().click();
            await selectComboByLabel(page, 'X axis', '[ X 1 ]');
            // The plot draws a second X axis, still without title.
            await expect(plot.locator('.g-x2title')).toHaveCount(1, { timeout: 10000 });
            await expect(plot.locator('.g-x2title')).toHaveText('');
        });

        await test.step('The new X axis gets a title', async() => {
            await page.getByText('Axes', { exact: true }).first().click();
            const xAxis = page.getByText('X axis', { exact: true });
            await expect(page.locator('.Select-value').filter({ hasText: /^\[ X 1 \]\s*$/ })).toHaveCount(1);
            await xAxis.locator('xpath=following::button[.//*[contains(@class,"glyphicon-pencil")]][1]').click();
            await typeInField(xAxis.locator('xpath=following::input[1]'), 'E2E counts');
            await expect(plot.locator('.g-x2title')).toHaveText('E2E counts', { timeout: 10000 });
            await xAxis.locator('xpath=following::button[.//*[contains(@class,"glyphicon-ok")]][1]').click();
            await expect(page.locator('.Select-value').filter({ hasText: 'E2E counts' })).toHaveCount(1);
        });

        await test.step('The new X axis is moved to the top side', async() => {
            expect(await secondXAxis(plot)).toEqual({ side: 'bottom', labelsAbove: false });
            await page.getByRole('radio', { name: 'Top', exact: true }).check();
            await test.step('Check: the plot draws the labels of the second X axis above the bars', async() => {
                await expect.poll(() => secondXAxis(plot), { timeout: 10000 }).toEqual({ side: 'top', labelsAbove: true });
            });
        });

        await test.step('The chart is saved on the map', async() => {
            await saveWithTitle(page, 'E2E chart');
            const saved = widgetCard(page, 'E2E chart').locator('.js-plotly-plot');
            await expect(saved.locator('.barlayer .trace')).toHaveCount(3, { timeout: 30000 });
            await expect(saved.locator('.g-x2title')).toHaveText('E2E counts');
            expect(await secondXAxis(saved)).toEqual({ side: 'top', labelsAbove: true });
            expect(await fills(saved)).toEqual(['rgb(0, 255, 0)', 'rgb(0, 255, 0)', 'rgb(254, 232, 37)', 'rgb(68, 1, 84)']);
        });
    });

    test('A line chart gets a styled trace and a classification style', fromScenario('Maps/TOC/Widget — Line Chart - Classification style (@GH-11721)'), async({ page, data }) => {
        const plot = page.locator('.js-plotly-plot').first();
        const lines = plot.locator('.scatterlayer .js-line');
        const strokes = () => lines.evaluateAll((paths) => paths.map((path) => path.style.stroke));

        await test.step('A line chart of the population of each city', async() => {
            await openMap(page, data);
            await newWidget(page, 'Chart');
            await page.locator('.Select-control').filter({ hasText: 'Bar Chart' }).first().click();
            await page.locator('.Select-menu-outer').getByText('Line Chart', { exact: true }).click();
            await selectComboByLabel(page, 'X Attribute', 'name');
            await selectComboByLabel(page, 'Y Attribute', 'population');
            await selectComboByLabel(page, 'Operation', 'SUM');
            await expect(plot.getByText('Roma')).toBeVisible({ timeout: 30000 });
            await expect(lines).toHaveCount(1);
            await expect(plot.locator('.barlayer .trace')).toHaveCount(0);
        });

        await test.step('The trace style gets a red line 4 pixels wide', async() => {
            await pickColor(page, 'Line color', 'FF0000');
            await expect.poll(strokes, { timeout: 10000 }).toEqual(['rgb(255, 0, 0)']);
            const width = symbolizerInput(page, 'Line width');
            await width.fill('4');
            await width.press('Tab');
            await expect.poll(() => lines.first().evaluate((path) => path.style.strokeWidth), { timeout: 10000 }).toBe('4px');
        });

        await test.step('The trace value gets a prefix, shown on the tooltip', async() => {
            await typeInField(page.getByPlaceholder('e.g.: ~').first(), 'EUR ');
            await expect.poll(() => hoverText(page, plot.locator('.nsewdrag').first()), { timeout: 10000 }).toMatch(/EUR \d/);
        });

        await test.step('The legend is enabled in the Layout tab', async() => {
            await page.getByText('Layout', { exact: true }).first().click();
            await page.getByText('Display Legend', { exact: true }).click();
            await expect(plot.locator('.infolayer .legend .legendtext')).toHaveText(['Sum(population)']);
            await page.getByText('Traces', { exact: true }).first().click();
        });

        await test.step('The classification style draws a line of a colour of the ramp for each category', async() => {
            await selectComboByLabel(page, 'Mode', 'Classification style');
            await selectComboByLabel(page, 'Classification Attribute', 'category');
            await expect(page.locator('.Select-value').filter({ hasText: /^Viridis$/ })).toHaveCount(1);
            // The two ends of the Viridis ramp.
            await expect.poll(strokes, { timeout: 20000 }).toEqual(['rgb(68, 1, 84)', 'rgb(254, 232, 37)']);
        });

        await test.step('The classification style is customized with the ramp reversed', async() => {
            await page.getByText('Reverse ramp color', { exact: true }).click();
            await expect.poll(strokes, { timeout: 20000 }).toEqual(['rgb(254, 232, 37)', 'rgb(68, 1, 84)']);
        });

        await test.step('The Y axis gets a prefix in the Axes tab', async() => {
            await page.getByText('Axes', { exact: true }).first().click();
            const yTicks = () => plot.locator('.ytick text').evaluateAll((texts) => texts.map((text) => text.textContent));
            expect((await yTicks()).filter((tick) => tick.startsWith('$'))).toEqual([]);
            await typeInField(page.getByPlaceholder('e.g.: ~').first(), '$');
            await expect.poll(async() => (await yTicks()).every((tick) => /^\$\d/.test(tick)), { timeout: 10000 }).toBe(true);
        });

        await test.step('The chart is saved on the map', async() => {
            await saveWithTitle(page, 'E2E line chart');
            const saved = widgetCard(page, 'E2E line chart').locator('.js-plotly-plot .scatterlayer .js-line');
            await expect(saved).toHaveCount(2, { timeout: 30000 });
            expect(await saved.evaluateAll((paths) => paths.map((path) => path.style.stroke))).toEqual(['rgb(254, 232, 37)', 'rgb(68, 1, 84)']);
        });
    });

    test('A table widget zooms the map to a feature', fromScenario('Maps/TOC/Widget — Create a Table (@GH-9567)'), async({ page, data }) => {
        const zoom = () => page.getByRole('combobox', { name: 'Scale:' }).inputValue().then(Number);

        await openMap(page, data);
        await newWidget(page, 'Table');
        await saveWithTitle(page, 'E2E table');
        const table = widgetCard(page, 'E2E table');

        await test.step('Every feature of the table has its zoom button', async() => {
            await expect(itemCount(table)).toHaveText(`${FIXTURE_FEATURES.length} Items`, { timeout: 30000 });
            expect(await citiesWithZoom(table)).toEqual(Object.fromEntries(FIXTURE_FEATURES.map((name) => [name, 1])));
        });

        await test.step('The zoom button of Rome zooms the map in', async() => {
            const start = await zoom();
            await table.locator('.react-grid-Row').filter({ hasText: 'Roma' }).locator('.glyphicon-zoom-to').click();
            await expect.poll(zoom, { timeout: 20000 }).toBeGreaterThan(start);
        });
    });

    test('Columns of a table widget get a title and a tooltip', fromScenario('Maps/TOC/Widget — Add Tilte and Tooltips for Table Widget'), async({ page, data }) => {
        // Maximizing a widget on a map crashes the application ("Oops, something has gone
        // wrong", console: "ResponsiveReactGridLayout: cols entry for breakpoint md is
        // missing!") since react-grid-layout 2 (#12984): the maximized widget is given the
        // xxs breakpoint only, while its layouts stay on md.
        test.fail(hasKnownIssue('widgetMaximize'), 'Known issue widgetMaximize (#12984)');
        /** Types in the cell of the column with the given header, in the row of an attribute. */
        async function typeInCell(header, attribute, text) {
            const headerBox = await page.locator('.react-grid-HeaderCell').filter({ hasText: new RegExp(`^${header}$`) }).first().boundingBox();
            const rowBox = await page.locator('.react-grid-Row').filter({ hasText: attribute }).first().boundingBox();
            const editor = page.locator('.rdg-editor-container input');
            // The first double click on an unselected row can just select it.
            for (let attempt = 0; attempt < 3 && !await editor.first().isVisible(); attempt++) {
                await page.mouse.dblclick(headerBox.x + headerBox.width / 2, rowBox.y + rowBox.height / 2);
                await editor.first().waitFor({ timeout: 2000 }).catch(() => {});
            }
            await editor.first().fill(text);
            await editor.first().press('Enter');
            await expect(page.locator('.react-grid-Row').filter({ hasText: text })).toHaveCount(1);
        }

        await openMap(page, data);
        await newWidget(page, 'Table');
        await expect(page.getByText('Configure table options')).toBeVisible({ timeout: 20000 });
        await typeInCell('Title', 'category', 'E2E kind');
        await typeInCell('Tooltip', 'category', 'E2E kind of city');
        await saveWithTitle(page, 'E2E titled table');
        // New widgets are small: the table is maximized to show every column.
        const card = page.locator('.mapstore-widget-card').filter({ hasText: '5 Items' }).first();
        await card.locator('.glyphicon-resize-full, .glyphicon-1-full-screen').first().click();

        const header = page.locator('.mapstore-widget-card .react-grid-HeaderCell').filter({ hasText: 'E2E kind' }).first();
        await expect(header).toBeVisible({ timeout: 30000 });
        // The tooltip belongs to the title text of the header.
        await header.getByText('E2E kind', { exact: true }).hover();
        await expect(page.getByRole('tooltip').filter({ hasText: 'E2E kind of city' })).toBeVisible();
    });

    test('Widgets are removed from the map', fromScenario(
        'Maps/TOC/Widget — Delete a widget',
        'Maps/TOC/Widget — Delete a Widget on map (@GH-10622)'
    ), async({ page, data }) => {
        await openMap(page, data);

        await test.step('A counter and a bar chart are added to the map', async() => {
            await newWidget(page, 'Counter');
            await selectComboByLabel(page, 'Use', 'population');
            await selectComboByLabel(page, 'Operation', 'SUM');
            await saveWithTitle(page, 'E2E removable counter');
            await newWidget(page, 'Chart');
            await expect(page.locator('.Select-control').filter({ hasText: 'Bar Chart' }).first()).toBeVisible();
            await selectComboByLabel(page, 'X Attribute', 'category');
            await selectComboByLabel(page, 'Y Attribute', 'population');
            await selectComboByLabel(page, 'Operation', 'SUM');
            await expect(page.locator('.js-plotly-plot').first().getByText('capital')).toBeVisible({ timeout: 30000 });
            await saveWithTitle(page, 'E2E removable chart');
            await expect(widgetCard(page, 'E2E removable chart').locator('.js-plotly-plot .barlayer .point')).toHaveCount(2, { timeout: 30000 });
            await expect(widgetCard(page, 'E2E removable counter')).toContainText(String(TOTAL_POPULATION));
        });

        await test.step('The chart is deleted from its menu, the counter stays', async() => {
            await deleteWidget(page, widgetCard(page, 'E2E removable chart'));
            await expect(widgetCard(page, 'E2E removable counter')).toBeVisible();
        });

        await test.step('The counter is deleted from its menu', async() => {
            await deleteWidget(page, widgetCard(page, 'E2E removable counter'));
            await expect(page.locator('.mapstore-widget-card')).toHaveCount(0);
        });
    });

    test('A filter restricts the features of a widget', fromScenario('Maps/TOC/Widget — Filter a widget'), async({ page, data }) => {
        await openMap(page, data);
        await newWidget(page, 'Counter');
        await selectComboByLabel(page, 'Use', 'population');
        await selectComboByLabel(page, 'Operation', 'SUM');
        await expect(page.getByText(String(TOTAL_POPULATION)).first()).toBeVisible({ timeout: 30000 });

        await page.locator('button:has(.glyphicon-filter)').filter({ visible: true }).first().click();
        await page.getByText('of the following conditions:').locator('xpath=ancestor::*[.//button][1]').locator('button:has(.glyphicon-plus)').click();
        const row = page.locator('.filter-field-row').filter({ has: page.locator('.filter-field-attribute') }).filter({ visible: true }).last();
        await row.locator('.filter-field-attribute .rw-dropdownlist').click();
        await page.locator('.rw-list-option').filter({ visible: true }).filter({ hasText: /^category$/ }).click();
        await row.locator('.filter-field-operator .rw-dropdownlist').click();
        await page.locator('.rw-list-option').filter({ visible: true }).filter({ hasText: /^=$/ }).click();
        await row.locator('.filter-field-value input').first().fill('capital');
        await row.locator('.filter-field-value input').first().press('Tab');
        await page.locator('button:has(.glyphicon-search), #query-toolbar-query').filter({ visible: true }).first().click();
        // Only Rome is left.
        await expect(page.getByText('2748000').first()).toBeVisible({ timeout: 30000 });
        await saveWithTitle(page, 'E2E filtered counter');
        await expect(page.getByText('2748000').first()).toBeVisible();
    });

    test('A chart is built on a table without geometry', fromScenario('Maps/TOC/Widget — Create chart with no geometry layer (@GH-11376)'), async({ page, data }) => {
        // The gs:Aggregate request of a table without geometry nests an empty <ogc:Filter>
        // in its WFS query, which GeoServer rejects ("Parsing failed for Query ... Unable to
        // set property: Filter"): the chart says there is no data in the current viewport.
        test.fail();
        const stats = fixtureTableLayer('e2e_stats', { type: 'wfs', url: fixtureTableLayer('e2e_stats').search.url, bbox: undefined });

        await test.step('The widget button of the table without geometry opens the chart builder', async() => {
            await openMap(page, data, [stats]);
            await newWidget(page, 'Chart', 'e2e_stats');
        });

        await test.step('With X and Y set, the chart of the visitors of each region is drawn', async() => {
            await selectComboByLabel(page, 'X Attribute', 'region');
            await selectComboByLabel(page, 'Y Attribute', 'visitors');
            await selectComboByLabel(page, 'Operation', 'SUM');
            await expect(page.locator('.js-plotly-plot').first().getByText('Lazio')).toBeVisible({ timeout: 30000 });
        });
    });

    test('A text widget embeds a page', fromScenario('Maps/TOC/Widget — Create a Text (@GH-9627)'), async({ page, data }) => {
        const embedded = `${getServiceUrl('geoserver')}/web/`;

        await test.step('A text with an embedded page shows the page in the preview', async() => {
            await openMap(page, data);
            await newWidget(page, 'Text');
            await page.getByPlaceholder('Insert title...').fill('E2E text');
            await page.locator('.public-DraftEditor-content').click();
            await page.keyboard.type('E2E text body', { delay: 10 });
            await page.locator('.rdw-option-wrapper[title="Embedded"]').click();
            await page.locator('.rdw-embedded-modal-link-input').fill(embedded);
            await page.locator('.rdw-embedded-modal-btn').filter({ hasText: 'Add' }).click();
            await expect(page.locator(`iframe[src="${embedded}"]`).first()).toBeVisible();
        });

        await test.step('The saved text widget shows the embedded page', async() => {
            await commitTextWidgetBody(page);
            await saveWidget(page);
            const widget = page.locator('.mapstore-widget-card').filter({ hasText: 'E2E text body' });
            await expect(widget).toBeVisible({ timeout: 20000 });
            await expect(widget.locator(`iframe[src="${embedded}"]`)).toBeVisible();
        });
    });

    test('An image is uploaded in a text widget', fromScenario('Maps/TOC/Widget — Upload image on Text Widget (@GH-10719)'), async({ page, data }) => {
        await openMap(page, data);
        await newWidget(page, 'Text');
        await page.getByPlaceholder('Insert title...').fill('E2E image text');
        await page.locator('.rdw-option-wrapper[title="Image"]').click();
        const modal = page.locator('.rdw-image-modal');
        const upload = modal.getByText(/upload/i).first();
        if (await upload.isVisible().catch(() => false)) {
            await upload.click();
        }
        await modal.locator('input[type="file"]').setInputFiles({
            name: 'e2e.png', mimeType: 'image/png', buffer: Buffer.from(THUMBNAIL_DATA_URI.split(',')[1], 'base64')
        });
        await modal.locator('.rdw-image-modal-btn').filter({ hasText: 'Add' }).click();
        await expect(page.locator('.public-DraftEditor-content img')).toHaveCount(1);
        await commitTextWidgetBody(page);
        await saveWidget(page);
        await expect(page.locator('.mapstore-widget-card img').first()).toBeVisible({ timeout: 20000 });
    });

    test('A widget disconnected from the map ignores the filters of the layer', fromScenario('Maps/TOC/Widget — Add widget with no connection to the map'), async({ page, data }) => {
        const pageErrors = [];
        page.on('pageerror', (error) => pageErrors.push(error.message));
        await openMap(page, data, [fixtureLayer({ style: 'e2e:e2e_points_by_category', enableInteractiveLegend: true })]);
        await newWidget(page, 'Counter');
        await selectComboByLabel(page, 'Use', 'population');
        await selectComboByLabel(page, 'Operation', 'SUM');
        // The plug button connects the widget to the map: switched off, the widget is independent.
        await page.locator('button:has(.glyphicon-plug)').filter({ visible: true }).first().click();
        await saveWithTitle(page, 'E2E independent counter');
        const counter = page.locator('.mapstore-widget-card').filter({ hasText: String(TOTAL_POPULATION) });
        await expect(counter).toBeVisible({ timeout: 30000 });

        await openLayersDrawer(page);
        const node = page.locator('.ms-node-layer').filter({ hasText: FIXTURE_LAYER_TITLE });
        await node.locator('.ms-node-expand').click();
        const getMap = page.waitForRequest((r) => /request=GetMap/i.test(r.url()) && /CQL_FILTER/i.test(r.url()));
        await node.locator('.wms-json-legend-rule').filter({ hasText: 'capital' }).click();
        await getMap;
        await expect(counter).toBeVisible();
        await expect(page.locator('.mapstore-widget-card').filter({ hasText: '2748000' })).toHaveCount(0);

        await test.step('Check: no error was raised or shown', async() => {
            expect(pageErrors).toEqual([]);
            await expect(page.locator('.notification-error, .alert-danger').filter({ visible: true })).toHaveCount(0);
        });
    });

    test('The ticks of a chart axis are set by value and text', fromScenario('Maps/TOC/Widget — Chart Widget: Custom Tick Labels in Chart Axis'), async({ page, data }) => {
        const plot = page.locator('.js-plotly-plot').first();
        const yTicks = () => plot.locator('.ytick text').evaluateAll((texts) => texts.map((text) => text.textContent));
        /**
         * Types in a field of the Axes tab and keeps the focus on it: the field applies what
         * was typed after a pause, and drops it when the focus moves away before.
         */
        async function typeAxisOption(placeholder, text) {
            const field = page.getByPlaceholder(placeholder).first();
            await field.click();
            await field.pressSequentially(text, { delay: 10 });
        }

        await test.step('A chart of the events: names on X, times on Y, with no operation', async() => {
            await openMap(page, data, [fixtureTableLayer('e2e_events')]);
            await newWidget(page, 'Chart', 'e2e_events');
            await selectComboByLabel(page, 'X Attribute', 'name');
            await selectComboByLabel(page, 'Y Attribute', 'event_time');
            await selectComboByLabel(page, 'Operation', 'No Operation');
            await expect(plot.getByText('Event 3')).toBeVisible({ timeout: 30000 });
        });

        await test.step('The Y axis of the Axes tab is set to Date', async() => {
            await page.getByText('Axes', { exact: true }).first().click();
            // The Y axis comes first in the tab, so its fields are the first of each kind.
            await page.getByText('Y axis', { exact: true }).locator('xpath=following::*[normalize-space(text())="Type"][1]/following::*[contains(@class,"Select-control")][1]').click();
            await page.locator('.Select-menu-outer').getByText('Date', { exact: true }).click();
            await expect(page.locator('.Select-value').filter({ hasText: /^Date$/ })).toHaveCount(1);
        });

        await test.step('Only the tick values typed are shown on the Y axis', async() => {
            await typeAxisOption('e.g. 1,2,3,4', '2024-01-01T10:00:00Z, 2024-01-03T10:00:00Z, 2024-01-05T10:00:00Z');
            await expect.poll(yTicks, { timeout: 10000 }).toEqual(['10:00Jan 1, 2024', '10:00Jan 3, 2024', '10:00Jan 5, 2024']);
        });

        await test.step('The tick texts replace the values on the Y axis', async() => {
            await typeAxisOption('e.g. A,B,C,D', 'May 1, May 2, May 3');
            await expect.poll(yTicks, { timeout: 10000 }).toEqual(['May 1', 'May 2', 'May 3']);
        });
    });

    test('A date axis shows the current time', fromScenario('Maps/TOC/Widget — Chart Widget: Show current time on the axis (@GH-11377 @GH-11326)'), async({ page, data }) => {
        // The time to highlight is the current one of the timeline, driven by the layer.
        await openMap(page, data, [fixtureTableLayer('e2e_events', {
            dimensions: [{ name: 'time', source: { type: 'multidim-extension', url: `${getServiceUrl('geoserver')}/gwc/service/wmts` } }]
        })]);
        await newWidget(page, 'Chart', 'e2e_events');
        await selectComboByLabel(page, 'X Attribute', 'event_time');
        await selectComboByLabel(page, 'Y Attribute', 'id');
        await selectComboByLabel(page, 'Operation', 'No Operation');
        const plot = page.locator('.js-plotly-plot').first();
        await expect(plot).toBeVisible({ timeout: 30000 });

        await page.getByText('Axes', { exact: true }).first().click();
        // The option is offered once the X axis type is Date.
        await page.getByText('X axis', { exact: true }).locator('xpath=following::*[normalize-space(text())="Type"][1]/following::*[contains(@class,"Select-control")][1]').click();
        await page.locator('.Select-menu-outer').getByText('Date', { exact: true }).click();
        const shapes = plot.locator('.shapelayer path');
        await expect(shapes).toHaveCount(0);
        await page.getByText('Highlight selected time', { exact: true }).click();
        // The current time is drawn as a shape across the plot.
        await expect(shapes).toHaveCount(1, { timeout: 20000 });

        await test.step('Check: the shape leaves the plot when the option is switched off', async() => {
            await page.getByText('Highlight selected time', { exact: true }).click();
            await expect(shapes).toHaveCount(0);
        });
    });

    test('New widgets take the initial size of the configuration', fromScenario('Maps/TOC/Widget — Set widgets size (@GH-9622)'), async({ page, data }) => {
        // The grid of the widgets on a map has at most 4 rows whatever the configured
        // rowHeight: plugins/Widgets.jsx passes maxRows 4 to WidgetsView.jsx, whose
        // fitLayoutInRows cuts the height of every widget to it. The 10 rows of 10 px of the
        // configuration documented for the plugin become 4: 70 px instead of 190. The width
        // follows the configuration.
        test.fail();
        const COLS = 48;
        const MARGIN = 10;
        const size = { h: 10, w: 20 };

        await test.step('A context sets the grid and the initial size of the widgets', async() => {
            const payload = await viewerContextPayload(page, {
                layers: [background(), fixtureLayer()],
                cfg: { Widgets: { cols: { md: COLS, xxs: 1 }, rowHeight: 10, defaults: { initialSize: size } } }
            });
            const context = await data.context({ data: payload });
            await openAppTarget(page, `#/context/${context.name}`);
        });

        await test.step('A chart is added from the layer', async() => {
            await newWidget(page, 'Chart');
            await selectComboByLabel(page, 'X Attribute', 'category');
            await selectComboByLabel(page, 'Y Attribute', 'population');
            await selectComboByLabel(page, 'Operation', 'SUM');
            await expect(page.locator('.js-plotly-plot').first().getByText('capital')).toBeVisible({ timeout: 30000 });
            await saveWithTitle(page, 'E2E sized chart');
        });

        await test.step('The chart is 10 rows high and 20 columns wide', async() => {
            const grid = await page.locator('.widget-container.on-map').boundingBox();
            const box = await widgetCard(page, 'E2E sized chart').boundingBox();
            const column = (grid.width - MARGIN * (COLS + 1)) / COLS;
            expect(box.width).toBeCloseTo(column * size.w + MARGIN * (size.w - 1), 0);
            // 10 rows of 10 px with a 10 px margin between them.
            expect(box.height).toBeCloseTo(10 * size.h + MARGIN * (size.h - 1), 0);
        });
    });

    test.describe('Empty values', () => {
        const name = `E2E null category ${Date.now()}`;

        test.beforeEach(async() => {
            await insertFeature('e2e_edit', { name, population: 1 }, [10.5, 44.5]);
        });

        test.afterEach(async() => {
            await deleteFeatures('e2e_edit', 'name', name);
        });

        test('Empty values of a chart are excluded or labelled', testDetails(fromScenario('Maps/TOC/Widget — NULL values in Chart Widget (@GH-11529)'), GLOBAL_STATE), async({ page, data }) => {
            await openMap(page, data, [fixtureTableLayer('e2e_edit')]);
            await newWidget(page, 'Chart', 'e2e_edit');
            await selectComboByLabel(page, 'X Attribute', 'category');
            await selectComboByLabel(page, 'Y Attribute', 'population');
            await selectComboByLabel(page, 'Operation', 'COUNT');
            const plot = page.locator('.js-plotly-plot').first();
            await expect(plot.getByText('city')).toBeVisible({ timeout: 30000 });

            await test.step('The strategies are Ignore, Exclude and Use placeholder', async() => {
                const strategy = page.locator('.ms-wizard-form-separator').filter({ hasText: 'Null Value Handling' })
                    .locator('xpath=following::*[contains(@class,"Select-control")][1]');
                await strategy.click();
                await expect(page.locator('.Select-menu-outer .Select-option')).toHaveText(['Ignore (Default)', 'Exclude', 'Use placeholder']);
                await page.keyboard.press('Escape');
            });

            await test.step('Exclude removes the empty category, a placeholder labels it', async() => {
                await selectComboByLabel(page, 'Null Value Handling', 'Exclude');
                await expect(plot.getByText('NULL')).toHaveCount(0, { timeout: 20000 });
                await selectComboByLabel(page, 'Null Value Handling', 'Use placeholder');
                await expect(plot.getByText('NULL')).toBeVisible({ timeout: 20000 });
            });

            await test.step('A new placeholder value relabels the bar', async() => {
                await page.locator('#placeholderForNullGroupByField input').fill('No category');
                await expect(plot.getByText('No category')).toBeVisible({ timeout: 20000 });
                await expect(plot.getByText('NULL')).toHaveCount(0);
            });

            await test.step('The saved chart has the placeholder bar', async() => {
                await saveWithTitle(page, 'E2E null chart');
                const saved = widgetCard(page, 'E2E null chart').locator('.js-plotly-plot');
                await expect(saved.getByText('No category')).toBeVisible({ timeout: 30000 });
                await expect(saved.getByText('city')).toBeVisible();
            });
        });
    });
});
