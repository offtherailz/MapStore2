import { test, expect, fromScenario } from './fixtures.js';
import { hasFeature, hasKnownIssue, getServiceUrl } from './config.js';
import { login, ensureSignedIn } from './helpers/auth.js';
import { openAppTarget } from './helpers/navigation.js';
import { viewerContextPayload } from './helpers/content.js';
import { fixtureLayer, mapConfig, openMapViewer, FIXTURE_LAYER_NAME } from './helpers/map.js';
import { findShapes, mapPixels } from './helpers/pixels.js';
import { routeLocalConfig, withPluginCfg } from './helpers/localConfig.js';

/** Map on the whole of Italy, without layers. */
function italyMap(layers = []) {
    return { version: 2, map: { projection: 'EPSG:900913', center: { x: 12.5, y: 41.9, crs: 'EPSG:4326' }, zoom: 5, layers } };
}

/** The fixture cities as background, drawn as red squares by the default GeoServer style. */
function citiesBackground() {
    return fixtureLayer({ id: 'e2e_background', title: 'E2E background', group: 'background', search: undefined });
}

const POINT_RED = '#ff0000';
/** Colour of the marker that highlights the selected search result. */
const SEARCH_MARKER = '#cb2a44';

/** WFS search service on a table of the fixture, matching its names. */
function searchService(name, typeName) {
    return {
        type: 'wfs',
        name,
        displayName: '${properties.name}',
        priority: 1,
        options: {
            url: `${getServiceUrl('geoserver')}/wfs`,
            typeName,
            queriableAttributes: ['name'],
            maxFeatures: 5,
            srsName: 'EPSG:4326'
        }
    };
}

/** Titles of the search results listed under the search bar. */
function resultTitles(page) {
    return page.locator('.search-result .text-result-title');
}

/** The search marker is drawn over the selected result: its tip stands on the city. */
async function expectSearchMarkerOnCity(page) {
    let png;
    let markers = [];
    await expect.poll(async() => {
        png = await page.locator('.ol-viewport').screenshot();
        markers = findShapes(png, SEARCH_MARKER, { tolerance: 30, minSize: 100 });
        return markers.length;
    }, { timeout: 15000 }).toBe(1);
    const [marker] = markers;
    const cities = findShapes(png, POINT_RED, { tolerance: 20, minSize: 10 });
    expect(cities.filter(({ x, y }) => Math.abs(x - marker.x) < 5 && y > marker.y && y - marker.y < 30)).toHaveLength(1);
}

function searchBar(page) {
    return page.locator('#search-bar-container, .search-bar-container, [class*="search-bar"]').first();
}

async function chooseSearchTool(page, tool) {
    await searchBar(page).locator('button:has(.glyphicon-menu-hamburger)').click();
    await page.getByRole('menuitem', { name: tool }).click();
}

/** Adds the `E2E cities` WFS search service on the fixture layer, matching its names. */
async function createCitiesService(page) {
    await searchBar(page).locator('button:has(.glyphicon-cog)').first().click();
    const dialog = page.getByRole('dialog').filter({ hasText: 'Create/edit a search service' });
    await dialog.getByRole('button', { name: 'Add' }).click();
    const fields = dialog.locator('input[type="text"]');
    await fields.nth(0).fill('E2E cities');
    await fields.nth(1).fill(`${getServiceUrl('geoserver')}/wfs`);
    await fields.nth(2).fill(FIXTURE_LAYER_NAME);
    await fields.nth(3).fill('name');
    await dialog.getByRole('button', { name: 'Next' }).click();
    await dialog.locator('input[type="text"]').first().fill('${properties.name}');
    await dialog.getByRole('button', { name: 'Next' }).click();
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog.getByText('E2E cities')).toBeVisible();
    await dialog.locator('button:has(.glyphicon-1-close)').first().click();
}

/**
 * Searches a city of the fixture and picks its result. The default place search of the
 * application may list places of the same name too: the result of the fixture service is
 * the one titled with the bare name.
 */
