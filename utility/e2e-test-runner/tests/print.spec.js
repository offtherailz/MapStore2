import { readFile } from 'node:fs/promises';
import { inflateSync } from 'node:zlib';
import { test, expect, describeIfFeature, fromScenario } from './fixtures.js';
import { hasFeature, getServiceUrl } from './config.js';
import { login } from './helpers/auth.js';
import { fixtureLayer, mapConfig, openMapViewer } from './helpers/map.js';
import { annotationLayer, viewerContextPayload } from './helpers/content.js';
import { openAppTarget } from './helpers/navigation.js';
import { servedLocalConfig, servedPluginCfg } from './helpers/localConfig.js';
import { squareAnnotation, editAnnotations, applyAndSave, savedAnnotations } from './helpers/annotations.js';

// The print service runs inside the MapStore container and downloads the layers itself:
// the layer points to the GeoServer container by its network name, which the service
// can resolve. The browser cannot, so its requests are routed to the published port:
// otherwise the layers fail to load and are left out of the printout.
const INTERNAL_GEOSERVER = 'http://e2e-geoserver:8080/geoserver';
const INTERNAL_WMS = `${INTERNAL_GEOSERVER}/wms`;

/** Scale of the maps of this suite (zoom 5 in EPSG:3857), as the footer shows it. */
const MAP_SCALE = 18489335;

/** Page sizes, in points, of the layouts of the default print configuration. */
const PAGE_SIZES = { A2: [1191, 1684], A4: [595, 842] };

const printPanel = (page) => page.locator('.modal-dialog, [role="dialog"]').filter({ hasText: 'Coordinates System' }).last();

/** Text layer that the PDF viewer of the print panel lays over the rendered page. */
const previewText = (page) => page.locator('.react-pdf__Page__textContent');

const scaleBoxValue = (panel) => panel.locator('#mappreview-scalebox select option:checked');

async function openPrint(page) {
    await page.locator('button:has(.glyphicon-print)').first().click();
    const panel = printPanel(page);
    await expect(panel.getByRole('button', { name: 'Print', exact: true }).last()).toBeEnabled({ timeout: 30000 });

    return panel;
}

/**
 * Prints from the open print panel; returns the spec sent to the print service and the
 * printout response.
 */
async function print(page) {
    const created = page.waitForResponse((response) => response.url().includes('/pdf/create.json'));
    const printout = page.waitForResponse((response) => /\/pdf\/[^/]+\.printout/.test(response.url()), { timeout: 60000 });
    await printPanel(page).getByRole('button', { name: 'Print', exact: true }).last().click();
    const response = await created;
    expect(response.ok()).toBe(true);

    return { spec: JSON.parse(response.request().postData()), printout: await printout };
}

/** Prints and checks that a PDF comes back and is shown in the preview; returns its bytes. */
async function printPdf(page) {
    const { spec, printout } = await print(page);
    expect(printout.ok()).toBe(true);
    const pdf = await printout.body();
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    await expect(page.locator('.react-pdf__Page__canvas')).toBeVisible({ timeout: 20000 });
    await expect(page.getByText('Failed to load PDF file')).toHaveCount(0);

    return { spec, pdf };
}

/**
 * Scale the print tool sends for a view at `scale`: that scale, or with fixed scales
 * (`useFixedScales` of the Print plugin) the closest one of the print service.
 *
 * @returns {Promise<(scale: number) => number>}
 */
async function printedScale(page) {
    const { useFixedScales } = await servedPluginCfg(page, 'Print');
    if (!useFixedScales) {
        return (scale) => scale;
    }
    const info = await page.request.get((await servedLocalConfig(page)).printUrl);
    expect(info.ok(), 'capabilities of the print service').toBe(true);
    const scales = (await info.json()).scales.map(({ value }) => Number(value));

    return (scale) => scales.reduce((closest, value) => Math.abs(value - scale) < Math.abs(closest - scale) ? value : closest);
}

/** Leaves the preview for the print settings. */
async function backToSettings(page) {
    await page.locator('button:has(.glyphicon-arrow-left)').filter({ visible: true }).click();
    await expect(printPanel(page)).toBeVisible();
}

/** Clicks the download button of the preview; returns the file name and its bytes. */
async function download(page) {
    const downloaded = page.waitForEvent('download');
    await page.locator('.print-download a').click();
    const file = await downloaded;

    return { name: file.suggestedFilename(), bytes: await readFile(await file.path()) };
}

/** The PDF source followed by the decoded content of its compressed streams (pages, object streams). */
function pdfStreams(pdf) {
    const source = pdf.toString('latin1');
    const streams = [source];
    for (const match of source.matchAll(/(?<!end)stream\r?\n/g)) {
        const start = match.index + match[0].length;
        try {
            streams.push(inflateSync(pdf.subarray(start, source.indexOf('endstream', start))).toString('latin1'));
        } catch {
            // Streams compressed with other filters (images) hold no text.
        }
    }

    return streams;
}

