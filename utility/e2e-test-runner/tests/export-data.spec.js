import { test, expect, describeIfFeature, fromScenario } from './fixtures.js';
import { hasFeature } from './config.js';
import { login } from './helpers/auth.js';
import { moveAwayFromTooltips } from './helpers/navigation.js';
import { fixtureLayer, mapConfig, openMapViewer, openLayersDrawer, selectLayerNode, layerToolbarButton, FIXTURE_FEATURES, FIXTURE_LAYER_TITLE } from './helpers/map.js';

const background = () => fixtureLayer({ id: 'e2e_background', title: 'E2E background', group: 'background', search: undefined, visibility: false });

async function readDownload(download) {
    return Buffer.concat(await (await download.createReadStream()).toArray()).toString();
}

/** Opens the export panel of a layer and picks the format. */
async function openExport(page, title, format) {
    await openLayersDrawer(page);
    await selectLayerNode(page, title);
    await layerToolbarButton(page, 'download').click();
    const panel = page.locator('.modal-dialog').filter({ hasText: 'Export Data' }).last();
    await panel.locator('.Select-control .Select-arrow-zone').first().click();
    await page.locator('.Select-option').filter({ hasText: new RegExp(`^${format}$`) }).click();

    return panel;
}

/** Layer filter of the filter tool, as saved with the map: the cities with a name. */
function nameFilter(name) {
    return {
        featureTypeName: 'e2e:e2e_points',
        groupFields: [{ id: 1, logic: 'OR', index: 0 }],
        filterFields: [{ rowId: 1, groupId: 1, attribute: 'name', operator: '=', value: name, type: 'string', fieldOptions: { valuesCount: 0, currentPage: 1 }, exception: null }],
        spatialField: { method: null, operation: 'INTERSECTS', geometry: null, attribute: 'geom' },
        pagination: null,
        filterType: 'OGC',
        ogcVersion: '1.1.0',
        sortOptions: null,
        crossLayerFilter: null,
        hits: false
    };
}

/** Input of a switch of the advanced options of the export. */
function advancedSwitch(panel, label) {
    return panel.locator('.mapstore-downloadwpsoptions-advanced-menuitem-control').filter({ hasText: label }).locator('input[type="checkbox"]');
}

/** Exports and reads the downloaded file. The export panel stays open. */
async function exportCsv(page, panel) {
    const download = page.waitForEvent('download');
    await panel.getByRole('button', { name: 'Export' }).click();

    return readDownload(await download);
}

/** Names of the cities of an exported CSV, in their order. */
function csvNames(csv) {
    const [heading, ...lines] = csv.trim().split(/\r?\n/);
    const column = heading.split(',').indexOf('name');

    return lines.map((line) => line.split(',')[column]);
}

