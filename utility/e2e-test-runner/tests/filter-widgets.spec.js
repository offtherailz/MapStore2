import { test, expect, describeIfFeature, fromScenario } from './fixtures.js';
import { hasFeature, hasKnownIssue, getServiceUrl } from './config.js';
import { openAppTarget } from './helpers/navigation.js';
import { viewerContextPayload } from './helpers/content.js';
import { login } from './helpers/auth.js';
import { fixtureLayer, fixtureTableLayer, mapConfig, openMapViewer, openLayersDrawer, selectLayerNode, layerToolbarButton, FIXTURE_FEATURES, FIXTURE_LAYER_NAME, FIXTURE_LAYER_TITLE } from './helpers/map.js';
import { wizardNext, saveWidget, selectComboByLabel, openDashboard, addWidget, pickFixtureLayer } from './helpers/dashboard.js';
import { findShapes } from './helpers/pixels.js';

const background = () => fixtureLayer({ id: 'e2e_background', title: 'E2E background', group: 'background', search: undefined, visibility: false });

const items = (container) => container.locator('.ms-filter-checkbox-list-item-label');
const preview = (page) => page.locator('.ms-filter-checkbox-list').first();

/** The CQL filter of the next GetMap of a layer, the fixture one by default. */
function nextFilter(page, layerName = FIXTURE_LAYER_NAME) {
    return page.waitForRequest((r) => /request=GetMap/i.test(r.url()) && r.url().includes(encodeURIComponent(layerName)))
        .then((r) => new URL(r.url()).searchParams.get('CQL_FILTER') ?? '');
}

/** The style of the next GetMap of the fixture layer. */
function nextStyle(page) {
    return page.waitForRequest((r) => /request=GetMap/i.test(r.url()) && r.url().includes(encodeURIComponent(FIXTURE_LAYER_NAME)))
        .then((r) => new URL(r.url()).searchParams.get('STYLES') ?? '');
}

/**
 * Opens the filter selector builder on the fixture layer, listing the city names.
 *
 * @param {object} [layer] the fixture layer of the map
 * @param {object[]} [others] layers of the map after it
 */
async function newCityFilter(page, data, layer = fixtureLayer(), others = []) {
    const map = await data.map({ data: mapConfig([background(), layer, ...others]) });
    await openMapViewer(page, map.id);
    await openLayersDrawer(page);
    await selectLayerNode(page, FIXTURE_LAYER_TITLE);
    await layerToolbarButton(page, 'widgets').click();
    await page.getByText('Filter selector', { exact: true }).first().click();
    await selectComboByLabel(page, 'Value Attribute', 'name');
    await expect(items(preview(page))).toHaveCount(FIXTURE_FEATURES.length, { timeout: 30000 });
}

/**
 * e2e:e2e_points_by_category (profiles/geoserver/seed-geoserver.sh) draws Rome, the capital,
 * in red and the other cities in blue.
 */
const CLASSIFIED_STYLE = 'e2e:e2e_points_by_category';
/** The name the style list of a filter gives to CLASSIFIED_STYLE. */
const CLASSIFIED_STYLE_NAME = 'e2e_points_by_category';
/** The default style of the fixture layer, with its title. */
const DEFAULT_STYLE = 'point';
const DEFAULT_STYLE_TITLE = 'Red Square point';
const CAPITAL_COLOR = '#d7191c';
const CITY_COLOR = '#2b83ba';

/**
 * Number of city symbols the map draws in a colour: shapes of the size of the symbols of the
 * style, so the swatches and buttons of the panels open over the map are not counted.
 *
 * @param {import('@playwright/test').Locator} [viewport] the map, the one of the viewer by default
 */
async function citySymbols(page, color, viewport = page.locator('.ol-viewport').first()) {
    const png = await viewport.screenshot();

    return findShapes(png, color, { tolerance: 20, minSize: 40 }).filter(({ size }) => size < 250).length;
}

/** The map draws the symbol of Rome and none of the other cities. */
async function expectOnlyRome(page, viewport) {
    await expect.poll(() => citySymbols(page, CITY_COLOR, viewport), { timeout: 20000 }).toBe(0);
    expect(await citySymbols(page, CAPITAL_COLOR, viewport)).toBe(1);
}

/**
 * e2e:e2e_styled publishes the table of the fixture layer a second time: another layer of the
 * same features. It is drawn with the style of the capital and the cities too, and starts
 * hidden so that the map shows the cities of the fixture layer only.
 */
const SAME_FEATURES_NAME = 'e2e:e2e_styled';
const SAME_FEATURES_TITLE = 'e2e_styled';
const sameFeaturesLayer = () => fixtureTableLayer('e2e_styled', { id: 'e2e_same_features', style: CLASSIFIED_STYLE, visibility: false });

/** The switch of an option of the Layout tab, found by its label. */
function layoutOption(page, label) {
    return page.getByText(new RegExp(`^${label}\\s*$`)).locator('xpath=following::input[@type="checkbox"][1]');
}

/** The input of a field of the builder, found by its label. */
function fieldInput(page, label) {
    return page.getByText(label, { exact: true }).locator('xpath=following::input[1]');
}

/** Font the title of a filter is given by customizeTitle, as the browser computes it. */
const TITLE_FONT = { 'font-size': '22px', 'font-weight': '700', 'font-style': 'italic' };

/** In the Layout tab, gives the filter a title in a 22px bold italic font. */
async function customizeTitle(page, label) {
    const tab = page.locator('.ms-filter-wizard-layout-tab');
    await tab.locator('.ms-filter-title-panel .accordion-title').click();
    await tab.getByPlaceholder('Enter label for title...').fill(label);
    await tab.getByPlaceholder('Enter font size...').fill('22');
    await selectComboByLabel(page, 'Font Weight', 'Bold');
    await selectComboByLabel(page, 'Font Style', 'Italic');
}

/** The filter of a preview or of a widget shows the title of customizeTitle. */
async function expectCustomTitle(container, label, font = TITLE_FONT) {
    const title = container.locator('.ms-filter-title');
    await expect(title).toHaveText(label);
    for (const [property, value] of Object.entries(font)) {
        await expect(title).toHaveCSS(property, value);
    }
}

/** In the Layout tab, lays the items of the filter in a row instead of a column. */
async function layItemsInARow(page) {
    await page.locator('.ms-filter-wizard-layout-tab .ms-filter-items-panel .accordion-title').click();
    await selectComboByLabel(page, 'Direction', 'Horizontal');
}

/** Direction the items of a filter are laid in: "horizontal" or "vertical". */
async function itemsDirection(container) {
    const classes = await container.locator('.ms-filter-checkbox-list-items').getAttribute('class');

    return classes.match(/_direction-(\w+)/)?.[1];
}

/** Tops of the first two items of a filter: the same when the items are in a row. */
async function firstItemsTops(container) {
    const boxes = await Promise.all([0, 1].map((index) => items(container).nth(index).boundingBox()));

    return boxes.map((box) => Math.round(box.y));
}

/** The rows of the table of the user defined filters or styles. */
const definedRows = (page) => page.locator('.ms-filter-user-defined-datagrid .react-grid-Row');

/** Changes the label of a row of the table of the user defined filters or styles. */
async function renameDefinedRow(page, index, label) {
    const cell = definedRows(page).nth(index).locator('.react-grid-Cell').first();
    await cell.dblclick();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type(label);
    await page.keyboard.press('Enter');
    await expect(cell).toHaveText(label);
}

/** Adds a row to the table of the user defined styles, with a label and a style of the layer. */
async function addDefinedStyle(page, label, styleTitle) {
    const index = await definedRows(page).count();
    await page.locator('.ms-filter-datagrid-add-btn').click();
    await renameDefinedRow(page, index, label);
    await definedRows(page).nth(index).locator('button:has(.glyphicon-chevron-down)').click();
    await page.locator('.ms-layer-style-item').filter({ hasText: styleTitle }).click();
}

