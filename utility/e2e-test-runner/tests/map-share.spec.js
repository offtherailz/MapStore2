import { test, expect, describeIfFeature, fromScenario } from './fixtures.js';
import { hasFeature } from './config.js';
import { login } from './helpers/auth.js';
import { fixtureLayer, fixtureTableLayer, mapConfig, openMapViewer, FIXTURE_LAYER_NAME, FIXTURE_LAYER_TITLE } from './helpers/map.js';

/** Rome, the first city of the PostGIS fixture. */
const ROME = { lon: 12.4964, lat: 41.9028 };

/**
 * Map centred on Rome at zoom 10, with the fixture points over another table of the
 * fixture as background, so the requests of the two layers tell apart.
 */
function romeMap() {
    const background = fixtureTableLayer('e2e_areas', { id: 'e2e_background', title: 'E2E background', group: 'background', search: undefined });
    const config = mapConfig([background, fixtureLayer()]);
    config.map.center = { x: ROME.lon, y: ROME.lat, crs: 'EPSG:4326' };
    config.map.zoom = 10;

    return config;
}

/**
 * Waits for an image of the fixture points drawn by GeoServer, requested by the page or by
 * any frame in it.
 */
function fixtureLayerDrawn(page) {
    return page.waitForResponse((response) => /\/wms\?/i.test(response.url())
        && /REQUEST=GetMap/i.test(response.url())
        && new URL(response.url()).searchParams.get('LAYERS') === FIXTURE_LAYER_NAME
        && response.status() === 200
        && /^image\//.test(response.headers()['content-type'] ?? ''), { timeout: 30000 });
}

async function openShare(page) {
    await page.locator('button:has(.glyphicon-share-alt)').first().click();
    const dialog = page.locator('[role="dialog"]').filter({ has: page.getByRole('tab', { name: 'Permalink' }) }).last();
    await expect(dialog).toBeVisible();

    return dialog;
}

/**
 * Presses the copy button of the open tab and reads the clipboard back, as a user
 * pasting the link somewhere else does.
 */
async function copyFrom(dialog, tab) {
    const page = dialog.page();
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.evaluate(() => navigator.clipboard.writeText(''));
    await dialog.getByRole('tabpanel', { name: tab, exact: true }).locator('button:has(.glyphicon-copy)').first().click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).not.toBe('');

    return page.evaluate(() => navigator.clipboard.readText());
}

