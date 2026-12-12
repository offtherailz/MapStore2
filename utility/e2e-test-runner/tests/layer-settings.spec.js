import { test, expect, describeIfFeature, fromScenario } from './fixtures.js';
import { hasFeature, getServiceUrl } from './config.js';
import { login } from './helpers/auth.js';
import { openAppTarget } from './helpers/navigation.js';
import { saveFromViewer } from './helpers/details.js';
import { switchLanguage, ITALIAN } from './helpers/language.js';
import { mapPixels } from './helpers/pixels.js';
import { fixtureLayer, mapConfig, openMapViewer, openLayersDrawer, selectLayerNode, layerToolbarButton, FIXTURE_LAYER_NAME, FIXTURE_LAYER_TITLE } from './helpers/map.js';

const background = () => fixtureLayer({ id: 'e2e_background', title: 'E2E background', group: 'background', search: undefined, visibility: false });

function romeMap(layers) {
    const config = mapConfig(layers);
    config.map.center = { x: 12.4964, y: 41.9028, crs: 'EPSG:4326' };
    config.map.zoom = 10;

    return config;
}

/**
 * Opens a tab of the settings of a layer. The tabs carry only a glyph: wrench General,
 * eye-open Display, list Fields, dropper Style, map-marker Feature Info.
 */
async function openSettings(page, title, glyph) {
    await openLayersDrawer(page);
    await selectLayerNode(page, title);
    await layerToolbarButton(page, 'wrench').click();
    await page.locator(`a:has(.glyphicon-${glyph})`).filter({ visible: true }).first().click();
}

/** Picks an option of the react-select following a label of the settings panel. */
async function pickOption(page, label, option) {
    const control = page.getByText(label, { exact: true }).locator('xpath=following::*[contains(@class,"Select-control")][1]');
    await control.locator('.Select-arrow-zone').click();
    await page.locator('.Select-option').filter({ hasText: new RegExp(`^${option}$`) }).first().click();
}

async function closeSettings(page) {
    await page.locator('.ms-close:has(.glyphicon-1-close)').filter({ visible: true }).first().click();
}

/** Error notifications and alerts: the scenarios end with "no error is shown". */
function errors(page) {
    return page.locator('.notification-error, .alert-danger').filter({ visible: true });
}

/** Colours of the `e2e_points_by_category` style: the capital and the other cities. */
const CAPITAL = '#d7191c';
const CITY = '#2b83ba';

function nextGetMap(page, predicate = () => true) {
    return page.waitForRequest((r) => /request=GetMap/i.test(r.url()) && r.url().includes(encodeURIComponent(FIXTURE_LAYER_NAME)) && predicate(new URL(r.url())));
}

/** Alias input of a field of the Fields tab: each field is a row of inputs, name, alias, type. */
function fieldAlias(page, field) {
    return page.locator(`input[value="${field}"]`).locator('xpath=following::input[1]');
}

/** Opens the "Localize text" popup of a localized input, from the flag next to it. */
async function openLocalize(page, input) {
    await input.locator('xpath=following::a[.//span[contains(@class,"glyphicon-flag")]][1]').click();
    const popup = page.locator('.modal-dialog').filter({ hasText: 'Localize text' });
    await expect(popup).toBeVisible();

    return popup;
}

/**
 * Localizes a text: one translation per language, by the name of the language, then Close.
 *
 * @param {object} translations e.g. { English: 'E2E cities', Italiano: 'E2E città' }
 */
async function localize(page, input, translations) {
    const popup = await openLocalize(page, input);
    for (const [language, text] of Object.entries(translations)) {
        await popup.getByPlaceholder(language, { exact: true }).fill(text);
    }
    await popup.getByRole('button', { name: 'Close' }).click();
    await expect(popup).toHaveCount(0);
}

/** Exports the open map in the MapStore format, from the export tool of the side bar. */
async function exportMapStoreJson(page) {
    await page.locator('button.btn-tray:has(.glyphicon-download)').click();
    const exportPanel = page.locator('.export-panel');
    await exportPanel.getByRole('button', { name: 'MapStore' }).click();
    const download = page.waitForEvent('download');
    await exportPanel.getByRole('button', { name: 'Export' }).click();

    return Buffer.concat(await (await (await download).createReadStream()).toArray()).toString();
}

