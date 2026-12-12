import { test, expect, describeIfFeature, fromScenario, GLOBAL_STATE, testDetails, fromGuide } from './fixtures.js';
import { hasFeature, getServiceUrl } from './config.js';
import { login, logout } from './helpers/auth.js';
import { moveAwayFromTooltips, openAppTarget } from './helpers/navigation.js';
import { FIXTURE_LAYER_NAME, FIXTURE_LAYER_TITLE, mapConfig, openMapViewer, selectLayerNode, layerToolbarButton, scaleDenominator } from './helpers/map.js';
import { viewerContextPayload } from './helpers/content.js';
import { servedPluginCfg } from './helpers/localConfig.js';
import { findShapes } from './helpers/pixels.js';

/** Layers published by profiles/geoserver/seed-geoserver.sh in the e2e workspace (WMS). */
const WMS_LAYERS = 10;

// Services come from profiles/geoserver/localConfig.e2e.geoserver.patch.json.
const SERVICES = {
    wms: 'Local GeoServer WMS',
    wfs: 'Local GeoServer WFS',
    csw: 'Local GeoServer CSW'
};

/**
 * Identifiers of the records of the local GeoServer CSW, in ascending order. The GeoServer
 * CSW sorts by identifier but not by title.
 */
const CSW_RECORDS = ['areas', 'buildings', 'edit', 'empty', 'events', 'multigeom', 'points', 'stats', 'styled', 'types', 'validation']
    .map((table) => `e2e:e2e_${table}`);

/** Stroke of the default point style MapStore gives to a vector layer. */
const DEFAULT_POINT_STROKE = '#3075e9';

/** FlatGeobuf copy of the fixture points, served by the proxy of the stack. */
const FGB_URL = new URL('/e2e-www/e2e_points.fgb', process.env.BASE_URL ?? 'http://localhost:8081/').href;

async function openCatalog(page, data) {
    const map = await data.map({ data: mapConfig([]) });

    await openMapViewer(page, map.id);
    await page.locator('button.ms-drawer-menu-button:has(.glyphicon-1-layer)').click();
    await moveAwayFromTooltips(page);
    await page.locator('button.toc-toolbar-button:has(.glyphicon-add-layer)').click();
    const catalog = page.locator('.ms-catalog-panel');
    await expect(catalog).toBeVisible({ timeout: 15000 });

    return catalog;
}

/** The service selector is a react-select: typing the title and confirming picks it. */
async function selectService(page, catalog, title) {
    await catalog.locator('.Select input[role="combobox"]').first().fill(title);
    await page.keyboard.press('Enter');
    await expect(catalog.locator('.Select-value-label').first()).toHaveText(title);
}

async function search(page, catalog, text) {
    await catalog.getByRole('textbox', { name: 'Search' }).fill(text);
    await page.keyboard.press('Enter');
}

function fixtureRecord(catalog) {
    return catalog.locator('.ms-catalog-card').filter({ hasText: FIXTURE_LAYER_NAME });
}

async function addFixtureToMap(page, catalog) {
    await fixtureRecord(catalog).first().locator('button:has(.glyphicon-plus)').first().click();
    await expect(page.locator('.ms-node-layer').filter({ hasText: FIXTURE_LAYER_TITLE })).toBeVisible({ timeout: 15000 });
}

async function expandAdvancedSettings(catalog) {
    // The section keeps its state between edits: clicking again would collapse it.
    if (!await catalog.getByText('Server Type').isVisible()) {
        await catalog.getByText('Advanced settings').locator('xpath=ancestor::*[.//button][1]').locator('button').first().click();
    }
    await expect(catalog.getByText('Server Type')).toBeVisible();
}

/** Opens the form of the selected service, with the advanced settings expanded. */
async function editService(page, catalog) {
    await catalog.locator('.ms-catalog-service-btn:has(.glyphicon-pencil)').click();
    await expandAdvancedSettings(catalog);
}

