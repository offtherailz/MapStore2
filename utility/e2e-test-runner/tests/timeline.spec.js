import { test, expect, describeIfFeature, fromScenario } from './fixtures.js';
import { hasFeature, getServiceUrl } from './config.js';
import { login } from './helpers/auth.js';
import { fixtureLayer, fixtureTableLayer, mapConfig, openMapViewer, openLayersDrawer } from './helpers/map.js';
import { viewerContextPayload } from './helpers/content.js';
import { openAppTarget, moveAwayFromTooltips } from './helpers/navigation.js';
import { mapPixels } from './helpers/pixels.js';

const background = () => fixtureLayer({ id: 'e2e_background', title: 'E2E background', group: 'background', search: undefined, visibility: false });

/**
 * e2e_events, one event a day from 2024-01-01 to 2024-01-05, at 10:00. Its time values come
 * from the DescribeDomains of the WMTS multidimensional extension of GeoServer.
 */
function eventsLayer() {
    return fixtureTableLayer('e2e_events', {
        dimensions: [{ name: 'time', source: { type: 'multidim-extension', url: `${getServiceUrl('geoserver')}/gwc/service/wmts` } }]
    });
}

/** The events are drawn with the default point style of GeoServer, a red square. */
const EVENT_COLOR = '#ff0000';
const DAY = 24 * 60 * 60 * 1000;

const timeline = (page) => page.locator('.timeline-plugin');
const timelineButton = (page, glyph) => timeline(page).locator(`button:has(.glyphicon-${glyph})`);
/** The events of the histogram, one dot for each time of the layer. */
const histogramEvents = (page) => timeline(page).locator('.vis-center .vis-item.vis-dot');

/** The time asked by the next GetMap of the events, as an ISO date. */
function nextTime(page, predicate = () => true) {
    return page.waitForRequest((r) => /request=GetMap/i.test(r.url()) && r.url().includes('e2e_events')
        && /[?&]time=/i.test(r.url()) && predicate(new URL(r.url()).searchParams.get('time') ?? new URL(r.url()).searchParams.get('TIME')))
        .then((r) => new URL(r.url()).searchParams.get('time') ?? new URL(r.url()).searchParams.get('TIME'));
}

async function openEventsMap(page, data, { center = [12, 42], zoom = 5 } = {}) {
    const config = mapConfig([background(), eventsLayer()]);
    config.map.center = { x: center[0], y: center[1], crs: 'EPSG:4326' };
    config.map.zoom = zoom;
    const map = await data.map({ data: config });
    const firstTime = nextTime(page);
    await openMapViewer(page, map.id);
    await expect(timeline(page)).toBeVisible({ timeout: 30000 });

    return { map, time: await firstTime };
}

/** Expands the timeline, showing the layers and the histogram of their times. */
async function expandTimeline(page) {
    await timeline(page).locator('.ms-timeline-expand').click();
    await expect(timeline(page).locator('.vis-left').getByText('e2e_events')).toBeVisible({ timeout: 20000 });
}

/** The time range of the histogram, read from the start and end of its axis. */
function histogramRange(page) {
    return timeline(page).locator('.vis-panel.vis-bottom').innerText();
}

/** Number of events of the histogram drawn inside its visible area. */
function visibleEvents(page) {
    return timeline(page).locator('.vis-center').evaluate((center) => {
        const box = center.getBoundingClientRect();
        return [...center.querySelectorAll('.vis-item.vis-dot')]
            .map((dot) => dot.getBoundingClientRect())
            .filter(({ left, right }) => right > box.left && left < box.right).length;
    });
}

/**
 * The time shown by the fields of the timeline, as "day month year hour:minute:second", and
 * the end of the range after a " - " when the range is on.
 */
async function shownTime(page) {
    const values = await timeline(page).locator('input.form-control').evaluateAll((inputs) => inputs.map((input) => input.value));
    const format = ([day, month, year, hour, minute, second]) => `${day} ${month} ${year} ${hour}:${minute}:${second}`;

    return values.length > 6 ? `${format(values.slice(0, 6))} - ${format(values.slice(6))}` : format(values);
}

/** The two ends of a time range "start/end", in milliseconds. */
function rangeEnds(value) {
    return value.split('/').map((time) => new Date(time).getTime());
}