describeIfFeature('geoserverIntegration', 'Layer settings', () => {
    test.beforeEach(async({ page }) => {
        test.skip(!hasFeature('geoserverDb'), 'Requires feature geoserverDb');
        await login(page);
    });

    test('The image format of a layer is used by its requests', fromScenario('Maps/TOC — Change Format'), async({ page, data }) => {
        const map = await data.map({ data: romeMap([background(), fixtureLayer()]) });

        await openMapViewer(page, map.id);
        await openSettings(page, FIXTURE_LAYER_TITLE, 'eye-open');
        const getMap = nextGetMap(page, (url) => url.searchParams.get('FORMAT') === 'image/jpeg');
        await pickOption(page, 'Format', 'image/jpeg');
        await getMap;
        await closeSettings(page);
        await expect(errors(page)).toHaveCount(0);
    });

    test('The tile size of a layer is used by its requests', fromScenario('Maps/TOC — Change Layer Tile Size'), async({ page, data }) => {
        const map = await data.map({ data: romeMap([background(), fixtureLayer()]) });

        await openMapViewer(page, map.id);
        await openSettings(page, FIXTURE_LAYER_TITLE, 'eye-open');
        const getMap = nextGetMap(page, (url) => url.searchParams.get('WIDTH') === '512' && url.searchParams.get('HEIGHT') === '512');
        await pickOption(page, 'Tile size (WMS)', '512');
        await getMap;
        await closeSettings(page);
        await expect(errors(page)).toHaveCount(0);
    });

    test('Single tile asks the whole view in one request', fromScenario('Maps/TOC — Set Single Tile and Force proxy options'), async({ page, data }) => {
        const map = await data.map({ data: romeMap([background(), fixtureLayer()]) });
        const scale = page.getByRole('combobox', { name: 'Scale:' });
        const getMaps = [];
        page.on('request', (request) => {
            const url = request.url();
            if (/request=GetMap/i.test(url) && url.includes(encodeURIComponent(FIXTURE_LAYER_NAME))) {
                getMaps.push(new URL(url).searchParams);
            }
        });
        const layerLoaded = () => expect(page.locator('.ms-node-layer').filter({ hasText: FIXTURE_LAYER_TITLE }).locator('.inline-loader-bar')).toBeHidden({ timeout: 20000 });

        await openMapViewer(page, map.id);
        await openSettings(page, FIXTURE_LAYER_TITLE, 'eye-open');

        await test.step('Enable Single Tile: one request for the whole view', async() => {
            const getMap = nextGetMap(page, (url) => url.searchParams.get('TILED') === 'false' && Number(url.searchParams.get('WIDTH')) > 512);
            await page.getByRole('checkbox', { name: 'Single Tile' }).check();
            await getMap;
            await closeSettings(page);
            await layerLoaded();
        });

        await test.step('Zoom in the map: the layer is asked once, as a single tile', async() => {
            getMaps.length = 0;
            await scale.selectOption('11');
            await expect.poll(() => getMaps.length, { timeout: 20000 }).toBeGreaterThan(0);
            await layerLoaded();
            expect(getMaps.length).toBe(1);
            expect(getMaps[0].get('TILED')).toBe('false');
            expect(Number(getMaps[0].get('WIDTH'))).toBeGreaterThan(512);
        });
    });

    test('The remote tile grids of the service are used when enabled', fromScenario('Maps/TOC — Use remote custom tiles grid options'), async({ page, data }) => {
        const map = await data.map({ data: romeMap([background(), fixtureLayer({ format: 'image/png' })]) });

        await openMapViewer(page, map.id);
        await openSettings(page, FIXTURE_LAYER_TITLE, 'eye-open');
        await expect(page.getByRole('checkbox', { name: 'Use cache options' })).toBeChecked();
        // The grids are read from the WMTS capabilities of the GeoServer tile cache.
        const remoteGrids = page.locator('.ms-wms-cache-options-toolbar button:has(.glyphicon-grid-regular)');
        const capabilities = page.waitForRequest((r) => /gwc\/service\/wmts/i.test(r.url()) && /GetCapabilities/i.test(r.url()));
        await remoteGrids.click();
        await capabilities;
        await expect(page.locator('.ms-wms-cache-options-toolbar button.active')).toBeVisible();

        await test.step('Hover the info button: the tile grids information shows the grid in use highlighted', async() => {
            await page.locator('.ms-wms-cache-options-toolbar .glyphicon-info-sign').hover();
            const popover = page.locator('.popover').filter({ hasText: 'Tile grids information' });
            await expect(popover).toBeVisible();
            // The grid of the map projection with the 256 pixels tiles of the layer.
            const inUse = popover.locator('tr.bg-success').filter({ has: page.locator('td', { hasText: /^EPSG:(900913|3857)$/ }) });
            await expect(inUse).toHaveCount(1);
            const [id, crs, size] = await inUse.locator('td').allInnerTexts();
            expect(crs).toMatch(/^EPSG:(900913|3857)$/);
            expect(size).toBe('256');
            await expect(popover).toContainText(`The tile grid '${id}' matches the current map projection and the tile size selected for this layer`);
            // The format of the layer is one of the cached ones, highlighted as well.
            await expect(popover.locator('.bg-success').filter({ hasText: /^image\/png$/ })).toHaveCount(1);
        });
    });

    test('A layer is hidden outside its visibility limits', fromScenario('Maps/TOC — Enable Visibility limits (@GH-9775 @GH-10355 @GH-10739)'), async({ page, data }) => {
        // An empty background, which allows any projection.
        const empty = { id: 'e2e_empty_background', type: 'empty', group: 'background', title: 'Empty background', visibility: true };
        const map = await data.map({ data: romeMap([empty, fixtureLayer({ style: 'e2e:e2e_points_by_category' })]) });
        const node = page.locator('.ms-node-layer').filter({ hasText: FIXTURE_LAYER_TITLE });
        const scale = page.getByRole('combobox', { name: 'Scale:' });
        // Rome, at the centre of the map, is the capital of the style.
        const capitalPixels = () => mapPixels(page, CAPITAL, 12);
        const zoomTo = async(zoom) => {
            await scale.selectOption(String(zoom));
            await expect(scale).toHaveValue(String(zoom));
        };

        await openMapViewer(page, map.id);
        await expect.poll(capitalPixels, { timeout: 20000 }).toBeGreaterThan(20);

        await test.step('Display tab: enable the visibility limits, set the max and the min value', async() => {
            await openSettings(page, FIXTURE_LAYER_TITLE, 'eye-open');
            // The limits are on by default: only the values are set.
            await expect(page.locator('.ms-visibility-limits-form-title input[type="checkbox"]')).toBeChecked();
            // Visible between 1:144,448 (zoom 12) and 1:1,155,583 (zoom 9).
            await page.locator('.Select').filter({ hasText: 'Select max value' }).locator('.Select-arrow-zone').click();
            await page.locator('.Select-option').filter({ hasText: /^1 : 1155583\s*$/ }).click();
            await page.locator('.Select').filter({ hasText: 'Select min value' }).locator('.Select-arrow-zone').click();
            await page.locator('.Select-option').filter({ hasText: /^1 : 144448\s*$/ }).click();
            await closeSettings(page);
        });

        await test.step('Zoom out beyond the max value: the layer is not drawn', async() => {
            await zoomTo(8);
            await expect(node).toHaveClass(/\binactive\b/);
            await expect.poll(capitalPixels, { timeout: 20000 }).toBe(0);
            expect(await mapPixels(page, CITY, 12)).toBe(0);
        });

        await test.step('Zoom in within the limits: the layer is drawn', async() => {
            await zoomTo(10);
            await expect(node).not.toHaveClass(/\binactive\b/);
            await expect.poll(capitalPixels, { timeout: 20000 }).toBeGreaterThan(20);
        });

        await test.step('Zoom in beyond the min value: the layer is not drawn', async() => {
            await zoomTo(13);
            await expect(node).toHaveClass(/\binactive\b/);
            await expect.poll(capitalPixels, { timeout: 20000 }).toBe(0);
        });

        await test.step('Click on EPSG:4326: the limits act as in EPSG:3857', async() => {
            await page.getByRole('button', { name: 'EPSG:3857' }).click();
            await page.getByText('EPSG:4326', { exact: true }).filter({ visible: true }).last().click();
            await expect(page.getByRole('button', { name: 'EPSG:4326' })).toBeVisible();
            // The scales of the selector change with the projection: they are picked by value.
            const scales = await scale.locator('option').evaluateAll((options) => options.map((option) => [Number(option.value), Number(option.textContent.split(':')[1].replace(/\D/g, ''))]));
            // The scale of each zoom in EPSG:4326, out of, within and below the limits.
            const beyondMax = scales.filter(([, denominator]) => denominator > 1155583 * 1.05).pop()[0];
            const within = scales.find(([, denominator]) => denominator < 1155583 / 1.05 && denominator > 144448 * 1.05)[0];
            const beyondMin = scales.find(([, denominator]) => denominator < 144448 / 1.05)[0];
            await zoomTo(beyondMax);
            await expect(node).toHaveClass(/\binactive\b/);
            await expect.poll(capitalPixels, { timeout: 20000 }).toBe(0);
            await zoomTo(within);
            await expect(node).not.toHaveClass(/\binactive\b/);
            await expect.poll(capitalPixels, { timeout: 20000 }).toBeGreaterThan(20);
            await zoomTo(beyondMin);
            await expect(node).toHaveClass(/\binactive\b/);
            await expect.poll(capitalPixels, { timeout: 20000 }).toBe(0);
        });
    });

    test('The description of a layer stays when moving between tabs', fromScenario('Maps/TOC — Change layer description (@GH-11397)'), async({ page, data }) => {
        const map = await data.map({ data: romeMap([background(), fixtureLayer({ description: 'E2E layer description' })]) });

        await openMapViewer(page, map.id);
        await openSettings(page, FIXTURE_LAYER_TITLE, 'wrench');
        await expect(page.locator('textarea').first()).toHaveValue('E2E layer description');
        await page.locator('a:has(.glyphicon-dropper)').filter({ visible: true }).first().click();
        await page.locator('a:has(.glyphicon-wrench)').filter({ visible: true }).first().click();
        await expect(page.locator('textarea').first()).toHaveValue('E2E layer description');
    });

    test('Field aliases, also localized, are shown by the attribute table and kept by the exported map', fromScenario('Maps/TOC/Fields — Fields tab (@GH-9127 @GH-9136)'), async({ page, data }) => {
        const map = await data.map({ data: romeMap([background(), fixtureLayer()]) });
        const headers = () => page.locator('.react-grid-HeaderRow').first().locator('.react-grid-HeaderCell').allInnerTexts()
            .then((titles) => titles.map((title) => title.trim()).filter(Boolean));
        const openTable = async() => {
            await layerToolbarButton(page, 'features-grid').click();
            await expect(page.locator('.react-grid-Row').first()).toBeVisible({ timeout: 30000 });
        };
        let exported;

        await openMapViewer(page, map.id);

        await test.step('Fields tab: change the alias of each attribute, localize the one of category', async() => {
            await openSettings(page, FIXTURE_LAYER_TITLE, 'list');
            for (const [field, alias] of [['id', 'E2E id'], ['name', 'E2E name'], ['category', 'E2E kind'], ['population', 'E2E people']]) {
                await fieldAlias(page, field).fill(alias);
            }
            await localize(page, fieldAlias(page, 'category'), { English: 'E2E kind (en)', Italiano: 'E2E tipo' });
            await closeSettings(page);
        });

        await test.step('Attribute table: the titles of the attributes are in the current language', async() => {
            await openTable();
            expect(await headers()).toEqual(['E2E id', 'E2E name', 'E2E kind (en)', 'E2E people']);
            await page.locator('.feature-grid-container button:has(.glyphicon-1-close)').last().click();
        });

        await test.step('Save the map and export it as a json file: the localized aliases are kept', async() => {
            await saveFromViewer(page);
            exported = await exportMapStoreJson(page);
            const layer = JSON.parse(exported).map.layers.find((item) => item.name === FIXTURE_LAYER_NAME && item.group !== 'background');
            expect(layer.fields.find((field) => field.name === 'category').alias).toEqual({ 'default': 'E2E kind', 'en-US': 'E2E kind (en)', 'it-IT': 'E2E tipo' });
            expect(layer.fields.find((field) => field.name === 'name').alias).toBe('E2E name');
        });

        await test.step('Import the exported map in a new map: the Fields tab has the localized aliases', async() => {
            await openAppTarget(page, '#/viewer/new');
            await expect(page.locator('.ms-drawer-menu-button')).toBeVisible({ timeout: 30000 });
            await page.locator('button:has(.glyphicon-upload)').first().click();
            await expect(page.getByText('Drop your map context or vector files here')).toBeVisible();
            await page.locator('input[type="file"]').setInputFiles({ name: 'e2e-fields.json', mimeType: 'application/json', buffer: Buffer.from(exported) });
            await openSettings(page, FIXTURE_LAYER_TITLE, 'list');
            await expect(fieldAlias(page, 'category')).toHaveValue('E2E kind');
            const translations = await openLocalize(page, fieldAlias(page, 'category'));
            await expect(translations.getByPlaceholder('English', { exact: true })).toHaveValue('E2E kind (en)');
            await expect(translations.getByPlaceholder('Italiano', { exact: true })).toHaveValue('E2E tipo');
            await translations.getByRole('button', { name: 'Close' }).click();
            await closeSettings(page);
        });

        await test.step('Open the saved map and change the language: the attribute table shows the alias of the new language', async() => {
            // The imported map has unsaved changes: leaving it by its route asks for a confirmation, a new load does not.
            await page.goto('about:blank');
            await openMapViewer(page, map.id);
            await switchLanguage(page, ITALIAN);
            await openLayersDrawer(page);
            await selectLayerNode(page);
            await openTable();
            expect(await headers()).toEqual(['E2E id', 'E2E name', 'E2E tipo', 'E2E people']);
        });
    });

    test('The title of a layer is shown in the current language', fromScenario('Maps/TOC — Set language for a layer Title'), async({ page, data }) => {
        const map = await data.map({ data: romeMap([background(), fixtureLayer()]) });
        const titles = () => page.locator('.ms-node-layer .ms-node-title').allInnerTexts();

        await openMapViewer(page, map.id);

        await test.step('Settings: localize the title, a title for each language', async() => {
            await openSettings(page, FIXTURE_LAYER_TITLE, 'wrench');
            const title = page.locator('.ms-side-panel').getByText('Title', { exact: true }).first().locator('xpath=following::input[1]');
            await expect(title).toHaveValue(FIXTURE_LAYER_TITLE);
            await localize(page, title, { English: 'E2E cities', Italiano: 'E2E città' });
            await closeSettings(page);
        });

        await test.step('The title of the layer is in the current language', async() => {
            await expect.poll(titles).toEqual(['E2E cities']);
        });

        await test.step('Save the map and change the language: the title of the layer follows', async() => {
            await saveFromViewer(page);
            await switchLanguage(page, ITALIAN);
            await openLayersDrawer(page);
            await expect.poll(titles).toEqual(['E2E città']);
        });
    });

    test('An identify template shows an image whose URL depends on the feature', fromScenario('Maps/TOC/Template — Parametric image (@GH-9254)'), async({ page, data }) => {
        const map = await data.map({ data: romeMap([background(), fixtureLayer()]) });
        const imageUrl = `${getServiceUrl('geoserver')}/wms?SERVICE=WMS&REQUEST=GetLegendGraphic&FORMAT=image/png&LAYER=${FIXTURE_LAYER_NAME}&e2e=\${properties.name}`;

        await openMapViewer(page, map.id);
        await openSettings(page, FIXTURE_LAYER_TITLE, 'map-marker');
        await page.getByRole('button', { name: 'Add new identify view' }).click();
        await page.locator('.ms-feature-info-views .Select-arrow-zone').click();
        await page.locator('.Select-option').filter({ hasText: 'TEMPLATE' }).click();
        await page.locator('.ms-feature-info-views button:has(.glyphicon-pencil)').first().click();
        const editor = page.locator('.ms-feature-info-editor');
        await editor.locator('.public-DraftEditor-content').click();
        await page.keyboard.type('E2E picture of ${properties.name}', { delay: 10 });
        await editor.locator('.rdw-image-wrapper .rdw-option-wrapper').first().click();
        await page.locator('.rdw-image-modal-url-input').fill(imageUrl);
        await page.locator('.rdw-image-modal-btn').filter({ hasText: 'Add' }).click();
        await expect(editor.locator('.public-DraftEditor-content img')).toHaveCount(1);
        // The editor forwards its content after a debounce: closing it before drops the last edits.
        await page.waitForTimeout(1000);
        await editor.getByRole('button', { name: 'Close', exact: true }).click();
        await expect(editor).toBeHidden();
        await closeSettings(page);

        const box = await page.locator('.ol-viewport').boundingBox();
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
        await expect(page.getByText('E2E picture of Roma')).toBeVisible({ timeout: 20000 });
        await expect(page.locator('img[src*="e2e=Roma"]')).toBeVisible();
    });
});
