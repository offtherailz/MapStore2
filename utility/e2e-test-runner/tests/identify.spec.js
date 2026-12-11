import { test, expect, describeIfFeature, fromScenario, fromGuide } from './fixtures.js';
import { hasFeature, getServiceUrl } from './config.js';
import { login } from './helpers/auth.js';
import { openAppTarget } from './helpers/navigation.js';
import {
    fixtureLayer,
    mapConfig,
    openMapViewer,
    openLayersDrawer,
    selectLayerNode,
    layerToolbarButton,
    FIXTURE_LAYER_NAME
} from './helpers/map.js';
import { contextPayload, viewerContextPayload } from './helpers/content.js';

/** Rome, the first city of the PostGIS fixture: the maps of this suite are centred on it. */
const ROME = { x: 12.4964, y: 41.9028 };

function romeMap(layers, groups) {
    const config = mapConfig(layers);
    config.map.center = { ...ROME, crs: 'EPSG:4326' };
    config.map.zoom = 10;
    if (groups) {
        config.map.groups = groups;
    }

    return config;
}

const background = () => fixtureLayer({ id: 'e2e_background', title: 'E2E background', group: 'background', search: undefined, visibility: false });

async function center(page) {
    const box = await page.locator('.ol-viewport').boundingBox();

    return [box.x + box.width / 2, box.y + box.height / 2];
}

/** Identify panel; it carries `identify-active` while it is open. */
const identifyPanel = (page) => page.locator('#identify-container');

/** Clicks the centre of the map, on Rome, and returns the GetFeatureInfo response, if any. */
async function identifyCenter(page) {
    const response = page.waitForResponse((r) => /request=GetFeatureInfo/i.test(r.url()) || /GetFeature/i.test(r.url()), { timeout: 15000 })
        .catch(() => null);
    await page.mouse.click(...await center(page));

    return response;
}

