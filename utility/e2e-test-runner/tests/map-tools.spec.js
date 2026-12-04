import { test, expect, describeIfFeature, fromScenario, COUNTER_CHECK } from './fixtures.js';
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
 * in degrees, minutes and seconds.
 */
async function pointerCoordinates(page) {
    const text = await page.locator('.ms-flex-box').filter({ has: page.locator('button:has(.glyphicon-mouse)') }).last().innerText();
    const degrees = (label) => {
        const [, d, m, sec] = text.match(new RegExp(`${label}:\\s*(-?\\d+)° (\\d+)' ([\\d.]+)''`)) ?? [];
        expect(d, `${label} in "${text}"`).toBeDefined();

        return Number(d) + Number(m) / 60 + Number(sec) / 3600;
    };

    return { lat: degrees('Lat'), lon: degrees('Lng') };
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

    test('The scale box offers the scales configured for new maps', fromScenario('Maps/Footer — ScaleBox with custom scales'), async({ page }) => {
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
