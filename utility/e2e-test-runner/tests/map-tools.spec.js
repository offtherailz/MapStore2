import { test, expect, describeIfFeature, fromScenario, fromGuide, COUNTER_CHECK, READ_ONLY, testDetails } from './fixtures.js';
import { hasFeature } from './config.js';
import { login } from './helpers/auth.js';
import { homeUrlPattern, moveAwayFromTooltips, openAppTarget } from './helpers/navigation.js';
import { routeLocalConfig, withPluginCfg, servedLocalConfig, servedPluginCfg } from './helpers/localConfig.js';
import {
    FIXTURE_LAYER_TITLE,
    fixtureLayer,
    mapConfig,
    openMapViewer,
    openLayersDrawer,
    selectLayerNode,
    layerToolbarButton
} from './helpers/map.js';
import { findShapes } from './helpers/pixels.js';

/** The zoom level select in the status bar, the cheapest observable of a viewport change. */
function zoomSelect(page) {
    return page.locator('select').first();
}

const SAVE = '.ms-brand-navbar button:has(.glyphicon-floppy-disk)';
const SAVE_AS = '.ms-brand-navbar button:has(.glyphicon-floppy-open)';

/** Pending changes mark a save button with a yellow dot (plugins/ResourcesCatalog/Save.jsx). */
const PENDING_DOT = /ms-notification-circle warning/;

/** Searches the homepage and returns the cards matching the name. */
async function searchCards(page, name) {
    await openAppTarget(page, '#/');
    await page.getByPlaceholder('Search...').first().fill(name);
    const searched = page.waitForResponse((response) => response.url().includes('extjs/search/list')
        && (response.request().postData() ?? '').includes(name));
    await page.keyboard.press('Enter');
    await searched;

    return page.locator('.ms-resource-card').filter({ hasText: name });
}

/**
 * Projections the CRS selector offers, as configured on the instance: its
 * `availableProjections`, by default EPSG:4326 and EPSG:3857.
 */
async function availableProjections(page) {
    const { availableProjections: configured } = await servedPluginCfg(page, 'CRSSelector');

    return (configured ?? [{ value: 'EPSG:4326' }, { value: 'EPSG:3857' }]).map(({ value }) => value);
}

/**
 * Projections listed by the settings of the CRS selector: the available ones followed by
 * the other ones defined in `projectionDefs`.
 */
async function settingsProjections(page) {
    const codes = (await servedLocalConfig(page)).projectionDefs?.map(({ code }) => code) ?? [];

    return [...new Set([...await availableProjections(page), ...codes])];
}

/** Entries of the projection dropdown of the footer, opened and closed again. */
async function crsDropdownEntries(page) {
    await page.locator('.ms-crs-select-button').click();
    const entries = page.locator('.ms-crs-dropdown .dropdown-menu li');
    await expect(entries.first()).toBeVisible();
    const texts = (await entries.allInnerTexts()).map((text) => text.trim());
    const starred = await entries.filter({ has: page.locator('.glyphicon-star') }).allInnerTexts();
    await page.keyboard.press('Escape');
    await expect(entries.first()).toBeHidden();

    return { texts, starred: starred.map((text) => text.trim()) };
}

/**
 * Coordinates under the pointer, from the mouse position of the footer (turned on), shown
 * in degrees, minutes and seconds. South and west are written with a leading "- ".
 */
async function pointerCoordinates(page) {
    const text = await page.locator('.ms-flex-box').filter({ has: page.locator('button:has(.glyphicon-mouse)') }).last().innerText();
    const degrees = (label) => {
        const [, sign, d, m, sec] = text.match(new RegExp(`${label}:\\s*(- ?)?(\\d+)° (\\d+)' ([\\d.]+)''`)) ?? [];
        expect(d, `${label} in "${text}"`).toBeDefined();

        return (sign ? -1 : 1) * (Number(d) + Number(m) / 60 + Number(sec) / 3600);
    };

    return { lat: degrees('Lat'), lon: degrees('Lng') };
}

/**
 * Coordinates the footer shows with the pointer at an offset in pixels from the centre of
 * the map, as texts with `digits` decimals: `[lat, lng]`. They are written when the pointer
 * moves, so it is moved again until they match.
 */
function expectPointerCoordinates(page, [dx, dy], expected, digits = 1) {
    let nudge = 0;

    return expect.poll(async() => {
        const viewport = await page.locator('.ol-viewport').boundingBox();
        nudge = 1 - nudge;
        await page.mouse.move(viewport.x + viewport.width / 2 + dx, viewport.y + viewport.height / 2 + dy + nudge);
        await page.mouse.move(viewport.x + viewport.width / 2 + dx, viewport.y + viewport.height / 2 + dy);
        const { lat, lon } = await pointerCoordinates(page);

        return [lat.toFixed(digits), lon.toFixed(digits)];
    }, { timeout: 15000 }).toEqual(expected);
}

/** A WMS background, which can be drawn in any projection: the map projection can then be changed. */
function wmsBackground() {
    return fixtureLayer({ id: 'e2e_background', title: 'E2E background', group: 'background', search: undefined });
}

/** ETRS89 as a custom geographic CRS, with its axes declared as north, east, up. */
const ETRS89 = {
    code: 'EPSG:4258',
    def: '+proj=longlat +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +no_defs +type=crs +axis=neu',
    extent: [-180, -90, 180, 90],
    worldExtent: [-180, -90, 180, 90]
};