/** Opens the editor of the widget from its menu. */
async function editWidget(page, widget) {
    await widget.locator('button:has(.glyphicon-option-vertical)').click();
    await page.getByRole('menuitem', { name: 'Edit' }).click();
}

/**
 * Defines the filter of the query panel just opened as "<attribute> = <value>" and applies it.
 */
async function defineEqualsFilter(page, attribute, value) {
    await page.locator('#add-filter-field').click();
    const condition = page.locator('.filter-field-row').filter({ has: page.locator('.filter-field-attribute') }).filter({ visible: true }).last();
    await condition.locator('.filter-field-attribute .rw-dropdownlist').click();
    await page.locator('.rw-list-option').filter({ visible: true }).filter({ hasText: new RegExp(`^${attribute}$`) }).click();
    await condition.locator('.filter-field-value input').first().fill(value);
    await page.keyboard.press('Enter');
    await page.locator('button:has(.glyphicon-ok)').filter({ visible: true }).first().click();
}

/** Connects the filter to the fixture layer in the Interactions tab. */
async function connectToLayer(page) {
    await page.getByText('Interactions', { exact: true }).click();
    const target = page.getByText(FIXTURE_LAYER_TITLE, { exact: true }).locator('xpath=ancestor::*[.//button][1]');
    await target.locator('button').last().click();
}

async function saveSlider(page, title) {
    await wizardNext(page);
    await page.getByText('Title', { exact: true }).locator('xpath=following::input[1]').fill(title);
    await saveWidget(page);
    const widget = page.locator('.mapstore-widget-card').filter({ hasText: 'Event 3' }).last();
    await expect(widget).toBeVisible({ timeout: 20000 });
    // The new widget is too small for its ticks to be clicked.
    await widget.locator('.glyphicon-resize-full').first().click();
    await expect(widget.getByText('Event 3', { exact: true })).toBeVisible();

    return widget;
}

async function saveFilter(page, title) {
    await wizardNext(page);
    await page.getByText('Title', { exact: true }).locator('xpath=following::input[1]').fill(title);
    await saveWidget(page);
    const widget = page.locator('.mapstore-widget-card').filter({ has: page.locator('.ms-filter-checkbox-list') }).last();
    await expect(widget).toBeVisible({ timeout: 20000 });

    return widget;
}

/** e2e_events, one event a day from 2024-01-01 to 2024-01-05, with its time dimension. */
function eventsLayer() {
    return fixtureTableLayer('e2e_events', {
        dimensions: [{ name: 'time', source: { type: 'multidim-extension', url: `${getServiceUrl('geoserver')}/gwc/service/wmts` } }]
    });
}

/** The time of a GetMap of the events. */
const eventsTime = (request) => new URL(request.url()).searchParams.get('time') ?? new URL(request.url()).searchParams.get('TIME');

/**
 * The time of the next GetMap of the events.
 *
 * @param {string} [current] a time to pass over: the map asks it again while it loads its tiles
 */
function nextEventsTime(page, current) {
    return page.waitForRequest((r) => /request=GetMap/i.test(r.url()) && r.url().includes('e2e_events') && /[?&]time=/i.test(r.url())
        && eventsTime(r) !== current)
        .then(eventsTime);
}

/**
 * Sets the filter selector being built on the events as a single selection slider of their
 * times, labelled by their names, with the "Apply dimension" interaction.
 */
