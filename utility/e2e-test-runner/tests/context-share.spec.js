import { test, expect, describeIfFeature, fromScenario } from './fixtures.js';
import { config, hasFeature } from './config.js';
import { login } from './helpers/auth.js';
import { openAppTarget } from './helpers/navigation.js';
import { fixtureLayer, FIXTURE_LAYER_NAME, FIXTURE_LAYER_TITLE } from './helpers/map.js';
import { contextPayload } from './helpers/content.js';

/** Rome, the first city of the PostGIS fixture: the context map is centred on it. */
const ROME = { lon: 12.4964, lat: 41.9028 };

/** Context with the fixture layer and the tools the share scenarios use. */
function sharedContext() {
    const payload = contextPayload({
        windowTitle: 'E2E shared context',
        layers: [
            fixtureLayer({ id: 'e2e_background', title: 'E2E background', group: 'background', search: undefined }),
            fixtureLayer()
        ],
        plugins: [
            { name: 'DrawerMenu' },
            { name: 'TOC' },
            { name: 'Identify' },
            { name: 'SidebarMenu' },
            { name: 'Share' }
        ]
    });
    payload.mapConfig.map.center = { x: ROME.lon, y: ROME.lat, crs: 'EPSG:4326' };
    payload.mapConfig.map.zoom = 10;

    return payload;
}

async function openShare(page) {
    await page.locator('button:has(.glyphicon-share-alt)').first().click();
    const dialog = page.locator('[role="dialog"]').filter({ has: page.getByRole('tab', { name: 'Embed' }) }).last();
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
    await dialog.getByRole('tabpanel', { name: tab, exact: true }).locator('button:has(.glyphicon-copy)').first().click();

    return page.evaluate(() => navigator.clipboard.readText());
}

/** Resolves with the first GetMap of the fixture layer answered with an image. */
function fixtureLayerDrawn(page) {
    return page.waitForResponse((response) => /request=GetMap/i.test(response.url())
        && new URL(response.url()).searchParams.get('LAYERS') === FIXTURE_LAYER_NAME
        && response.headers()['content-type'] === 'image/png', { timeout: 30000 });
}

/**
 * Clicks the centre of the map, on Rome, and checks the identify result. The result is
 * read from the GetFeatureInfo response: a context renders it in a format of its own.
 */
async function identifyCenter(page, scope = page) {
    const viewport = scope.locator('.ol-viewport').first();
    await expect(viewport).toBeVisible({ timeout: 30000 });
    const box = await viewport.boundingBox();
    const featureInfo = page.waitForResponse((response) => /request=GetFeatureInfo/i.test(response.url()));
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    expect(await (await featureInfo).text()).toContain('Roma');
    await expect(scope.getByText('Lat: 41.903').first()).toBeVisible({ timeout: 20000 });
}

/** Opens the TOC and checks that it lists the fixture layer, the only layer that is not a background. */
async function expectTocLayers(scope) {
    await scope.locator('button.ms-drawer-menu-button:has(.glyphicon-1-layer)').click();
    // A node shows the title of the layer, then its opacity.
    await expect(scope.locator('.ms-node-layer')).toHaveText([`${FIXTURE_LAYER_TITLE}100 %`], { timeout: 15000 });
}

describeIfFeature('geoserverIntegration', 'Context sharing', () => {
    test.beforeEach(async({ page }) => {
        test.skip(!hasFeature('geoserverDb'), 'Requires feature geoserverDb');
        await login(page);
    });

    test('The direct link opens the context with its layers and identify', fromScenario(
        'Context/Share — Share via direct link a context',
        'Context/Share — Show layer and GFI on shared context'
    ), async({ page, data }) => {
        const context = await data.context({ data: sharedContext() });
        let link;

        await test.step('Open the context, click on Share and copy the link', async() => {
            await openAppTarget(page, `#/context/${context.name}`);
            const dialog = await openShare(page);
            await dialog.getByRole('tab', { name: 'Link', exact: true }).click();
            const shown = dialog.getByRole('tabpanel', { name: 'Link', exact: true }).getByRole('textbox');
            await expect(shown).toHaveValue(new RegExp(`#/context/${context.name}$`));
            link = await copyFrom(dialog, 'Link');
            expect(link, 'copied link').toBe(await shown.inputValue());
        });

        const shared = await page.context().newPage();

        await test.step('Paste the link in a new page: the context opens and draws its layer', async() => {
            const drawn = fixtureLayerDrawn(shared);
            await shared.goto(link);
            await expect(shared.locator('.ol-viewport')).toBeVisible({ timeout: 30000 });
            await drawn;
        });

        await test.step('Click a feature: the identify panel opens on it', async() => {
            await identifyCenter(shared);
        });

        await test.step('Click on TOC: it lists the layer of the context', async() => {
            await expectTocLayers(shared);
        });
        await shared.close();
    });

    test('The embed code opens the context with its layers and identify', fromScenario(
        'Context/Share — Share via Embed code a context',
        'Context/Share — Show layer and GFI on embed context'
    ), async({ page, data }) => {
        const context = await data.context({ data: sharedContext() });
        await data.publish(context);
        let code;

        await test.step('Open the context, click on Share, Embed and copy the code', async() => {
            await openAppTarget(page, `#/context/${context.name}`);
            const dialog = await openShare(page);
            await dialog.getByRole('tab', { name: 'Embed' }).click();
            // A context is embedded whole: its TOC comes from its plugins, not from an option.
            const shown = dialog.locator('pre').filter({ hasText: '<iframe' }).first();
            await expect(shown).toBeVisible();
            code = await copyFrom(dialog, 'Embed');
            expect(code, 'copied embed code').toMatch(new RegExp(`^<iframe [^>]*src="[^"]*#/context/${context.name}"`));
            expect(await shown.innerText()).toBe(code);
        });

        // The embedding page is on the MapStore origin: the context page is served with
        // X-Frame-Options SAMEORIGIN, so another origin would not display it.
        const host = await page.context().newPage();
        const frame = host.frameLocator('iframe');

        await test.step('Paste the code in an HTML page: the context opens and draws its layer', async() => {
            await host.goto(config.baseURL);
            const drawn = fixtureLayerDrawn(host);
            await host.setContent(`<!DOCTYPE html><html><body style="margin:0">${code}</body></html>`);
            await expect(frame.locator('.ol-viewport')).toBeVisible({ timeout: 30000 });
            await drawn;
        });

        await test.step('Click a feature: the identify panel opens on it', async() => {
            await identifyCenter(host, frame);
        });

        await test.step('Click on TOC: it lists the layer of the context', async() => {
            await expectTocLayers(frame);
        });
        await host.close();
    });
});