/**
 * Reads the coordinates of the pointer in a custom geographic CRS, on a map in Web Mercator
 * and then on the map in that CRS.
 *
 * @param {object} expected `[lat, lng]` texts with one decimal: at the `centre` of the saved
 * map (42.26°N 11.23°E), `moved` 200 px right and 100 px up of it at zoom 5, and `inCustomCrs`
 * 20 px right and 10 px up of it on the map in the custom CRS
 */
async function mouseCoordinatesInCustomCrs(page, data, expected) {
    const map = await data.map({ data: mapConfig([wmsBackground(), fixtureLayer()]) });
    const mouseCrs = page.locator('#mapstore-crsselector');

    await test.step('Add the projection definition and the MousePosition and CRSSelector configurations in localConfig', async() => {
        await routeLocalConfig(page, (localConfig) => ({
            ...withPluginCfg(withPluginCfg(localConfig, 'MousePosition', {
                editCRS: true,
                showLabels: true,
                showToggle: true,
                filterAllowedCRS: ['EPSG:4258'],
                additionalCRS: { 'EPSG:3857': { label: 'WEB MERCATOR' }, 'EPSG:4326': { label: 'WGS84' }, 'EPSG:4258': { label: 'ETRS89' } },
                // a list of the instance would replace the two options above
                availableProjections: undefined
            }), 'CRSSelector', {
                availableProjections: [
                    { value: 'EPSG:4326', label: 'WGS84' },
                    { value: 'EPSG:3857', label: 'WEB MERCATOR' },
                    { value: 'EPSG:4258', label: 'Custom Geographic CRS' }
                ],
                allowedRoles: ['ADMIN', 'USER']
            }),
            projectionDefs: [...localConfig.projectionDefs ?? [], ETRS89]
        }));
        await page.goto('about:blank');
    });

    await test.step('Open a map', () => openMapViewer(page, map.id));

    await test.step('Click on Show coordinates', async() => {
        await page.locator('button:has(.glyphicon-mouse)').click();
    });

    await test.step('Check: the CRS list of the coordinates offers ETRS89, WEB MERCATOR and WGS84', async() => {
        await expect(mouseCrs.locator('option')).toHaveText(['ETRS89', 'WEB MERCATOR', 'WGS84']);
    });

    await test.step('Select ETRS89 in the CRS list of the coordinates and move the mouse over the map', async() => {
        await mouseCrs.selectOption({ label: 'ETRS89' });
        await expect(mouseCrs).toHaveValue('EPSG:4258');
    });

    await test.step(`Check: the centre of the map is at Lat ${expected.centre[0]}, Lng ${expected.centre[1]}`, () =>
        expectPointerCoordinates(page, [0, 0], expected.centre));

    await test.step(`Check: 200 px right and 100 px up of the centre is Lat ${expected.moved[0]}, Lng ${expected.moved[1]}`, () =>
        expectPointerCoordinates(page, [200, -100], expected.moved));

    await test.step('From the CRS selector click on Custom Geographic CRS', async() => {
        expect((await crsDropdownEntries(page)).texts).toEqual(['EPSG:4326 (WGS84)', 'EPSG:3857 (WEB MERCATOR)', 'EPSG:4258 (Custom Geographic CRS)']);
        // The fixture layer is requested again in the custom CRS.
        const reprojected = page.waitForResponse((response) => /\/wms\?/i.test(response.url())
            && /[CS]RS=EPSG(%3A|:)4258/i.test(response.url()));
        await page.locator('.ms-crs-select-button').click();
        await page.locator('.ms-crs-dropdown .dropdown-menu').getByText('EPSG:4258 (Custom Geographic CRS)', { exact: true }).click();
        await expect(page.locator('.ms-crs-select-button')).toHaveText('EPSG:4258');
        expect((await reprojected).ok()).toBe(true);
    });

    await test.step(`Check: the centre of the map in the custom CRS is still at Lat ${expected.centre[0]}, Lng ${expected.centre[1]}`, () =>
        expectPointerCoordinates(page, [0, 0], expected.centre));

    // The map in EPSG:4258 opens at its first resolution, 360° in 512 px.
    await test.step(`Check: 20 px right and 10 px up of the centre is Lat ${expected.inCustomCrs[0]}, Lng ${expected.inCustomCrs[1]}`, () =>
        expectPointerCoordinates(page, [20, -10], expected.inCustomCrs));
}

/** Address the CRS selector is given as its GeoServer, answered by `stubGeoServerCrs`. */
const CRS_ENDPOINT = 'http://e2e-crs.invalid/geoserver';

/**
 * EPSG:2737 as the REST interface of GeoServer describes a CRS (`/rest/crs/{id}.json`).
 * The extent is not the one of the EPSG registry: its centre, 600000 8000000, is at
 * 18.09°S 39.95°E, one degree east of the central meridian of the projection.
 */