/** Copies the direct link of the map, checking it is the one shown in the text box. */
async function shareLink(dialog) {
    // The dialog reopens on the tab used last.
    await dialog.getByRole('tab', { name: 'Link', exact: true }).click();
    const input = dialog.getByRole('tabpanel', { name: 'Link', exact: true }).getByRole('textbox');
    await expect(input).toHaveValue(/#\/viewer\/\d+/);
    const link = await copyFrom(dialog, 'Link');
    expect(link, 'copied link').toBe(await input.inputValue());

    return link;
}

/** Copies the embed code of the map, checking it is the code shown in the tab. */
async function embedCode(dialog) {
    await dialog.getByRole('tab', { name: 'Embed' }).click();
    const code = dialog.locator('pre').filter({ hasText: '<iframe' }).first();
    await expect(code).toBeVisible();
    const copied = await copyFrom(dialog, 'Embed');
    expect(copied, 'copied embed code').toMatch(/^<iframe/);
    expect(copied.trim()).toBe((await code.innerText()).trim());

    return copied;
}

/**
 * A page of another site embedding the code, as the external site would.
 *
 * @param {object} [options]
 * @param {boolean} [options.waitDrawn] also wait for the fixture points drawn in the page
 * @returns {Promise<{host: import('@playwright/test').Page, drawn: Promise}>}
 */
async function hostEmbed(page, code, { waitDrawn = false } = {}) {
    const host = await page.context().newPage();
    const drawn = waitDrawn ? fixtureLayerDrawn(host) : Promise.resolve();
    await host.setContent(`<!DOCTYPE html><html><body style="margin:0">${code}</body></html>`);

    return { host, drawn };
}

/**
 * Camera of the 3D viewer of a page or of a frame, in degrees and metres. The CesiumMap
 * component keeps the Cesium viewer as its `map`; it is reached through the React instance
 * of its container.
 *
 * @param {import('@playwright/test').Page|import('@playwright/test').FrameLocator} scope
 * @returns {Promise<{longitude: number, latitude: number, height: number, heading: number, pitch: number, roll: number}>}
 */
function camera3D(scope) {
    return scope.locator('#map').evaluate((container) => {
        const key = Object.keys(container).find((name) => /^__react(InternalInstance|Fiber)\$/.test(name));
        let instance = container[key];
        while (instance && !instance.stateNode?.map?.scene) {
            instance = instance.return;
        }
        const { camera } = instance.stateNode.map.scene;
        // Rounded to hundredths; adding 0 turns -0 into 0.
        const degrees = (radians) => Math.round(radians * 18000 / Math.PI) / 100 + 0;
        const { longitude, latitude, height } = camera.positionCartographic;

        return {
            longitude: degrees(longitude),
            latitude: degrees(latitude),
            height: Math.round(height),
            heading: degrees(camera.heading),
            pitch: degrees(camera.pitch),
            roll: degrees(camera.roll)
        };
    });
}

/**
 * Clicks the centre of the map, where the views of these tests put Rome, and checks the
 * identify panel shows Roma at the clicked point. The click is on the feature only because the view is centred on it.
 */
async function identifyCenter(page, scope = page, { coordinates = true } = {}) {
    const viewport = scope.locator('.ol-viewport').first();
    await expect(viewport).toBeVisible({ timeout: 30000 });
    const box = await viewport.boundingBox();
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    // The fixture layer answers GetFeatureInfo as plain text, one "attribute = value" per line.
    await expect(scope.getByText(/Results for FeatureType 'http:\/\/e2e:e2e_points'[\s\S]*\bname = Roma\b/)).toBeVisible({ timeout: 20000 });
    // The embedded viewer shows the results without the clicked point.
    if (coordinates) {
        await expect(scope.getByText(/Lat: 41\.90\d - Long: 12\.49\d/)).toBeVisible();
    }
}

/** The fixture node of the TOC, shown as visible on the map. */
async function expectFixtureNodeVisible(scope) {
    const node = scope.locator('.ms-node-layer').filter({ hasText: FIXTURE_LAYER_TITLE });
    await expect(node).toHaveCount(1, { timeout: 15000 });
    await expect(node).toBeVisible();
    await expect(node.locator('.ms-visibility-check')).toHaveClass(/active/);
}

describeIfFeature('geoserverIntegration', 'Map sharing', () => {
    test.beforeEach(async({ page }) => {
        test.skip(!hasFeature('geoserverDb'), 'Requires feature geoserverDb');
        await login(page);
    });

    test('The direct link opens the map, its layers and identify', fromScenario(
        'Maps/Options/Share — Share via direct link',
        'Maps/Options/Share — Show layer and GFI on shared map'
    ), async({ page, data }) => {
        const map = await data.map({ data: romeMap() });
        let link;

        await test.step('Open the map, click Share and copy the link', async() => {
            await openMapViewer(page, map.id);
            link = await shareLink(await openShare(page));
            expect(link).toMatch(new RegExp(`#/viewer/${map.id}$`));
        });

        const shared = await page.context().newPage();
        await test.step('Paste the link in a new page: the map and its layer are drawn', async() => {
            const drawn = fixtureLayerDrawn(shared);
            await shared.goto(link);
            await expect(shared.locator('.ms-drawer-menu-button')).toBeVisible({ timeout: 30000 });
            await drawn;
        });

        await test.step('Click a feature: the identify panel opens on it', async() => {
            await identifyCenter(shared);
        });

        await test.step('Click on TOC: the layer is listed and visible', async() => {
            await shared.locator('button.ms-drawer-menu-button:has(.glyphicon-1-layer)').click();
            await expectFixtureNodeVisible(shared);
        });
        await shared.close();
    });

    test('The embed code opens the map, with TOC and identify when enabled', fromScenario(
        'Maps/Options/Share — Share via Embed code',
        'Maps/Options/Share — Show layer and GFI on embed map'
    ), async({ page, data }) => {
        const map = await data.map({ data: romeMap() });
        await data.publish(map);
        let code;

        await test.step('Open the map, click Share, then Embed: the TOC is off by default', async() => {
            await openMapViewer(page, map.id);
            const dialog = await openShare(page);
            const withoutToc = await embedCode(dialog);
            expect(withoutToc).toMatch(/embedded\.html/);
            expect(withoutToc).not.toMatch(/forceDrawer=true/);
        });

        await test.step('Enable the TOC and copy the code', async() => {
            const dialog = page.locator('[role="dialog"]').filter({ has: page.getByRole('tab', { name: 'Permalink' }) }).last();
            await dialog.getByRole('checkbox', { name: 'Show TOC' }).check();
            code = await embedCode(dialog);
            expect(code).toMatch(new RegExp(`embedded\\.html\\?forceDrawer=true#/${map.id}`));
        });

        const host = await test.step('Paste the code in an html page and open it: the map is drawn', async() => {
            const embedded = await hostEmbed(page, code, { waitDrawn: true });
            await expect(embedded.host.frameLocator('iframe').locator('.ol-viewport')).toBeVisible({ timeout: 30000 });
            await embedded.drawn;

            return embedded.host;
        });
        const frame = host.frameLocator('iframe');

        await test.step('The TOC is open: the layer is listed and visible', async() => {
            await expectFixtureNodeVisible(frame);
        });

        await test.step('Click a feature: the identify panel opens on it', async() => {
            await identifyCenter(host, frame, { coordinates: false });
        });
        await host.close();
    });

    test('A permalink keeps the current view of the map', fromScenario('Maps/Options/Share — Share via Permalink (@GH-9250 @GH-9335)'), async({ page, api, data }) => {
        const map = await data.map({ data: romeMap() });
        const title = data.name('permalink');
        const description = 'Created by the E2E suite';
        let link;
        let zoom;

        await test.step('Open the map and zoom in', async() => {
            await openMapViewer(page, map.id);
            await expect(page.locator('select').first()).toHaveValue('10');
            await page.locator('button.square-button.btn-primary:has(.glyphicon-plus)').click();
            await expect(page.locator('select').first()).toHaveValue('11');
            zoom = '11';
        });

        await test.step('Share, Permalink: enter a title and a description, generate and copy it', async() => {
            const dialog = await openShare(page);
            await dialog.getByRole('tab', { name: 'Permalink' }).click();
            await dialog.getByPlaceholder('Enter a title').fill(title);
            await dialog.getByPlaceholder('Enter a description').fill(description);
            await dialog.getByRole('button', { name: 'Generate permalink' }).click();
            await expect(dialog.getByRole('heading', { name: 'Permalink generated' })).toBeVisible({ timeout: 20000 });
            link = await copyFrom(dialog, 'Permalink');
            expect(link).toBe(await dialog.getByRole('tabpanel', { name: 'Permalink' }).getByRole('textbox').inputValue());
            expect(link).toMatch(/#\/permalink\/[0-9a-f-]+$/);
        });

        // The permalink resource is named after the identifier of its link.
        const uuid = link.split('/').pop();
        const resources = await api.findResources('PERMALINK', uuid);
        expect(resources.map(({ name }) => name)).toEqual([uuid]);
        data.track({ id: resources[0].id, name: uuid, category: 'PERMALINK' });

        const opened = await page.context().newPage();
        await test.step('Paste the link in a new page: the map opens at the zoom of the share', async() => {
            await opened.goto(link);
            await expect(opened.locator('.ms-drawer-menu-button')).toBeVisible({ timeout: 30000 });
            await expect.poll(() => opened.locator('select').first().inputValue(), { timeout: 20000 }).toBe(zoom);
        });

        // The properties panel holds what the Save panel of the permalink showed.
        await test.step('The properties of the permalink show its name and description', async() => {
            await opened.locator('.ms-brand-navbar button:has(.glyphicon-details)').first().click();
            const panel = opened.locator('.ms-resource-detail');
            await expect(panel).toBeVisible({ timeout: 20000 });
            await expect(opened.locator('.ms-brand-navbar')).toContainText(uuid);
            await expect(panel.getByText(description, { exact: true })).toBeVisible();
            // The title is kept as an attribute of the permalink, not shown by the panel.
            const response = await api.context.get(`resources/resource/${resources[0].id}?full=true`, { headers: { Accept: 'application/json' } });
            const attributes = [(await response.json()).Resource.Attributes.attribute].flat();
            expect(attributes.find(({ name }) => name === 'title')?.value).toBe(title);
        });

        await test.step('Everyone has the view permission on the permalink', async() => {
            const panel = opened.locator('.ms-resource-detail');
            await panel.getByRole('tab', { name: 'Permissions' }).click();
            await expect(panel.locator('.ms-permissions-row')).toHaveText(['everyoneView']);
        });
        await opened.close();
    });

    test('A 3D map shared by link opens in 3D with the camera chosen', fromScenario('Maps/Options/Share — Share 3D map via direct link'), async({ page, data }) => {
        test.skip(!hasFeature('cesium'), 'Requires feature cesium');
        const map = await data.map({ data: romeMap() });
        let link;

        await test.step('Open the map in 3D and click Share', async() => {
            await openMapViewer(page, map.id);
            await page.locator('button:has(.glyphicon-3d)').click();
            await expect(page.locator('.cesium-widget canvas')).toBeVisible({ timeout: 30000 });
        });

        const dialog = await openShare(page);
        await test.step('In the advanced options add the camera to the link and turn it to east', async() => {
            await dialog.getByRole('tab', { name: 'Link', exact: true }).click();
            const advanced = dialog.locator('.mapstore-switch-panel').filter({ hasText: 'Advanced options' });
            await expect(advanced.locator('.panel-heading input[type="checkbox"]')).toBeChecked();
            await advanced.getByRole('checkbox', { name: 'Add center and zoom to sharing link' }).check();
            const heading = advanced.locator('input[name="heading"]');
            await heading.fill('90');
            await heading.press('Tab');
            await expect(dialog.getByRole('tabpanel', { name: 'Link', exact: true }).getByRole('textbox')).toHaveValue(/heading=1\.570796/);
        });

        await test.step('Copy the link', async() => {
            link = await shareLink(dialog);
            expect(link).toMatch(new RegExp(`#/viewer/${map.id}\\?center=12\\.49\\d*,41\\.90\\d*&zoom=[\\d.]+&heading=1\\.570796\\d*&pitch=-1\\.570796\\d*&roll=0`));
        });

        await test.step('Paste the link in a new page: the map opens in 3D, heading east', async() => {
            const shared = await page.context().newPage();
            await shared.goto(link);
            await expect(shared.locator('.cesium-widget canvas')).toBeVisible({ timeout: 30000 });
            // The share dialog of the opened map reads the current camera.
            const reopened = await openShare(shared);
            await reopened.getByRole('tab', { name: 'Link', exact: true }).click();
            await reopened.getByRole('checkbox', { name: 'Add center and zoom to sharing link' }).check();
            await expect.poll(async() => Math.round(Number(await reopened.locator('input[name="heading"]').inputValue())), { timeout: 20000 }).toBe(90);
            await shared.close();
        });
    });

    test('A 3D map embedded opens in 3D with the camera chosen', fromScenario('Maps/Options/Share — Share 3D map via Embed code'), async({ page, data }) => {
        test.skip(!hasFeature('cesium'), 'Requires feature cesium');
        const map = await data.map({ data: romeMap() });
        await data.publish(map);
        let code;
        let height;

        await test.step('Open the map in 3D, click Share, then Embed', async() => {
            await openMapViewer(page, map.id);
            await page.locator('button:has(.glyphicon-3d)').click();
            await expect(page.locator('.cesium-widget canvas')).toBeVisible({ timeout: 30000 });
        });

        const dialog = await openShare(page);
        await test.step('In the advanced options add the camera and turn it to east', async() => {
            await dialog.getByRole('tab', { name: 'Embed' }).click();
            const advanced = dialog.locator('.mapstore-switch-panel').filter({ hasText: 'Advanced options' });
            await advanced.getByRole('checkbox', { name: 'Add center and zoom to sharing link' }).check();
            const heading = advanced.locator('input[name="heading"]');
            await heading.fill('90');
            await heading.press('Tab');
        });

        await test.step('Copy the code: it opens the 3D viewer with the camera', async() => {
            ({ height } = await camera3D(page));
            code = await embedCode(dialog);
            expect(code).toMatch(/heading=1\.570796\d*&pitch=-1\.570796\d*&roll=0/);
        });

        await test.step('Paste the code in an html page and open it: the map is in 3D', async() => {
            const { host } = await hostEmbed(page, code);
            await expect(host.frameLocator('iframe').locator('.cesium-widget canvas')).toBeVisible({ timeout: 30000 });
            await test.step('Check: the embedded camera looks down on Rome from the same height, turned to east (heading 90°)', async() => {
                await expect.poll(() => camera3D(host.frameLocator('iframe')), { timeout: 30000 }).toEqual({
                    longitude: Math.round(ROME.lon * 100) / 100,
                    latitude: Math.round(ROME.lat * 100) / 100,
                    height,
                    heading: 90,
                    pitch: -90,
                    roll: 0
                });
            });
            await host.close();
        });
    });
});
