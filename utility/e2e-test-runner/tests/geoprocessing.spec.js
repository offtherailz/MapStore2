import { test, expect, describeIfFeature, fromScenario } from './fixtures.js';
import { getServiceUrl } from './config.js';
import { login } from './helpers/auth.js';
import { fixtureLayer, fixtureTableLayer, openLayersDrawer } from './helpers/map.js';
import { selectComboByLabel } from './helpers/dashboard.js';
import { viewerContextPayload } from './helpers/content.js';
import { openAppTarget } from './helpers/navigation.js';

const background = () => fixtureLayer({ id: 'e2e_background', title: 'E2E background', group: 'background', search: undefined, visibility: false });

/** Opens a context with the geoprocessing tool, on the areas and the buildings of the fixtures. */
async function openGeoprocessing(page, data) {
    const context = await data.context({ data: await viewerContextPayload(page, {
        layers: [background(), fixtureTableLayer('e2e_areas'), fixtureTableLayer('e2e_buildings')],
        plugins: [{ name: 'GeoProcessing', cfg: { wpsUrl: `${getServiceUrl('geoserver')}/wps` } }]
    }) });
    await openAppTarget(page, `#/context/${context.name}`);
    await expect(page.locator('.ms-drawer-menu-button')).toBeVisible({ timeout: 30000 });
    await page.locator('button:has(.glyphicon-globe-settings)').first().click();
    await expect(page.getByText('Source Layer')).toBeVisible({ timeout: 15000 });
}

/** The dropdown that follows a label of the panel. */
function dropdown(page, label) {
    return page.getByText(label, { exact: true }).locator('xpath=following::div[contains(@class,"Select-control")][1]');
}

/** Picks the first feature the dropdown under a label lists. */
async function pickFirstFeature(page, label) {
    // The list opens once the features of the layer are loaded.
    const option = page.locator('.Select-menu-outer .Select-option').first();
    await expect(async() => {
        if (!await option.isVisible()) {
            await dropdown(page, label).locator('.Select-arrow-zone').click();
        }
        await expect(option).toBeVisible({ timeout: 2000 });
    }).toPass({ timeout: 30000 });
    await option.click();
    await expect(dropdown(page, label).locator('.Select-value-label')).toBeVisible();
}

/** Bodies of the WPS Execute requests sent from now on. */
function wpsRequests(page) {
    const bodies = [];
    page.on('request', (request) => {
        if (/\/wps(\?|$)/.test(request.url()) && request.method() === 'POST') {
            bodies.push(request.postData() ?? '');
        }
    });

    return bodies;
}

const layerNodes = (page) => page.locator('.ms-node-layer');

describeIfFeature('geoserverDb', 'Geoprocessing', () => {
    test.beforeEach(async({ page }) => {
        await login(page);
    });

    test('A buffer of a feature and its intersection with a layer become layers of the map', fromScenario('Context/Plugins — Geoprocessing Tool (@GH-9263 @C265 @GH-9685)'), async({ page, data }) => {
        await openGeoprocessing(page, data);
        const requests = wpsRequests(page);

        await test.step('Buffer of 5 km around the area', async() => {
            await selectComboByLabel(page, 'Source Layer', 'e2e_areas');
            await pickFirstFeature(page, 'Source Feature');
            await page.locator('.gpt-distance input[type="number"]').fill('5');
            await page.locator('.gpt-distance .Select-control').click();
            await page.locator('.Select-menu-outer').getByText('km', { exact: true }).click();
            await page.getByRole('button', { name: 'Run' }).click();
            await expect(page.getByText('The Buffer operation was successful')).toBeVisible({ timeout: 60000 });
        });

        await test.step('Check: the buffer was asked to GeoServer and is a new layer', async() => {
            // Metres on the ground are stretched by the projection of the map at this latitude.
            const distance = Number(/<ows:Identifier>distance<\/ows:Identifier>[\s\S]*?<wps:LiteralData>([\d.]+)</.exec(requests.find((body) => /geo:buffer/.test(body)) ?? '')?.[1]);
            expect(distance).toBeGreaterThan(6500);
            expect(distance).toBeLessThan(7000);
            await openLayersDrawer(page);
            await expect(layerNodes(page)).toHaveText([/^Buffer Layer 0/, /^e2e_buildings/, /^e2e_areas/]);
        });

        await test.step('Intersection of the area with its buffer', async() => {
            await dropdown(page, 'Select a process to use').click();
            await page.locator('.Select-menu-outer').getByText('Intersection', { exact: true }).click();
            await dropdown(page, 'Source Layer').click();
            await page.locator('.Select-menu-outer').getByText('e2e_areas', { exact: true }).click();
            await pickFirstFeature(page, 'Source Feature');
            await dropdown(page, 'Intersection Layer').click();
            await page.locator('.Select-menu-outer').getByText('Buffer Layer 0', { exact: true }).click();
            await pickFirstFeature(page, 'Intersection Feature');
            await page.getByRole('button', { name: 'Run' }).click();
            await expect(page.getByText('The intersection operation was successful')).toBeVisible({ timeout: 60000 });
        });

        await test.step('Check: the intersection was asked to GeoServer and is a new layer', async() => {
            expect(requests.some((body) => /gs:IntersectionFeatureCollection/.test(body))).toBe(true);
            await expect(layerNodes(page)).toHaveText([/^Intersection Layer 0/, /^Buffer Layer 0/, /^e2e_buildings/, /^e2e_areas/]);
        });

        await test.step('Check: an area and a building far from it have no intersection', async() => {
            await dropdown(page, 'Intersection Layer').click();
            await page.locator('.Select-menu-outer').getByText('e2e_buildings', { exact: true }).click();
            await pickFirstFeature(page, 'Intersection Feature');
            await page.getByRole('button', { name: 'Run' }).click();
            await expect(page.getByText('There is no intersection between the given datasets.')).toBeVisible({ timeout: 60000 });
            await expect(layerNodes(page)).toHaveCount(4);
        });
    });
});