/**
 * React-select of the advanced settings of a service.
 *
 * @param {string} label label of the setting, e.g. 'Tile', 'Information sheet'
 */
function settingSelect(catalog, label) {
    return catalog.locator('.form-group').filter({ has: catalog.page().getByText(label, { exact: true }) }).locator('.Select');
}

/**
 * Picks an option of a react-select of the advanced settings.
 *
 * @param {string} label label of the setting: 'Server Type', 'Tile', 'Information sheet'
 */
async function pickSetting(page, catalog, label, option) {
    const order = ['Server Type', 'Tile', 'Information sheet'];
    await catalog.locator('.Select-control').nth(order.indexOf(label)).locator('.Select-arrow-zone').click();
    await page.locator('.Select-option').filter({ hasText: option }).first().click();
}

async function saveService(page, catalog) {
    await catalog.getByRole('button', { name: 'Save' }).click();
    await expect(catalog.locator('.ms-catalog-card').first()).toBeVisible({ timeout: 20000 });
}

/** Adds the fixture layer from the WMS service and opens the given tab of its settings. */
async function addFixtureAndOpenSettings(page, catalog, tabGlyph) {
    await addFixtureToMap(page, catalog);
    await catalog.locator('button:has(.glyphicon-1-close)').first().click();
    await selectLayerNode(page, FIXTURE_LAYER_TITLE);
    await layerToolbarButton(page, 'wrench').click();
    await page.locator(`a:has(.glyphicon-${tabGlyph})`).filter({ visible: true }).first().click();
}

/** Cards of the records whose checkbox is checked: the card is then drawn as active. */
function selectedRecords(catalog) {
    return catalog.locator('.ms-catalog-card:has(.ms-resource-card._active)');
}

function nextGetMap(page) {
    return page.waitForRequest((r) => /request=GetMap/i.test(r.url()) && r.url().includes(encodeURIComponent(FIXTURE_LAYER_NAME)));
}

