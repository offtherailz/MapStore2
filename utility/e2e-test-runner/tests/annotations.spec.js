import { test, expect, fromScenario } from './fixtures.js';
import { login } from './helpers/auth.js';
import { openMapViewer } from './helpers/map.js';
import { moveAwayFromTooltips } from './helpers/navigation.js';
import { annotationLayer } from './helpers/content.js';
import { openToc, editAnnotations, applyAndSave, savedAnnotations, mapPoint, markerPixelsAt, trianglePixels } from './helpers/annotations.js';

/** Rome: maps of this suite are centred on it, and seeded annotations put their marker there. */
const ROME = [12.5, 41.9];
/** Fill of the triangle of the seeded annotations layer (helpers/content.js). */
const ANNOTATION_GREY = '#dddddd';
const RED = '#ff0000';

function romeMap(layers = []) {
    return { version: 2, map: { projection: 'EPSG:900913', center: { x: ROME[0], y: ROME[1], crs: 'EPSG:4326' }, zoom: 6, layers } };
}

test.describe('Annotations', () => {
    test.beforeEach(async({ page }) => {
        await login(page);
    });

    test('An annotation with every geometry type is drawn, styled, titled and saved', fromScenario('Maps/Options/Annotations — Create an Annotation (@GH-10930)'), async({ page, api, data }) => {
        const map = await data.map({ data: romeMap() });
        const errors = [];
        page.on('pageerror', (error) => errors.push(error.message));
        // The editor covers the left part of the viewport: drawings stay on the right.
        // Offset of the marker from the centre of the map.
        const marker = [250, 0];
        await test.step('Open the TOC and create a new annotation', async() => {
            await openMapViewer(page, map.id);
            await openToc(page);
            await page.locator('button:has(.glyphicon-add-comment)').first().click();
            await page.getByRole('button', { name: /Geometries/ }).click();
        });

        await test.step('Add a marker on the map', async() => {
            await page.locator('button:has(.glyphicon-point-plus)').first().click();
            await page.mouse.click(...await mapPoint(page, ...marker));
            await expect(page.locator('input[value="Point"]')).toHaveCount(1);
        });

        let defaultMarker;
        await test.step('Open the Style tab and make the marker bigger: the map draws it bigger', async() => {
            await page.getByRole('tab', { name: 'Style' }).or(page.getByText('Style', { exact: true })).first().click();
            // The marker shows once the drawing of the point ends.
            await expect.poll(async() => {
                defaultMarker = await markerPixelsAt(page, ...marker);
                return defaultMarker;
            }).toBeGreaterThan(100);
            const size = page.locator('.ms-symbolizer-field').filter({ hasText: 'Size' }).getByRole('spinbutton')
                .or(page.locator('.ms-symbolizer-field').filter({ hasText: 'Size' }).locator('input'))
                .first();
            await expect(size).toHaveValue('46');
            await size.fill('70');
            await size.press('Enter');
            // (70 / 46)² is about 2.3 times the pixels of the default marker.
            await expect.poll(() => markerPixelsAt(page, ...marker), { timeout: 15000 }).toBeGreaterThan(defaultMarker * 1.8);
            await page.getByRole('tab', { name: 'Coordinates' }).or(page.getByText('Coordinates', { exact: true })).first().click();
        });

        await test.step('Draw a line, a polygon, a text and a circle', async() => {
            const draw = {
                'polyline-plus': async() => {
                    await page.mouse.click(...await mapPoint(page, 180, -150));
                    await page.mouse.click(...await mapPoint(page, 260, -100));
                    await page.mouse.dblclick(...await mapPoint(page, 340, -150));
                },
                'polygon-plus': async() => {
                    await page.mouse.click(...await mapPoint(page, 180, 100));
                    await page.mouse.click(...await mapPoint(page, 300, 100));
                    await page.mouse.dblclick(...await mapPoint(page, 240, 200));
                },
                'font-add': async() => page.mouse.click(...await mapPoint(page, 450, -100)),
                '1-circle-add': async() => {
                    await page.mouse.click(...await mapPoint(page, 450, 150));
                    await page.mouse.click(...await mapPoint(page, 500, 150));
                }
            };
            for (const [glyph, action] of Object.entries(draw)) {
                await page.locator(`button:has(.glyphicon-${glyph})`).first().click();
                await action();
            }
            for (const type of ['Point', 'LineString', 'Polygon', 'Text', 'Circle']) {
                await expect(page.locator(`input[value="${type}"]`)).toHaveCount(1);
            }
        });

        await test.step('No error occurred while drawing', async() => {
            expect(errors).toEqual([]);
        });

        await test.step('Enter a title and save', async() => {
            await page.getByRole('button', { name: /Properties/ }).click();
            await page.getByRole('textbox', { name: 'Title' }).fill('E2E drawn annotation');
            await applyAndSave(page);
            expect(errors).toEqual([]);
        });

        await test.step('The annotation is in the TOC and saved with its geometries and style', async() => {
            await expect(page.locator('.ms-node-layer').filter({ hasText: 'E2E drawn annotation' })).toBeVisible();
            const layers = await savedAnnotations(api, map.id);
            expect(layers).toHaveLength(1);
            const [layer] = layers;
            expect(layer.title).toBe('E2E drawn annotation');
            expect(layer.features.map((feature) => feature.properties.annotationType).sort())
                .toEqual(['Circle', 'LineString', 'Point', 'Polygon', 'Text']);
            const point = layer.features.find((feature) => feature.properties.annotationType === 'Point');
            const pointRules = layer.style.body.rules.filter((rule) => rule.filter?.[2] === point.properties.id);
            expect(pointRules.flatMap((rule) => rule.symbolizers.map(({ kind, size }) => ({ kind, size }))))
                .toEqual([{ kind: 'Icon', size: 70 }]);
            // The saved marker is drawn at its new size.
            expect(await markerPixelsAt(page, ...marker)).toBeGreaterThan(defaultMarker * 1.8);
        });
    });

    test('The radius of a drawn circle is changed', fromScenario('Maps/Options/Annotations — Create an Annotation (@GH-10930)'), async({ page, api, data }) => {
        // The radius field of a circle does not take a new value typed over the selected one:
        // after the first key the old value comes back and the new digits end up in front of
        // it (50000 typed over 90,926.3854 gives 5,000,090,926.3854); emptied, the field shows
        // 0 with the cursor before it. The field is the MeasureEditor of renderCircle in
        // components/mapcontrols/annotations/CoordinatesEditor.jsx, on IntlNumberFormControl.
        test.fail();
        const map = await data.map({ data: romeMap() });

        await test.step('Draw a circle in a new annotation', async() => {
            await openMapViewer(page, map.id);
            await openToc(page);
            await page.locator('button:has(.glyphicon-add-comment)').first().click();
            await page.getByRole('button', { name: /Geometries/ }).click();
            await page.locator('button:has(.glyphicon-1-circle-add)').first().click();
            await page.mouse.click(...await mapPoint(page, 250, 0));
            await page.mouse.click(...await mapPoint(page, 300, 0));
            await expect(page.locator('input[value="Circle"]')).toHaveCount(1);
        });

        await test.step('Type a new radius over the current one', async() => {
            const radius = page.getByRole('textbox', { name: 'radius' });
            await radius.selectText();
            await radius.pressSequentially('50000');
            await radius.press('Enter');
            await expect(radius).toHaveValue('50,000', { timeout: 3000 });
        });

        await test.step('Save: the circle keeps the new radius', async() => {
            await page.getByRole('button', { name: /Properties/ }).click();
            await page.getByRole('textbox', { name: 'Title' }).fill('E2E circle');
            await applyAndSave(page);
            const [layer] = await savedAnnotations(api, map.id);
            const circle = layer.features.find((feature) => feature.properties.annotationType === 'Circle');
            expect(circle.properties.radius).toBe(50000);
        });
    });

    test('Identify on an annotation shows its title and description', fromScenario('Maps/Options/Annotations — GFI for Annotation'), async({ page, data }) => {
        const layer = annotationLayer({ title: 'E2E identified annotation', description: '<p>E2E annotation description</p>', point: ROME });
        const map = await data.map({ data: romeMap([layer]) });

        await openMapViewer(page, map.id);
        // The marker icon stands on the point: its body is just above the centre.
        await page.mouse.click(...await mapPoint(page, 0, -15));
        await expect(page.getByText('E2E annotation description').first()).toBeVisible({ timeout: 15000 });
        await expect(page.getByText('E2E identified annotation').first()).toBeVisible();
    });

    test('The coordinates of an annotation point are edited', fromScenario('Maps/Options/Annotations — Edit Annotation geometry'), async({ page, api, data }) => {
        const layer = annotationLayer({ title: 'E2E moved annotation', point: ROME });
        const map = await data.map({ data: romeMap([layer]) });

        await openMapViewer(page, map.id);
        // At zoom 6 a degree of longitude is about 45.5 px: 14.25 is 80 px east of Rome.
        const rome = [0, 0];
        const moved = [80, 0];
        await expect.poll(() => markerPixelsAt(page, ...rome)).toBeGreaterThan(100);
        expect(await markerPixelsAt(page, ...moved)).toBe(0);

        await test.step('Edit the coordinates of the point and save', async() => {
            await editAnnotations(page, 'E2E moved annotation');
            await page.getByRole('button', { name: /Geometries/ }).click();
            await page.locator('input[value="Point"]').click();
            const lon = page.getByRole('textbox', { name: 'lon' }).first();
            await lon.fill('14.25');
            await lon.press('Enter');
            await applyAndSave(page);
        });

        await test.step('The marker has moved on the map and in the saved map', async() => {
            await expect.poll(() => markerPixelsAt(page, ...moved)).toBeGreaterThan(100);
            expect(await markerPixelsAt(page, ...rome)).toBe(0);
            const [saved] = await savedAnnotations(api, map.id);
            const point = saved.features.find((feature) => feature.geometry.type === 'Point');
            expect(point.geometry.coordinates[0]).toBeCloseTo(14.25, 2);
            expect(point.geometry.coordinates[1]).toBeCloseTo(ROME[1], 2);
        });
    });

    test('The style of an annotation geometry is edited', fromScenario('Maps/Options/Annotations — Edit Style for Annotation'), async({ page, api, data }) => {
        const layer = annotationLayer({ title: 'E2E restyled annotation', point: ROME });
        const map = await data.map({ data: romeMap([layer]) });

        await openMapViewer(page, map.id);
        await expect.poll(() => trianglePixels(page, ANNOTATION_GREY)).toBeGreaterThan(1000);
        const triangle = await trianglePixels(page, ANNOTATION_GREY);
        expect(await trianglePixels(page, RED)).toBe(0);

        await test.step('Select the polygon, change its fill colour in the Style tab and save', async() => {
            await editAnnotations(page, 'E2E restyled annotation');
            await page.getByRole('button', { name: /Geometries/ }).click();
            await page.locator('input[value="Polygon"]').click();
            await page.getByRole('tab', { name: 'Style' }).or(page.getByText('Style', { exact: true })).first().click();
            await page.locator('.ms-color-picker-swatch').first().click();
            const hex = page.locator('input[spellcheck="false"]').first();
            await hex.fill('FF0000');
            await hex.press('Enter');
            await page.mouse.click(...await mapPoint(page, 400, 250));
            await applyAndSave(page);
        });

        await test.step('The polygon is drawn red on the map and saved red', async() => {
            // The same triangle, now red.
            await expect.poll(() => trianglePixels(page, RED)).toBeGreaterThan(triangle * 0.9);
            expect(await trianglePixels(page, ANNOTATION_GREY)).toBe(0);
            const [saved] = await savedAnnotations(api, map.id);
            const polygon = saved.features.find((feature) => feature.geometry.type === 'Polygon');
            const fills = saved.style.body.rules
                .filter((rule) => rule.filter?.[2] === polygon.properties.id)
                .flatMap((rule) => rule.symbolizers.filter(({ kind }) => kind === 'Fill').map(({ color }) => color.toLowerCase()));
            expect(fills).toEqual(['#ff0000']);
        });
    });

    test('An annotations layer is deleted', fromScenario('Maps/Options/Annotations — Delete an Annotation'), async({ page, data }) => {
        const layer = annotationLayer({ title: 'E2E deleted annotation', point: ROME });
        const map = await data.map({ data: romeMap([layer]) });

        await openMapViewer(page, map.id);
        await openToc(page);
        await page.locator('.ms-node-layer').filter({ hasText: 'E2E deleted annotation' }).click();
        await moveAwayFromTooltips(page);
        await page.locator('button.toc-toolbar-button:has(.glyphicon-trash)').click();
        const confirm = page.getByRole('dialog').getByRole('button', { name: /^(Delete|Yes|Confirm)$/ });
        await expect(confirm).toBeVisible();
        // The layer stays until the removal is confirmed.
        await expect(page.locator('.ms-node-layer').filter({ hasText: 'E2E deleted annotation' })).toHaveCount(1);
        await confirm.click();
        await expect(page.locator('.ms-node-layer').filter({ hasText: 'E2E deleted annotation' })).toHaveCount(0);
    });
});
