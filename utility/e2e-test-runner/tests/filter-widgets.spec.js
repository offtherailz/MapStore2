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

/** The CQL filter of the next GetMap of the fixture layer. */
function nextFilter(page) {
    return page.waitForRequest((r) => /request=GetMap/i.test(r.url()) && r.url().includes(encodeURIComponent(FIXTURE_LAYER_NAME)))
        .then((r) => new URL(r.url()).searchParams.get('CQL_FILTER') ?? '');
}

/** Opens the filter selector builder on the fixture layer, listing the city names. */
async function newCityFilter(page, data, layer = fixtureLayer()) {
    const map = await data.map({ data: mapConfig([background(), layer]) });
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
const CAPITAL_COLOR = '#d7191c';
const CITY_COLOR = '#2b83ba';

/**
 * Number of city symbols the map draws in a colour: shapes of the size of the symbols of the
 * style, so the swatches and buttons of the panels open over the map are not counted.
 */
async function citySymbols(page, color) {
    const png = await page.locator('.ol-viewport').first().screenshot();

    return findShapes(png, color, { tolerance: 20, minSize: 40 }).filter(({ size }) => size < 250).length;
}

/** The map draws the symbol of Rome and none of the other cities. */
async function expectOnlyRome(page) {
    await expect.poll(() => citySymbols(page, CITY_COLOR), { timeout: 20000 }).toBe(0);
    expect(await citySymbols(page, CAPITAL_COLOR)).toBe(1);
}

/** The switch of an option of the Layout tab, found by its label. */
function layoutOption(page, label) {
    return page.getByText(new RegExp(`^${label}\\s*$`)).locator('xpath=following::input[@type="checkbox"][1]');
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

/** The time of the next GetMap of the events. */
function nextEventsTime(page) {
    return page.waitForRequest((r) => /request=GetMap/i.test(r.url()) && r.url().includes('e2e_events') && /[?&]time=/i.test(r.url()))
        .then((r) => new URL(r.url()).searchParams.get('time') ?? new URL(r.url()).searchParams.get('TIME'));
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
        await newCityFilter(page, data, fixtureLayer({ style: CLASSIFIED_STYLE }));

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

        await test.step('Connected to the layer, a click on Rome leaves only Rome on the map', async() => {
            await connectToLayer(page);
            const widget = await saveFilter(page, 'E2E cities filter');
            await expect.poll(() => citySymbols(page, CITY_COLOR), { timeout: 20000 }).toBe(FIXTURE_FEATURES.length - 1);
            const filter = nextFilter(page);
            await items(widget).filter({ hasText: 'Roma' }).click();
            expect(await filter).toBe(`("name"='Roma')`);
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

        await connectToLayer(page);
        const widget = await saveFilter(page, 'E2E styles filter');
        const styled = page.waitForRequest((r) => /request=GetMap/i.test(r.url()) && r.url().includes(encodeURIComponent(FIXTURE_LAYER_NAME))
            && /e2e_points_by_category/.test(decodeURIComponent(r.url())));
        await items(widget).first().click();
        await styled;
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
        await newCityFilter(page, data);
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
        const widget = await saveFilter(page, 'E2E forced filter');
        const checked = widget.locator('.ms-filter-checkbox-list-items label').filter({ has: page.locator('input:checked') });
        await expect(checked).toHaveCount(1);
        await expect(checked).toHaveText('Milano');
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

        await openDashboard(page, dashboard.id);
        await addTable(page);
        await newDashboardCityFilter(page);
        await page.getByText('Interactions', { exact: true }).click();
        const target = page.getByText('E2E target table').locator('xpath=ancestor::*[.//button][1]');
        await target.locator('button').last().click();
        const widget = await saveFilter(page, 'E2E dashboard filter');
        await items(widget).filter({ hasText: 'Roma' }).click();
        await expect(page.getByText('1 Item', { exact: true })).toBeVisible({ timeout: 30000 });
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

        await page.getByText('Interactions', { exact: true }).click();
        const target = page.getByText(FIXTURE_LAYER_TITLE, { exact: true }).last().locator('xpath=ancestor::*[.//button][1]');
        await target.locator('button').last().click();
        const widget = await saveFilter(page, 'E2E dashboard styles');
        const styled = page.waitForRequest((r) => /request=GetMap/i.test(r.url()) && /e2e_points_by_category/.test(decodeURIComponent(r.url())));
        await items(widget).first().click();
        await styled;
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
            const widget = await saveFilter(page, 'E2E forced dashboard filter');
            const checked = widget.locator('.ms-filter-checkbox-list-items label').filter({ has: page.locator('input:checked') });
            await expect(checked).toHaveText('Genova');
            await expect(page.getByText('1 Item', { exact: true })).toBeVisible({ timeout: 30000 });
            await expect(page.locator('.mapstore-widget-card .react-grid-Row')).toHaveText([/Genova/]);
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
        // With the timeline on the map the layer follows it: the slider drives the timeline.
        await interactionConnect(page, 'Timeline').click();
        const widget = await saveSlider(page, 'E2E events slider');

        const time = nextEventsTime(page);
        await slideTo(widget, 'Event 2');
        expect(await time).toMatch(/^2024-01-02/);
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
