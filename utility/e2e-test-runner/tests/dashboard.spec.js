import { test, expect, describeIfFeature, fromScenario } from './fixtures.js';
import { hasFeature } from './config.js';
import { login } from './helpers/auth.js';
import { openAppTarget } from './helpers/navigation.js';
import { FIXTURE_LAYER_TITLE, FIXTURE_FEATURES } from './helpers/map.js';
import {
    WIDGET_TYPES,
    openDashboard,
    addWidget,
    wizardNext,
    saveWidget,
    saveDashboard,
    commitTextWidgetBody,
    selectCombo,
    selectComboByLabel,
    chooseChartType,
    pickFixtureLayer
} from './helpers/dashboard.js';

describeIfFeature('geoserverIntegration', 'Dashboard', () => {
    test.beforeEach(async({ page }) => {
        test.skip(!hasFeature('geoserverDb'), 'Requires feature geoserverDb');
        await login(page);
    });

    test('Saved dashboard opens in the editor with every widget type available', async({ page, data }) => {
        const dashboard = await data.dashboard();

        await openDashboard(page, dashboard.id);
        await expect(page.getByText(dashboard.name)).toBeVisible();

        await page.locator('button.btn-tray:has(.glyphicon-plus)').first().click();

        for (const type of WIDGET_TYPES) {
            await expect(page.getByText(type, { exact: true }).first()).toBeVisible();
        }
    });

    test('Text widget can be added and survives a reload', fromScenario('Dashboard/Widget — Add a Text Widget'), async({ page, data }) => {
        const dashboard = await data.dashboard();
        const widgetTitle = 'E2E text widget';
        const widgetBody = 'Written by the E2E suite';
        const linkedWord = 'suite';
        const linkTarget = 'https://mapstore.geosolutionsgroup.com/';

        await openDashboard(page, dashboard.id);

        // The body is a Draft.js editor: it only records real key events and selections.
        const editor = page.locator('.rdw-editor-main [contenteditable="true"]').first();
        const card = page.locator('.mapstore-widget-card').filter({ hasText: widgetTitle });
        const checkBody = async() => {
            await expect(card.locator('strong, b').filter({ hasText: widgetBody.replace(` ${linkedWord}`, '') }).first()).toBeVisible();
            await expect(card.getByRole('link', { name: linkedWord, exact: true })).toHaveAttribute('href', linkTarget);
        };

        await test.step('Enter a title and a text', async() => {
            await addWidget(page, 'Text');
            await page.getByPlaceholder('Insert title...').fill(widgetTitle);
            await editor.click();
            await editor.pressSequentially(widgetBody, { delay: 20 });
            await expect(editor).toContainText(widgetBody);
        });

        await test.step('Select the text and make it bold', async() => {
            await page.keyboard.press('ControlOrMeta+a');
            // The inline styles sit in a drop-down of the toolbar.
            await page.locator('.rdw-inline-dropdown').click();
            await page.locator('.rdw-dropdownoption-default[title="Bold"]').click();
            await expect(editor.locator('span[style*="font-weight: bold"]').first()).toContainText(widgetBody);
        });

        await test.step('Select a word and add a link to it', async() => {
            // The last word is selected with the keyboard from the end of the text.
            await editor.click();
            await page.keyboard.press('End');
            for (let i = 0; i < linkedWord.length; i++) {
                await page.keyboard.press('Shift+ArrowLeft');
            }
            await page.locator('.rdw-option-wrapper[title="Link"]').click();
            const popup = page.locator('.rdw-link-modal');
            await expect(popup.locator('#linkTitle')).toHaveValue(linkedWord);
            await popup.locator('#linkTarget').fill(linkTarget);
            await popup.getByRole('button', { name: 'Add' }).click();
            await expect(editor.locator('a, .rdw-link-decorator-wrapper').filter({ hasText: linkedWord }).first()).toBeVisible();
        });

        await test.step('Add the widget to the dashboard', async() => {
            await commitTextWidgetBody(page);
            await saveWidget(page);
            await expect(card).toBeVisible({ timeout: 15000 });
            await expect(card).toContainText(widgetBody);
            await checkBody();
        });

        await test.step('Save the dashboard and reload it', async() => {
            await saveDashboard(page);
            await openDashboard(page, dashboard.id);
            await expect(card).toBeVisible({ timeout: 20000 });
            await expect(card).toContainText(widgetBody);
            await checkBody();
        });
    });

    test('Table widget on the fixture layer lists its features', fromScenario('Dashboard/Widget — Add a Table Widget'), async({ page, data }) => {
        const dashboard = await data.dashboard();
        const widgetTitle = 'E2E table widget';
        const columnTitle = 'City';
        const columnDescription = 'Name of the city';

        await openDashboard(page, dashboard.id);

        await test.step('Pick the fixture layer from the local service', async() => {
            await addWidget(page, 'Table');
            await expect(page.getByText('Local GeoServer WFS')).toBeVisible({ timeout: 20000 });

            const record = page.locator('.ms-catalog-card').filter({ hasText: FIXTURE_LAYER_TITLE }).first();
            await expect(record).toBeVisible({ timeout: 20000 });
            await record.click();
        });

        await test.step('Enter a title and a description for the name attribute', async() => {
            await wizardNext(page);
            await expect(page.getByText('Configure table options')).toBeVisible({ timeout: 15000 });
            // Cells of a row: selection checkbox, attribute name, title, tooltip.
            const row = page.locator('.data-attribute-selector .react-grid-Row')
                .filter({ has: page.locator('.react-grid-Cell').getByText('name', { exact: true }) });
            for (const [index, value] of [[2, columnTitle], [3, columnDescription]]) {
                const cell = row.locator('.react-grid-Cell').nth(index);
                await cell.dblclick();
                await page.keyboard.type(value);
                await page.keyboard.press('Enter');
                await expect(cell).toHaveText(value);
            }
        });

        await test.step('Name the widget and add it', async() => {
            await wizardNext(page);
            await page.locator('input.form-control').first().fill(widgetTitle);
            await saveWidget(page);
        });

        const card = page.locator('.mapstore-widget-card').filter({ hasText: widgetTitle });

        await test.step('The widget lists the fixture features', async() => {
            // The widget reports the total, while only the rows fitting its default height
            // are rendered: the count comes from the footer, the data from the first row.
            await expect(card.getByText(`${FIXTURE_FEATURES.length} Items`)).toBeVisible({ timeout: 30000 });
            await expect(card.locator('.react-grid-Row').first()).toBeVisible();
            await expect(card.getByText(FIXTURE_FEATURES[0], { exact: true }).first()).toBeVisible();
        });

        await test.step('The name column shows its title, and its description on hover', async() => {
            const header = card.locator('.react-grid-HeaderCell').getByText(columnTitle, { exact: true });
            await expect(header).toBeVisible();
            await expect(card.locator('.react-grid-HeaderCell').getByText('name', { exact: true })).toHaveCount(0);
            await header.hover();
            await expect(page.getByRole('tooltip')).toHaveText(columnDescription);
        });
    });

    test('Admin can create and delete a dashboard from the homepage', fromScenario('Dashboard/CreateDelete — Create a Dashboard', 'Dashboard/CreateDelete — Delete a Dashboard'), async({ page, api, data }) => {
        const dashboardName = data.name('dashboard');

        await test.step('Create a dashboard', async() => {
            await page.getByRole('button', { name: 'Add Resource' }).click();
            await page.getByRole('menuitem', { name: 'Create dashboard' }).click();
            await expect(page.locator('.ms-brand-navbar')).toBeVisible({ timeout: 30000 });
        });

        await test.step('Save it under a unique name', async() => {
            // A dashboard that was never saved offers only the "save as" action.
            await page.locator('.ms-brand-navbar button:has(.glyphicon-floppy-open), '
                + '.ms-brand-navbar button:has(.glyphicon-floppy-disk)').first().click();
            await page.getByRole('textbox').fill(dashboardName);
            await page.getByRole('button', { name: /^(create|save)$/i }).click();
            // The success toast fades quickly; the editor switching to the saved resource
            // is the durable signal.
            await expect(page).toHaveURL(/#\/dashboard\/\d+/, { timeout: 20000 });
            await expect(page.getByText(dashboardName)).toBeVisible({ timeout: 20000 });
        });

        await test.step('Adopt the dashboard, so it is removed even if a later step fails', async() => {
            const [resource] = await api.findResources('DASHBOARD', dashboardName);
            expect(resource, `dashboard ${dashboardName} not found through the API`).toBeTruthy();
            data.track({ id: resource.id, name: dashboardName, category: 'DASHBOARD' });
        });

        await test.step('It shows on the homepage and can be deleted', async() => {
            await openAppTarget(page, '#/');
            const card = page.locator('.ms-resource-card').filter({ hasText: dashboardName });
            await expect(card).toBeVisible({ timeout: 15000 });
            await card.locator('.glyphicon-option-vertical').click();
            await page.getByRole('menuitem', { name: 'Delete' }).click();
            await page.getByRole('button', { name: 'Delete' }).click();
            await expect(page.locator('.ms-resource-card').filter({ hasText: dashboardName })).toHaveCount(0);
        });
    });

    test('Counter widget aggregates the fixture population', fromScenario('Dashboard/Widget — Add a Counter Widget'), async({ page, data }) => {
        const dashboard = await data.dashboard();
        // 2748000 + 1352000 + 913000 + 361000 + 561000 of the PostGIS fixture, rendered
        // without thousands separators.
        const totalPopulation = '5935000';

        await openDashboard(page, dashboard.id);

        await test.step('Build a counter on the population attribute', async() => {
            await addWidget(page, 'Counter');
            await pickFixtureLayer(page, FIXTURE_LAYER_TITLE);
            await wizardNext(page);
            await expect(page.getByText('Configure data')).toBeVisible({ timeout: 20000 });

            await selectCombo(page, 0, 'population');
            await selectCombo(page, 1, 'SUM');
        });

        await test.step('The aggregated value is shown and kept after saving', async() => {
            await expect(page.getByText(totalPopulation)).toBeVisible({ timeout: 30000 });
            await wizardNext(page);
            await page.locator('input.form-control').first().fill('E2E counter widget');
            await saveWidget(page);
            await expect(page.getByText(totalPopulation)).toBeVisible({ timeout: 30000 });
        });
    });

    test('Chart widget groups the fixture features by category', fromScenario('Dashboard/Widget — Add a Chart Widget'), async({ page, data }) => {
        const dashboard = await data.dashboard();

        await openDashboard(page, dashboard.id);

        await test.step('Pick the fixture layer and the bar chart type', async() => {
            await addWidget(page, 'Chart');
            await pickFixtureLayer(page, FIXTURE_LAYER_TITLE);
            await wizardNext(page);
            await expect(page.getByText('X Attribute').first()).toBeVisible({ timeout: 20000 });
            await chooseChartType(page, 'Bar Chart');
        });

        await test.step('Customize it: population summed by category', async() => {
            await selectComboByLabel(page, 'X Attribute', 'category');
            await selectComboByLabel(page, 'Y Attribute', 'population');
            await selectComboByLabel(page, 'Operation', 'SUM');
            const plot = page.locator('.js-plotly-plot').last();
            // One bar per category: capital (Roma) and city (the other four).
            await expect(plot.locator('.barlayer .point')).toHaveCount(2, { timeout: 30000 });
            await expect(plot.getByText('capital', { exact: true })).toBeVisible();
            await expect(plot.getByText('city', { exact: true })).toBeVisible();
        });

        await test.step('Name the widget and add it to the dashboard', async() => {
            await expect.poll(async() => {
                await wizardNext(page);
                return page.getByText('Configure Widget Info').isVisible();
            }, { timeout: 15000 }).toBe(true);
            await page.getByText('Title', { exact: true }).locator('xpath=following::input[1]').fill('E2E bar chart');
            await saveWidget(page);
        });

        await test.step('The dashboard shows the bar chart', async() => {
            const card = page.locator('.mapstore-widget-card').filter({ hasText: 'E2E bar chart' });
            await expect(card.locator('.js-plotly-plot .barlayer .point')).toHaveCount(2, { timeout: 30000 });
            await expect(card.locator('.js-plotly-plot').getByText('capital', { exact: true })).toBeVisible();
            await expect(card.locator('.js-plotly-plot').getByText('city', { exact: true })).toBeVisible();
        });
    });

    test('Widget can be removed from the dashboard', async({ page, data }) => {
        const dashboard = await data.dashboard();
        const widgetTitle = 'E2E removable widget';

        await openDashboard(page, dashboard.id);
        await addWidget(page, 'Text');
        await page.getByPlaceholder('Insert title...').fill(widgetTitle);
        await commitTextWidgetBody(page);
        await saveWidget(page);
        await expect(page.getByText(widgetTitle)).toBeVisible({ timeout: 15000 });

        await test.step('Delete it through the widget menu', async() => {
            await page.getByText(widgetTitle).hover();
            await page.locator('button:has(.glyphicon-option-vertical)').first().click();
            // The name of the item starts with its glyph.
            await page.getByRole('menuitem', { name: /^\W*Delete$/ }).click();
            const confirm = page.getByRole('dialog').filter({ hasText: 'Are you sure?' });
            await confirm.getByRole('button', { name: 'Delete' }).click();
            await expect(confirm).toHaveCount(0);
            await expect(page.getByText(widgetTitle)).toHaveCount(0, { timeout: 15000 });
        });
    });

    test('Table, counter and chart widgets are kept when the dashboard is reopened', fromScenario('Dashboard/Widget — Add a Chart Widget'), async({ page, data }) => {
        const dashboard = await data.dashboard();
        const titles = { table: 'E2E saved table', counter: 'E2E saved counter', chart: 'E2E saved chart' };
        const totalPopulation = '5935000';

        await openDashboard(page, dashboard.id);

        await test.step('Add a table widget', async() => {
            await addWidget(page, 'Table');
            await pickFixtureLayer(page, FIXTURE_LAYER_TITLE);
            await wizardNext(page);
            await expect(page.getByText('Configure table options')).toBeVisible({ timeout: 15000 });
            await wizardNext(page);
            await page.locator('input.form-control').first().fill(titles.table);
            await saveWidget(page);
            await expect(page.getByText(titles.table)).toBeVisible({ timeout: 15000 });
        });

        await test.step('Add a counter widget', async() => {
            await addWidget(page, 'Counter');
            await pickFixtureLayer(page, FIXTURE_LAYER_TITLE);
            await wizardNext(page);
            await expect(page.getByText('Configure data')).toBeVisible({ timeout: 20000 });
            await selectCombo(page, 0, 'population');
            await selectCombo(page, 1, 'SUM');
            await expect(page.getByText(totalPopulation)).toBeVisible({ timeout: 30000 });
            await wizardNext(page);
            await page.locator('input.form-control').first().fill(titles.counter);
            await saveWidget(page);
            await expect(page.getByText(titles.counter)).toBeVisible({ timeout: 15000 });
        });

        await test.step('Add a chart widget', async() => {
            await addWidget(page, 'Chart');
            await pickFixtureLayer(page, FIXTURE_LAYER_TITLE);
            await wizardNext(page);
            await selectComboByLabel(page, 'X Attribute', 'category');
            await selectComboByLabel(page, 'Y Attribute', 'population');
            await selectComboByLabel(page, 'Operation', 'SUM');
            await expect(page.locator('.js-plotly-plot')).toBeVisible({ timeout: 30000 });
            await wizardNext(page);
            await page.locator('input.form-control').first().fill(titles.chart);
            await saveWidget(page);
            await expect(page.getByText(titles.chart)).toBeVisible({ timeout: 15000 });
        });

        await test.step('Save, reopen and find every widget with its data', async() => {
            await saveDashboard(page);
            await openDashboard(page, dashboard.id);

            for (const title of Object.values(titles)) {
                await expect(page.getByText(title)).toBeVisible({ timeout: 20000 });
            }

            await expect(page.getByText(`${FIXTURE_FEATURES.length} Items`)).toBeVisible({ timeout: 30000 });
            await expect(page.getByText(totalPopulation)).toBeVisible({ timeout: 30000 });
            await expect(page.locator('.js-plotly-plot')).toBeVisible({ timeout: 30000 });
        });
    });
});