const unescapePdfString = (text) => text.replace(/\\([nrtbf()\\]|[0-7]{1,3})/g, (_, code) =>
    /^[0-7]/.test(code) ? String.fromCharCode(parseInt(code, 8)) : { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f' }[code] ?? code);

/**
 * Strings drawn on the pages of a printout. The print service writes its labels with a
 * standard font, so the text operators hold them as plain literal strings.
 */
function pdfTexts(pdf) {
    return pdfStreams(pdf).flatMap((stream) => [...stream.matchAll(/\(((?:\\.|[^\\)])*)\)\s*Tj/g)].map(([, text]) => unescapePdfString(text)));
}

/**
 * Layers of the map of a printout, as the print service groups them: one PDF layer
 * (optional content group) per WMS request, named after the layers drawn by it.
 */
function pdfMapLayers(pdf) {
    const names = pdfStreams(pdf).flatMap((stream) => [...stream.matchAll(/\/Name\(([^)]*)\)\/Type\/OCG/g)].map(([, name]) => name));

    return names.filter((name) => name !== 'map').sort();
}

/** Width and height of the first page of a PDF, in points. */
function pdfPageSize(pdf) {
    const [, box] = pdfStreams(pdf).join('\n').match(/\/MediaBox\s*\[([^\]]+)\]/);
    const [, , width, height] = box.trim().split(/\s+/).map(Number);

    return [width, height];
}

/**
 * Box of the map on the first page of a printout, in points from the bottom left corner
 * of the page: the print service clips the map to it.
 *
 * @returns {number[]} [left, bottom, width, height]
 */
function pdfMapBox(pdf) {
    const [, ...box] = pdfStreams(pdf).join('\n').match(/^([\d.]+) ([\d.]+) ([\d.]+) ([\d.]+) re\s+W\s+n\s/m);

    return box.map(Number);
}

/**
 * Images and icons placed on the pages of a printout without rotation: the scale they are
 * drawn at and their bottom left corner, in points.
 *
 * @returns {{scale: number, x: number, y: number}[]}
 */
function pdfImages(pdf) {
    return pdfStreams(pdf).flatMap((stream) => [...stream.matchAll(/q ([\d.]+) 0 -?0 \1 ([\d.]+) ([\d.]+) cm \/\w+ Do Q/g)]
        .map(([, scale, x, y]) => ({ scale: Number(scale), x: Number(x), y: Number(y) })));
}

/** Web Mercator (EPSG:3857) coordinates of a point given in degrees. */
function toMercator(lon, lat) {
    const radius = 6378137;

    return [radius * lon * Math.PI / 180, radius * Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360))];
}

/**
 * Marker of annotationLayer: its point, the size its style draws it at (the icon is 30x42
 * pixels, scaled to a height of 46) and the height of the icon itself.
 */
const MARKER = { point: [12.5, 41.9], width: 46 * 30 / 42, height: 46, iconHeight: 42 };