const TETE_UTM_37S = {
    id: 'EPSG:2737',
    name: 'Tete / UTM zone 37S',
    definition: 'PROJCS["Tete / UTM zone 37S",GEOGCS["Tete",DATUM["Tete",SPHEROID["Clarke 1866",6378206.4,294.9786982138982]],'
        + 'PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],PARAMETER["latitude_of_origin",0],'
        + 'PARAMETER["central_meridian",39],PARAMETER["scale_factor",0.9996],PARAMETER["false_easting",500000],'
        + 'PARAMETER["false_northing",10000000],UNIT["metre",1],AXIS["Easting",EAST],AXIS["Northing",NORTH]]',
    bbox: { minX: 200000, minY: 7000000, maxX: 1000000, maxY: 9000000 },
    bboxWGS84: { minX: 36.1, minY: -27.1, maxX: 43.7, maxY: -9 }
};

/** Identifiers of the CRS list of the stubbed GeoServer. */
const GEOSERVER_CRS = ['EPSG:2736', 'EPSG:2737', 'EPSG:3003', 'EPSG:32737'];

/**
 * Answers the requests to the REST interface of the GeoServer at `CRS_ENDPOINT` as a
 * GeoServer that lists `GEOSERVER_CRS` does: `/rest/crs?query=` with the identifiers that
 * contain the text, `/rest/crs/EPSG:2737.json` with its definition. The GeoServer of the
 * stack is older than this interface.
 *
 * @returns {string[]} the addresses requested, filled while the page runs
 */
async function stubGeoServerCrs(page) {
    const requested = [];
    await page.route(`${CRS_ENDPOINT}/rest/crs**`, async(route) => {
        const url = new URL(route.request().url());
        requested.push(`${url.pathname}${url.search}`);
        const headers = { 'Access-Control-Allow-Origin': '*' };
        if (url.pathname.endsWith('/rest/crs')) {
            const found = GEOSERVER_CRS.filter((id) => id.includes(url.searchParams.get('query') ?? ''));
            const offset = Number(url.searchParams.get('offset') ?? 0);
            const crs = found.slice(offset, offset + Number(url.searchParams.get('limit') ?? found.length))
                .map((id) => ({ id, href: `${CRS_ENDPOINT}/rest/crs/${id}.json` }));

            return route.fulfill({ headers, json: { crs, page: { offset, limit: crs.length, returned: crs.length, total: found.length } } });
        }
        if (url.pathname.endsWith(`/rest/crs/${TETE_UTM_37S.id}.json`)) {
            return route.fulfill({ headers, json: TETE_UTM_37S });
        }

        return route.fulfill({ headers, status: 404, body: 'Not found' });
    });

    return requested;
}

/**
 * Adds a projection searched in GeoServer to a map, uses it and deletes it.
 *
 * @param {object} expected `extentCentre`: `[lat, lng]` in whole degrees of the centre of
 * the map after the zoom to the extent of the projection; `afterDelete`: the projections
 * listed in the settings once the added one is deleted
 */