describeIfFeature('geoserverIntegration', 'Export data', () => {
    test.beforeEach(async({ page }) => {
        test.skip(!hasFeature('geoserverDb'), 'Requires feature geoserverDb');
        await login(page);
    });

    test('The features of a WFS layer are exported, also cropped to the viewport', fromScenario('Maps/TOC/Export_Data — Export vector data (@GH-8545 @GH-11531)'), async({ page, data }) => {
        const config = mapConfig([background(), fixtureLayer()]);
        config.map.center = { x: 12.4964, y: 41.9028, crs: 'EPSG:4326' };
        config.map.zoom = 10;
        const map = await data.map({ data: config });

        await openMapViewer(page, map.id);
        const panel = await openExport(page, FIXTURE_LAYER_TITLE, 'CSV');

        await test.step('Export as CSV: every feature is downloaded', async() => {
            const csv = await exportCsv(page, panel);
            expect(csvNames(csv).sort()).toEqual([...FIXTURE_FEATURES].sort());
        });

        await test.step('Crop dataset to current viewport, on Rome: only Rome is downloaded', async() => {
            await panel.getByText('Advanced options').click();
            const crop = advancedSwitch(panel, 'Crop dataset to current viewport');
            await expect(crop).not.toBeChecked();
            // A layer without filter does not offer to download the filtered dataset.
            await expect(advancedSwitch(panel, 'Download filtered dataset')).toHaveCount(0);
            await crop.locator('xpath=following-sibling::span[contains(@class,"m-slider")]').click();
            await expect(crop).toBeChecked();
            const request = page.waitForRequest((r) => /outputFormat=csv/i.test(r.url()) && /BBOX|Envelope|Intersects/i.test(r.postData() ?? ''));
            const csv = await exportCsv(page, panel);
            await request;
            expect(csvNames(csv)).toEqual(['Roma']);
        });
    });

    test('The filter of a layer is applied to the export unless switched off', fromScenario('Maps/TOC/Export_Data — Export vector data (@GH-8545 @GH-11531)'), async({ page, data }) => {
        const map = await data.map({ data: mapConfig([background(), fixtureLayer({ layerFilter: nameFilter('Roma') })]) });

        await openMapViewer(page, map.id);
        const panel = await openExport(page, FIXTURE_LAYER_TITLE, 'CSV');

        await test.step('Advanced options: crop and filtered dataset are offered, the filter on', async() => {
            await panel.getByText('Advanced options').click();
            await expect(advancedSwitch(panel, 'Crop dataset to current viewport')).not.toBeChecked();
            await expect(advancedSwitch(panel, 'Download filtered dataset')).toBeChecked();
        });

        await test.step('Export: only the features of the filter are downloaded', async() => {
            const csv = await exportCsv(page, panel);
            expect(csvNames(csv)).toEqual(['Roma']);
        });

        await test.step('Download filtered dataset off: every feature is downloaded', async() => {
            const filtered = advancedSwitch(panel, 'Download filtered dataset');
            await expect(filtered).toBeChecked();
            // The switch reacts to its slider, not to its input.
            await filtered.locator('xpath=following-sibling::span[contains(@class,"m-slider")]').click();
            await expect(filtered).not.toBeChecked();
            const csv = await exportCsv(page, panel);
            expect(csvNames(csv).sort()).toEqual([...FIXTURE_FEATURES].sort());
        });
    });

    test('A layer added from a CSW catalog is exported', fromScenario('Maps/TOC/Export_Data — Export vector data (@GH-8545 @GH-11531)'), async({ page, data }) => {
        const map = await data.map({ data: mapConfig([background()]) });

        await openMapViewer(page, map.id);

        await test.step('Add the layer from the local GeoServer CSW', async() => {
            await page.locator('button.ms-drawer-menu-button:has(.glyphicon-1-layer)').click();
            await moveAwayFromTooltips(page);
            await page.locator('button.toc-toolbar-button:has(.glyphicon-add-layer)').click();
            const catalog = page.locator('.ms-catalog-panel');
            await catalog.locator('.Select input[role="combobox"]').first().fill('Local GeoServer CSW');
            await page.keyboard.press('Enter');
            await expect(catalog.locator('.Select-value-label').first()).toHaveText('Local GeoServer CSW');
            await catalog.getByRole('textbox', { name: 'Search' }).fill('e2e_points');
            await page.keyboard.press('Enter');
            await catalog.locator('.ms-catalog-card').filter({ hasText: 'e2e:e2e_points' }).locator('button:has(.glyphicon-plus)').first().click();
            await catalog.locator('button:has(.glyphicon-1-close)').first().click();
            await expect(page.locator('.ms-node-layer')).toHaveCount(1, { timeout: 20000 });
        });

        await test.step('Export Data: no service to choose, the CSV holds every feature', async() => {
            const title = await page.locator('.ms-node-layer .ms-node-title').innerText();
            const panel = await openExport(page, title, 'CSV');
            // The stack offers no WPS download, so no layer shows the selector: this does not tell the CSW layer apart.
            await expect(panel.getByText('Download Mode', { exact: true })).toHaveCount(0);
            const csv = await exportCsv(page, panel);
            expect(csvNames(csv).sort()).toEqual([...FIXTURE_FEATURES].sort());
        });
    });

    test('An imported vector layer is exported as GeoJSON', fromScenario('Maps/TOC/Export_Data — Export GeoJSON file for vector layer (@GH-11762)'), async({ page, data }) => {
        const map = await data.map({ data: mapConfig([background()]) });
        const geojson = {
            type: 'FeatureCollection',
            features: [{ type: 'Feature', properties: { name: 'E2E exported point' }, geometry: { type: 'Point', coordinates: [12.5, 41.9] } }]
        };

        await openMapViewer(page, map.id);
        await page.locator('button:has(.glyphicon-upload)').first().click();
        await page.locator('input[type="file"]').setInputFiles({ name: 'e2e_to_export.geojson', mimeType: 'application/geo+json', buffer: Buffer.from(JSON.stringify(geojson)) });
        await page.locator('[role="dialog"]').filter({ hasText: 'Add local vector files' }).getByRole('button', { name: 'Finish' }).click();

        await openLayersDrawer(page);
        await selectLayerNode(page, 'e2e_to_export');
        const download = page.waitForEvent('download');
        await layerToolbarButton(page, 'download').click();
        const exported = JSON.parse(await readDownload(await download));
        expect(exported.features[0].properties.name).toBe('E2E exported point');
    });
});