describeIfFeature('printing', 'Printing', () => {
    test.beforeEach(async({ page }) => {
        test.skip(!hasFeature('geoserverDb'), 'Requires feature geoserverDb');
        await page.route(`${INTERNAL_GEOSERVER}/**`, (route) =>
            route.continue({ url: route.request().url().replace(INTERNAL_GEOSERVER, getServiceUrl('geoserver')) }));
        await login(page);
    });

    test('Annotations are printed with the map', fromScenario('Maps/Options/Annotations — Print annotations (@GH-10342)'), async({ page, data }) => {
        const layer = fixtureLayer({ url: INTERNAL_WMS, search: undefined });
        const background = { ...layer, id: 'e2e_background', title: 'E2E background', group: 'background' };
        const annotations = annotationLayer({ title: 'E2E printed annotation', point: MARKER.point });
        const map = await data.map({ data: mapConfig([background, annotations]) });

        await openMapViewer(page, map.id);
        await openPrint(page);
        const { spec, pdf } = await printPdf(page);

        // The print request holds the marker on its point, with the size and the anchor
        // (bottom centre) of its style.
        const [x, y] = toMercator(...MARKER.point);
        const markers = spec.layers.flatMap((printLayer) => printLayer.geoJson?.features ?? [])
            .filter((feature) => feature.geometry?.type === 'Point');
        expect(markers).toHaveLength(1);
        expect(markers[0].geometry.coordinates).toEqual([expect.closeTo(x, 1), expect.closeTo(y, 1)]);
        expect(markers[0].properties.ms_style).toMatchObject({
            graphicWidth: expect.closeTo(MARKER.width, 3),
            graphicHeight: MARKER.height,
            graphicXOffset: expect.closeTo(-MARKER.width / 2, 3),
            graphicYOffset: -MARKER.height,
            rotation: 0,
            graphicOpacity: 1
        });

        // The PDF draws the icon at that size, in points, with its tip on the point.
        const [page0] = spec.pages;
        const metresPerPoint = page0.scale * 0.0254 / 72;
        const [left, bottom, width, height] = pdfMapBox(pdf);
        expect(pdfImages(pdf)).toContainEqual({
            scale: expect.closeTo(MARKER.height / MARKER.iconHeight, 3),
            x: expect.closeTo(left + width / 2 + (x - page0.center[0]) / metresPerPoint - MARKER.width / 2, 1),
            y: expect.closeTo(bottom + height / 2 + (y - page0.center[1]) / metresPerPoint, 1)
        });
    });

    test('A vertex removed from an annotation polygon is left out of the map and of the print', fromScenario('Maps/Options/Annotations — Edit Coordinate on Annotation'), async({ page, api, data }) => {
        const layer = fixtureLayer({ url: INTERNAL_WMS, search: undefined });
        const background = { ...layer, id: 'e2e_background', title: 'E2E background', group: 'background' };
        const map = await data.map({ data: mapConfig([background, squareAnnotation('E2E square annotation', [12.5, 41.9])]) });

        await openMapViewer(page, map.id);
        await editAnnotations(page, 'E2E square annotation');
        await page.getByRole('button', { name: /Geometries/ }).click();
        await page.locator('input[value="Polygon"]').click();
        const latitudes = page.getByRole('textbox', { name: 'lat' });
        await expect(latitudes).toHaveCount(4);
        // Third vertex: 37.9, 13.5.
        await latitudes.nth(2).locator('xpath=ancestor::*[.//button[.//*[contains(@class,"glyphicon-trash")]]][1]')
            .locator('button:has(.glyphicon-trash)').click();
        await expect(latitudes).toHaveCount(3);
        await applyAndSave(page);

        const [saved] = await savedAnnotations(api, map.id);
        const [ring] = saved.features.find((feature) => feature.geometry.type === 'Polygon').geometry.coordinates;
        expect(ring).toEqual([[11.5, 39.9], [13.5, 39.9], [11.5, 37.9], [11.5, 39.9]]);

        await openPrint(page);
        const { spec, printout } = await print(page);
        expect(printout.ok()).toBe(true);
        const printed = spec.layers.flatMap((printLayer) => printLayer.geoJson?.features ?? [])
            .find((feature) => feature.geometry?.type === 'Polygon');
        expect(printed.geometry.coordinates[0]).toHaveLength(4);
    });

    test('The feature highlighted by the geoprocessing tool is printed with the overlays', fromScenario('Maps/Options/Print — Print layer when visibility property is null | undefined (@GH-9995)'), async({ page, data }) => {
        const background = { ...fixtureLayer({ url: INTERNAL_WMS, search: undefined }), id: 'e2e_background', title: 'E2E background', group: 'background' };
        const areas = { ...fixtureLayer({ url: INTERNAL_WMS }), name: 'e2e:e2e_areas', title: 'e2e_areas', search: { type: 'wfs', url: `${INTERNAL_GEOSERVER}/wfs` } };
        const context = await data.context({ data: await viewerContextPayload(page, {
            layers: [background, areas],
            cfg: { Print: { overlayLayersOptions: { enabled: true } } },
            plugins: [{ name: 'GeoProcessing', cfg: { wpsUrl: `${getServiceUrl('geoserver')}/wps` } }]
        }) });
        await openAppTarget(page, `#/context/${context.name}`);
        await expect(page.locator('.ms-drawer-menu-button')).toBeVisible({ timeout: 30000 });

        await test.step('The area is chosen as source feature of the geoprocessing tool', async() => {
            const dropdown = (label) => page.getByText(label, { exact: true }).locator('xpath=following::div[contains(@class,"Select-control")][1]');
            await page.locator('button:has(.glyphicon-globe-settings)').first().click();
            await dropdown('Source Layer').click();
            await page.locator('.Select-menu-outer').getByText('e2e_areas', { exact: true }).click();
            // The list opens once the features of the layer are loaded.
            const option = page.locator('.Select-menu-outer .Select-option').first();
            await expect(async() => {
                if (!await option.isVisible()) {
                    await dropdown('Source Feature').locator('.Select-arrow-zone').click();
                }
                await expect(option).toBeVisible({ timeout: 2000 });
            }).toPass({ timeout: 30000 });
            await option.click();
            await expect(dropdown('Source Feature').locator('.Select-value-label')).toBeVisible();
        });

        // The outline of the fixture area, in the projection of the map.
        const [west, south] = toMercator(10.0, 42.0);
        const [east, north] = toMercator(10.4, 42.4);
        const highlighted = (spec) => spec.layers.flatMap((printLayer) => printLayer.geoJson?.features ?? [])
            .filter((feature) => /Polygon|LineString/.test(feature.geometry?.type ?? ''))
            .filter((feature) => {
                const points = feature.geometry.coordinates.flat(Infinity);
                const xs = points.filter((_, index) => index % 2 === 0);
                const ys = points.filter((_, index) => index % 2 === 1);

                return Math.abs(Math.min(...xs) - west) < 5 && Math.abs(Math.max(...xs) - east) < 5
                    && Math.abs(Math.min(...ys) - south) < 5 && Math.abs(Math.max(...ys) - north) < 5;
            });

        const panel = await openPrint(page);
        await test.step('Check: without the overlays the highlight is left out', async() => {
            const { spec } = await printPdf(page);
            expect(highlighted(spec)).toHaveLength(0);
            await backToSettings(page);
        });

        await test.step('Check: with "Include overlays" the outline of the area is printed', async() => {
            await panel.getByText('Include overlays').click();
            const { spec } = await printPdf(page);
            expect(highlighted(spec)).toHaveLength(1);
        });
    });

    test('A map is printed to PDF', fromScenario('Maps/Options/Print — Print a map'), async({ page, data }) => {
        const layer = fixtureLayer({ url: INTERNAL_WMS, search: undefined });
        const background = { ...layer, id: 'e2e_background', title: 'E2E background', group: 'background' };
        const map = await data.map({ data: mapConfig([background, layer]) });
        const printed = await printedScale(page);
        let panel;

        await test.step('Open the map and the print tool', async() => {
            await openMapViewer(page, map.id);
            await expect(page.locator('#mapstore-scalebox select option:checked')).toHaveText(`1 : ${MAP_SCALE}`);
            panel = await openPrint(page);
        });

        await test.step('Enter a title', async() => {
            await panel.getByPlaceholder('Enter a title...').fill('E2E printout');
        });

        await test.step('Zoom in on the preview: the printed scale follows the preview', async() => {
            const box = await panel.locator('#print_preview').boundingBox();
            await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
            await page.mouse.wheel(0, -100);
            // The preview reports its new view when its zoom animation ends: the print is
            // repeated until the printed scale reflects it.
            await expect(async() => {
                const { spec } = await print(page);
                await backToSettings(page);
                // One zoom level in: half the scale of the map (18489334.71).
                expect(Math.round(spec.pages[0].scale)).toBe(printed(9244667));
            }).toPass({ timeout: 20000 });
        });

        await test.step('Reset the zoom of the preview and add a rotation', async() => {
            await panel.locator('.print-mappreview-refresh').click();
            await expect(panel.locator('#print_preview .ol-rotate')).toHaveClass(/ol-hidden/);
            await panel.getByText('Rotation', { exact: true }).locator('xpath=following::input[1]').fill('45');
            // The preview map shows its reset-rotation control only while it is rotated.
            await expect(panel.locator('#print_preview .ol-rotate')).not.toHaveClass(/ol-hidden/);
        });

        await test.step('Print: the preview opens with the title, at the map scale, rotated', async() => {
            const { spec, pdf } = await printPdf(page);
            expect(spec.layout).toBe('A4_no_legend');
            expect(spec.mapTitle).toBe('E2E printout');
            expect(Math.round(spec.pages[0].scale)).toBe(printed(MAP_SCALE));
            // The print service turns the map the other way round than the preview.
            expect(spec.pages[0].rotation).toBe(-45);
            await expect(previewText(page)).toContainText('E2E printout');
            expect(pdfTexts(pdf)).toContain('E2E printout');
        });

        await test.step('Download the printout', async() => {
            const file = await download(page);
            expect(file.name).toBe('mapstore-print.pdf');
            expect(file.bytes.subarray(0, 5).toString()).toBe('%PDF-');
            expect(pdfTexts(file.bytes)).toContain('E2E printout');
            expect(pdfPageSize(file.bytes)).toEqual(PAGE_SIZES.A4);
        });

        await test.step('Go back to the settings, select A2 and print again', async() => {
            await backToSettings(page);
            await panel.getByText('Sheet size:').locator('xpath=following::select[1]').selectOption('A2');
            const { spec, pdf } = await printPdf(page);
            expect(spec.layout).toBe('A2_no_legend');
            expect(pdfPageSize(pdf)).toEqual(PAGE_SIZES.A2);
            await expect(page.locator('.alert-danger')).toHaveCount(0);
        });
    });

    test('The format and the coordinate system of the printout can be chosen', fromScenario('Maps/Options/Print — Change Format and Coordinate System'), async({ page, data }) => {
        const layer = fixtureLayer({ url: INTERNAL_WMS, search: undefined });
        const map = await data.map({ data: mapConfig([{ ...layer, id: 'e2e_background', title: 'E2E background', group: 'background' }, layer]) });
        let panel;

        await test.step('Open the print tool, enter a title, pick EPSG:4326 and PNG', async() => {
            await openMapViewer(page, map.id);
            panel = await openPrint(page);
            await panel.getByPlaceholder('Enter a title...').fill('E2E printout');
            await panel.locator('select').filter({ has: page.locator('option[value="EPSG:4326"]') }).selectOption('EPSG:4326');
            await panel.locator('select').filter({ has: page.locator('option[value="png"]') }).selectOption('png');
        });

        await test.step('Print: the preview shows the PNG image', async() => {
            const { spec, printout } = await print(page);
            expect(spec.srs).toBe('EPSG:4326');
            expect(spec.outputFormat).toBe('png');
            expect(spec.mapTitle).toBe('E2E printout');
            expect(printout.ok()).toBe(true);
            expect(printout.headers()['content-type']).toMatch(/image\/png/);
            const image = page.locator('#mapstore-image-print-preview-panel img');
            await expect(image).toBeVisible();
            await expect.poll(() => image.evaluate((img) => img.complete && img.naturalWidth > 0), { timeout: 20000 }).toBe(true);
        });

        await test.step('Download the printout', async() => {
            const file = await download(page);
            expect(file.name).toBe('mapstore-print.png');
            expect(file.bytes.subarray(1, 4).toString('latin1')).toBe('PNG');
        });
    });

    test('The legend of the layers is printed, with the icon size chosen', fromScenario(
        'Maps/Options/Print — Legend in Print tool (@GH-8871 @GH-11235)',
        'Maps/TOC/Legend — Print image legend (@GH-9839)'
    ), async({ page, data }) => {
        const layer = fixtureLayer({ url: INTERNAL_WMS, search: undefined, style: 'e2e:e2e_points_by_category' });
        const annotations = annotationLayer({ title: 'E2E printed annotation', point: [12.5, 41.9] });
        const map = await data.map({ data: mapConfig([{ ...layer, id: 'e2e_background', title: 'E2E background', group: 'background', style: undefined }, layer, annotations]) });
        let panel;

        await test.step('Open the map, with an annotation layer, and the print tool', async() => {
            await openMapViewer(page, map.id);
            panel = await openPrint(page);
        });

        await test.step('Enable the legend and override the icon size', async() => {
            await panel.getByRole('checkbox', { name: 'Include legend' }).check();
            await panel.getByText('Legend options').click();
            const width = panel.getByText('Icons width:').locator('xpath=following::input[1]');
            const height = panel.getByText('Icons height:').locator('xpath=following::input[1]');
            await expect(width).toBeDisabled();
            await expect(height).toBeDisabled();
            await panel.getByRole('checkbox', { name: /Override icons size/ }).check();
            await expect(width).toBeEnabled();
            await expect(height).toBeEnabled();
            await width.fill('40');
            await height.fill('30');
        });

        await test.step('Print: the legend is in the preview and in the PDF', async() => {
            const { spec, pdf } = await printPdf(page);
            const legend = JSON.stringify(spec.legends);
            expect(legend).toContain('e2e_points');
            expect(legend).toMatch(/width[=:"\s]+40/i);
            expect(legend).toMatch(/height[=:"\s]+30/i);
            await expect(previewText(page)).toContainText('e2e_points');
            expect(pdfTexts(pdf)).toContain('e2e_points');
        });
    });

    test('Layers hidden in the table of contents are not printed', fromScenario('Maps/Options/Print — Alignment between print preview and TOC status (@GH-10513)'), async({ page, data }) => {
        const layer = fixtureLayer({ url: INTERNAL_WMS, search: undefined });
        const hidden = fixtureLayer({ id: 'e2e_hidden', name: 'e2e:e2e_events', title: 'E2E hidden', url: INTERNAL_WMS, search: undefined, visibility: false });
        const map = await data.map({ data: mapConfig([{ ...layer, id: 'e2e_background', title: 'E2E background', group: 'background' }, layer, hidden]) });
        // The layers of the print preview ask for the print resolution: their requests
        // carry MAP.RESOLUTION, the ones of the main map do not.
        const previewLayers = [];
        page.on('request', (request) => {
            const url = new URL(request.url());
            if (/getmap/i.test(url.searchParams.get('REQUEST') ?? '') && url.searchParams.has('MAP.RESOLUTION')) {
                previewLayers.push(url.searchParams.get('LAYERS'));
            }
        });

        await test.step('Open the print tool: the preview draws only the visible layers', async() => {
            await openMapViewer(page, map.id);
            await openPrint(page);
            await expect.poll(() => previewLayers.includes('e2e:e2e_points'), { timeout: 20000 }).toBe(true);
            expect(previewLayers).not.toContain('e2e:e2e_events');
        });

        await test.step('Print: the hidden layer is not in the printout', async() => {
            const { spec, pdf } = await printPdf(page);
            const printed = JSON.stringify(spec.layers);
            expect(printed).toContain('e2e:e2e_points');
            expect(printed).not.toContain('e2e:e2e_events');
            expect(pdfMapLayers(pdf)).toEqual(['e2e:e2e_points, e2e:e2e_points']);
        });
    });

    test('The credits of the layers are printed', fromScenario('Maps/Options/Print — Credits text in printed page (@GH-10279)'), async({ page, data }) => {
        const layer = fixtureLayer({ url: INTERNAL_WMS, search: undefined, credits: { title: 'E2E credits' } });
        const map = await data.map({ data: mapConfig([{ ...layer, id: 'e2e_background', title: 'E2E background', group: 'background', credits: undefined }, layer]) });

        await test.step('Open the print tool: the map preview shows the credits', async() => {
            await openMapViewer(page, map.id);
            const panel = await openPrint(page);
            await expect(panel.locator('#print_preview .ol-attribution li')).toHaveText(['E2E credits']);
        });

        await test.step('Print: the credits are on the printed page preview', async() => {
            const { spec } = await printPdf(page);
            expect(spec.credits).toBe('E2E credits');
            await expect(previewText(page)).toContainText('E2E credits');
        });

        await test.step('Download: the credits are on the printed page', async() => {
            const file = await download(page);
            expect(pdfTexts(file.bytes)).toContain('E2E credits');
        });
    });

    test('Layers can be left out of the printed legend', fromScenario('Maps/Options/Print — Excluding certain layers from the legend in print tool (@GH-10812)'), async({ page, data }) => {
        const points = fixtureLayer({ url: INTERNAL_WMS, search: undefined });
        const events = fixtureLayer({ id: 'e2e_events', name: 'e2e:e2e_events', title: 'e2e_events', url: INTERNAL_WMS, search: undefined });
        const payload = await viewerContextPayload(page, {
            layers: [{ ...points, id: 'e2e_background', title: 'E2E background', group: 'background' }, points, events],
            cfg: { Print: { excludeLayersFromLegend: ['e2e:e2e_events'] } }
        });
        const context = await data.context({ data: payload });

        await test.step('Open the context and the print tool, include the legend and print', async() => {
            await openAppTarget(page, `#/context/${context.name}`);
            const panel = await openPrint(page);
            await panel.getByRole('checkbox', { name: 'Include legend' }).check();
        });

        await test.step('The legend of the PDF has the other layers only', async() => {
            const { spec, pdf } = await printPdf(page);
            const legend = JSON.stringify(spec.legends);
            expect(legend).toContain('e2e_points');
            expect(legend).not.toContain('e2e_events');
            await expect(previewText(page)).toContainText('e2e_points');
            await expect(previewText(page)).not.toContainText('e2e_events');
            const texts = pdfTexts(pdf);
            expect(texts).toContain('e2e_points');
            expect(texts).not.toContain('e2e_events');
            // The excluded layer is still on the map.
            expect(pdfMapLayers(pdf)).toEqual(['e2e:e2e_points, e2e:e2e_points, e2e:e2e_events']);
        });
    });

    test('Layers with the same filter are merged by the print service', fromScenario('Maps/Options/Print — mergeableParams to Print layers with same filter_cql (@GH-10878)'), async({ page, data }) => {
        // The context is matched against the base URL of the layers as MapStore sends it,
        // with the trailing "?": the bare service URL would match no layer.
        const mergeableParams = { cql_filter: { defaultValue: 'INCLUDE', separator: ';', context: `${INTERNAL_WMS}?` } };
        const filtered = (id, title) => fixtureLayer({ id, title, url: INTERNAL_WMS, search: undefined, params: { CQL_FILTER: "category='city'" } });
        const payload = await viewerContextPayload(page, {
            layers: [{ ...filtered('e2e_background', 'E2E background'), group: 'background', params: undefined }, filtered('e2e_one', 'E2E one'), filtered('e2e_two', 'E2E two')],
            cfg: { Print: { mergeableParams } }
        });
        const context = await data.context({ data: payload });

        await test.step('Open the context and the print tool', async() => {
            await openAppTarget(page, `#/context/${context.name}`);
            await openPrint(page);
        });

        await test.step('Print the filtered layers: no error, one request for all of them', async() => {
            const { spec, pdf } = await printPdf(page);
            expect(spec.mergeableParams).toEqual(mergeableParams);
            // Without the mergeable filter, the unfiltered background gets a request of its own.
            expect(pdfMapLayers(pdf)).toEqual(['e2e:e2e_points, e2e:e2e_points, e2e:e2e_points']);
        });
    });

    test('The print scale is picked from the scale box of the preview', fromScenario('Maps/Options/Print — Print map with scale selector enabled (@GH-10322)'), async({ page, data }) => {
        const layer = fixtureLayer({ url: INTERNAL_WMS, search: undefined });
        const payload = await viewerContextPayload(page, {
            layers: [{ ...layer, id: 'e2e_background', title: 'E2E background', group: 'background' }, layer],
            cfg: { Print: { useFixedScales: true, mapPreviewOptions: { enableScalebox: true } } }
        });
        const context = await data.context({ data: payload });
        let panel;

        await test.step('Open the context and the print tool: the preview has the scale box', async() => {
            await openAppTarget(page, `#/context/${context.name}`);
            await expect(page.locator('#mapstore-scalebox select option:checked')).toHaveText(`1 : ${MAP_SCALE}`);
            panel = await openPrint(page);
            await expect(panel.locator('.print-map-preview #mappreview-scalebox select')).toBeVisible();
            // It lists the scales of the print service, starting from the closest to the map scale.
            await expect(scaleBoxValue(panel)).toHaveText('1 : 20000000');
        });

        await test.step('Change the scale', async() => {
            await panel.locator('#mappreview-scalebox select').selectOption({ label: '1 : 1000000' });
            await expect(scaleBoxValue(panel)).toHaveText('1 : 1000000');
            const { spec } = await printPdf(page);
            expect(spec.pages[0].scale).toBe(1000000);
            await backToSettings(page);
        });

        await test.step('Zoom out on the preview', async() => {
            const box = await panel.locator('#print_preview').boundingBox();
            await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
            await page.mouse.wheel(0, 100);
            await expect(scaleBoxValue(panel)).toHaveText('1 : 2000000');
        });

        await test.step('Reset: the scale goes back to the closest one to the map scale', async() => {
            await panel.locator('.print-mappreview-refresh').click();
            await expect(scaleBoxValue(panel)).toHaveText('1 : 20000000');
            const { spec } = await printPdf(page);
            expect(spec.pages[0].scale).toBe(20000000);
        });
    });

    test('A scale typed in the scale box is added to its list', fromScenario('Maps/Options/Print — Printing by freely setting the scale factor (@GH-10839)'), async({ page, data }) => {
        const layer = fixtureLayer({ url: INTERNAL_WMS, search: undefined });
        const payload = await viewerContextPayload(page, {
            layers: [{ ...layer, id: 'e2e_background', title: 'E2E background', group: 'background' }, layer],
            cfg: { Print: { editScale: true, mapPreviewOptions: { enableScalebox: true } } }
        });
        const context = await data.context({ data: payload });
        let scaleBox;

        await test.step('Open the context and the print tool', async() => {
            await openAppTarget(page, `#/context/${context.name}`);
            const panel = await openPrint(page);
            scaleBox = panel.locator('#mappreview-scalebox');
            await expect(scaleBox.locator('.Select-value-label')).toHaveText(`1 : ${MAP_SCALE}`);
        });

        await test.step('Type a new scale in the scale box and add it to the list', async() => {
            await scaleBox.locator('.Select-arrow-zone').click();
            await expect(scaleBox.locator('.Select-option').filter({ hasText: /^1 : 100000$/ })).toHaveCount(0);
            await page.keyboard.type('100000');
            await scaleBox.locator('.Select-option').filter({ hasText: 'Add new scale to list' }).click();
            await expect(scaleBox.locator('.Select-value-label')).toHaveText('1 : 100000');
        });

        await test.step('The new scale is in the list, and it is the printed one', async() => {
            await scaleBox.locator('.Select-arrow-zone').click();
            await expect(scaleBox.locator('.Select-option').filter({ hasText: /^1 : 100000$/ })).toHaveCount(1);
            await page.keyboard.press('Escape');
            const { spec } = await printPdf(page);
            expect(spec.pages[0].scale).toBe(100000);
        });
    });

    test('Any scale typed in the scale box is the printed one', fromScenario('Maps/Options/Print — Printing by freely setting the scale factor (@GH-10839)'), async({ page, data }) => {
        // Adding 1 : 222222 right after opening the print tool selects 1 : 288896 instead,
        // and that is the printed scale (1 : 100000 in the same state is kept). The zoom of
        // the new scale is its index in a resolution list where it was just inserted
        // (ScaleBox.handleChangeEditableScaleList, components/mapcontrols/scale/ScaleBox.jsx),
        // the preview is moved by the difference with the previous index
        // (CHANGE_PRINT_ZOOM_LEVEL, reducers/print.js) and the view it then reports
        // (CHANGE_MAP_PRINT_PREVIEW) replaces the resolution of the typed scale.
        test.fail();
        const layer = fixtureLayer({ url: INTERNAL_WMS, search: undefined });
        const payload = await viewerContextPayload(page, {
            layers: [{ ...layer, id: 'e2e_background', title: 'E2E background', group: 'background' }, layer],
            cfg: { Print: { editScale: true, mapPreviewOptions: { enableScalebox: true } } }
        });
        const context = await data.context({ data: payload });

        await openAppTarget(page, `#/context/${context.name}`);
        const panel = await openPrint(page);
        const scaleBox = panel.locator('#mappreview-scalebox');
        await expect(scaleBox.locator('.Select-value-label')).toHaveText(`1 : ${MAP_SCALE}`);
        await scaleBox.locator('.Select-arrow-zone').click();
        await page.keyboard.type('222222');
        await scaleBox.locator('.Select-option').filter({ hasText: 'Add new scale to list' }).click();
        await expect(scaleBox.locator('.Select-value-label')).toHaveText('1 : 222222', { timeout: 5000 });
        const { spec } = await printPdf(page);
        expect(spec.pages[0].scale).toBe(222222);
    });

    test('The print tool opens with the defaults of its configuration', fromScenario('Maps/Options/Print — Configurable defaults options for Printing'), async({ page, data }) => {
        const layer = fixtureLayer({ url: INTERNAL_WMS, search: undefined });
        const payload = await viewerContextPayload(page, {
            layers: [{ ...layer, id: 'e2e_background', title: 'E2E background', group: 'background' }, layer],
            cfg: { Print: { initialSpecSettings: { sheet: 'A3', rotation: 90, resolution: 300, outputFormat: 'pdf', name: 'Test print map', description: 'High-resolution export' } } }
        });
        const context = await data.context({ data: payload });
        let panel;

        await test.step('Open the context and the print tool: the configured options are set', async() => {
            await openAppTarget(page, `#/context/${context.name}`);
            panel = await openPrint(page);
            await expect(panel.getByPlaceholder('Enter a title...')).toHaveValue('Test print map');
            await expect(panel.getByPlaceholder('Enter a description...')).toHaveValue('High-resolution export');
            await expect(panel.getByText('Format', { exact: true }).locator('xpath=following::select[1]')).toHaveValue('pdf');
            await expect(panel.getByText('Rotation', { exact: true }).locator('xpath=following::input[1]')).toHaveValue('90');
            await expect(panel.getByText('Sheet size:').locator('xpath=following::select[1]')).toHaveValue('A3');
            await expect(panel.getByText('Resolution:').locator('xpath=following::select[1]')).toHaveValue('300');
        });

        await test.step('Print: the printout and its preview use them', async() => {
            const { spec, pdf } = await printPdf(page);
            expect(spec.layout).toBe('A3_no_legend');
            expect(spec.dpi).toBe(300);
            expect(spec.outputFormat).toBe('pdf');
            expect(spec.mapTitle).toBe('Test print map');
            expect(spec.comment).toBe('High-resolution export');
            expect(spec.pages[0].rotation).toBe(-90);
            await expect(previewText(page)).toContainText('Test print map');
            expect(pdfTexts(pdf)).toContain('Test print map');
        });
    });

    test('The print tool opens with the configured coordinate system', fromScenario('Maps/Options/Print — Configurable Default Projection'), async({ page, data }) => {
        const layer = fixtureLayer({ url: INTERNAL_WMS, search: undefined });
        const payload = await viewerContextPayload(page, {
            layers: [{ ...layer, id: 'e2e_background', title: 'E2E background', group: 'background' }, layer],
            cfg: { Print: { projectionOptions: {
                projections: [{ name: 'EPSG:3857', value: 'EPSG:3857' }, { name: 'EPSG:4326', value: 'EPSG:4326' }],
                defaultProjection: 'EPSG:4326'
            } } }
        });
        const context = await data.context({ data: payload });
        let panel;

        await test.step('Open the context and the print tool: the default coordinate system is selected', async() => {
            await openAppTarget(page, `#/context/${context.name}`);
            panel = await openPrint(page);
            const crs = panel.getByText('Coordinates System', { exact: true }).locator('xpath=following::select[1]');
            await expect(crs).toHaveValue('EPSG:4326');
            await expect(crs.locator('option')).toHaveText(['EPSG:3857', 'EPSG:4326']);
            await expect(panel.locator('#print_preview')).toBeVisible();
        });

        await test.step('Print: the PDF is in that coordinate system', async() => {
            const { spec } = await printPdf(page);
            expect(spec.srs).toBe('EPSG:4326');
            expect(spec.units).toBe('degrees');
        });

        await test.step('Pick the other coordinate system and print again: the PDF follows', async() => {
            await backToSettings(page);
            await panel.getByText('Coordinates System', { exact: true }).locator('xpath=following::select[1]').selectOption('EPSG:3857');
            const { spec } = await printPdf(page);
            expect(spec.srs).toBe('EPSG:3857');
            expect(spec.units).toBe('m');
        });
    });
});
