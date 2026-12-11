import { devices } from '@playwright/test';
import { test, expect, fromScenario, COUNTER_CHECK } from './fixtures.js';
import { homeUrlPattern, openAppTarget } from './helpers/navigation.js';
import { findCard } from './helpers/context.js';
import { mapConfig } from './helpers/map.js';
import { servedLocalConfig } from './helpers/localConfig.js';

// MapStore picks the mobile viewer from the user agent, so a small window is not enough:
// the tests run as a phone. The browser stays the one of the project.
const { defaultBrowserType: _browser, ...PHONE } = devices['Pixel 5'];

/** Map without layers holding `count` text widgets, "E2E text 1" to "E2E text <count>". */
function mapWithTextWidgets(count) {
    const config = mapConfig([]);
    config.widgetsConfig = {
        widgets: Array.from({ length: count }, (_, index) => ({
            id: `e2e_text_${index + 1}`,
            widgetType: 'text',
            title: `E2E text ${index + 1}`,
            text: `<p>E2E body ${index + 1}</p>`,
            dataGrid: { x: 0, y: index * 2, w: 1, h: 1 }
        }))
    };

    return config;
}

/** Opens a map from its card of the homepage. */
async function openMapFromHomepage(page, map) {
    const card = await findCard(page, map.name);
    await card.locator(`a[href$="#/viewer/${map.id}"]`).tap();
    await expect(page.locator('.ol-viewport')).toBeVisible({ timeout: 30000 });
}

/**
 * Browses the widgets of a map on a phone, where one widget at a time is shown.
 *
 * @param {object} expected
 * @param {number} expected.afterLeftArrow number of the widget the left arrow of the first one shows
 * @param {number} expected.arrowsOfSingleWidget arrows of the widget of a map that has only one
 */
async function browseWidgetsOnPhone(page, data, { afterLeftArrow, arrowsOfSingleWidget }) {
    const mobilePlugins = (await servedLocalConfig(page)).plugins?.mobile ?? [];
    test.skip(!mobilePlugins.some((plugin) => (plugin?.name ?? plugin) === 'Widgets'), 'No widgets in the mobile viewer here');
    const three = await data.map({ data: mapWithTextWidgets(3) });
    const single = await data.map({ data: mapWithTextWidgets(1) });
    await data.publish(three);
    await data.publish(single);

    const card = page.locator('.mapstore-widget-card');
    // The widget shown is named by the selector that takes the place of its title.
    const shownTitle = card.locator('.widget-selector .Select-value-label');
    const arrows = card.locator('button:is(.previous-widget, .next-widget)');
    // The widgets button of the footer: blue when it expands all the widgets, green when
    // it collapses them. Its tooltip does not show on a touch screen.
    const widgetsButton = page.locator('.widgets-tray button:has(.glyphicon-list)');

    await test.step('Open MapStore in mobile', async() => {
        await openAppTarget(page, '#/');
        await expect(page.getByPlaceholder('Search...').first()).toBeVisible({ timeout: 30000 });
    });

    await test.step('Open the map with three widgets', async() => {
        await openMapFromHomepage(page, three);
        await expect(shownTitle).toHaveText('E2E text 1', { timeout: 20000 });
    });

    await test.step('Collapse the widgets with the widgets button of the footer', async() => {
        await widgetsButton.tap();
        await expect(card).toHaveCount(0);
        await expect(widgetsButton).toHaveClass(/btn-primary/);
    });

    await test.step('Click on Expand all widgets', async() => {
        await widgetsButton.tap();
        await expect(widgetsButton).toHaveClass(/btn-success/);
    });

    await test.step('Check: one widget is shown, "E2E text 1", with the left and right arrows', async() => {
        await expect(card).toHaveCount(1);
        await expect(shownTitle).toHaveText('E2E text 1');
        await expect(card).toContainText('E2E body 1');
        await expect(card.locator('.previous-widget .glyphicon-arrow-left')).toBeVisible();
        await expect(card.locator('.next-widget .glyphicon-arrow-right')).toBeVisible();
    });

    await test.step('Click on left arrow', async() => {
        await card.locator('.previous-widget').tap();
    });

    await test.step(`Check: the widget "E2E text ${afterLeftArrow}" takes the place of the first`, async() => {
        await expect(shownTitle).toHaveText(`E2E text ${afterLeftArrow}`);
        await expect(card).toHaveCount(1);
        await expect(card).toContainText(`E2E body ${afterLeftArrow}`);
        await expect(card).not.toContainText('E2E body 1');
    });

    await test.step('Check: the left and right arrows are on this widget too', async() => {
        await expect(card.locator('.previous-widget .glyphicon-arrow-left')).toBeVisible();
        await expect(card.locator('.next-widget .glyphicon-arrow-right')).toBeVisible();
    });

    await test.step('Click on Collapse', async() => {
        await card.locator('button:has(.glyphicon-minus)').tap();
    });

    await test.step('Check: no widget is left on the map and the widgets button expands them again', async() => {
        await expect(card).toHaveCount(0);
        await expect(widgetsButton).toHaveClass(/btn-primary/);
    });

    await test.step('Go back to the homepage', async() => {
        await page.locator('#home-button').tap();
        await expect(page).toHaveURL(homeUrlPattern(), { timeout: 20000 });
    });

    await test.step('Open a map with only one widget', async() => {
        await openMapFromHomepage(page, single);
    });

    await test.step(`Check: the widget "E2E text 1" is shown with ${arrowsOfSingleWidget} arrows`, async() => {
        await expect(shownTitle).toHaveText('E2E text 1', { timeout: 20000 });
        await expect(card).toContainText('E2E body 1');
        await expect(arrows).toHaveCount(arrowsOfSingleWidget);
    });
}

test.describe('Mobile', () => {
    test.use(PHONE);

    test('Map widgets are shown one at a time in mobile view, with arrows to browse them', fromScenario('Mobile — Map widgets in mobile view'), ({ page, data }) =>
        // The left arrow of the first widget goes round to the last one.
        browseWidgetsOnPhone(page, data, { afterLeftArrow: 3, arrowsOfSingleWidget: 0 }));

    test.fail('Counter-check: Map widgets are shown one at a time in mobile view, the left arrow of the first shows the second', COUNTER_CHECK, ({ page, data }) =>
        browseWidgetsOnPhone(page, data, { afterLeftArrow: 2, arrowsOfSingleWidget: 0 }));

    test.fail('Counter-check: Map widgets are shown one at a time in mobile view, a single widget has the two arrows', COUNTER_CHECK, ({ page, data }) =>
        browseWidgetsOnPhone(page, data, { afterLeftArrow: 3, arrowsOfSingleWidget: 2 }));
});