describeIfFeature('geoserverIntegration', 'Timeline', () => {
    test.beforeEach(async({ page }) => {
        test.skip(!hasFeature('geoserverDb'), 'Requires feature geoserverDb');
        await login(page);
    });

    test('The timeline shows the time layers and moves the map in time', fromScenario('Maps/TOC/Timeline — Timeline plugin (@GS-11926)'), async({ page, data }) => {
        await test.step('The time slider starts on the last event, docked on the footer', async() => {
            const { time } = await openEventsMap(page, data);
            expect(time).toMatch(/^2024-01-05T10:00/);
            const footer = await page.locator('#mapstore-map-footer').boundingBox();
            const bar = await timeline(page).boundingBox();
            // It spans the whole width of the map and ends where the footer starts.
            expect(bar.x).toBe(footer.x);
            expect(bar.width).toBe(footer.width);
            expect(Math.abs(bar.y + bar.height - footer.y)).toBeLessThanOrEqual(1);
        });

        await test.step('Expanded, it lists the layer on the left and its histogram on the right', async() => {
            await expandTimeline(page);
            const layers = await timeline(page).locator('.vis-panel.vis-left').boundingBox();
            const histogram = await timeline(page).locator('.vis-panel.vis-center').boundingBox();
            expect(layers.x + layers.width).toBeLessThanOrEqual(histogram.x + 1);
            await expect(histogramEvents(page)).toHaveCount(5);
            await expect.poll(() => visibleEvents(page), { timeout: 10000 }).toBe(5);
        });

        await test.step('Zoomed in, the histogram shows fewer events; zoomed out, all of them again', async() => {
            const start = await histogramRange(page);
            const center = await timeline(page).locator('.vis-panel.vis-center').boundingBox();
            // The wheel zooms the histogram around the pointer, here on the last event.
            await page.mouse.move(center.x + center.width - 20, center.y + center.height / 2);
            await page.mouse.wheel(0, -300);
            await expect.poll(() => visibleEvents(page), { timeout: 10000 }).toBeLessThan(5);
            expect(await histogramRange(page)).not.toBe(start);
            await page.mouse.wheel(0, 600);
            await expect.poll(() => visibleEvents(page), { timeout: 10000 }).toBe(5);
            await moveAwayFromTooltips(page);
        });

        await test.step('The catalog opens above the timeline, which does not cover it', async() => {
            await openLayersDrawer(page);
            await page.locator('button.toc-toolbar-button:has(.glyphicon-add-layer)').click();
            const catalog = page.locator('.ms-side-panel').filter({ hasText: 'Catalog' }).first();
            await expect(catalog).toBeVisible({ timeout: 20000 });
            const panel = await catalog.boundingBox();
            const bar = await timeline(page).boundingBox();
            // The panel ends where the timeline starts.
            expect(panel.y + panel.height).toBeLessThanOrEqual(bar.y + 1);
            await catalog.locator('.ms-close, button:has(.glyphicon-1-close)').first().click();
            await expect(catalog).toHaveCount(0);
        });

        await test.step('The time range is enabled: a range tool appears on the histogram', async() => {
            await expect(timeline(page).locator('.vis-custom-time.offsetTime')).toHaveCount(0);
            const range = nextTime(page, (value) => value.includes('/'));
            await timelineButton(page, 'time-offset').click();
            expect(await range).toMatch(/^2024-01-05T10:00:00(\.000)?Z\/2024-01-06/);
            await expect(timeline(page).locator('.vis-custom-time.offsetTime')).toHaveCount(1);
            await expect(timeline(page).locator('.vis-custom-time.currentTime')).toHaveCount(1);
        });

        await test.step('Moving the start of the range one and a half days back adds the event of January the 4th', async() => {
            const single = await expect.poll(() => mapPixels(page, EVENT_COLOR), { timeout: 20000 }).toBeGreaterThan(10).then(() => mapPixels(page, EVENT_COLOR));
            const start = timeline(page).locator('.vis-custom-time.currentTime');
            const dots = await histogramEvents(page).evaluateAll((items) => items.map((item) => item.getBoundingClientRect().x));
            const dayWidth = (Math.max(...dots) - Math.min(...dots)) / 4;
            const box = await start.boundingBox();
            const moved = nextTime(page, (value) => value.includes('/') && !value.startsWith('2024-01-05'));
            await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
            await page.mouse.down();
            await page.mouse.move(box.x + box.width / 2 - dayWidth * 1.5, box.y + box.height / 2, { steps: 10 });
            await page.mouse.up();
            const [from, to] = rangeEnds(await moved);
            expect(new Date(from).toISOString()).toMatch(/^2024-01-0[34]T/);
            expect(from).toBeLessThan(new Date('2024-01-04T10:00:00Z').getTime());
            expect(to).toBeGreaterThan(new Date('2024-01-05T10:00:00Z').getTime());
            // Two events drawn now: the 4th and the 5th.
            await expect.poll(() => mapPixels(page, EVENT_COLOR), { timeout: 20000 }).toBeGreaterThan(single * 1.5);
        });

        await test.step('Play moves the range on, keeping its length', async() => {
            const current = timeline(page).locator('.vis-custom-time.currentTime');
            const offset = timeline(page).locator('.vis-custom-time.offsetTime');
            expect(await current.count() + await offset.count()).toBe(2);
            const first = nextTime(page, (value) => value.includes('/'));
            await timelineButton(page, 'play').click();
            const [firstFrom, firstTo] = rangeEnds(await first);
            const second = nextTime(page, (value) => value.includes('/') && rangeEnds(value)[0] !== firstFrom);
            const [secondFrom, secondTo] = rangeEnds(await second);
            await timelineButton(page, 'stop').click();
            expect(secondFrom).not.toBe(firstFrom);
            expect(secondTo - secondFrom).toBe(firstTo - firstFrom);
        });
    });

    test('The animation step is set when not snapped to the layer', fromScenario('Maps/TOC/Timeline — Timeline Settings'), async({ page, data }) => {
        await openEventsMap(page, data);
        const snap = page.getByText('Snap to guide layer', { exact: true }).locator('xpath=following::input[@type="checkbox"][1]');
        const step = page.getByText('Animation Step', { exact: true }).locator('xpath=following::input[1]');
        const unit = page.getByText('Animation Step', { exact: true }).locator('xpath=following::select[1]');

        await test.step('The timeline is expanded and its settings opened: the step follows the layer', async() => {
            await expandTimeline(page);
            await timelineButton(page, 'cog').click();
            // The snap option is a switch next to its label.
            await expect(snap).toBeChecked();
            await expect(step).toBeDisabled();
        });

        await test.step('Without the snap, the step is set to 2 days', async() => {
            // The timeline applies its initial settings again while the layer loads, undoing
            // what was changed meanwhile: the settings are changed until they are kept.
            await expect(async() => {
                if (await snap.isChecked()) {
                    await snap.evaluate((input) => input.click());
                }
                await expect(step).toBeEnabled({ timeout: 2000 });
                await step.fill('2');
                await expect(unit.locator('option')).toHaveText(['Years', 'Weeks', 'Days', 'Hours', 'Minutes', 'Seconds'], { timeout: 2000 });
            }).toPass({ timeout: 20000 });
            await unit.selectOption({ label: 'Days' });
            await expect(unit.locator('option:checked')).toHaveText('Days');
            await expect(step).toHaveValue('2');
        });

        await test.step('With the settings closed, play moves the time 2 days at a time', async() => {
            await timelineButton(page, 'cog').click();
            await expect(step).toHaveCount(0);
            const first = nextTime(page);
            await timelineButton(page, 'play').click();
            const firstTime = new Date(await first).getTime();
            const second = new Date(await nextTime(page, (value) => new Date(value).getTime() !== firstTime)).getTime();
            await timelineButton(page, 'stop').click();
            expect(Math.abs(second - firstTime)).toBe(2 * DAY);
        });
    });

    test('The timeline can follow the features in view', fromScenario('Maps/TOC/Timeline — Filter timeline by viewport'), async({ page, data }) => {
        // Centred on Genoa, which hosts the event of January the 5th.
        await openEventsMap(page, data, { center: [8.9463, 44.4056], zoom: 5 });
        const viewport = timelineButton(page, 'viewport-filter');

        await test.step('Expanded, the timeline shows the five events', async() => {
            await expandTimeline(page);
            await expect(histogramEvents(page)).toHaveCount(5);
        });

        await test.step('Zoomed in on Genoa with the viewport filter on, the timeline shows only its event', async() => {
            const scale = page.getByRole('combobox', { name: 'Scale:' });
            await scale.selectOption('10');
            await expect(scale).toHaveValue('10');
            const domains = page.waitForRequest((r) => /DescribeDomains/i.test(r.url()) && /bbox/i.test(r.url()));
            await viewport.click();
            await domains;
            await expect(viewport).toHaveClass(/active|success/);
            await expect(histogramEvents(page)).toHaveCount(1, { timeout: 20000 });
        });

        await test.step('With the viewport filter off, the timeline shows the five events again', async() => {
            await viewport.click();
            await expect(viewport).not.toHaveClass(/active|success/);
            await expect(histogramEvents(page)).toHaveCount(5, { timeout: 20000 });
        });
    });

    test('Identify follows the time of the timeline', fromScenario('Maps/TOC/Timeline — GFI change by time (@GH-11327)'), async({ page, data }) => {
        await test.step('Identify on Genoa shows the event of January the 5th', async() => {
            await openEventsMap(page, data, { center: [8.9463, 44.4056], zoom: 10 });
            const box = await page.locator('.ol-viewport').boundingBox();
            await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
            await expect(page.getByText('Event 5').first()).toBeVisible({ timeout: 20000 });
        });

        await test.step('A step back asks identify at the 4th: Genoa has no event then', async() => {
            const identify = page.waitForRequest((r) => /request=GetFeatureInfo/i.test(r.url()) && /time=2024-01-04/i.test(decodeURIComponent(r.url())));
            await timelineButton(page, 'step-backward').click();
            await identify;
            await expect(page.getByText('Event 5')).toHaveCount(0, { timeout: 20000 });
        });

        await test.step('Play moves the time to the 5th, and identify shows the event of Genoa again', async() => {
            const identify = page.waitForRequest((r) => /request=GetFeatureInfo/i.test(r.url()) && /time=2024-01-05/i.test(decodeURIComponent(r.url())));
            await timelineButton(page, 'play').click();
            await identify;
            await expect(page.getByText('Event 5').first()).toBeVisible({ timeout: 20000 });
            await timelineButton(page, 'stop').click();
        });
    });

    test('A time without data empties the layer', fromScenario('Maps/TOC/Timeline — Reload time (@GH-11803)'), async({ page, data }) => {
        await openEventsMap(page, data);

        await test.step('The time slider is expanded and zoomed out', async() => {
            await expandTimeline(page);
            const start = await histogramRange(page);
            const center = await timeline(page).locator('.vis-panel.vis-center').boundingBox();
            await page.mouse.move(center.x + center.width / 2, center.y + center.height / 2);
            await page.mouse.wheel(0, 600);
            await expect.poll(() => histogramRange(page), { timeout: 10000 }).not.toBe(start);
            await moveAwayFromTooltips(page);
        });

        await test.step('A date without data empties the map', async() => {
            // The event of January the 5th is drawn.
            await expect.poll(() => mapPixels(page, EVENT_COLOR), { timeout: 20000 }).toBeGreaterThan(10);
            // The year is the third field of the date: 2023 has no event.
            const year = timeline(page).locator('input').nth(2);
            await expect(year).toHaveValue('2024');
            const earlier = nextTime(page, (value) => /^2023-/.test(value));
            await year.fill('2023');
            await year.press('Enter');
            expect(await earlier).toMatch(/^2023-01-05/);
            await expect.poll(() => mapPixels(page, EVENT_COLOR), { timeout: 20000 }).toBe(0);
        });
    });

    test('The timeline and the widgets tray share the footer', fromScenario('Maps/TOC/Timeline — Switch between the Timeline tool and the Widgets selector (@GH-11304)'), async({ page, data }) => {
        // Since #11844 the widgets tray sits in the footer next to the timeline: expanding
        // one no longer collapses the other.
        const config = mapConfig([background(), eventsLayer()]);
        config.widgetsConfig = { widgets: [1, 2].map((n) => ({
            id: `e2e_text_${n}`, widgetType: 'text', title: `E2E text ${n}`, text: `<p>E2E text ${n}</p>`, dataGrid: { x: 0, y: n * 2, w: 1, h: 1 }
        })) };
        const map = await data.map({ data: config });
        const trayToggle = page.locator('button:has(.glyphicon-list):not(.timeline-plugin button)');
        const widget = page.locator('p', { hasText: /^E2E text 1$/ });

        await test.step('Expanded, the time slider does not overlap the widgets selector', async() => {
            await openMapViewer(page, map.id);
            await expect(timeline(page)).toBeVisible({ timeout: 30000 });
            await expandTimeline(page);
            const bar = await timeline(page).boundingBox();
            const tray = await trayToggle.boundingBox();
            expect(tray.y).toBeGreaterThanOrEqual(bar.y + bar.height - 1);
        });

        await test.step('The widgets are collapsed and shown again, the timeline stays expanded', async() => {
            await expect(widget).toBeVisible();
            await trayToggle.click();
            await expect(widget).toBeHidden();
            await expect(timeline(page).locator('.vis-left').getByText('e2e_events')).toBeVisible();
            await trayToggle.click();
            await expect(widget).toBeVisible();
            await expect(timeline(page).locator('.vis-left').getByText('e2e_events')).toBeVisible();
        });

        await test.step('The timeline is collapsed and shown again, the widgets stay visible', async() => {
            await timelineButton(page, 'resize-small').click();
            await expect(timeline(page).locator('.vis-left')).toHaveCount(0);
            await expect(widget).toBeVisible();
            await timelineButton(page, 'resize-full').click();
            await expect(timeline(page).locator('.vis-left').getByText('e2e_events')).toBeVisible({ timeout: 20000 });
            await expect(widget).toBeVisible();
        });
    });

    test.describe('Startup configuration', () => {
        /** Opens a context whose Timeline plugin has the given configuration. */
        async function openTimelineContext(page, data, cfg) {
            const payload = await viewerContextPayload(page, {
                layers: [background(), eventsLayer()],
                cfg: { Timeline: { expandLimit: 20, resetButton: true, ...cfg } }
            });
            const context = await data.context({ data: payload });
            await openAppTarget(page, `#/context/${context.name}`);
            await expect(timeline(page)).toBeVisible({ timeout: 30000 });
        }

        test('A range timeline starts on the full range of the layer', fromScenario('Maps/TOC/Timeline — Full range startup configuration'), async({ page, data }) => {
            const FULL_RANGE = /^2024-01-01T10:00:00(\.000)?Z\/2024-01-05T10:00:00(\.000)?Z$/;

            await test.step('The timeline of a context set to range and fullRange starts on the range of all the data', async() => {
                const first = nextTime(page, (value) => value.includes('/'));
                await openTimelineContext(page, data, { initialMode: 'range', initialSnap: 'fullRange' });
                expect(await first).toMatch(FULL_RANGE);
                await expandTimeline(page);
                await expect(timelineButton(page, 'time-offset')).toHaveClass(/active/);
                await expect(timeline(page).locator('.vis-custom-time.offsetTime')).toHaveCount(1);
            });

            await test.step('With a shorter range, "Set range to include all data" goes back to the full range', async() => {
                await expect.poll(() => shownTime(page)).toBe('1 Jan 2024 10:0:0 - 5 Jan 2024 10:0:0');
                // The day of the start of the range is the first field.
                const shorter = nextTime(page, (value) => value.startsWith('2024-01-03'));
                const day = timeline(page).locator('input.form-control').first();
                await day.fill('3');
                await day.press('Enter');
                expect(await shorter).toMatch(/^2024-01-03T10:00:00(\.000)?Z\/2024-01-05T10:00:00(\.000)?Z$/);
                await expect.poll(() => shownTime(page)).toBe('3 Jan 2024 10:0:0 - 5 Jan 2024 10:0:0');
                await timelineButton(page, 'resize-horizontal').click();
                // The map asks again the full range it already holds: its tiles come from the cache.
                await expect.poll(() => shownTime(page), { timeout: 10000 }).toBe('1 Jan 2024 10:0:0 - 5 Jan 2024 10:0:0');
            });
        });

        test('A single time timeline starts near now and goes back to the time nearest to now', fromScenario('Maps/TOC/Timeline — Full range startup configuration'), async({ page, data }) => {
            await test.step('The timeline of a context set to single and now has the range off', async() => {
                const first = nextTime(page);
                await openTimelineContext(page, data, { initialMode: 'single', initialSnap: 'now' });
                // The last event is the nearest to now.
                expect(await first).toMatch(/^2024-01-05T10:00:00(\.000)?Z$/);
                await expandTimeline(page);
                await expect(timelineButton(page, 'time-offset')).not.toHaveClass(/active/);
                await expect(timeline(page).locator('.vis-custom-time.offsetTime')).toHaveCount(0);
            });

            await test.step('After a step back, "Set time to nearest value to now" goes back to the last event', async() => {
                await expect.poll(() => shownTime(page)).toBe('5 Jan 2024 10:0:0');
                const back = nextTime(page, (value) => value.startsWith('2024-01-04'));
                await timelineButton(page, 'step-backward').click();
                await back;
                await expect.poll(() => shownTime(page)).toBe('4 Jan 2024 10:0:0');
                await timelineButton(page, 'time').click();
                // The map asks again the time it already holds: its tiles come from the cache.
                await expect.poll(() => shownTime(page), { timeout: 10000 }).toBe('5 Jan 2024 10:0:0');
            });
        });
    });
});