async function dynamicProjection(page, data, expected) {
    const map = await data.map({ data: mapConfig([wmsBackground(), fixtureLayer()]) });
    const dialog = page.locator('#crs-available-projections-dialog');
    const rows = dialog.locator('.ms-crs-projection-item');
    const suggestions = dialog.locator('.ms-crs-popover [role="option"]');
    let requested;

    await test.step('Update the CRSSelector config on localConfig.json with the address of a GeoServer', async() => {
        requested = await stubGeoServerCrs(page);
        // The settings list the projections defined in localConfig too: the ones of the
        // instance are left out, so that the list holds the two configured here.
        await routeLocalConfig(page, (localConfig) => ({
            ...withPluginCfg(localConfig, 'CRSSelector', {
                projectionDefsEndpoint: CRS_ENDPOINT,
                allowedRoles: ['ADMIN'],
                availableProjections: [
                    { value: 'EPSG:4326', label: 'EPSG:4326' },
                    { value: 'EPSG:3857', label: 'EPSG:3857' }
                ]
            }),
            projectionDefs: []
        }));
        await page.goto('about:blank');
    });

    await test.step('Open a map', async() => {
        await openMapViewer(page, map.id);
        await expect(page.locator('.ms-crs-select-button')).toHaveText('EPSG:3857');
    });

    await test.step('From the Footer, click on Settings', async() => {
        await page.locator('.ms-crs-settings-button').click();
        await expect(dialog.getByPlaceholder('Filter configured or search GeoServer...')).toBeVisible();
        await expect(rows).toHaveText([/EPSG:4326/, /EPSG:3857/]);
    });

    await test.step('Enter a projection number like 2737', async() => {
        await dialog.getByPlaceholder('Filter configured or search GeoServer...').fill('2737');
    });

    await test.step('Check: a dropdown menu reports the 2 projections of GeoServer that match, EPSG:2737 and EPSG:32737', async() => {
        await expect(suggestions).toHaveText(['EPSG:2737', 'EPSG:32737']);
        await expect(dialog.locator('.ms-crs-popover-header')).toHaveText('From GeoServer (2 of 2)');
        expect(requested).toEqual(['/geoserver/rest/crs?query=2737&offset=0&limit=20']);
        await expect(dialog.locator('.ms-crs-projections-empty')).toHaveText('No projection in the configured list matches the filter');
    });

    await test.step('Click on it', async() => {
        await suggestions.filter({ hasText: /^EPSG:2737$/ }).click();
    });

    await test.step('Check: EPSG:2737 is now in the list, selected, and marked as added in the dropdown menu', async() => {
        await expect(rows).toHaveText([/^EPSG:2737\s*EPSG:2737$/]);
        await expect(rows).toHaveClass(/\bactive\b/);
        await expect(rows.locator('.glyphicon-trash')).toHaveCount(1);
        await expect(suggestions.filter({ hasText: /^EPSG:2737$/ }).locator('.glyphicon-ok')).toHaveCount(1);
        await expect(suggestions.filter({ hasText: 'EPSG:32737' }).locator('.glyphicon-plus')).toHaveCount(1);
        expect(requested).toEqual(['/geoserver/rest/crs?query=2737&offset=0&limit=20', '/geoserver/rest/crs/EPSG:2737.json']);
    });

    await test.step('Click on X', async() => {
        await page.locator('.settings-panel-close').click();
        await expect(dialog).toBeHidden();
    });

    await test.step('From the Footer, click on the projection. Check: the popup reports EPSG:4326, EPSG:3857 and the new EPSG:2737', async() => {
        expect(await crsDropdownEntries(page)).toEqual({ texts: ['EPSG:4326', 'EPSG:3857', 'EPSG:2737'], starred: ['EPSG:3857'] });
    });

    await test.step('Click on it', async() => {
        // The fixture layer is requested again in the new projection.
        const reprojected = page.waitForResponse((response) => /\/wms\?/i.test(response.url())
            && /[CS]RS=EPSG(%3A|:)2737/i.test(response.url()));
        await page.locator('.ms-crs-select-button').click();
        await page.locator('.ms-crs-dropdown .dropdown-menu').getByText('EPSG:2737', { exact: true }).click();
        await expect(page.locator('.ms-crs-select-button')).toHaveText('EPSG:2737');
        expect((await reprojected).ok()).toBe(true);
    });

    await test.step('Click on Zoom to the projection', async() => {
        await page.locator('.ms-crs-zoom-to-extent-button').click();
    });

    await test.step(`Check: the map is centred on the extent of the projection, at Lat ${expected.extentCentre[0]}, Lng ${expected.extentCentre[1]}`, async() => {
        await moveAwayFromTooltips(page);
        await page.locator('button:has(.glyphicon-mouse)').click();
        // The side bar covers 40 px of the map: the centre of the part left free is 20 px to the left.
        await expectPointerCoordinates(page, [-20, 0], expected.extentCentre, 0);
    });

    await test.step('From the Footer, click on Settings', async() => {
        await page.locator('.ms-crs-settings-button').click();
        await expect(rows).toHaveText([/EPSG:4326/, /EPSG:3857/, /EPSG:2737/]);
    });

    await test.step('Click on Delete button from the newly projection', async() => {
        await rows.filter({ hasText: 'EPSG:2737' }).locator('.glyphicon-trash').click();
    });

    await test.step(`Check: the list holds ${expected.afterDelete.join(', ')}`, async() => {
        await expect(rows).toHaveText(expected.afterDelete.map((crs) => new RegExp(crs)));
    });

    await test.step('Check: the map is back in EPSG:4326 and the popup of the footer lists EPSG:4326 and EPSG:3857', async() => {
        await page.locator('.settings-panel-close').click();
        await expect(page.locator('.ms-crs-select-button')).toHaveText('EPSG:4326');
        expect(await crsDropdownEntries(page)).toEqual({ texts: ['EPSG:4326', 'EPSG:3857'], starred: ['EPSG:4326'] });
    });
}