describeIfFeature('geoserverIntegration', 'Identify', () => {
    test.beforeEach(async({ page }) => {
        test.skip(!hasFeature('geoserverDb'), 'Requires feature geoserverDb');
        await login(page);
    });

    test('Identify opens on a feature and ignores the layers of a hidden group', fromScenario('Maps/Options/Get_Feature_Info — View GFI (@GH-10632)'), async({ page, data }) => {
        const map = await data.map({ data: romeMap([background(), fixtureLayer({ group: 'e2e_group' })], [{ id: 'e2e_group', title: 'E2E group', expanded: true }]) });

        await test.step('Click a feature: the identify panel opens on it', async() => {
            await openMapViewer(page, map.id);
            await identifyCenter(page);
            await expect(identifyPanel(page)).toHaveClass(/identify-active/, { timeout: 20000 });
            await expect(identifyPanel(page).getByText('Roma').first()).toBeVisible({ timeout: 20000 });
        });

        await test.step('Hide the group of the layer in the table of contents', async() => {
            await openLayersDrawer(page);
            const groupCheck = page.locator('.ms-node-group').filter({ hasText: 'E2E group' }).first().locator('.ms-visibility-check').first();
            await groupCheck.click();
            await expect(groupCheck).not.toHaveClass(/active/);
        });

        await test.step('Click the same point: the identify panel does not open', async() => {
            // The layer of the hidden group is skipped: with no layer to query, the panel closes.
            await page.mouse.click(...await center(page));
            await expect(identifyPanel(page)).not.toHaveClass(/identify-active/, { timeout: 10000 });
            await expect(page.getByText('Roma')).toHaveCount(0);
        });
    });

    /** Opens the Feature Info tab of the settings of the fixture layer: the tabs carry only a glyph. */
    const openFeatureInfoSettings = async(page) => {
        await openLayersDrawer(page);
        await selectLayerNode(page);
        await layerToolbarButton(page, 'wrench').click();
        await page.locator('a:has(.glyphicon-map-marker)').filter({ visible: true }).first().click();
    };
    /** Closes the settings and the layers drawer, which covers the left part of the map. */
    const closeSettings = async(page) => {
        await page.locator('.ms-close:has(.glyphicon-1-close)').filter({ visible: true }).first().click();
        const firstNode = page.locator('.ms-node').first();
        const nodeX = async() => (await firstNode.boundingBox())?.x ?? -1;
        // The drawer is closed once the panel of the settings has left it.
        await expect(async() => {
            if (await nodeX() >= 0) {
                await page.getByRole('navigation').locator('button:has(.glyphicon-1-close)').first().click({ timeout: 2000 });
            }
            expect(await nodeX()).toBeLessThan(0);
        }).toPass({ timeout: 20000 });
    };

    test('A layer with identify disabled is not queried', fromGuide('layer-settings.md', 'Feature Info Form'), async({ page, data }) => {
        const map = await data.map({ data: romeMap([background(), fixtureLayer()]) });
        const queries = [];
        page.on('request', (request) => /request=GetFeatureInfo/i.test(request.url()) && queries.push(request.url()));

        await openMapViewer(page, map.id);
        await identifyCenter(page);
        await expect(identifyPanel(page).getByText('Roma').first()).toBeVisible({ timeout: 20000 });
        expect(queries).toHaveLength(1);

        await test.step('Tick "Disable Identify" in the settings of the layer', async() => {
            await openFeatureInfoSettings(page);
            await page.getByText('Disable Identify', { exact: true }).click();
            await closeSettings(page);
        });

        await test.step('Check: a click on the same feature sends no request and shows nothing', async() => {
            const [x, y] = await center(page);
            // Nothing lies over the map where the click goes.
            expect(await page.evaluate((point) => !!document.elementFromPoint(...point)?.closest('.ol-viewport'), [x, y])).toBe(true);
            // A request would leave within moments of the click: none does in five seconds.
            const queried = page.waitForRequest((request) => /request=GetFeatureInfo/i.test(request.url()), { timeout: 5000 }).then(() => true, () => false);
            await page.mouse.click(x, y);
            expect(await queried).toBe(false);
            await expect(identifyPanel(page)).not.toHaveClass(/identify-active/);
            await expect(page.getByText('Roma')).toHaveCount(0);
            expect(queries).toHaveLength(1);
        });
    });

    test('The feature count and the buffer of a layer are sent with the identify request', fromGuide('layer-settings.md', 'Feature count and Buffer'), async({ page, data }) => {
        const map = await data.map({ data: romeMap([background(), fixtureLayer()]) });

        await openMapViewer(page, map.id);
        await test.step('Set feature count 3 and buffer 20 in the settings of the layer', async() => {
            await openFeatureInfoSettings(page);
            const field = (label) => page.getByText(label, { exact: true }).locator('xpath=following::input[1]');
            await field('Feature count').fill('3');
            await field('Buffer (px)').fill('20');
            await closeSettings(page);
        });

        await test.step('Check: the request of a click carries both', async() => {
            const response = await identifyCenter(page);
            const params = new URL(response.url()).searchParams;
            const param = (name) => params.get(name) ?? params.get(name.toLowerCase());
            expect(param('FEATURE_COUNT')).toBe('3');
            expect(param('BUFFER')).toBe('20');
            await expect(identifyPanel(page).getByText('Roma').first()).toBeVisible({ timeout: 20000 });
        });
    });

    test('Identify names the layer of an imported vector file', fromScenario('Maps/Options/Get_Feature_Info — View GFI for imported layer (@GH-9625)'), async({ page, data }) => {
        const map = await data.map({ data: romeMap([background()]) });
        const geojson = {
            type: 'FeatureCollection',
            features: [{ type: 'Feature', properties: { name: 'E2E imported point' }, geometry: { type: 'Point', coordinates: [ROME.x, ROME.y] } }]
        };

        await test.step('Import a vector file in a new map', async() => {
            await openMapViewer(page, map.id);
            await page.locator('button:has(.glyphicon-upload)').first().click();
            await page.locator('input[type="file"]').setInputFiles({ name: 'e2e_identified.geojson', mimeType: 'application/geo+json', buffer: Buffer.from(JSON.stringify(geojson)) });
            const styleDialog = page.locator('[role="dialog"]').filter({ hasText: 'Add local vector files' });
            // The map stays on Rome, where the imported point is: the checkbox has no name of its own.
            const zoomOnFiles = styleDialog.getByText('Zoom on the vector files').locator('xpath=preceding::input[@type="checkbox"][1]');
            await zoomOnFiles.uncheck();
            await expect(zoomOnFiles).not.toBeChecked();
            await styleDialog.getByRole('button', { name: 'Finish' }).click();
        });

        await test.step('Click its feature: the identify panel names the layer', async() => {
            await page.mouse.click(...await center(page));
            await expect(identifyPanel(page)).toHaveClass(/identify-active/, { timeout: 20000 });
            // The layer selector of the panel names the layer of the result.
            await expect(identifyPanel(page).locator('#identify-layer-select .Select-value-label')).toHaveText('e2e_identified.geojson');
            await expect(identifyPanel(page).getByText('E2E imported point')).toBeVisible();
        });
    });

    test('A WFS layer is identified in HTML when set so', fromScenario('Maps/Options/Get_Feature_Info — HTML response for WFS layer (@GH-10233)'), async({ page, data }) => {
        const wfs = {
            id: 'e2e_wfs',
            type: 'wfs',
            url: `${getServiceUrl('geoserver')}/wfs`,
            name: FIXTURE_LAYER_NAME,
            title: 'E2E WFS layer',
            visibility: true,
            // HTML is offered for WFS layers only when the service declares it.
            infoFormats: ['text/html', 'application/json']
        };
        const map = await data.map({ data: romeMap([background(), wfs]) });

        await test.step('Set the identify view of the WFS layer to HTML in its settings', async() => {
            await openMapViewer(page, map.id);
            await openLayersDrawer(page);
            await selectLayerNode(page, 'E2E WFS layer');
            await layerToolbarButton(page, 'wrench').click();
            // The settings tabs carry only a glyph: the feature info one is the marker.
            await page.locator('a:has(.glyphicon-map-marker)').filter({ visible: true }).first().click();
            await page.getByRole('button', { name: 'Add new identify view' }).click();
            await page.locator('.ms-feature-info-views .Select-arrow-zone').click();
            await page.locator('.Select-option').filter({ hasText: 'HTML' }).click();
            await expect(page.locator('.ms-feature-info-views .Select-value-label')).toHaveText(/HTML/);
            await page.locator('.ms-close:has(.glyphicon-1-close)').filter({ visible: true }).first().click();
        });

        await test.step('Click the layer on the map: the panel shows the HTML answer', async() => {
            // The local GeoServer has no HTML output for WFS: the HTML GetFeature is answered
            // here with a table, as a GeoServer with that output would.
            await page.route((url) => /request=GetFeature\b/i.test(url.search) && /outputFormat=text%2Fhtml/i.test(url.search), (route) =>
                route.fulfill({ contentType: 'text/html', body: '<html><body><table><tr><th>name</th></tr><tr><td>E2E HTML Roma</td></tr></table></body></html>' }));
            const request = page.waitForRequest((r) => /request=GetFeature/i.test(r.url()) && /outputFormat=text%2Fhtml/i.test(r.url()));
            await page.mouse.click(...await center(page));
            await request;
            await expect(identifyPanel(page)).toHaveClass(/identify-active/, { timeout: 20000 });
            await expect(identifyPanel(page).getByRole('cell', { name: 'E2E HTML Roma' })).toBeVisible();
            await expect(identifyPanel(page).getByRole('columnheader', { name: 'name' })).toBeVisible();
        });
    });

    test('The coordinate format chosen in identify does not change the shared link', fromScenario('Maps/Options/Get_Feature_Info — Coordinate system in the GFI and Share tool (@GH-11777)'), async({ page, data }) => {
        const map = await data.map({ data: romeMap([background(), fixtureLayer()]) });

        await test.step('Click a feature and show its coordinates in the aeronautical format', async() => {
            await openMapViewer(page, map.id);
            await identifyCenter(page);
            await expect(identifyPanel(page).getByText('Roma').first()).toBeVisible({ timeout: 20000 });
            // The coordinate editor of the identify panel has its own format menu.
            await page.locator('button:has(.glyphicon-search-coords)').first().click();
            // The editor renders again while the identify results arrive, closing its menu:
            // the menu is opened again until the format is taken.
            await expect(async() => {
                await page.getByText('Lat', { exact: true }).locator('xpath=ancestor::*[.//*[contains(@class,"glyphicon-cog")]][1]')
                    .locator('.glyphicon-cog').first().click();
                await page.getByRole('menuitem', { name: 'Aeronautical' }).click({ timeout: 2000 });
            }).toPass({ timeout: 20000 });
            await expect(identifyPanel(page).locator('.coordinateRow')).toHaveClass(/aeronautical/);
            await expect(identifyPanel(page).getByPlaceholder('d', { exact: true })).toHaveCount(2);
        });

        await test.step('Close the identify panel', async() => {
            await identifyPanel(page).locator('.ms-close:has(.glyphicon-1-close)').click();
            await expect(identifyPanel(page)).not.toHaveClass(/identify-active/);
        });

        await test.step('Open Share with center and zoom: the coordinates are decimal', async() => {
            await page.locator('button:has(.glyphicon-share-alt)').first().click();
            const share = page.locator('[role="dialog"]').filter({ has: page.getByRole('tab', { name: 'Embed' }) }).last();
            await share.getByRole('tab', { name: 'Link', exact: true }).click();
            await share.getByRole('checkbox', { name: 'Add center and zoom to sharing link' }).check();
            const editor = share.locator('#share-container .coordinateRow');
            await expect(editor).toHaveClass(/decimal/);
            await expect(editor.getByPlaceholder('d', { exact: true })).toHaveCount(0);
            // Decimal degrees of the map centre, near Rome.
            expect(Number(await editor.getByPlaceholder('lat').inputValue())).toBeCloseTo(ROME.y, 1);
            expect(Number(await editor.getByPlaceholder('lon').inputValue())).toBeCloseTo(ROME.x, 1);
            await editor.locator('button:has(.glyphicon-cog)').click();
            await expect(editor.locator('li.active [role="menuitem"]')).toHaveText('Decimal');
            const link = await share.getByRole('tabpanel', { name: 'Link', exact: true }).getByRole('textbox').inputValue();
            // The link keeps decimal degrees whatever the format shown in identify.
            expect(link).toMatch(/center=[-\d.]+,[-\d.]+/);
        });
    });

    test('A context can highlight identified features by default', fromScenario('Maps/Options/Get_Feature_Info — GFI - MapInfo highlight by default (@GH-9825)'), async({ page, data }) => {
        const payload = contextPayload({
            layers: [background(), fixtureLayer()],
            plugins: [{ name: 'Identify', cfg: { showHighlightFeatureButton: true, highlightEnabledFromTheStart: true } }]
        });
        payload.mapConfig.map.center = { ...ROME, crs: 'EPSG:4326' };
        payload.mapConfig.map.zoom = 10;
        const context = await data.context({ data: payload });

        await openAppTarget(page, `#/context/${context.name}`);
        await expect(page.locator('.ol-viewport')).toBeVisible({ timeout: 30000 });
        await page.mouse.click(...await center(page));
        await expect(page.getByText('Lat: 41.903').first()).toBeVisible({ timeout: 20000 });
        const highlight = page.locator('button:has(.glyphicon-map-filter)').filter({ visible: true }).first();
        await expect(highlight).toHaveClass(/btn-success/);
    });

    test('Hover identify shows a popup on features only', fromScenario('Maps/Options/Get_Feature_Info — Disable identify popup in case of no results (@GH-10545)'), async({ page, data }) => {
        const payload = await viewerContextPayload(page, {
            layers: [background(), fixtureLayer()],
            cfg: { Identify: { hidePopupIfNoResults: true } }
        });
        payload.mapConfig.map.center = { ...ROME, crs: 'EPSG:4326' };
        payload.mapConfig.map.zoom = 10;
        const context = await data.context({ data: payload });

        await openAppTarget(page, `#/context/${context.name}`);
        await expect(page.locator('.ol-viewport')).toBeVisible({ timeout: 30000 });
        await page.locator('button.btn-tray:has(.glyphicon-cog)').click();
        await page.locator('select').filter({ has: page.locator('option', { hasText: 'Hover' }) }).selectOption('hover');
        await page.getByText('Map settings').locator('xpath=ancestor::*[.//*[contains(@class,"glyphicon-1-close")]][1]')
            .locator('.glyphicon-1-close').first().click();

        const [x, y] = await center(page);
        await page.mouse.move(x - 40, y);
        await page.mouse.move(x, y, { steps: 5 });
        await expect(page.locator('.ms-map-popup').filter({ hasText: 'Roma' })).toBeVisible({ timeout: 20000 });

        // Away from the features the answer is empty: once it is back, no popup shows.
        const empty = page.waitForResponse((r) => /request=GetFeatureInfo/i.test(r.url()));
        await page.mouse.move(x - 250, y + 150, { steps: 5 });
        await (await empty).finished();
        // The popup stays in the page, empty and hidden.
        await expect(page.locator('.ms-map-popup').filter({ visible: true })).toHaveCount(0);
        await expect(page.getByText(/There is no information available/)).toHaveCount(0);
    });

    test('A feature is identified in a copy of the world, outside the projection extent', fromScenario('Maps/Options/Get_Feature_Info — Identify outside the projection extent'), async({ page, data }) => {
        // Rome one world east: the map wraps the world and the click lies beyond the extent.
        const config = romeMap([background(), fixtureLayer()]);
        config.map.center = { x: ROME.x + 360, y: ROME.y, crs: 'EPSG:4326' };
        const map = await data.map({ data: config });

        await openMapViewer(page, map.id);
        await identifyCenter(page);
        await expect(page.getByText('Roma').first()).toBeVisible({ timeout: 20000 });
    });
});