async function searchCity(page, city) {
    await page.getByPlaceholder('Search by location name').fill(city);
    const result = page.locator('.search-result').filter({ has: page.locator('.text-result-title').getByText(city, { exact: true }) });
    await expect(result).toHaveCount(1, { timeout: 20000 });
    await result.click();
}

/** Zoom level, read from the scale selector of the footer (its values are zoom levels). */
function scaleSelect(page) {
    return page.getByRole('combobox', { name: 'Scale:' });
}

function zoomLevel(page) {
    return scaleSelect(page).inputValue().then(Number);
}

/** Zoom level of the open map, once the scale selector shows it (it reads 0 before). */
async function settledZoom(page) {
    let zoom;
    await expect.poll(async() => {
        zoom = await zoomLevel(page);
        return zoom;
    }, { timeout: 15000 }).toBeGreaterThan(0);

    return zoom;
}

/** Waits for the map to zoom in beyond the given level. */
async function expectZoomedIn(page, from) {
    await expect.poll(() => zoomLevel(page), { timeout: 20000 }).toBeGreaterThan(from);
}

test.describe('Search bar', () => {
    test.beforeEach(async({ page }) => {
        await login(page);
    });

    test('Coordinates are searched in decimal and aeronautical formats', fromScenario('Maps/Options/Search_bar — Search by coordinate'), async({ page, data }) => {
        const map = await data.map({ data: italyMap() });
        await openMapViewer(page, map.id);
        const start = await settledZoom(page);

        await test.step('Decimal degrees, editing a digit in the middle', async() => {
            await chooseSearchTool(page, /Search by coordinates/);
            await page.getByPlaceholder('lat').fill('45.4642');
            const lon = page.getByPlaceholder('lon');
            await lon.fill('9.19');
            // The caret stays where the digit is typed, inside the number.
            await lon.press('Home');
            await lon.press('ArrowRight');
            await lon.press('ArrowRight');
            await lon.pressSequentially('0');
            await expect(lon).toHaveValue('9.019');
            await searchBar(page).locator('button:has(.glyphicon-search)').click();
            // 12 is the default max zoom of the coordinate search.
            await expect.poll(() => zoomLevel(page), { timeout: 20000 }).toBe(12);
        });

        await test.step('Aeronautical format with decimal seconds', async() => {
            const zoomed = await zoomLevel(page);
            await scaleSelect(page).selectOption(String(start));
            await expect.poll(() => zoomLevel(page)).toBe(start);
            await searchBar(page).locator('button:has(.glyphicon-cog)').first().click();
            await page.getByRole('menuitem', { name: 'Aeronautical' }).click();
            const [latD, latM, latS, lonD, lonM, lonS] = await Promise.all(
                [0, 1, 2, 3, 4, 5].map(async(index) => searchBar(page).locator('input.intl-numeric').nth(index))
            );
            await latD.fill('45');
            await latM.fill('27');
            await latS.fill('12.45');
            await expect(latS).toHaveValue('12.45');
            await lonD.fill('9');
            await lonM.fill('11');
            await lonS.fill('24');
            await searchBar(page).locator('button:has(.glyphicon-search)').click();
            await expectZoomedIn(page, start);
            expect(zoomed).toBeGreaterThan(start);
        });
    });

    test('A bookmark is created from the current view and brings the map back to it', fromScenario('Maps/Options/Search_bar — Search by bookmark'), async({ page, data }) => {
        const map = await data.map({ data: italyMap() });
        await openMapViewer(page, map.id);
        const start = await settledZoom(page);
        const form = page.locator('[role="dialog"], .modal-dialog').filter({ hasText: 'Add new bookmark' }).last();
        const bounds = { north: form.getByPlaceholder('Enter North'), west: form.getByPlaceholder('Enter West'), east: form.getByPlaceholder('Enter East'), south: form.getByPlaceholder('Enter South') };
        const bookmarkZoom = start + 3;

        await test.step('Zoom in on Rome, the view to bookmark', async() => {
            await scaleSelect(page).selectOption(String(bookmarkZoom));
            await expect.poll(() => zoomLevel(page)).toBe(bookmarkZoom);
        });

        await test.step('Open the bookmark settings and add a bookmark with a title', async() => {
            await chooseSearchTool(page, /Search by bookmark/);
            await searchBar(page).locator('button:has(.glyphicon-cog)').first().click();
            await page.getByRole('button', { name: 'Add' }).last().click();
            await form.getByPlaceholder('Title').fill('E2E Rome view');
            for (const field of Object.values(bounds)) {
                await expect(field).toHaveValue('');
            }
        });

        await test.step('Use the current view as bounding box: the four bounds are filled around Rome', async() => {
            await form.locator('button:has(.glyphicon-fit-cover)').click();
            const [north, west, east, south] = await Promise.all(
                [bounds.north, bounds.west, bounds.east, bounds.south].map(async(field) => Number(await field.inputValue()))
            );
            // The map is centred on Rome (12.5, 41.9); three levels in, the view spans a few degrees
            // (about 56 at the start level).
            expect(west).toBeLessThan(12.5);
            expect(east).toBeGreaterThan(12.5);
            expect(south).toBeLessThan(41.9);
            expect(north).toBeGreaterThan(41.9);
            expect(east - west).toBeLessThan(10);
        });

        await test.step('Save the bookmark and close the settings', async() => {
            await form.getByRole('button', { name: 'Save/Update' }).click();
            await expect(page.getByText('E2E Rome view').first()).toBeVisible();
            await page.locator('button:has(.glyphicon-1-close)').filter({ visible: true }).last().click();
        });

        await test.step('Zoom out, then select the bookmark: the map goes back to the bookmarked view', async() => {
            await scaleSelect(page).selectOption(String(start));
            await expect.poll(() => zoomLevel(page)).toBe(start);
            await searchBar(page).locator('.Select-control').click();
            await page.locator('.Select-option').filter({ hasText: 'E2E Rome view' }).click();
            // Fitting the saved extent may land on the next level.
            await expect.poll(() => zoomLevel(page), { timeout: 20000 }).toBeGreaterThanOrEqual(bookmarkZoom - 1);
            expect(await zoomLevel(page)).toBeLessThanOrEqual(bookmarkZoom + 1);
        });
    });

    test('Coordinates are searched in the map CRS', fromScenario('Maps/Options/Search_bar — Search by CRS coordinates (@GH-10136)'), async({ page, data }) => {
        const map = await data.map({ data: italyMap() });
        await openMapViewer(page, map.id);
        const start = await settledZoom(page);

        await chooseSearchTool(page, /Current Map CRS/);
        // Milan in EPSG:3857.
        await page.getByPlaceholder('X').fill('1023104');
        await page.getByPlaceholder('Y').fill('5694850');
        await searchBar(page).locator('button:has(.glyphicon-search)').click();
        await expectZoomedIn(page, start);
    });

    test('A WFS search service is created and used', fromScenario('Maps/Options/Search_bar — Create a search service (@GH-9751)'), async({ page, data }) => {
        test.skip(!hasFeature('geoserverDb'), 'Requires feature geoserverDb');
        const map = await data.map({ data: italyMap([citiesBackground()]) });
        await openMapViewer(page, map.id);
        const start = await settledZoom(page);

        await test.step('Configure a search service on the cities of the fixture', async() => {
            await createCitiesService(page);
        });

        await test.step('Search a city and select it: the map zooms on it and a marker highlights it', async() => {
            expect(await mapPixels(page, SEARCH_MARKER, 30)).toBe(0);
            await searchCity(page, 'Milano');
            await expectZoomedIn(page, start);
            await expectSearchMarkerOnCity(page);
        });
    });

    test('One of the search services of the map is chosen from the search tool menu', fromScenario(
        'Maps/Options/Search_bar — Create a search service (@GH-9751)',
        'Maps/Options/Search_bar — Sidemenu layout for the Search Service'
    ), async({ page, data }) => {
        test.skip(!hasFeature('geoserverDb'), 'Requires feature geoserverDb');
        // The events of the fixture are named "Event 1" to "Event 5": only they match a number.
        const config = italyMap([citiesBackground()]);
        config.map.text_search_config = {
            override: true,
            services: [searchService('E2E cities', FIXTURE_LAYER_NAME), searchService('E2E events', 'e2e:e2e_events')]
        };
        const map = await data.map({ data: config });
        await openMapViewer(page, map.id);
        const start = await settledZoom(page);
        const services = page.locator('.search-services-submenus .search-services-item');

        await test.step('With every service, a number finds an event', async() => {
            await page.getByPlaceholder('Search by location name').fill('1');
            await expect(resultTitles(page)).toHaveText(['Event 1'], { timeout: 20000 });
            await searchBar(page).locator('button:has(.glyphicon-1-close)').first().click();
        });

        await test.step('Open the search tool menu: the services are listed under Search by location name', async() => {
            await searchBar(page).locator('button:has(.glyphicon-menu-hamburger)').click();
            await page.locator('.trigger-item').filter({ hasText: /Search by location name/i }).hover();
            await expect(services).toHaveText([/Search by location name/i, /E2E cities/i, /E2E events/i]);
        });

        await test.step('Choose the cities service', async() => {
            await services.filter({ hasText: /E2E cities/i }).click();
            await expect(page.getByPlaceholder('Search by E2E cities')).toBeVisible();
            await expect(services.filter({ hasText: /E2E cities/i })).toHaveClass(/\bactive\b/);
            await expect(services.filter({ hasText: /E2E events/i })).not.toHaveClass(/\bactive\b/);
        });

        await test.step('A number finds nothing: the events are not searched', async() => {
            await page.getByPlaceholder('Search by E2E cities').fill('1');
            await expect(page.getByText(/^No results? found$/i)).toBeVisible({ timeout: 20000 });
            await expect(resultTitles(page)).toHaveCount(0);
        });

        await test.step('A name missing from the cities finds nothing', async() => {
            await page.getByPlaceholder('Search by E2E cities').fill('Torino');
            await expect(page.getByText(/^No results? found$/i)).toBeVisible({ timeout: 20000 });
            await expect(resultTitles(page)).toHaveCount(0);
        });

        await test.step('A city name finds the city, and selecting it zooms the map on it', async() => {
            await page.getByPlaceholder('Search by E2E cities').fill('Roma');
            await expect(resultTitles(page)).toHaveText(['Roma'], { timeout: 20000 });
            await resultTitles(page).first().click();
            await expectZoomedIn(page, start);
            await expectSearchMarkerOnCity(page);
        });
    });

    test('The coordinate search zooms to the configured max level', fromScenario('Maps/Options/Search_bar — Max zoom level for Coordinate Search'), async({ page, data }) => {
        await routeLocalConfig(page, (config) => withPluginCfg(config, 'Search', { coordinateSearchOptions: { maxZoomLevel: 8 } }));
        // The configuration is read when the application loads.
        await page.reload();
        await ensureSignedIn(page);
        const map = await data.map({ data: italyMap() });
        await openMapViewer(page, map.id);
        await expect.poll(() => zoomLevel(page)).toBe(5);

        await test.step('Search by coordinates', async() => {
            await chooseSearchTool(page, /Search by coordinates/);
            await page.getByPlaceholder('lat').fill('45.4642');
            await page.getByPlaceholder('lon').fill('9.19');
            await searchBar(page).locator('button:has(.glyphicon-search)').click();
        });

        await test.step('The map zooms to level 8', async() => {
            await expect.poll(() => zoomLevel(page), { timeout: 20000 }).toBe(8);
        });
    });

    test('A search service created on a map of a context is saved with it', fromScenario('Maps/Options/Search_bar — Custom Search Service on Map Context'), async({ page, api, data }) => {
        test.skip(!hasFeature('geoserverDb'), 'Requires feature geoserverDb');
        const context = await data.context({ data: await viewerContextPayload(page) });
        const mapName = data.name('context-map');

        await openAppTarget(page, `#/context/${context.name}`);
        await expect(page.locator('.ol-viewport')).toBeVisible({ timeout: 30000 });
        await createCitiesService(page);
        await page.locator('.ms-brand-navbar button:has(.glyphicon-floppy-open)').click();
        await page.getByRole('dialog').getByRole('textbox').first().fill(mapName);
        await page.getByRole('button', { name: 'Create' }).click();
        await expect.poll(async() => (await api.findResources('MAP', mapName)).length, { timeout: 20000 }).toBe(1);
        const [map] = await api.findResources('MAP', mapName);
        data.track({ id: map.id, name: mapName, category: 'MAP' });
        const saved = await (await api.context.get(`data/${map.id}`)).json();
        expect(saved.map.text_search_config.services).toEqual([expect.objectContaining({ name: 'E2E cities' })]);

        // A new page load of the map of the context, as a refresh would.
        await page.reload();
        await ensureSignedIn(page);
        await openAppTarget(page, `#/context/${context.name}/${map.id}`);
        await expect(page.locator('.ol-viewport')).toBeVisible({ timeout: 30000 });
        const start = await settledZoom(page);
        await searchCity(page, 'Napoli');
        await expectZoomedIn(page, start);
    });

    test('A search result zooms the context map right after Save as', fromScenario('Maps/Options/Search_bar — Custom Search Service on Map Context'), async({ page, api, data }) => {
        // After Save as, picking a result places its marker but leaves the zoom unchanged,
        // until the page is loaded again.
        test.fail(hasKnownIssue('searchAfterSaveAs'), 'Known issue searchAfterSaveAs');
        test.skip(!hasFeature('geoserverDb'), 'Requires feature geoserverDb');
        const context = await data.context({ data: await viewerContextPayload(page) });
        const mapName = data.name('saved-as');

        await test.step('Open the context and create the search service', async() => {
            await openAppTarget(page, `#/context/${context.name}`);
            await expect(page.locator('.ol-viewport')).toBeVisible({ timeout: 30000 });
            await createCitiesService(page);
        });

        await test.step('Save as a new map of the context', async() => {
            await page.locator('.ms-brand-navbar button:has(.glyphicon-floppy-open)').click();
            await page.getByRole('dialog').getByRole('textbox').first().fill(mapName);
            await page.getByRole('button', { name: 'Create' }).click();
            await expect.poll(async() => (await api.findResources('MAP', mapName)).length, { timeout: 20000 }).toBe(1);
            const [map] = await api.findResources('MAP', mapName);
            data.track({ id: map.id, name: mapName, category: 'MAP' });
            await expect(page).toHaveURL(new RegExp(`#/context/${context.name}/${map.id}`), { timeout: 20000 });
        });

        await test.step('Search a city right away: the map zooms on it', async() => {
            const start = await settledZoom(page);
            await searchCity(page, 'Milano');
            await expectZoomedIn(page, start);
        });
    });

    test('The map CRS search is not offered in a geographic projection', fromScenario('Maps/Options/Search_bar — Search by CRS coordinates (@GH-10136)'), async({ page, data }) => {
        test.skip(!hasFeature('geoserverDb'), 'Requires feature geoserverDb');
        const background = fixtureLayer({ id: 'e2e_background', title: 'E2E background', group: 'background', search: undefined });
        const map = await data.map({ data: mapConfig([background]) });

        await openMapViewer(page, map.id);
        await page.locator('.ms-crs-select-button').click();
        await page.locator('.ms-crs-dropdown .dropdown-menu').getByText('EPSG:4326', { exact: true }).click();
        await expect(page.locator('.ms-crs-select-button')).toHaveText('EPSG:4326');

        await searchBar(page).locator('button:has(.glyphicon-menu-hamburger)').click();
        await expect(page.getByRole('menuitem', { name: /Search by coordinates/ })).toBeVisible();
        await expect(page.getByRole('menuitem', { name: /Current Map CRS/ })).toHaveCount(0);
    });
});