describeIfFeature('geoserverIntegration', 'Map tools', () => {
    test.beforeEach(async({ page }) => {
        test.skip(!hasFeature('geoserverDb'), 'Requires feature geoserverDb');
        await login(page);
    });

    test('Zoom in and zoom out change the zoom level', async({ page, data }) => {
        const map = await data.map({ data: mapConfig() });

        await openMapViewer(page, map.id);
        await expect(zoomSelect(page)).toHaveValue('5');

        await test.step('Zoom in', async() => {
            await page.locator('button.square-button.btn-primary:has(.glyphicon-plus)').click();
            await expect(zoomSelect(page)).toHaveValue('6');
        });

        await test.step('Zoom out', async() => {
            await page.locator('button.square-button.btn-primary:has(.glyphicon-minus)').click();
            await expect(zoomSelect(page)).toHaveValue('5');
        });
    });

    test('Go back and go forward step through the views of the map', fromGuide('navigation-toolbar.md', 'Zooming tools'), async({ page, data }) => {
        const map = await data.map({ data: mapConfig() });
        const zoomIn = page.locator('button.square-button.btn-primary:has(.glyphicon-plus)');
        const back = page.locator('button:has(.glyphicon-1-screen-backward)');
        const forward = page.locator('button:has(.glyphicon-1-screen-forward)');

        await openMapViewer(page, map.id);
        await expect(zoomSelect(page)).toHaveValue('5');
        await zoomIn.click();
        await expect(zoomSelect(page)).toHaveValue('6');
        await zoomIn.click();
        await expect(zoomSelect(page)).toHaveValue('7');

        await test.step('Check: go back returns to the previous views, one at a time', async() => {
            // The two buttons are among the ones the toolbar keeps folded.
            await page.locator('button:has(.glyphicon-option-horizontal)').click();
            await back.click();
            await expect(zoomSelect(page)).toHaveValue('6');
            await back.click();
            await expect(zoomSelect(page)).toHaveValue('5');
        });

        await test.step('Check: go forward brings the views back', async() => {
            await forward.click();
            await expect(zoomSelect(page)).toHaveValue('6');
            await forward.click();
            await expect(zoomSelect(page)).toHaveValue('7');
        });
    });

    test('Zoom to layer extent moves the viewport to the fixture features', async({ page, data }) => {
        const map = await data.map({ data: mapConfig() });

        await openMapViewer(page, map.id);
        await expect(zoomSelect(page)).toHaveValue('5');
        await openLayersDrawer(page);
        await selectLayerNode(page);

        await layerToolbarButton(page, 'zoom-to').click();

        // The fixture covers Italy only, so fitting it always zooms in past the saved level.
        await expect(zoomSelect(page)).not.toHaveValue('5', { timeout: 15000 });
    });

    test('Status bar reports the map projection and lists the available ones', fromScenario('Maps/Footer — CRS selector'), async({ page, data }) => {
        const map = await data.map({ data: mapConfig() });

        const available = await availableProjections(page);
        expect(available).toEqual(expect.arrayContaining(['EPSG:4326', 'EPSG:3857']));

        await openMapViewer(page, map.id);

        await expect(page.locator('.ms-crs-select-button')).toHaveText('EPSG:3857');
        expect(await crsDropdownEntries(page)).toEqual({ texts: available, starred: ['EPSG:3857'] });
    });

    test('The map projection can be changed from the status bar', fromScenario('Maps/Footer — CRS selector'), async({ page, data }) => {
        // The projection change is refused when the map has no background compatible with
        // it; a WMS background is available in any projection GeoServer publishes.
        const background = fixtureLayer({ id: 'e2e_background', title: 'E2E background', group: 'background', search: undefined });
        const map = await data.map({ data: mapConfig([background, fixtureLayer()]) });

        await openMapViewer(page, map.id);
        // The fixture layer is requested again in the new projection.
        const reprojected = page.waitForResponse((response) => /\/wms\?/i.test(response.url())
            && /[CS]RS=EPSG(%3A|:)4326/i.test(response.url()));

        await page.locator('.ms-crs-select-button').click();
        await page.locator('.ms-crs-dropdown .dropdown-menu').getByText('EPSG:4326', { exact: true }).click();

        await expect(page.locator('.ms-crs-select-button')).toHaveText('EPSG:4326');
        expect((await reprojected).ok()).toBe(true);
    });

    test('The projections of the dropdown and the map projection are chosen in the settings', fromScenario('Maps/Footer — CRS selector'), async({ page, data }) => {
        const background = fixtureLayer({ id: 'e2e_background', title: 'E2E background', group: 'background', search: undefined });
        const map = await data.map({ data: mapConfig([background, fixtureLayer()]) });
        const panel = page.locator('.ms-crs-projections-list');
        const row = (crs) => panel.locator('.ms-crs-projection-item').filter({ hasText: crs });
        const available = await availableProjections(page);
        const others = available.filter((crs) => crs !== 'EPSG:4326');
        expect(available).toEqual(expect.arrayContaining(['EPSG:4326', 'EPSG:3857']));

        await openMapViewer(page, map.id);

        await test.step('Click on the settings of the CRS selector: the Available projections panel opens', async() => {
            await page.locator('.ms-crs-settings-button').click();
            await expect(page.getByText('Available projections')).toBeVisible();
            await expect(panel.locator('.ms-crs-projection-item')).toHaveText((await settingsProjections(page)).map((crs) => new RegExp(crs)));
        });

        await test.step('Unselect a projection: it leaves the dropdown', async() => {
            await row('EPSG:4326').locator('input[type="checkbox"]').uncheck();
            await expect(row('EPSG:4326')).not.toHaveClass(/\bactive\b/);
            await page.locator('.settings-panel-close').click();
            expect(await crsDropdownEntries(page)).toEqual({ texts: others, starred: ['EPSG:3857'] });
        });

        await test.step('Select both projections, then the star of one of them: the star marks it', async() => {
            await page.locator('.ms-crs-settings-button').click();
            await row('EPSG:4326').locator('input[type="checkbox"]').check();
            await expect(row('EPSG:4326')).toHaveClass(/\bactive\b/);
            await expect(row('EPSG:3857')).toHaveClass(/\bactive\b/);
            await expect(row('EPSG:4326').locator('.glyphicon-star-empty')).toHaveCount(1);
            await row('EPSG:4326').locator('.glyphicon-star-empty').click();
            await expect(row('EPSG:4326').locator('.glyphicon-star')).toHaveCount(1);
            await expect(row('EPSG:3857').locator('.glyphicon-star-empty')).toHaveCount(1);
            await page.locator('.settings-panel-close').click();
        });

        await test.step('The starred projection is in the CRS selector, the dropdown lists the selected ones', async() => {
            await expect(page.locator('.ms-crs-select-button')).toHaveText('EPSG:4326');
            expect(await crsDropdownEntries(page)).toEqual({ texts: [...others, 'EPSG:4326'], starred: ['EPSG:4326'] });
        });

        await test.step('Save: the map opens again in the starred projection', async() => {
            await moveAwayFromTooltips(page);
            await page.locator(SAVE).first().click();
            await expect(page.getByText('Saved successfully')).toBeVisible({ timeout: 20000 });
            await openAppTarget(page, '#/');
            await openMapViewer(page, map.id);
            await expect(page.locator('.ms-crs-select-button')).toHaveText('EPSG:4326');
            expect(await crsDropdownEntries(page)).toEqual({ texts: [...others, 'EPSG:4326'], starred: ['EPSG:4326'] });
        });
    });

    test('A change to a saved map survives a reload', async({ page, data }) => {
        const map = await data.map({ data: mapConfig() });
        const newTitle = 'Persisted points';

        await openMapViewer(page, map.id);
        await openLayersDrawer(page);
        await selectLayerNode(page);

        await test.step('Rename the layer', async() => {
            await layerToolbarButton(page, 'wrench').click();
            await page.locator(`input.form-control[value="${FIXTURE_LAYER_TITLE}"]`).fill(newTitle);
            await expect(page.locator('.ms-node-layer').filter({ hasText: newTitle })).toBeVisible({ timeout: 15000 });
        });

        await test.step('Close the layer settings', async() => {
            // The settings panel replaces the layer toolbar, so it has to be dismissed
            // through its own close button.
            await page.locator('button.ms-close').first().click();
            await expect(page.locator(`input.form-control[value="${newTitle}"]`)).toHaveCount(0);
        });

        await test.step('Save the map', async() => {
            await moveAwayFromTooltips(page);
            // floppy-disk saves in place; floppy-open would create a copy instead.
            await page.locator('button:has(.glyphicon-floppy-disk)').first().click();
            await expect(page.getByText('Saved successfully')).toBeVisible({ timeout: 15000 });
        });

        await test.step('Reload the viewer and verify the new title is stored', async() => {
            await openMapViewer(page, map.id);
            await openLayersDrawer(page);
            await expect(page.locator('.ms-node-layer').filter({ hasText: newTitle })).toBeVisible({ timeout: 15000 });
        });
    });

    test('Details panel reports the metadata of the saved map', async({ page, data }) => {
        const map = await data.map({ data: mapConfig() });

        await openMapViewer(page, map.id);
        await page.locator('.ms-brand-navbar button:has(.glyphicon-details)').first().click();

        // The panel carries the resource metadata; the owner name also lives in the hidden
        // account menu, so it is not asserted here.
        await expect(page.getByText('Created by')).toBeVisible({ timeout: 20000 });
        await expect(page.getByText('Permissions')).toBeVisible();
        await expect(page.getByText('Advertised')).toBeVisible();
        await expect(page.getByText(map.name).first()).toBeVisible();
    });

    test('Save as copy leaves the original untouched', fromScenario('Maps/CreateDelete — Save as a map'), async({ page, api, data }) => {
        const map = await data.map({ data: mapConfig() });
        const copyName = data.name('map-copy');

        await openMapViewer(page, map.id);

        await test.step('Save as with a new name: the copy is saved, with no pending change', async() => {
            await expect(page.locator(SAVE).first()).not.toHaveClass(PENDING_DOT);
            await page.locator(SAVE_AS).first().click();
            await page.getByRole('textbox').fill(copyName);
            await page.getByRole('button', { name: /^(create|save)$/i }).click();
            await expect(page.getByText('Saved successfully')).toBeVisible({ timeout: 20000 });
            const [copy] = await api.findResources('MAP', copyName);
            expect(copy, `copy ${copyName} not found through the API`).toBeTruthy();
            data.track({ id: copy.id, name: copyName, category: 'MAP' });
            await expect(page.locator('.ms-brand-navbar')).toContainText(copyName);
            await expect(page.locator(SAVE).first()).not.toHaveClass(PENDING_DOT);
            await expect(page.locator(SAVE_AS).first()).not.toHaveClass(PENDING_DOT);
        });

        await test.step('Go back to the homepage and search it: the copy is listed, and so is the original', async() => {
            await expect(await searchCards(page, copyName)).toHaveCount(1);
            await expect(await searchCards(page, map.name)).toHaveCount(1);
        });
    });

    test('Map can be deleted from the viewer toolbar', fromScenario('Maps/CreateDelete — Delete a Map (@GH-11435)'), async({ page, api, data }) => {
        const map = await data.map({ data: mapConfig() });

        await openMapViewer(page, map.id);
        await page.locator('.ms-brand-navbar button:has(.glyphicon-trash)').first().click();

        await test.step('Confirm the deletion', async() => {
            await page.getByRole('button', { name: /^(delete|yes)$/i }).last().click();
            await expect.poll(async() => (await api.findResources('MAP', map.name)).length, { timeout: 20000 })
                .toBe(0);
        });

        // A prompt about unsaved changes would hold the viewer open.
        await test.step('The viewer is left for the homepage', async() => {
            await expect(page).toHaveURL(homeUrlPattern(), { timeout: 20000 });
            await expect(page.getByRole('button', { name: 'Add Resource' })).toBeVisible({ timeout: 20000 });
        });
    });

    test('The scale chosen in the footer follows a projection change', fromScenario(
        'Maps/Footer — Scale selector (@GH-10768)',
        'Maps/Footer — Scale and Zoom handling on projection change'
    ), async({ page, data }) => {
        const background = fixtureLayer({ id: 'e2e_background', title: 'E2E background', group: 'background', search: undefined });
        const map = await data.map({ data: mapConfig([background, fixtureLayer()]) });
        const scale = page.getByRole('combobox', { name: 'Scale:' });
        const denominator = (text) => Number(text.replace(/^1 : /, ''));

        await openMapViewer(page, map.id);

        await test.step('Click on Show coordinates: the coordinates under the pointer are shown', async() => {
            await page.locator('button:has(.glyphicon-mouse)').click();
            const viewport = await page.locator('.ol-viewport').boundingBox();
            // The saved view is centred on 11.23°E 42.26°N.
            let nudge = 0;
            await expect.poll(async() => {
                nudge = 1 - nudge;
                await page.mouse.move(viewport.x + viewport.width / 2 + nudge, viewport.y + viewport.height / 2);
                const { lat, lon } = await pointerCoordinates(page);

                return [lon.toFixed(1), lat.toFixed(1)];
            }, { timeout: 15000 }).toEqual(['11.2', '42.3']);
        });

        let scaleIn3857;
        await test.step('Select a scale', async() => {
            await scale.selectOption('7');
            await expect(scale).toHaveValue('7');
            scaleIn3857 = denominator(await scale.locator('option:checked').innerText());
            expect(scaleIn3857).toBe(4622334);
        });

        await test.step('Select EPSG:4326: the scale box keeps the nearest scale of the new projection', async() => {
            await page.locator('.ms-crs-select-button').click();
            await page.locator('.ms-crs-dropdown .dropdown-menu').getByText('EPSG:4326', { exact: true }).click();
            await expect(page.locator('.ms-crs-select-button')).toHaveText('EPSG:4326');
            // The scales of the selector are those of the new projection.
            await expect.poll(async() => denominator(await scale.locator('option').first().innerText())).not.toBe(591658711);
            const scales = (await scale.locator('option').allInnerTexts()).map(denominator);
            const nearest = scales.reduce((best, value) => Math.abs(value - scaleIn3857) < Math.abs(best - scaleIn3857) ? value : best);
            await expect.poll(async() => denominator(await scale.locator('option:checked').innerText())).toBe(nearest);
            expect(nearest).toBe(4617159);
        });
    });

    test('A projection configured without its definition is reported by the CRS selector', fromScenario('Maps/Footer — Custom resolutions configured on the CRSSelector'), async({ page, data }) => {
        const map = await data.map({ data: mapConfig() });
        const warning = page.locator('.ms-crs-unregistered-warning-button');

        await test.step('With the default configuration no warning is shown', async() => {
            await openMapViewer(page, map.id);
            await expect(page.locator('.ms-crs-select-button')).toHaveText('EPSG:3857');
            await expect(warning).toHaveCount(0);
        });

        await test.step('Configure EPSG:3003, with custom resolutions and no proj4 definition, and open the map', async() => {
            // Resolutions of the scenario, halved at each level from 2366.98 m.
            const resolutions = Array.from({ length: 24 }, (_, level) => 2366.978752455357 / 2 ** level);
            await routeLocalConfig(page, (localConfig) => withPluginCfg(localConfig, 'CRSSelector', {
                availableProjections: [
                    { value: 'EPSG:4326', label: 'EPSG:4326' },
                    { value: 'EPSG:3857', label: 'EPSG:3857' },
                    { value: 'EPSG:3003', label: 'EPSG:3003' }
                ],
                customResolutions: { 'EPSG:3003': resolutions }
            }));
            await page.goto('about:blank');
            await openMapViewer(page, map.id);
        });

        await test.step('A warning icon is on the CRS selector, and its tooltip names the projection', async() => {
            await expect(warning).toBeVisible();
            // A tooltip shows only when the pointer enters the icon.
            await expect(async() => {
                await moveAwayFromTooltips(page);
                await warning.hover();
                await expect(page.getByRole('tooltip')).toHaveText('The following projections were configured but not available: EPSG:3003', { timeout: 2000 });
            }).toPass({ timeout: 15000 });
            expect((await crsDropdownEntries(page)).texts).toEqual(['EPSG:4326', 'EPSG:3857']);
        });
    });

    test('The scale box offers the scales configured for new maps', testDetails(fromScenario('Maps/Footer — ScaleBox with custom scales'), READ_ONLY), async({ page }) => {
        const scales = [500, 1000, 2500, 5000, 10000, 25000, 50000, 100000];
        const scale = page.getByRole('combobox', { name: 'Scale:' });

        await test.step('Add the scales to the view options of new.json and open a new map', async() => {
            await page.route('**/configs/new.json*', async(route) => {
                const response = await route.fetch();
                const config = await response.json();
                config.map.mapOptions = { ...config.map.mapOptions, view: { ...config.map.mapOptions?.view, scales } };
                await route.fulfill({ response, json: config });
            });
            await openAppTarget(page, '#/viewer/new');
            await expect(page.locator('.ms-drawer-menu-button')).toBeVisible({ timeout: 30000 });
        });

        await test.step('The scale box lists exactly the configured scales', async() => {
            await expect(scale.locator('option')).toHaveText(scales.map((value) => `1 : ${value}`));
        });
    });

    test('Mouse coordinates follow the pointer in a custom geographic CRS', fromScenario('Maps/Footer — Mouse Coordinates for custom CRS'), ({ page, data }) =>
        mouseCoordinatesInCustomCrs(page, data, { centre: ['42.3', '11.2'], moved: ['45.4', '20.0'], inCustomCrs: ['49.3', '25.3'] }));

    test.fail('Counter-check: Mouse coordinates in a custom geographic CRS with latitude and longitude swapped', COUNTER_CHECK, ({ page, data }) =>
        mouseCoordinatesInCustomCrs(page, data, { centre: ['11.2', '42.3'], moved: ['45.4', '20.0'], inCustomCrs: ['49.3', '25.3'] }));

    test('Dynamic projection: a projection searched in GeoServer is added to the map, used and deleted', fromScenario('Maps/Footer — Dynamic Projection Definitions'), ({ page, data }) =>
        dynamicProjection(page, data, { extentCentre: ['-18', '40'], afterDelete: ['EPSG:4326', 'EPSG:3857'] }));

    test.fail('Counter-check: Dynamic projection deleted together with EPSG:3857', COUNTER_CHECK, ({ page, data }) =>
        dynamicProjection(page, data, { extentCentre: ['-18', '40'], afterDelete: ['EPSG:4326'] }));
});