describeIfFeature('geoserverIntegration', 'Catalog', () => {
    test.beforeEach(async({ page }) => {
        test.skip(!hasFeature('geoserverDb'), 'Requires feature geoserverDb');
        await login(page);
    });

    test('The catalog lists the default service and adds one, several or all its layers', fromScenario('Maps/Options/Catalog — Catalog tool'), async({ page, data }) => {
        const catalog = await openCatalog(page, data);
        const cards = catalog.locator('.ms-catalog-card');
        const addToMap = catalog.getByRole('button', { name: /^Add To Map/ });
        const tocLayers = page.locator('.ms-node-layer');
        const record = (name) => cards.filter({ has: page.getByText(name, { exact: true }) });
        // The catalog zooms to an added layer unless its configuration turns it off.
        const { zoomToLayer = true } = await servedPluginCfg(page, 'Catalog');

        await test.step('The default service lists its layers', async() => {
            await expect(catalog.locator('.Select-value-label').first()).toHaveText(SERVICES.wms);
            await expect(catalog.locator('.ms-catalog-toolbar')).toContainText(`Layers (${WMS_LAYERS})`);
            await expect(cards).toHaveCount(WMS_LAYERS);
            await expect(record('e2e:e2e_points')).toHaveCount(1);
            await expect(record('e2e:e2e_events')).toHaveCount(1);
        });

        await test.step(`Click on + of a card: the layer is added${zoomToLayer ? ' and the map zooms to it' : ', the view stays'}`, async() => {
            await expect.poll(() => scaleDenominator(page)).toBe(18489335);
            await record(FIXTURE_LAYER_NAME).locator('button:has(.glyphicon-plus)').click();
            await expect(tocLayers.filter({ hasText: FIXTURE_LAYER_TITLE })).toBeVisible({ timeout: 15000 });
            await expect(tocLayers).toHaveCount(1);
            // Zoom level 7 frames the extent of the fixture cities.
            await expect.poll(() => scaleDenominator(page)).toBe(zoomToLayer ? 4622334 : 18489335);
        });

        await test.step('Search a layer name: only that layer is listed', async() => {
            await search(page, catalog, 'e2e_events');
            await expect(cards).toHaveCount(1);
            await expect(record('e2e:e2e_events')).toHaveCount(1);
            await search(page, catalog, '');
            await expect(cards).toHaveCount(WMS_LAYERS);
        });

        await test.step('Select two layers: they are highlighted and Add To Map is enabled', async() => {
            await expect(addToMap).toBeDisabled();
            await expect(selectedRecords(catalog)).toHaveCount(0);
            await record('e2e:e2e_events').getByRole('checkbox').check();
            await record('e2e:e2e_edit').getByRole('checkbox').check();
            await expect(selectedRecords(catalog)).toHaveCount(2);
            await expect(selectedRecords(catalog).filter({ hasText: 'e2e:e2e_events' })).toHaveCount(1);
            await expect(selectedRecords(catalog).filter({ hasText: 'e2e:e2e_edit' })).toHaveCount(1);
            await expect(addToMap).toHaveText('Add To Map (2)');
            await expect(addToMap).toBeEnabled();
        });

        await test.step('Click on Add To Map: both layers are added', async() => {
            await addToMap.click();
            await expect(tocLayers).toHaveCount(3, { timeout: 15000 });
            await expect(tocLayers.filter({ hasText: 'e2e_events' })).toHaveCount(1);
            await expect(tocLayers.filter({ hasText: 'e2e_edit' })).toHaveCount(1);
        });

        await test.step('Click on Select All: every layer is highlighted and added', async() => {
            const selectAll = catalog.getByRole('checkbox', { name: 'Select All' });
            await expect(selectAll).not.toBeChecked();
            await expect(selectedRecords(catalog)).toHaveCount(0);
            await selectAll.check();
            await expect(selectedRecords(catalog)).toHaveCount(WMS_LAYERS);
            await expect(addToMap).toHaveText(`Add To Map (${WMS_LAYERS})`);
            await addToMap.click();
            await expect(tocLayers).toHaveCount(3 + WMS_LAYERS, { timeout: 20000 });
        });

        await test.step('Click on Grid View: the catalog opens as a dialog', async() => {
            await catalog.locator('button:has(.glyphicon-1-full-screen)').click();
            const dialog = page.locator('.ms-catalog-grid-wrapper');
            await expect(dialog).toBeVisible();
            await expect(dialog.locator('.ms-catalog-card')).toHaveCount(WMS_LAYERS);
        });

        await test.step('Click on X: the catalog is closed', async() => {
            await page.locator('.ms-catalog-grid-wrapper button:has(.glyphicon-1-close)').first().click();
            await expect(page.locator('.ms-catalog-grid-wrapper')).toHaveCount(0);
            await expect(page.locator('.ms-catalog-panel')).toHaveCount(0);
        });
    });

    test('A WFS layer is found and added to the map', fromScenario('Maps/Options/Catalog — Catalog tool'), async({ page, data }) => {
        const catalog = await openCatalog(page, data);

        await selectService(page, catalog, SERVICES.wfs);
        await search(page, catalog, FIXTURE_LAYER_TITLE);
        await expect(fixtureRecord(catalog)).toBeVisible({ timeout: 20000 });
        await addFixtureToMap(page, catalog);
    });

    test('CSW search works with plain text and with no text', async({ page, data }) => {
        const catalog = await openCatalog(page, data);

        await selectService(page, catalog, SERVICES.csw);

        await test.step('Plain text finds the fixture record', async() => {
            await search(page, catalog, 'e2e');
            await expect(fixtureRecord(catalog)).toBeVisible({ timeout: 20000 });
        });

        await test.step('An empty search lists the records', async() => {
            await search(page, catalog, '');
            await expect(fixtureRecord(catalog)).toBeVisible({ timeout: 20000 });
        });
    });

    test('A WMS service is added and lists its layers', fromScenario('Maps/Options/Catalog — Add a service'), async({ page, data }) => {
        const catalog = await openCatalog(page, data);

        await catalog.locator('.ms-catalog-service-btn:has(.glyphicon-plus)').click();
        await catalog.locator('select').first().selectOption({ label: 'WMS' });
        await catalog.getByRole('textbox').nth(0).fill('E2E workspace WMS');
        await catalog.getByRole('textbox').nth(1).fill(`${getServiceUrl('geoserver')}/e2e/wms`);
        await saveService(page, catalog);
        await expect(catalog.locator('.Select-value-label').first()).toHaveText('E2E workspace WMS');

        await test.step('Click on Search: the layers of the new service are listed', async() => {
            await catalog.locator('.ms-resources-search-field button:has(.glyphicon-search)').click();
            await expect(catalog.locator('.ms-catalog-card')).toHaveCount(WMS_LAYERS);
            // The layers of a workspace service are named without the workspace prefix.
            await expect(catalog.locator('.ms-catalog-card').filter({ has: page.getByText('e2e_events', { exact: true }) })).toHaveCount(1);
        });
    });

    test('The tile cache of GeoServer is added as a TMS service and its layers are drawn', fromGuide('catalog.md', 'TMS 1.0.0'), async({ page, data }) => {
        const catalog = await openCatalog(page, data);

        await catalog.locator('.ms-catalog-service-btn:has(.glyphicon-plus)').click();
        await catalog.locator('select').first().selectOption({ label: 'TMS' });
        await catalog.getByText('Provider', { exact: true }).locator('xpath=following::select[1]').selectOption({ label: 'TMS 1.0.0' });
        await catalog.getByRole('textbox').nth(0).fill('E2E tile cache');
        await catalog.getByRole('textbox').nth(1).fill(`${getServiceUrl('geoserver')}/gwc/service/tms/1.0.0`);
        await saveService(page, catalog);
        await expect(catalog.locator('.Select-value-label').first()).toHaveText('E2E tile cache');

        await test.step('Search the fixture layer: its tile sets in the projection of the map are listed', async() => {
            await search(page, catalog, 'e2e_points');
            const cards = catalog.locator('.ms-catalog-card');
            await expect(cards.first()).toBeVisible({ timeout: 20000 });
            for (const text of await cards.allInnerTexts()) {
                expect(text).toMatch(/EPSG:(900913|3857)/);
            }
        });

        await test.step('Add the PNG tile set: its tiles are requested and answered', async() => {
            const record = catalog.locator('.ms-catalog-card').filter({ hasText: 'e2e%3Ae2e_points@EPSG%3A900913@png' }).first();
            const tile = page.waitForResponse((response) => /tms\/1\.0\.0\/e2e(%3A|:)e2e_points@EPSG(%3A|:)900913@png\/\d+\/\d+\/\d+\.png/.test(response.url()));
            await record.locator('button:has(.glyphicon-plus)').first().click();
            expect((await tile).ok()).toBe(true);
        });

        await test.step('Check: the layer is in the table of contents', async() => {
            await expect(page.locator('.ms-node-layer').filter({ hasText: /e2e_points/ })).toHaveCount(1);
        });
    });

    test('A service is removed from the catalog', fromGuide('catalog.md', 'Managing Remote Services'), async({ page, data }) => {
        const catalog = await openCatalog(page, data);
        const services = async() => {
            await catalog.locator('.Select-arrow-zone').first().click();
            const titles = await page.locator('.Select-menu-outer .Select-option').allTextContents();
            await page.keyboard.press('Escape');

            return titles;
        };

        await catalog.locator('.ms-catalog-service-btn:has(.glyphicon-plus)').click();
        await catalog.locator('select').first().selectOption({ label: 'WMS' });
        await catalog.getByRole('textbox').nth(0).fill('E2E service to remove');
        await catalog.getByRole('textbox').nth(1).fill(`${getServiceUrl('geoserver')}/e2e/wms`);
        await saveService(page, catalog);
        expect(await services()).toContain('E2E service to remove');

        await test.step('Edit the service and delete it', async() => {
            await catalog.locator('.ms-catalog-service-btn:has(.glyphicon-pencil)').click();
            await catalog.getByRole('button', { name: 'Delete' }).click();
        });

        await test.step('Check: the service is not offered any more, the others are', async() => {
            await expect(catalog.locator('.Select-value-label').filter({ hasText: 'E2E service to remove' })).toHaveCount(0);
            const left = await services();
            expect(left).not.toContain('E2E service to remove');
            expect(left).toContain(SERVICES.csw);
        });
    });

    test('A FlatGeobuf file is added as a service and drawn on the map', fromScenario('Maps/Options — Support for FlatGeobuf'), async({ page, api, data }) => {
        test.skip(!hasFeature('sampleFiles'), 'Requires feature sampleFiles');
        const catalog = await openCatalog(page, data);

        await catalog.locator('.ms-catalog-service-btn:has(.glyphicon-plus)').click();
        await catalog.locator('select').first().selectOption({ label: 'FlatGeobuf' });
        await catalog.getByRole('textbox').nth(0).fill('E2E FlatGeobuf');
        await catalog.getByRole('textbox').nth(1).fill(FGB_URL);
        await catalog.getByText('Advanced settings').locator('xpath=ancestor::*[.//button][1]').locator('button').first().click();
        await catalog.getByRole('spinbutton', { name: /Max features in view/ }).fill('2');
        const read = page.waitForResponse((response) => response.url() === FGB_URL && response.status() === 206);
        await saveService(page, catalog);
        await read;
        const record = catalog.locator('.ms-catalog-card').filter({ hasText: 'e2e_points' }).first();
        await expect(record).toBeVisible();
        await record.locator('button:has(.glyphicon-plus)').first().click();
        await expect(page.locator('.ms-node-layer').filter({ hasText: 'e2e_points' })).toBeVisible({ timeout: 15000 });
        // The map zooms to the extent of the file, the one of the fixture cities.
        await expect.poll(() => scaleDenominator(page)).toBe(4622334);
        await catalog.locator('button:has(.glyphicon-1-close)').first().click();

        // The file holds five points: only two are drawn.
        const viewport = page.locator('.ol-viewport');
        let shapes = [];
        await expect.poll(async() => {
            // The panels and the buttons over the map share the blue of the features.
            const screenshot = await viewport.screenshot({
                mask: [page.locator('.ms-side-panel, [class*="drawer"], .ms-node-layer, button')],
                maskColor: '#ff00ff'
            });
            shapes = findShapes(screenshot, DEFAULT_POINT_STROKE);
            return shapes.length;
        }, { timeout: 20000 }).toBe(2);

        const box = await viewport.boundingBox();
        await page.mouse.click(box.x + shapes[0].x, box.y + shapes[0].y);
        const info = page.locator('#mapstore-identify, [class*="identify"]').filter({ hasText: /Roma|Milano|Napoli|Firenze|Genova/ }).first();
        await expect(info).toBeVisible({ timeout: 20000 });

        await page.locator('.ms-brand-navbar button:has(.glyphicon-floppy-disk)').first().click();
        await expect(page.getByText('Saved successfully')).toBeVisible({ timeout: 20000 });
        const saved = await api.getData(Number(page.url().match(/viewer\/(\d+)/)[1]));
        expect(saved.map.layers.find(({ url }) => url === FGB_URL)).toMatchObject({ type: 'flatgeobuf', maxFeaturesInView: 2 });

        await selectLayerNode(page, 'e2e_points');
        await expect(layerToolbarButton(page, 'zoom-to')).toBeVisible();
    });

    for (const format of ['image/png; mode=8bit', 'image/jpeg', 'image/png']) {
        test(`The tile format ${format} of a WMS service is used by its layers`, fromScenario(
            'Maps/Options/Catalog — Change the layer format on a service',
            'Interoperability — GetMap format (@GH-9031 @GH-8906)'
        ), async({ page, data }) => {
            const catalog = await openCatalog(page, data);

            await selectService(page, catalog, SERVICES.wms);
            await editService(page, catalog);
            await test.step('Check: the 8 bit PNG is among the tile formats offered', async() => {
                await settingSelect(catalog, 'Tile').locator('.Select-arrow-zone').click();
                await expect(page.locator('.Select-option').filter({ hasText: /^image\/png; mode=8bit$/ })).toHaveCount(1);
                await page.keyboard.press('Escape');
            });
            await settingSelect(catalog, 'Tile').locator('.Select-arrow-zone').click();
            await page.locator('.Select-option').filter({ hasText: new RegExp(`^${format.replace(/[/;=]/g, '\\$&')}$`) }).click();
            await saveService(page, catalog);

            // The saved service opens again with the format set.
            await editService(page, catalog);
            await expect(settingSelect(catalog, 'Tile').locator('.Select-value-label')).toHaveText(format);
            await saveService(page, catalog);

            const getMap = nextGetMap(page);
            await addFixtureAndOpenSettings(page, catalog, 'eye-open');
            const loaded = new URL((await getMap).url()).searchParams;
            expect(loaded.get('FORMAT')).toBe(format);
            await expect(page.locator('.ms-display-form .format-select .Select-value-label')).toHaveText(format);

            // The tiles of the next zoom level, half as wide, are requested in the same format.
            const tileWidth = (params) => {
                const [minx, , maxx] = params.get('BBOX').split(',').map(Number);
                return maxx - minx;
            };
            const zoomedGetMap = page.waitForRequest((r) => /request=GetMap/i.test(r.url()) && r.url().includes(encodeURIComponent(FIXTURE_LAYER_NAME))
                && tileWidth(new URL(r.url()).searchParams) < tileWidth(loaded) * 0.75);
            await page.locator('button.square-button.btn-primary:has(.glyphicon-plus)').click();
            expect(new URL((await zoomedGetMap).url()).searchParams.get('FORMAT')).toBe(format);
        });
    }

    test('Single tile set on a WMS service applies to its layers', fromScenario('Maps/Options/Catalog — Allow the Single Tile size on WMS service (@GH-8905)'), async({ page, data }) => {
        const catalog = await openCatalog(page, data);

        await editService(page, catalog);
        await catalog.getByRole('checkbox', { name: /Single Tile/ }).check();
        await saveService(page, catalog);

        const getMap = nextGetMap(page);
        await addFixtureAndOpenSettings(page, catalog, 'eye-open');
        const params = new URL((await getMap).url()).searchParams;
        expect(params.get('TILED')).toBe('false');
        expect(params.get('WIDTH')).not.toBe('256');
        await expect(page.getByRole('checkbox', { name: 'Single Tile' })).toBeChecked();
    });

    test('The server type rules the GeoServer options of a service', fromScenario(
        'Maps/Options/Catalog — Change Server Type (@GH-9295 @GH-10480)',
        'Maps/Options/Catalog — Use Cache Options from WMS service (@GH-10281)'
    ), async({ page, data }) => {
        const catalog = await openCatalog(page, data);
        const tileGrids = catalog.getByRole('checkbox', { name: /Use remote custom tile grids/ });

        await test.step('Select No Vendor: the GeoServer options go, Tile and Information sheet stay enabled', async() => {
            await editService(page, catalog);
            await expect(tileGrids).toHaveCount(1);
            await pickSetting(page, catalog, 'Server Type', 'No Vendor');
            await expect(tileGrids).toHaveCount(0);
            await expect(settingSelect(catalog, 'Tile')).not.toHaveClass(/is-disabled/);
            await expect(settingSelect(catalog, 'Information sheet')).not.toHaveClass(/is-disabled/);
        });

        await test.step('Select GeoServer, use the remote tile grids and save', async() => {
            await pickSetting(page, catalog, 'Server Type', 'GeoServer');
            await tileGrids.check();
            await saveService(page, catalog);
        });

        await test.step('The layers of the service use the cache options', async() => {
            await addFixtureAndOpenSettings(page, catalog, 'eye-open');
            await expect(page.getByRole('checkbox', { name: 'Use cache options' })).toBeChecked();
        });
    });

    test('The information sheet formats of a CSW service are offered unless it has no vendor', fromScenario('Maps/Options/Catalog — Change Server Type (@GH-9295 @GH-10480)'), async({ page, data }) => {
        const catalog = await openCatalog(page, data);
        const informationSheet = settingSelect(catalog, 'Information sheet');

        await test.step('Edit the GeoServer CSW service', async() => {
            await selectService(page, catalog, SERVICES.csw);
            await editService(page, catalog);
        });

        await test.step('Open the Information sheet menu: the formats of the server appear', async() => {
            await informationSheet.locator('.Select-arrow-zone').click();
            await expect(page.locator('.Select-option')).toHaveText(['text/plain', 'text/html', 'application/json']);
            await page.keyboard.press('Escape');
        });

        await test.step('With No Vendor the formats cannot be read from the server', async() => {
            await pickSetting(page, catalog, 'Server Type', 'No Vendor');
            await expect(informationSheet).toHaveClass(/is-disabled/);
            await expect(settingSelect(catalog, 'Tile')).toHaveClass(/is-disabled/);
        });
    });

    test('Crop to projection extent set on a service is kept by its layers', fromScenario('Maps/Options/Catalog — Cropping WMS Layers to map projection extent (@GH-12302)'), async({ page, data }) => {
        const catalog = await openCatalog(page, data);

        await editService(page, catalog);
        await catalog.getByRole('checkbox', { name: /Crop to projection extent/ }).check();
        await saveService(page, catalog);

        await addFixtureAndOpenSettings(page, catalog, 'eye-open');
        const crop = page.getByRole('checkbox', { name: 'Crop to projection extent' });
        await expect(crop).toBeChecked();
        await crop.uncheck();
        await expect(crop).not.toBeChecked();

        await test.step('Close the settings with the X', async() => {
            await page.locator('.ms-close:has(.glyphicon-1-close)').filter({ visible: true }).first().click();
            await expect(crop).toHaveCount(0);
        });
    });

    for (const [format, view] of [['text/html', /HTML/], ['application/json', /PROPERTIES/]]) {
        test(`The information sheet format ${format} of a service sets the identify view of its layers`, fromScenario('Interoperability — Supported GetFeatureInfo formats (@GH-9007)'), async({ page, data }) => {
            // With application/json the layer is added with no identify view of its own: its
            // Feature Info tab lists none, where the scenario expects PROPERTIES.
            test.fail(format === 'application/json');
            const catalog = await openCatalog(page, data);

            await editService(page, catalog);
            await catalog.locator('.Select-control').nth(2).locator('.Select-arrow-zone').click();
            await expect(page.locator('.Select-option')).toHaveText(['text/plain', 'text/html', 'application/json']);
            await page.locator('.Select-option').filter({ hasText: format }).click();
            await saveService(page, catalog);

            await addFixtureAndOpenSettings(page, catalog, 'map-marker');
            await expect(page.locator('.ms-feature-info-views .Select-value-label')).toHaveText(view);
        });
    }

    test('The sort by of a CSW service orders its records', fromScenario('Maps/Options/Catalog — SortyBy parameter in the CSW Catalog (@GH-10034)'), async({ page, data }) => {
        const catalog = await openCatalog(page, data);
        // A card shows the title of the record, then its identifier.
        const identifiers = async() => (await catalog.locator('.ms-catalog-card').allInnerTexts()).map((text) => text.trim().split('\n')[1]);

        /** Sets the sort by of the service and saves it; returns the GetRecords request sent. */
        async function sortBy(order) {
            await editService(page, catalog);
            // The order is chosen first: choosing it while the name is still debounced drops the name.
            await catalog.locator('.sort-by .Select-control .Select-arrow-zone').click();
            await page.locator('.Select-option').filter({ hasText: order }).click();
            await expect(catalog.locator('.sort-by .Select-value-label')).toHaveText(order);
            await catalog.getByPlaceholder('Enter a name').fill('dc:identifier');
            // The field hands the name to the service 300 ms after the last key: a time-based
            // debounce, with nothing on the page to wait for.
            await page.waitForTimeout(600);
            const request = page.waitForRequest((r) => r.method() === 'POST' && /SortBy/.test(r.postData() ?? ''));
            await catalog.getByRole('button', { name: 'Save' }).click();
            const body = (await request).postData();
            expect(body).toContain('<ogc:PropertyName>dc:identifier</ogc:PropertyName>');

            return body;
        }

        await test.step('Select the GeoServer CSW service and search: its records are listed', async() => {
            await selectService(page, catalog, SERVICES.csw);
            // The CSW service is not searched when selected.
            await catalog.locator('.ms-resources-search-field button:has(.glyphicon-search)').click();
            await expect.poll(identifiers, { timeout: 20000 }).toHaveLength(CSW_RECORDS.length);
        });

        await test.step('Edit, sort by identifier descending and save: the records are in that order', async() => {
            expect(await sortBy('DESC')).toContain('<ogc:SortOrder>DESC</ogc:SortOrder>');
            await expect.poll(identifiers, { timeout: 20000 }).toEqual([...CSW_RECORDS].reverse());
        });

        await test.step('Edit, sort ascending and save: the order is reversed', async() => {
            expect(await sortBy('ASC')).toContain('<ogc:SortOrder>ASC</ogc:SortOrder>');
            await expect.poll(identifiers, { timeout: 20000 }).toEqual(CSW_RECORDS);
        });
    });

    test('Editing services is reserved to the configured roles', testDetails(fromScenario('Maps/Options/Catalog — Edit Icons (plus sign and pencil) for NON-ADMIN role users (@GH-9974)'), GLOBAL_STATE), async({ page, data }) => {
        const payload = await viewerContextPayload(page, { cfg: { Catalog: { editingAllowedRoles: ['ADMIN'] } } });
        const context = await data.context({ data: payload });
        await data.publish(context);
        const user = await data.user({ password: 'E2ePassword!1', reuse: true });
        const serviceButtons = page.locator('.ms-catalog-service-btn');

        async function openContextCatalog() {
            await openAppTarget(page, `#/context/${context.name}`);
            await page.locator('button:has(.glyphicon-folder-open)').first().click();
            await expect(page.locator('.ms-catalog-panel')).toBeVisible({ timeout: 20000 });
        }

        await openContextCatalog();
        await expect(serviceButtons).toHaveCount(2);

        await logout(page);
        await openContextCatalog();
        await expect(serviceButtons).toHaveCount(0);

        await login(page, user.name, user.password);
        await openContextCatalog();
        await expect(serviceButtons).toHaveCount(0);
    });

    test('The catalog opens as a dialog when configured so', fromScenario('Maps/Options/Catalog — Open Catalog on Dialog view (@GH-12487)'), async({ page, data }) => {
        const payload = await viewerContextPayload(page, { cfg: { Catalog: { defaultView: 'dialog' } } });
        const context = await data.context({ data: payload });

        const catalogButton = page.locator('button:has(.glyphicon-folder-open)').first();
        // The dialog view lays the records out as a grid; the panel view is a side list.
        const catalog = page.locator('.ms-catalog-grid-wrapper');

        await openAppTarget(page, `#/context/${context.name}`);
        for (let time = 0; time < 2; time++) {
            await catalogButton.click();
            await expect(catalog).toBeVisible({ timeout: 20000 });
            await expect(catalog.locator('button:has(.glyphicon-minus)')).toBeVisible();
            await expect(catalog.locator('button:has(.glyphicon-1-full-screen)')).toHaveCount(0);
            await catalog.locator('button:has(.glyphicon-1-close)').first().click();
            await expect(catalog).toBeHidden();
        }
    });
});