async function configureEventsSlider(page) {
    await page.getByText('Values From').locator('xpath=following::*[contains(@class,"Select-control")][1]').click();
    await page.locator('.Select-menu-outer').getByText('Attributes', { exact: true }).click();
    await selectComboByLabel(page, 'Value Attribute', 'event_time');
    await selectComboByLabel(page, 'Label Attribute', 'name');

    await page.getByText('Layout', { exact: true }).click();
    const variant = page.getByText('Variant', { exact: true }).locator('xpath=following::*[contains(@class,"Select-control")][1]');
    await variant.click();
    // The slider needs a single selection.
    await expect(page.locator('.Select-option').filter({ hasText: 'Checkbox' })).toBeVisible();
    await expect(page.locator('.Select-option').filter({ hasText: 'Slider' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await selectComboByLabel(page, 'Selection Mode', 'Single');
    await variant.click();
    await page.locator('.Select-option').filter({ hasText: 'Slider' }).click();
    await expect(page.getByText('Event 3', { exact: true }).first()).toBeVisible();

    await page.getByText('Interactions', { exact: true }).click();
    // The interactions tab renders again while it loads the targets, closing the menu of
    // the add button: the menu is opened again until its item is taken.
    await expect(async() => {
        await page.getByText('On Selection Change').locator('xpath=following::button[1]').click();
        await page.getByText('Apply dimension').click({ timeout: 2000 });
        await expect(page.locator('.ms-connection-row').first()).toBeVisible({ timeout: 2000 });
    }).toPass({ timeout: 20000 });
}

/** Builds the events time slider from the layer of the map. */
async function newEventsTimeSlider(page) {
    await openLayersDrawer(page);
    await selectLayerNode(page, 'e2e_events');
    await layerToolbarButton(page, 'widgets').click();
    await page.getByText('Filter selector', { exact: true }).first().click();
    await configureEventsSlider(page);
}

/** The connect button of a row of the interactions tree. */
function interactionConnect(page, label) {
    return page.locator('.ms-connection-row').filter({ hasText: new RegExp(`^${label}$`) }).locator('button:has(.glyphicon-unplug)');
}

/**
 * Connects a row of the interactions tree whose data source is not the one of the filter: its
 * connect button is enabled once the filter is said to apply to it, in the options of the row.
 */
async function connectOtherDataSource(page, label) {
    const connect = interactionConnect(page, label);
    await expect(connect).toBeDisabled();
    await page.locator('.ms-connection-row').filter({ hasText: new RegExp(`^${label}$`) }).locator('button:has(.glyphicon-cog)').click();
    await page.getByText('Apply regardless of data source', { exact: true }).click();
    await connect.click();
}

/** Moves the slider of a filter widget to the tick with the given label. */
async function slideTo(widget, label) {
    await widget.getByText(label, { exact: true }).click();
}

describeIfFeature('geoserverIntegration', 'Filter widgets', () => {
    test.beforeEach(async({ page }) => {
        test.skip(!hasFeature('geoserverDb'), 'Requires feature geoserverDb');
        await login(page);
    });

    test('A filter of the values of an attribute filters the connected layer', fromScenario('Maps/TOC/Widget — Filter Widget (@GH-11633 @GH-11892 @GH-11894)'), async({ page, data }) => {
        await newCityFilter(page, data, fixtureLayer({ style: CLASSIFIED_STYLE }), [sameFeaturesLayer()]);

        await test.step('The values are sorted in descending order', async() => {
            await selectComboByLabel(page, 'Sort By Attribute', 'name');
            await expect(items(preview(page))).toHaveText([...FIXTURE_FEATURES].sort(), { timeout: 20000 });
            // Ascending and descending buttons follow the sort attribute. The order goes
            // in the features query of gs:PagedUnique, whose own unique values lose it:
            // only the request is checked.
            const descending = page.waitForRequest((r) => /PagedUnique/.test(r.postData() ?? '') && /<ogc:SortOrder>DESC<\/ogc:SortOrder>/.test(r.postData()));
            await page.getByText('Sort By Attribute', { exact: true }).locator('xpath=ancestor::*[.//button[contains(@class,"square-button")]][1]')
                .locator('button.square-button').nth(1).click();
            await descending;
        });

        await test.step('Enter 2, then 50, on the Max Features box', async() => {
            await fieldInput(page, 'Max Features').fill('2');
            await test.step('Check: with 2 the preview lists the last 2 cities by name, Napoli and Roma', async() => {
                await expect(items(preview(page))).toHaveText(['Napoli', 'Roma'], { timeout: 20000 });
            });
            await fieldInput(page, 'Max Features').fill('50');
            await test.step('Check: with 50 the preview lists the 5 cities', async() => {
                // The order of the whole list is not the descending one: see the step above.
                await expect.poll(async() => (await items(preview(page)).allInnerTexts()).sort(), { timeout: 20000 })
                    .toEqual([...FIXTURE_FEATURES].sort());
            });
        });

        await test.step('Click on Layout tab and change the Title customization options', async() => {
            await page.getByText('Layout', { exact: true }).click();
            await customizeTitle(page, 'E2E cities');
        });

        await test.step('Check: the title of the preview is "E2E cities" in a 22px bold italic font', async() => {
            await expectCustomTitle(page.locator('.ms-filter-builder-mock-previews'), 'E2E cities');
        });

        await test.step('Change the Items customization options: direction Horizontal', async() => {
            expect(await itemsDirection(preview(page))).toBe('vertical');
            await layItemsInARow(page);
        });

        await test.step('Check: the items of the preview are laid in a row', async() => {
            await expect.poll(() => itemsDirection(preview(page))).toBe('horizontal');
            const [first, second] = await firstItemsTops(preview(page));
            expect(second).toBe(first);
        });

        let widget;

        await test.step('Connected to the layer, a click on Rome leaves only Rome on the map', async() => {
            await connectToLayer(page);
            widget = await saveFilter(page, 'E2E cities filter');
            await expectCustomTitle(widget, 'E2E cities');
            expect(await itemsDirection(widget)).toBe('horizontal');
            await expect.poll(() => citySymbols(page, CITY_COLOR), { timeout: 20000 }).toBe(FIXTURE_FEATURES.length - 1);
            const filter = nextFilter(page);
            await items(widget).filter({ hasText: 'Roma' }).click();
            expect(await filter).toBe(`("name"='Roma')`);
            await expectOnlyRome(page);
        });

        await test.step('Edit the filter widget and enable the connection for the other layer of the same features', async() => {
            await editWidget(page, widget);
            await page.getByText('Interactions', { exact: true }).click();
            await connectOtherDataSource(page, SAME_FEATURES_TITLE);
        });

        await test.step('Check: saved, Rome is the only city on the map for the two layers', async() => {
            widget = await saveFilter(page, 'E2E cities filter');
            const checked = widget.locator('.ms-filter-checkbox-list-items label').filter({ has: page.locator('input:checked') });
            await expect(checked).toHaveText(['Roma']);
            const visibility = (title) => page.locator('.ms-node-layer').filter({ hasText: title }).locator('.ms-visibility-check');
            await openLayersDrawer(page);
            const filter = nextFilter(page, SAME_FEATURES_NAME);
            await visibility(SAME_FEATURES_TITLE).click();
            expect(await filter).toBe(`("name"='Roma')`);
            await expectOnlyRome(page);
            // With the first layer hidden, the Rome left on the map is the one of the other layer.
            await visibility(FIXTURE_LAYER_TITLE).click();
            await expect(visibility(FIXTURE_LAYER_TITLE)).not.toHaveClass(/active/);
            await expectOnlyRome(page);
        });
    });

    test('A style list switches the style of the connected layer', fromScenario('Maps/TOC/Widget — Apply Style on  Filter Widget (@GH-11869 @GH-11870 @GH-12017)'), async({ page, data }) => {
        const map = await data.map({ data: mapConfig([background(), fixtureLayer()]) });
        await openMapViewer(page, map.id);
        await openLayersDrawer(page);
        await selectLayerNode(page, FIXTURE_LAYER_TITLE);
        await layerToolbarButton(page, 'widgets').click();
        await page.getByText('Filter selector', { exact: true }).first().click();
        await selectComboByLabel(page, 'Data Source', 'User Defined');
        await selectComboByLabel(page, 'Type', 'Style list');
        // Each row of the table of styles pairs a label with one style of the layer.
        await page.getByText('Styles', { exact: true }).locator('xpath=following::button[.//*[contains(@class,"glyphicon-plus")]][1]').click();
        await page.locator('.ms-layer-styles-list button:has(.glyphicon-chevron-down)').last().click();
        await page.getByText(/e2e_points_by_category|E2E cities by category/).first().click();
        await expect(items(preview(page))).toHaveCount(1, { timeout: 20000 });

        await test.step('Change the name of the style, then add a second style with its name', async() => {
            await renameDefinedRow(page, 0, 'By category');
            await addDefinedStyle(page, 'Squares', DEFAULT_STYLE_TITLE);
        });

        await test.step('Check: the preview lists the two styles, "By category" and "Squares"', async() => {
            await expect(items(preview(page))).toHaveText(['By category', 'Squares']);
        });

        await test.step('Click on Layout tab and change the Title customization options', async() => {
            await page.getByText('Layout', { exact: true }).click();
            await customizeTitle(page, 'E2E styles');
        });

        await test.step('Check: the title of the preview is "E2E styles" in a 22px bold italic font', async() => {
            await expectCustomTitle(page.locator('.ms-filter-builder-mock-previews'), 'E2E styles');
        });

        await test.step('Change the Items customization options: direction Horizontal', async() => {
            expect(await itemsDirection(preview(page))).toBe('vertical');
            await layItemsInARow(page);
        });

        await test.step('Check: the items of the preview are laid in a row', async() => {
            await expect.poll(() => itemsDirection(preview(page))).toBe('horizontal');
            const [first, second] = await firstItemsTops(preview(page));
            expect(second).toBe(first);
        });

        await connectToLayer(page);
        const widget = await saveFilter(page, 'E2E styles filter');
        const styled = page.waitForRequest((r) => /request=GetMap/i.test(r.url()) && r.url().includes(encodeURIComponent(FIXTURE_LAYER_NAME))
            && /e2e_points_by_category/.test(decodeURIComponent(r.url())));
        await items(widget).first().click();
        await styled;

        const legend = page.locator('.ms-node-layer').filter({ hasText: FIXTURE_LAYER_TITLE }).locator('img[src*="GetLegendGraphic"]');
        const legendStyle = async() => new URL(await legend.getAttribute('src')).searchParams.get('style');

        await test.step('Check: with "By category" the map draws Rome in red and the 4 cities in blue, and the legend of the TOC is the one of the style', async() => {
            await expect.poll(() => citySymbols(page, CITY_COLOR), { timeout: 20000 }).toBe(FIXTURE_FEATURES.length - 1);
            expect(await citySymbols(page, CAPITAL_COLOR)).toBe(1);
            await openLayersDrawer(page);
            await page.locator('.ms-node-layer').filter({ hasText: FIXTURE_LAYER_TITLE }).locator('.ms-node-expand').click();
            await expect(legend).toBeVisible({ timeout: 20000 });
            expect(await legendStyle()).toBe(CLASSIFIED_STYLE_NAME);
        });

        await test.step('Enable the style "Squares" on the filter', async() => {
            const style = nextStyle(page);
            await items(widget).filter({ hasText: 'Squares' }).click();
            await test.step(`Check: the map asks the style ${DEFAULT_STYLE} and draws no blue city, and the legend of the TOC is the one of the style`, async() => {
                expect(await style).toBe(DEFAULT_STYLE);
                await expect.poll(() => citySymbols(page, CITY_COLOR), { timeout: 20000 }).toBe(0);
                await expect.poll(legendStyle, { timeout: 20000 }).toBe(DEFAULT_STYLE);
            });
        });
    });

    test('A defined "is null" filter keeps the attribute table working', fromScenario('Maps/TOC/Widget — Dynamic Filter Widget and Attribute Table interaction'), async({ page, data }) => {
        // Maximizing a widget on a map crashes the application ("Oops, something has gone
        // wrong", console: "ResponsiveReactGridLayout: cols entry for breakpoint md is
        // missing!") since react-grid-layout 2 (#12984): the maximized widget is given the
        // xxs breakpoint only, while its layouts stay on md.
        test.fail(hasKnownIssue('widgetMaximize'), 'Known issue widgetMaximize (#12984)');
        await page.setViewportSize({ width: 1280, height: 1100 });
        const map = await data.map({ data: mapConfig([background(), fixtureLayer()]) });
        let widget;

        await test.step('The filter widget has a defined filter matching none of the conditions "name is null"', async() => {
            await openMapViewer(page, map.id);
            await openLayersDrawer(page);
            await selectLayerNode(page, FIXTURE_LAYER_TITLE);
            await layerToolbarButton(page, 'widgets').click();
            await page.getByText('Filter selector', { exact: true }).first().click();
            await selectComboByLabel(page, 'Data Source', 'User Defined');
            await selectComboByLabel(page, 'Type', 'Filter list');
            await page.getByText('Filters', { exact: true }).locator('xpath=following::button[.//*[contains(@class,"glyphicon-plus")]][1]').click();
            await page.locator('tr, [class*=row]').filter({ hasText: 'Defined filter1' }).locator('button:has(.glyphicon-filter)').first().click();
            await page.locator('#add-filter-field').click();
            const condition = page.locator('.filter-field-row').filter({ has: page.locator('.filter-field-attribute') }).filter({ visible: true }).last();
            await condition.locator('.filter-field-attribute .rw-dropdownlist').click();
            await page.locator('.rw-list-option').filter({ visible: true }).filter({ hasText: /^name$/ }).click();
            await condition.locator('.filter-field-operator .rw-dropdownlist').click();
            await page.locator('.rw-list-option').filter({ visible: true }).filter({ hasText: /^isNull$/ }).click();
            // The group logic reads "Match <any|all|none> of the following conditions".
            const logic = page.locator('.filter-logic-header .mapstore-string-select').filter({ visible: true }).first();
            await logic.click();
            await logic.locator('.m-options li').filter({ hasText: /^none$/ }).click();
            await expect(logic.locator('strong')).toHaveText('none');
            await page.locator('button:has(.glyphicon-ok)').filter({ visible: true }).first().click();
            await expect(items(preview(page))).toHaveCount(1, { timeout: 20000 });
            await connectToLayer(page);
            widget = await saveFilter(page, 'E2E defined filter');
        });

        const table = async() => {
            await openLayersDrawer(page);
            await selectLayerNode(page, FIXTURE_LAYER_TITLE);
            await layerToolbarButton(page, 'features-grid').click();
            await expect(page.locator('.feature-grid-container')).toBeVisible({ timeout: 30000 });
        };
        const closeTable = () => page.locator('.feature-grid-container button:has(.glyphicon-1-close)').first().click();
        /** Toggles the defined filter, in the widget maximized: the new widget is too small for it. */
        const toggleFilter = async(checked) => {
            await widget.locator('.glyphicon-resize-full').first().click();
            const box = widget.locator('input[type="checkbox"]').last();
            if (await box.isChecked() !== checked) {
                await items(widget).last().click();
            }
            await expect(box).toBeChecked({ checked });
            await widget.locator('.glyphicon-resize-small').first().click();
        };
        /** The next WFS query of the attribute table, and whether it holds the negated isNull filter. */
        const nextQuery = () => page.waitForRequest((r) => /<wfs:GetFeature/.test(r.postData() ?? ''))
            .then((r) => /<ogc:Not>[\s\S]*<ogc:PropertyName>name<\/ogc:PropertyName>[\s\S]*<\/ogc:Not>/.test(r.postData()) && /isNull|PropertyIsNull/.test(r.postData()));

        await test.step('With the filter on, the attribute table lists every feature', async() => {
            await toggleFilter(true);
            const filtered = nextQuery();
            await table();
            expect(await filtered).toBe(true);
            await expect(page.locator('.feature-grid-container .react-grid-Row')).toHaveCount(FIXTURE_FEATURES.length, { timeout: 30000 });
            await expect(page.getByText('No Features Available')).toHaveCount(0);
            await closeTable();
        });

        await test.step('With the filter off, the attribute table still lists every feature', async() => {
            await toggleFilter(false);
            const filtered = nextQuery();
            await table();
            expect(await filtered).toBe(false);
            await expect(page.locator('.feature-grid-container .react-grid-Row')).toHaveCount(FIXTURE_FEATURES.length, { timeout: 30000 });
        });
    });

    test('A filter without targets warns about it', fromScenario('Maps/TOC/Widget — Target message option on Filter Widget (@GH-11871)'), async({ page, data }) => {
        let widget;
        const warning = () => widget.locator('.glyphicon-warning-sign');

        await test.step('The No target message option is on by default', async() => {
            await newCityFilter(page, data, fixtureLayer({ style: CLASSIFIED_STYLE }));
            await page.getByText('Layout', { exact: true }).click();
            await expect(layoutOption(page, 'No target message')).toBeChecked();
        });

        await test.step('Saved without targets, the filter shows a warning about it', async() => {
            widget = await saveFilter(page, 'E2E unconnected filter');
            await expect(warning()).toHaveCount(1);
            await warning().hover();
            await expect(page.getByRole('tooltip').or(page.locator('.popover')).filter({ visible: true }))
                .toHaveText('No target connected. Use the connections panel to connect the filter to layers or widgets.');
        });

        await test.step('Edited and connected to the layer, the filter has no warning and filters the map', async() => {
            await widget.locator('button:has(.glyphicon-option-vertical)').click();
            await page.getByRole('menuitem', { name: 'Edit' }).click();
            await connectToLayer(page);
            widget = await saveFilter(page, 'E2E unconnected filter');
            await expect(warning()).toHaveCount(0);
            await expect.poll(() => citySymbols(page, CITY_COLOR), { timeout: 20000 }).toBe(FIXTURE_FEATURES.length - 1);
            const filter = nextFilter(page);
            await items(widget).filter({ hasText: 'Roma' }).click();
            expect(await filter).toBe(`("name"='Roma')`);
            await expectOnlyRome(page);
        });

        await test.step('With the connected layer hidden, the warning says no target is visible', async() => {
            await openLayersDrawer(page);
            await page.locator('.ms-node-layer').filter({ hasText: FIXTURE_LAYER_TITLE }).locator('.ms-visibility-check').click();
            await expect(warning()).toHaveCount(1);
            await warning().hover();
            await expect(page.getByRole('tooltip').or(page.locator('.popover')).filter({ visible: true }))
                .toHaveText('No target layer/widget for this tool is actually visible. Enable at least one target layer/widget to make the filter work.');
        });
    });

    test('Force selection keeps an item selected', fromScenario('Maps/TOC/Widget — Force selection and No selection mode options on Filter Widget (@GH-11868 @GH-11984)'), async({ page, data }) => {
        await newCityFilter(page, data, fixtureLayer({ style: CLASSIFIED_STYLE }));
        await page.getByText('Layout', { exact: true }).click();
        await layoutOption(page, 'Force Selection').evaluate((input) => input.click());
        // Only Select All is offered, and a warning asks for a selection.
        const selectAll = page.getByText('Select All', { exact: true }).first();
        await expect(selectAll).toBeVisible();
        await expect(page.getByText('Clear', { exact: true })).toHaveCount(0);
        // The warning icon sits before Select All in the header of the preview.
        const box = await selectAll.boundingBox();
        await page.mouse.move(box.x - 22, box.y + box.height / 2);
        await expect(page.getByText(/at least one item must be selected/)).toBeVisible();
        await items(preview(page)).filter({ hasText: 'Milano' }).click();

        await connectToLayer(page);
        const milano = nextFilter(page);
        let widget = await saveFilter(page, 'E2E forced filter');
        const checked = widget.locator('.ms-filter-checkbox-list-items label').filter({ has: page.locator('input:checked') });
        await expect(checked).toHaveCount(1);
        await expect(checked).toHaveText('Milano');

        await test.step('Check: Milano is the only city of the connected layer on the map', async() => {
            expect(await milano).toBe(`("name"='Milano')`);
            await expect.poll(() => citySymbols(page, CITY_COLOR), { timeout: 20000 }).toBe(1);
            expect(await citySymbols(page, CAPITAL_COLOR)).toBe(0);
        });

        await test.step('Check: only Select All is offered on the filter widget', async() => {
            await expect(widget.getByRole('button', { name: 'Select All', exact: true })).toBeVisible();
            await expect(widget.getByRole('button', { name: 'Clear', exact: true })).toHaveCount(0);
        });

        await test.step('Edit the filter: Force Selection off in the Layout tab, No selection mode Exclude in the Data tab', async() => {
            await editWidget(page, widget);
            await page.getByText('Layout', { exact: true }).click();
            await layoutOption(page, 'Force Selection').evaluate((input) => input.click());
            await expect(layoutOption(page, 'Force Selection')).not.toBeChecked();
            await page.getByText('Data', { exact: true }).click();
            await selectComboByLabel(page, 'No selection mode', 'Exclude');
            widget = await saveFilter(page, 'E2E forced filter');
        });

        await test.step('Click on Clear on the filter widget', async() => {
            const filter = nextFilter(page);
            await widget.getByRole('button', { name: 'Clear', exact: true }).click();
            await test.step('Check: the layer is asked with the filter EXCLUDE and no city is on the map', async() => {
                expect(await filter).toBe('(EXCLUDE)');
                await expect.poll(() => citySymbols(page, CITY_COLOR), { timeout: 20000 }).toBe(0);
                expect(await citySymbols(page, CAPITAL_COLOR)).toBe(0);
            });
        });

        await test.step('Edit the filter: No selection mode Custom, with the filter "name = Roma"', async() => {
            await editWidget(page, widget);
            await selectComboByLabel(page, 'No selection mode', 'Custom');
            await expect(page.locator('.ms-filter-custom-filter-warning'))
                .toHaveText("When No Selection mode is 'Custom', you must define the custom filter. Click on the filter icon to define the filter.");
            await page.getByText('No selection mode').locator('xpath=following::button[.//*[contains(@class,"glyphicon-filter")]][1]').click();
            await defineEqualsFilter(page, 'name', 'Roma');
            await expect(page.locator('.ms-filter-custom-filter-warning')).toHaveCount(0);
        });

        await test.step('Check: saved with nothing selected, the layer is asked with the custom filter and Rome is the only city on the map', async() => {
            const filter = nextFilter(page);
            widget = await saveFilter(page, 'E2E forced filter');
            expect(await filter).toBe(`(("name"='Roma'))`);
            await expect(widget.locator('.ms-filter-checkbox-list-items input:checked')).toHaveCount(0);
            await expect.poll(() => citySymbols(page, CAPITAL_COLOR), { timeout: 20000 }).toBe(1);
            await expectOnlyRome(page);
        });
    });

    test('With nothing selected the filter can exclude every feature', fromScenario('Maps/TOC/Widget — Force selection and No selection mode options on Filter Widget (@GH-11868 @GH-11984)'), async({ page, data }) => {
        await test.step('A filter of the cities, connected to the layer, excludes everything with nothing selected', async() => {
            await newCityFilter(page, data, fixtureLayer({ style: CLASSIFIED_STYLE }));
            await expect.poll(() => citySymbols(page, CITY_COLOR), { timeout: 20000 }).toBe(FIXTURE_FEATURES.length - 1);
            await selectComboByLabel(page, 'No selection mode', 'Exclude');
            await connectToLayer(page);
        });

        await test.step('Saved with nothing selected, the filter empties the map', async() => {
            const filter = nextFilter(page);
            await saveFilter(page, 'E2E exclusive filter');
            expect(await filter).toBe('(EXCLUDE)');
            await expect.poll(() => citySymbols(page, CITY_COLOR), { timeout: 20000 }).toBe(0);
            expect(await citySymbols(page, CAPITAL_COLOR)).toBe(0);
        });
    });
});

describeIfFeature('geoserverIntegration', 'Filter widgets in dashboards', () => {
    test.beforeEach(async({ page }) => {
        test.skip(!hasFeature('geoserverDb'), 'Requires feature geoserverDb');
        await login(page);
    });

    /** Adds a table widget on the fixture layer, the target of the filters. */
    async function addTable(page) {
        await addWidget(page, 'Table');
        await pickFixtureLayer(page, FIXTURE_LAYER_TITLE);
        await wizardNext(page);
        await wizardNext(page);
        await page.getByText('Title', { exact: true }).locator('xpath=following::input[1]').fill('E2E target table');
        await saveWidget(page);
        await expect(page.getByText(`${FIXTURE_FEATURES.length} Items`)).toBeVisible({ timeout: 30000 });
    }

    /** The row of the interactions tree of the only trace of the chart of addChart. */
    const CHART_TRACE = 'No title';

    /** The cities on the x axis of the chart of addChart, sorted by name. */
    async function chartCities(page) {
        const ticks = page.locator('.mapstore-widget-card').filter({ hasText: 'E2E target chart' }).locator('.js-plotly-plot .xtick text');

        return (await ticks.allTextContents()).sort();
    }

    /** Adds a bar chart of the population of each city of the fixture layer, a target of the filters. */
    async function addChart(page) {
        await addWidget(page, 'Chart');
        await pickFixtureLayer(page, FIXTURE_LAYER_TITLE);
        await wizardNext(page);
        await selectComboByLabel(page, 'X Attribute', 'name');
        await selectComboByLabel(page, 'Y Attribute', 'population');
        await selectComboByLabel(page, 'Operation', 'SUM');
        const title = page.getByText('Title', { exact: true }).locator('xpath=following::input[1]');
        // The next arrow is enabled once the chart is drawn.
        await expect(async() => {
            await wizardNext(page);
            await expect(title).toBeVisible({ timeout: 2000 });
        }).toPass({ timeout: 15000 });
        await title.fill('E2E target chart');
        await saveWidget(page);
        await expect.poll(() => chartCities(page), { timeout: 30000 }).toEqual([...FIXTURE_FEATURES].sort());
    }

    /** Adds a map widget of a map, and returns the map it draws. */
    async function addMapWidget(page, map, title) {
        await addWidget(page, 'Map');
        await page.getByText(map.name, { exact: true }).first().click();
        await wizardNext(page);
        await wizardNext(page);
        await page.getByText('Title', { exact: true }).locator('xpath=following::input[1]').fill(title);
        await saveWidget(page);
        const viewport = page.locator('.mapstore-widget-card').filter({ hasText: title }).locator('.ol-viewport');
        await expect(viewport).toBeVisible({ timeout: 30000 });

        return viewport;
    }

    /** Adds a legend widget of the only map widget, with the legend of the fixture layer open, and returns its image. */
    async function addLegend(page) {
        await addWidget(page, 'Legend');
        await expect(page.locator('img[src*="GetLegendGraphic"]').filter({ visible: true }).first()).toBeVisible({ timeout: 30000 });
        await wizardNext(page);
        await page.getByText('Title', { exact: true }).locator('xpath=following::input[1]').fill('E2E legend');
        await saveWidget(page);
        const legend = page.locator('.mapstore-widget-card').filter({ hasText: 'E2E legend' });
        await legend.locator('.ms-node-layer').filter({ hasText: FIXTURE_LAYER_TITLE }).locator('.ms-node-expand').click();
        const image = legend.locator('img[src*="GetLegendGraphic"]').first();
        await expect(image).toBeVisible({ timeout: 30000 });

        return image;
    }

    /** Connects the filter being built to the table of addTable, in the Interactions tab. */
    async function connectToTable(page) {
        await page.getByText('Interactions', { exact: true }).click();
        const target = page.getByText('E2E target table').locator('xpath=ancestor::*[.//button][1]');
        await target.locator('button').last().click();
    }

    /** Starts a filter selector on the city names of the fixture layer. */
    async function newDashboardCityFilter(page) {
        await addWidget(page, 'Filter selector');
        await page.getByText('Layer', { exact: true }).locator('xpath=following::button[.//*[contains(@class,"glyphicon-folder-open")]][1]').click();
        await pickFixtureLayer(page, FIXTURE_LAYER_TITLE);
        // The selected layer is used through the next arrow of the layer selector.
        await wizardNext(page);
        await selectComboByLabel(page, 'Value Attribute', 'name');
        await expect(items(preview(page))).toHaveCount(FIXTURE_FEATURES.length, { timeout: 30000 });
    }

    test('A filter selector filters the table widget it is connected to', fromScenario('Dashboard/Widget — Filter Widget in dashboard (@GH-11633)'), async({ page, data }) => {
        const dashboard = await data.dashboard();
        const map = await data.map({ data: mapConfig([background(), fixtureLayer({ style: CLASSIFIED_STYLE })]) });
        const otherMap = await data.map({ data: mapConfig([background(), { ...sameFeaturesLayer(), visibility: true }]) });

        await openDashboard(page, dashboard.id);
        await addTable(page);
        await addChart(page);
        const mapWidget = await addMapWidget(page, map, 'E2E target map');
        await newDashboardCityFilter(page);

        await test.step('Click on Layout tab and change the Title customization options', async() => {
            await page.getByText('Layout', { exact: true }).click();
            await customizeTitle(page, 'E2E cities');
        });

        await test.step('Check: the title of the preview is "E2E cities" in a 22px bold italic font', async() => {
            await expectCustomTitle(page.locator('.ms-filter-builder-mock-previews'), 'E2E cities');
        });

        await test.step('Change the Items customization options: direction Horizontal', async() => {
            expect(await itemsDirection(preview(page))).toBe('vertical');
            await layItemsInARow(page);
        });

        await test.step('Check: the items of the preview are laid in a row', async() => {
            await expect.poll(() => itemsDirection(preview(page))).toBe('horizontal');
            const [first, second] = await firstItemsTops(preview(page));
            expect(second).toBe(first);
        });

        await page.getByText('Interactions', { exact: true }).click();
        const target = page.getByText('E2E target table').locator('xpath=ancestor::*[.//button][1]');
        await target.locator('button').last().click();

        await test.step('Enable connection for the chart widget and the map widget with the same layer', async() => {
            await interactionConnect(page, CHART_TRACE).click();
            await interactionConnect(page, FIXTURE_LAYER_TITLE).click();
        });

        let widget = await saveFilter(page, 'E2E dashboard filter');
        const filter = nextFilter(page);
        await items(widget).filter({ hasText: 'Roma' }).click();
        await expect(page.getByText('1 Item', { exact: true })).toBeVisible({ timeout: 30000 });

        await test.step('Check: Rome is the only city of the chart and of the map widget', async() => {
            await expect.poll(() => chartCities(page), { timeout: 30000 }).toEqual(['Roma']);
            expect(await filter).toBe(`("name"='Roma')`);
            await expectOnlyRome(page, mapWidget);
        });

        let otherMapWidget;

        await test.step('Add a new map widget with a layer of the same features', async() => {
            otherMapWidget = await addMapWidget(page, otherMap, 'E2E other map');
            await expect.poll(() => citySymbols(page, CITY_COLOR, otherMapWidget), { timeout: 20000 }).toBeGreaterThan(0);
        });

        await test.step('Edit the filter widget and enable the connection for the layer of the new map', async() => {
            await editWidget(page, widget);
            await page.getByText('Interactions', { exact: true }).click();
            await connectOtherDataSource(page, SAME_FEATURES_TITLE);
        });

        await test.step('Check: saved, Rome is the only city of the new map too', async() => {
            const otherFilter = nextFilter(page, SAME_FEATURES_NAME);
            widget = await saveFilter(page, 'E2E dashboard filter');
            expect(await otherFilter).toBe(`("name"='Roma')`);
            await expectOnlyRome(page, otherMapWidget);
            await expectOnlyRome(page, mapWidget);
        });
    });

    test('A style list switches the style of a map widget layer', fromScenario('Dashboard/Widget — Apply Style on  Filter Widget in dashboard'), async({ page, data }) => {
        const map = await data.map({ data: mapConfig([background(), fixtureLayer()]) });
        const dashboard = await data.dashboard();

        await openDashboard(page, dashboard.id);
        await addWidget(page, 'Map');
        await page.getByText(map.name, { exact: true }).first().click();
        await wizardNext(page);
        await wizardNext(page);
        await page.getByText('Title', { exact: true }).locator('xpath=following::input[1]').fill('E2E styled map');
        await saveWidget(page);
        const mapWidget = page.locator('.mapstore-widget-card').filter({ hasText: 'E2E styled map' }).locator('.ol-viewport');
        const legend = await addLegend(page);

        await addWidget(page, 'Filter selector');
        await selectComboByLabel(page, 'Data Source', 'User Defined');
        await selectComboByLabel(page, 'Type', 'Style list');
        await page.getByText('Layer', { exact: true }).locator('xpath=following::button[.//*[contains(@class,"glyphicon-folder-open")]][1]').click();
        await page.locator('.Select input[role="combobox"]').filter({ visible: true }).first().fill('Local GeoServer WMS');
        await page.keyboard.press('Enter');
        await page.locator('.ms-catalog-card').filter({ hasText: FIXTURE_LAYER_NAME }).first().click();
        await wizardNext(page);
        await page.getByText('Styles', { exact: true }).locator('xpath=following::button[.//*[contains(@class,"glyphicon-plus")]][1]').click();
        await page.locator('.ms-layer-styles-list button:has(.glyphicon-chevron-down)').last().click();
        await page.getByText(/e2e_points_by_category|E2E cities by category/).first().click();

        await test.step('Change the name of the style, then add a second style with its name', async() => {
            await renameDefinedRow(page, 0, 'By category');
            await addDefinedStyle(page, 'Squares', DEFAULT_STYLE_TITLE);
        });

        await test.step('Check: the preview lists the two styles, "By category" and "Squares"', async() => {
            await expect(items(preview(page))).toHaveText(['By category', 'Squares']);
        });

        await test.step('Click on Layout tab and change the Title customization options', async() => {
            await page.getByText('Layout', { exact: true }).click();
            await customizeTitle(page, 'E2E styles');
        });

        await test.step('Check: the title of the preview is "E2E styles" in a 22px bold italic font', async() => {
            await expectCustomTitle(page.locator('.ms-filter-builder-mock-previews'), 'E2E styles');
        });

        await test.step('Change the Items customization options: direction Horizontal', async() => {
            expect(await itemsDirection(preview(page))).toBe('vertical');
            await layItemsInARow(page);
        });

        await test.step('Check: the items of the preview are laid in a row', async() => {
            await expect.poll(() => itemsDirection(preview(page))).toBe('horizontal');
            const [first, second] = await firstItemsTops(preview(page));
            expect(second).toBe(first);
        });

        await page.getByText('Interactions', { exact: true }).click();
        const target = page.getByText(FIXTURE_LAYER_TITLE, { exact: true }).last().locator('xpath=ancestor::*[.//button][1]');
        await target.locator('button').last().click();
        const widget = await saveFilter(page, 'E2E dashboard styles');
        const styled = page.waitForRequest((r) => /request=GetMap/i.test(r.url()) && /e2e_points_by_category/.test(decodeURIComponent(r.url())));
        await items(widget).first().click();
        await styled;

        const legendStyle = async() => new URL(await legend.getAttribute('src')).searchParams.get('style');

        await test.step('Check: with "By category" the map widget draws Rome in red and cities in blue, and the legend widget is the one of the style', async() => {
            await expect.poll(() => citySymbols(page, CAPITAL_COLOR, mapWidget), { timeout: 20000 }).toBe(1);
            expect(await citySymbols(page, CITY_COLOR, mapWidget)).toBeGreaterThan(0);
            await expect.poll(legendStyle, { timeout: 20000 }).toBe(CLASSIFIED_STYLE_NAME);
        });

        await test.step('Enable the style "Squares" on the filter', async() => {
            const style = nextStyle(page);
            await items(widget).filter({ hasText: 'Squares' }).click();
            await test.step(`Check: the map widget asks the style ${DEFAULT_STYLE} and draws no blue city, and the legend widget is the one of the style`, async() => {
                expect(await style).toBe(DEFAULT_STYLE);
                await expect.poll(() => citySymbols(page, CITY_COLOR, mapWidget), { timeout: 20000 }).toBe(0);
                await expect.poll(legendStyle, { timeout: 20000 }).toBe(DEFAULT_STYLE);
            });
        });
    });

    test('A filter selector without targets warns in a dashboard', fromScenario('Dashboard/Widget — Target message option on Filter Widget in dashboard'), async({ page, data }) => {
        const dashboard = await data.dashboard();
        let widget;
        const warning = () => widget.locator('.glyphicon-warning-sign');

        await test.step('The No target message option is on by default', async() => {
            await openDashboard(page, dashboard.id);
            await newDashboardCityFilter(page);
            await page.getByText('Layout', { exact: true }).click();
            await expect(layoutOption(page, 'No target message')).toBeChecked();
        });

        await test.step('Saved without targets, the filter shows a warning about it', async() => {
            widget = await saveFilter(page, 'E2E lonely filter');
            await expect(warning()).toHaveCount(1);
            await warning().hover();
            await expect(page.getByRole('tooltip').or(page.locator('.popover')).filter({ visible: true }))
                .toHaveText('No target connected. Use the connections panel to connect the filter to layers or widgets.');
        });

        await test.step('Edited and connected to a table, the filter has no warning and filters the table', async() => {
            await addTable(page);
            await widget.locator('button:has(.glyphicon-option-vertical)').click();
            await page.getByRole('menuitem', { name: 'Edit' }).click();
            await connectToTable(page);
            widget = await saveFilter(page, 'E2E lonely filter');
            await expect(warning()).toHaveCount(0);
            await items(widget).filter({ hasText: 'Roma' }).click();
            await expect(page.getByText('1 Item', { exact: true })).toBeVisible({ timeout: 30000 });
        });
    });

    test('Force selection works in a dashboard filter', fromScenario('Dashboard/Widget — Force selection and No selection mode options on Filter Widget in dashboard'), async({ page, data }) => {
        const dashboard = await data.dashboard();
        const map = await data.map({ data: mapConfig([background(), fixtureLayer({ style: CLASSIFIED_STYLE })]) });
        let widget;
        let mapWidget;
        const tableRows = page.locator('.mapstore-widget-card').filter({ hasText: 'E2E target table' }).locator('.react-grid-Row');

        await openDashboard(page, dashboard.id);
        await addTable(page);
        await newDashboardCityFilter(page);

        await test.step('With Force Selection only Select All is offered, and a warning asks for an item', async() => {
            await page.getByText('Layout', { exact: true }).click();
            await layoutOption(page, 'Force Selection').evaluate((input) => input.click());
            const selectAll = page.getByText('Select All', { exact: true }).first();
            await expect(selectAll).toBeVisible();
            await expect(page.getByText('Clear', { exact: true })).toHaveCount(0);
            // The warning icon sits before Select All in the header of the preview.
            const box = await selectAll.boundingBox();
            await page.mouse.move(box.x - 22, box.y + box.height / 2);
            await expect(page.getByText('When force selection is enabled, at least one item must be selected', { exact: true })).toBeVisible();
        });

        await test.step('Genova, selected and connected to the table, is the only city of the table', async() => {
            await items(preview(page)).filter({ hasText: 'Genova' }).click();
            await connectToTable(page);
            widget = await saveFilter(page, 'E2E forced dashboard filter');
            const checked = widget.locator('.ms-filter-checkbox-list-items label').filter({ has: page.locator('input:checked') });
            await expect(checked).toHaveText('Genova');
            await expect(page.getByText('1 Item', { exact: true })).toBeVisible({ timeout: 30000 });
            await expect(page.locator('.mapstore-widget-card .react-grid-Row')).toHaveText([/Genova/]);
        });

        await test.step('Check: only Select All is offered on the filter widget', async() => {
            await expect(widget.getByRole('button', { name: 'Select All', exact: true })).toBeVisible();
            await expect(widget.getByRole('button', { name: 'Clear', exact: true })).toHaveCount(0);
        });

        await test.step('Add a map widget and edit the filter: connected to its layer, Force Selection off, No selection mode Exclude', async() => {
            mapWidget = await addMapWidget(page, map, 'E2E target map');
            await expect.poll(() => citySymbols(page, CAPITAL_COLOR, mapWidget), { timeout: 20000 }).toBe(1);
            await editWidget(page, widget);
            await page.getByText('Layout', { exact: true }).click();
            await layoutOption(page, 'Force Selection').evaluate((input) => input.click());
            await expect(layoutOption(page, 'Force Selection')).not.toBeChecked();
            await page.getByText('Data', { exact: true }).click();
            await selectComboByLabel(page, 'No selection mode', 'Exclude');
            await page.getByText('Interactions', { exact: true }).click();
            await interactionConnect(page, FIXTURE_LAYER_TITLE).click();
            const filter = nextFilter(page);
            widget = await saveFilter(page, 'E2E forced dashboard filter');
            // Genova is still selected: the map widget draws it alone, as a city.
            expect(await filter).toBe(`("name"='Genova')`);
            await expect.poll(() => citySymbols(page, CAPITAL_COLOR, mapWidget), { timeout: 20000 }).toBe(0);
        });

        await test.step('Click on Clear on the filter widget', async() => {
            const filter = nextFilter(page);
            await widget.getByRole('button', { name: 'Clear', exact: true }).click();
            await test.step('Check: the map widget is asked with the filter EXCLUDE and draws no city, and the table is empty', async() => {
                expect(await filter).toBe('(EXCLUDE)');
                await expect.poll(() => citySymbols(page, CITY_COLOR, mapWidget), { timeout: 20000 }).toBe(0);
                expect(await citySymbols(page, CAPITAL_COLOR, mapWidget)).toBe(0);
                await expect(tableRows).toHaveCount(0, { timeout: 30000 });
            });
        });

        await test.step('Edit the filter: No selection mode Custom, with the filter "name = Roma"', async() => {
            await editWidget(page, widget);
            await selectComboByLabel(page, 'No selection mode', 'Custom');
            await page.getByText('No selection mode').locator('xpath=following::button[.//*[contains(@class,"glyphicon-filter")]][1]').click();
            await defineEqualsFilter(page, 'name', 'Roma');
            await expect(page.locator('.ms-filter-custom-filter-warning')).toHaveCount(0);
        });

        await test.step('Check: saved with nothing selected, Rome is the only city of the map widget and of the table', async() => {
            const filter = nextFilter(page);
            widget = await saveFilter(page, 'E2E forced dashboard filter');
            expect(await filter).toBe(`(("name"='Roma'))`);
            await expect(widget.locator('.ms-filter-checkbox-list-items input:checked')).toHaveCount(0);
            await expect.poll(() => citySymbols(page, CAPITAL_COLOR, mapWidget), { timeout: 20000 }).toBe(1);
            await expectOnlyRome(page, mapWidget);
            await expect(tableRows).toHaveText([/Roma/], { timeout: 30000 });
        });
    });
});

describeIfFeature('geoserverIntegration', 'Filter widgets on time', () => {
    test.beforeEach(async({ page }) => {
        test.skip(!hasFeature('geoserverDb'), 'Requires feature geoserverDb');
        await login(page);
    });

    test('A time slider drives the timeline of the map', fromScenario('Maps/TOC/Widget — Filter Widget with Time dimension and Slider option'), async({ page, data }) => {
        // Maximizing a widget on a map crashes the application ("Oops, something has gone
        // wrong", console: "ResponsiveReactGridLayout: cols entry for breakpoint md is
        // missing!") since react-grid-layout 2 (#12984): the maximized widget is given the
        // xxs breakpoint only, while its layouts stay on md.
        test.fail(hasKnownIssue('widgetMaximize'), 'Known issue widgetMaximize (#12984)');
        const map = await data.map({ data: mapConfig([background(), eventsLayer()]) });
        await openMapViewer(page, map.id);
        await newEventsTimeSlider(page);
        const ticks = page.locator('.ms-filter-builder-mock-previews .noUi-value');
        const events = ['Event 1', 'Event 2', 'Event 3', 'Event 4', 'Event 5'];

        await test.step('Check: the Time item is listed under the events layer', async() => {
            await expect(page.locator('.ms-connection-row').filter({ hasText: /^Time$/ })).toHaveCount(1);
        });

        await test.step('Enter 4, then 39, on the Max Features box of the Data tab', async() => {
            await page.getByText('Data', { exact: true }).click();
            await fieldInput(page, 'Max Features').fill('4');
            await test.step('Check: with 4 the slider of the preview has the ticks of the first 4 events', async() => {
                await expect(ticks).toHaveText(events.slice(0, 4), { timeout: 20000 });
            });
            await fieldInput(page, 'Max Features').fill('39');
            await test.step('Check: with 39 the slider of the preview has the ticks of the 5 events', async() => {
                await expect(ticks).toHaveText(events, { timeout: 20000 });
            });
        });

        await test.step('In the Layout tab, fill Values For Ticks with the values and Labels For Ticks with their labels', async() => {
            await page.getByText('Layout', { exact: true }).click();
            await page.locator('.ms-filter-slider-fill-tick-values-btn').click();
            await test.step('Check: Values For Ticks holds the times of the 5 events', async() => {
                await expect(fieldInput(page, 'Values For Ticks'))
                    .toHaveValue([1, 2, 3, 4, 5].map((day) => `2024-01-0${day}T10:00:00.000Z`).join(', '));
            });
            await page.locator('.ms-filter-slider-fill-tick-labels-btn').click();
            await test.step('Check: Labels For Ticks holds the names of the 5 events, the labels of the slider of the preview', async() => {
                await expect(fieldInput(page, 'Labels For Ticks')).toHaveValue(events.join(', '));
                await expect(ticks).toHaveText(events);
            });
            await page.getByText('Interactions', { exact: true }).click();
        });

        // With the timeline on the map the layer follows it: the slider drives the timeline.
        await interactionConnect(page, 'Timeline').click();

        await test.step('Enable the 2 way synchronization of the connection to the Timeline', async() => {
            await page.locator('.ms-connection-row').filter({ hasText: /^Timeline$/ }).locator('button:has(.glyphicon-cog)').click();
            await page.getByText('2 way synchronization', { exact: true }).click();
        });

        const widget = await saveSlider(page, 'E2E events slider');

        const time = nextEventsTime(page);
        await slideTo(widget, 'Event 2');
        expect(await time).toMatch(/^2024-01-02/);

        await test.step('Click on Play in the timeline', async() => {
            const selected = widget.locator('.ms-filter-slider-selected-value');
            await expect(selected).toHaveText('Event 2');
            const next = nextEventsTime(page, '2024-01-02T10:00:00.000Z');
            await page.locator('.timeline-plugin button:has(.glyphicon-play)').click();
            await test.step('Check: the map asks the events of 2024-01-03 and the slider moves to Event 3', async() => {
                expect(await next).toBe('2024-01-03T10:00:00.000Z');
                await expect(selected).toHaveText('Event 3', { timeout: 20000 });
            });
            await page.locator('.timeline-plugin button:has(.glyphicon-stop)').click();
        });
    });

    test('A time slider filters a layer and highlights the time on a chart', fromScenario('Maps/TOC/Widget — Filter Widget and Chart Widget connection with Time dimension'), async({ page, data }) => {
        // Maximizing a widget on a map crashes the application ("Oops, something has gone
        // wrong", console: "ResponsiveReactGridLayout: cols entry for breakpoint md is
        // missing!") since react-grid-layout 2 (#12984): the maximized widget is given the
        // xxs breakpoint only, while its layouts stay on md.
        test.fail(hasKnownIssue('widgetMaximize'), 'Known issue widgetMaximize (#12984)');
        const context = await data.context({ data: await viewerContextPayload(page, { layers: [background(), eventsLayer()], exclude: ['Timeline'] }) });
        await openAppTarget(page, `#/context/${context.name}`);
        await expect(page.locator('.ol-viewport')).toBeVisible({ timeout: 30000 });

        await test.step('Line chart of the events highlighting the selected time', async() => {
            await openLayersDrawer(page);
            await selectLayerNode(page, 'e2e_events');
            await layerToolbarButton(page, 'widgets').click();
            await page.getByText('Chart', { exact: true }).first().click();
            await selectComboByLabel(page, 'X Attribute', 'event_time');
            await selectComboByLabel(page, 'Y Attribute', 'id');
            await selectComboByLabel(page, 'Operation', 'No Operation');
            await page.getByText('Axes', { exact: true }).first().click();
            await page.getByText('X axis', { exact: true }).locator('xpath=following::*[normalize-space(text())="Type"][1]/following::*[contains(@class,"Select-control")][1]').click();
            await page.locator('.Select-menu-outer').getByText('Date', { exact: true }).click();
            await page.getByText('Highlight selected time', { exact: true }).click();
            const title = page.getByText('Title', { exact: true }).locator('xpath=following::input[1]');
            await expect(async() => {
                await wizardNext(page);
                await expect(title).toBeVisible({ timeout: 2000 });
            }).toPass({ timeout: 15000 });
            await title.fill('E2E events chart');
            await saveWidget(page);
            await expect(page.locator('.mapstore-widget-card .js-plotly-plot').first()).toBeVisible({ timeout: 20000 });
        });

        await newEventsTimeSlider(page);
        await interactionConnect(page, 'Time').click();
        const rows = await page.locator('.ms-connection-row').allInnerTexts();
        const highlight = rows.find((text) => /highlight/i.test(text));
        expect(highlight, `interaction rows: ${rows.join(' | ')}`).toBeTruthy();
        await interactionConnect(page, highlight.trim()).click();
        const widget = await saveSlider(page, 'E2E events slider');

        const time = nextEventsTime(page);
        await slideTo(widget, 'Event 4');
        expect(await time).toMatch(/^2024-01-04/);
        await widget.locator('.glyphicon-resize-small, .glyphicon-resize-full').first().click();
        const shape = page.locator('.mapstore-widget-card .js-plotly-plot .shapelayer path').first();
        await expect(shape).toBeAttached({ timeout: 20000 });
        const before = await shape.getAttribute('d');
        await widget.locator('.glyphicon-resize-full').first().click();
        await slideTo(widget, 'Event 2');
        await widget.locator('.glyphicon-resize-small, .glyphicon-resize-full').first().click();
        await expect.poll(() => shape.getAttribute('d'), { timeout: 20000 }).not.toBe(before);
    });

    test('A time slider of a dashboard drives the time of a map widget layer', fromScenario('Dashboard/Widget — Filter Widget with Time dimension and Slider option for Dash'), async({ page, data }) => {
        // Restoring the maximized slider freezes the dashboard: the page stops answering and
        // the map widget never asks the layer at the new time. Seen since react-grid-layout 2
        // (#12984).
        test.fail(hasKnownIssue('widgetMaximize'), 'Known issue widgetMaximize (#12984)');
        const map = await data.map({ data: mapConfig([background(), eventsLayer()]) });
        const dashboard = await data.dashboard();

        await openDashboard(page, dashboard.id);
        await addWidget(page, 'Map');
        await page.getByText(map.name, { exact: true }).first().click();
        await wizardNext(page);
        await wizardNext(page);
        await page.getByText('Title', { exact: true }).locator('xpath=following::input[1]').fill('E2E events map');
        await saveWidget(page);

        await addWidget(page, 'Filter selector');
        await page.getByText('Layer', { exact: true }).locator('xpath=following::button[.//*[contains(@class,"glyphicon-folder-open")]][1]').click();
        await pickFixtureLayer(page, 'e2e_events');
        await wizardNext(page);
        await configureEventsSlider(page);
        // The time of the events layer of the map widget.
        await interactionConnect(page, 'Time').click();
        const widget = await saveSlider(page, 'E2E dashboard events slider');

        await slideTo(widget, 'Event 2');
        // The slider is maximized over the map widget: the map draws the new time once restored.
        const time = nextEventsTime(page);
        await widget.locator('.glyphicon-resize-small').first().click();
        expect(await time).toMatch(/^2024-01-02/);
    });
});