/** Where the browser says the device is: Pisa. */
const DEVICE_POSITION = { latitude: 43.7228, longitude: 10.4017, accuracy: 20 };

/** Fill of the position marker (utils/openlayers/OlLocate.js). */
const POSITION_MARKER = '#2a93ee';

/** Position markers drawn on the map, with their centres in pixels of the map. */
async function positionMarkers(page) {
    return findShapes(await page.locator('.ol-viewport').screenshot(), POSITION_MARKER, { tolerance: 25, minSize: 20 });
}

/**
 * Shows and hides the position of the device on a map.
 *
 * @param {{latitude: number, longitude: number}} expected where the marker is expected
 */
async function showMyPosition(page, data, expected) {
    const map = await data.map({ data: mapConfig([]) });
    const button = page.locator('#locate-btn');
    const tooltip = page.locator('#locate-tooltip');
    // A tooltip shows only when the pointer enters the button.
    const expectTooltip = (text) => expect(async() => {
        await moveAwayFromTooltips(page);
        await button.hover();
        await expect(tooltip).toHaveText(text, { timeout: 2000 });
    }).toPass({ timeout: 15000 });

    await test.step('Open a MapStore and login as admin', () => login(page));

    await test.step('Select a map', async() => {
        await openMapViewer(page, map.id);
        await expect(zoomSelect(page)).toHaveValue('5');
        await expect(button).toHaveClass(/btn-primary/);
        await expectTooltip('Show my position');
        expect(await positionMarkers(page)).toHaveLength(0);
    });

    await test.step('Click on My position on Side bar toolbar', async() => {
        await button.click();
    });

    await test.step('Check: the button is on and offers "Stop showing my position"', async() => {
        await expect(button).toHaveClass(/btn-success/, { timeout: 15000 });
        await expectTooltip('Stop showing my position');
        await moveAwayFromTooltips(page);
    });

    let marker;
    await test.step('Check: the map is at zoom 18 with one position marker, at its centre', async() => {
        await expect(zoomSelect(page)).toHaveValue('18');
        await expect.poll(async() => (await positionMarkers(page)).length, { timeout: 15000 }).toBe(1);
        [marker] = await positionMarkers(page);
        const { width, height } = await page.locator('.ol-viewport').boundingBox();
        expect(Math.abs(marker.x - width / 2)).toBeLessThanOrEqual(2);
        expect(Math.abs(marker.y - height / 2)).toBeLessThanOrEqual(2);
    });

    await test.step(`Check: the marker is at ${expected.latitude}°N ${expected.longitude}°E`, async() => {
        await page.locator('button:has(.glyphicon-mouse)').click();
        const viewport = await page.locator('.ol-viewport').boundingBox();
        // The coordinates are written when the pointer moves.
        let nudge = 0;
        await expect.poll(async() => {
            nudge = 1 - nudge;
            await page.mouse.move(viewport.x + marker.x + nudge, viewport.y + marker.y);
            const { lat, lon } = await pointerCoordinates(page);

            return [lat.toFixed(3), lon.toFixed(3)];
        }, { timeout: 15000 }).toEqual([expected.latitude.toFixed(3), expected.longitude.toFixed(3)]);
    });

    await test.step('Click on My position on Side bar toolbar again', async() => {
        await button.click();
    });

    await test.step('Check: the button is off and no position marker is on the map', async() => {
        await expect(button).toHaveClass(/btn-primary/);
        await expectTooltip('Show my position');
        await moveAwayFromTooltips(page);
        await expect.poll(async() => (await positionMarkers(page)).length).toBe(0);
        await expect(zoomSelect(page)).toHaveValue('18');
    });
}

test.describe('My position', () => {
    test.use({ geolocation: DEVICE_POSITION, permissions: ['geolocation'] });

    test('Show my position marks where the device is and hides it again', fromScenario('Maps/Options/Position — Show my position'), ({ page, data }) =>
        showMyPosition(page, data, DEVICE_POSITION));

    test.fail('Counter-check: Show my position marks Rome while the device is in Pisa', COUNTER_CHECK, ({ page, data }) =>
        showMyPosition(page, data, { latitude: 41.9028, longitude: 12.4964 }));
});
