import { test, expect, fromScenario } from './fixtures.js';
import { config, hasFeature } from './config.js';
import { login } from './helpers/auth.js';
import { supports } from './adapter.js';
import { openMapViewer, fixtureLayer, fixtureTableLayer } from './helpers/map.js';

/** Map centred on central Italy, with a background on the local GeoServer to look at. */
function romeMap() {
    return { version: 2, map: {
        projection: 'EPSG:900913', center: { x: 12.5, y: 41.9, crs: 'EPSG:4326' }, zoom: 6,
        layers: [fixtureTableLayer('e2e_areas', { id: 'e2e_background', title: 'E2E background', group: 'background', search: undefined })]
    } };
}

const PANEL = '[class*="map-views"]';

function panelButton(page, glyph) {
    return page.locator(`${PANEL} button:has(.glyphicon-${glyph})`).first();
}

/** Title of the selected view, in the header of the panel when it is not edited. */
function viewTitle(page) {
    return page.locator('.ms-map-views-title');
}

/** Expands a section of the settings of a view; its content follows the section header. */
async function openSection(page, title) {
    await page.locator('.ms-map-views-section').filter({ hasText: title }).first().locator('button').first().click();
}

/** The 3D canvas, read as an image. */
function canvasImage(page) {
    return page.locator('.cesium-widget canvas').screenshot();
}

test.describe('Map views', () => {
    test.skip(() => !supports('mapViews'), 'No Map Views here');

    test('Views are added, played and edited in 3D', fromScenario('Maps/Options/Map_View — Map View (@GH-8729)'), async({ page, data }) => {
        test.skip(!hasFeature('cesium'), 'Requires feature cesium');
        const map = await data.map({ data: romeMap() });
        const canvas = page.locator('.cesium-widget canvas');

        await test.step('Open the map in 3D and the Map Views tool', async() => {
            await login(page);
            await openMapViewer(page, map.id);
            await page.locator('button:has(.glyphicon-3d)').click();
            await expect(canvas).toBeVisible({ timeout: 30000 });
            await page.locator('button:has(.glyphicon-map-view)').first().click();
            await expect(page.getByText('Click on the plus button to add a new view')).toBeVisible();
        });

        await test.step('Add a view, zoom in, add a second view: both are added to the list', async() => {
            await panelButton(page, 'plus').click();
            await expect(viewTitle(page)).toHaveText('Map View (1)');
            const box = await canvas.boundingBox();
            await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
            const before = await canvasImage(page);
            await page.mouse.wheel(0, -1500);
            await expect.poll(async() => (await canvasImage(page)).equals(before), { timeout: 15000 }).toBe(false);
            await panelButton(page, 'plus').click();
            await expect(viewTitle(page)).toHaveText('Map View (2)');
            await panelButton(page, 'list').click();
            await expect(page.locator('.ms-map-views-list .ms-map-view-item, .ms-map-views-list li').filter({ hasText: /Map View/ })).toHaveText([/Map View \(1\)/, /Map View \(2\)/]);
            await panelButton(page, 'list').click();
        });

        await test.step('Play from the first view: the navigation moves to the second view', async() => {
            await panelButton(page, 'fast-backward').click();
            await expect(viewTitle(page)).toHaveText('Map View (1)');
            await expect.poll(async() => {
                const first = await canvasImage(page);
                await page.waitForTimeout(500);

                return first.equals(await canvasImage(page));
            }, { timeout: 20000 }).toBe(true);
            const start = await canvasImage(page);
            await panelButton(page, 'play').click();
            await expect(viewTitle(page)).toHaveText('Map View (2)', { timeout: 30000 });
            await expect.poll(async() => (await canvasImage(page)).equals(start), { timeout: 15000 }).toBe(false);
        });

        await test.step('Stop the navigation', async() => {
            await panelButton(page, 'pause').click();
            await expect(panelButton(page, 'play')).toBeVisible();
        });

        await test.step('Edit the current view and change its name', async() => {
            await panelButton(page, 'pencil').click();
            const title = page.locator('.ms-map-views-title input');
            await expect(title).toHaveValue('Map View (2)');
            await title.fill('E2E renamed view');
            await expect(title).toHaveValue('E2E renamed view');
            // The name is applied 300 ms after the last change (components/misc/
            // DebouncedFormControl), with no sign on screen: a change still pending when the
            // input is closed, or when another setting of the view is changed, is lost.
            await page.waitForTimeout(500);
        });

        await test.step('Stop editing: the view shows its new name', async() => {
            await panelButton(page, 'pencil').click();
            await expect(viewTitle(page)).toHaveText('E2E renamed view');
            await panelButton(page, 'pencil').click();
            await expect(page.locator('.ms-map-views-title input')).toHaveValue('E2E renamed view');
        });

        const image = new URL('dist/web/client/product/assets/img/logo.png', config.baseURL).toString();
        await test.step('Expand the description, enter a text and an image URL: the image is in the description', async() => {
            await openSection(page, 'Description');
            const editor = page.locator(PANEL).getByRole('textbox', { name: 'rdw-editor' });
            await editor.click();
            await editor.pressSequentially('E2E view description', { delay: 10 });
            await page.locator(`${PANEL} .rdw-image-wrapper [title="Image"]`).click();
            await page.locator('.rdw-image-modal-url-input').fill(image);
            await page.locator('.rdw-image-modal-btn').filter({ hasText: 'Add' }).click();
            await expect(editor.locator(`img[src="${image}"]`)).toBeVisible();
            await expect(editor).toContainText('E2E view description');
            await expect(page.locator('.ms-map-views-title input')).toHaveValue('E2E renamed view');
        });

        await test.step('Expand the position, change the map view and capture it: the coordinates change', async() => {
            await openSection(page, 'Position');
            const height = page.locator('#map-views-camera-position-height');
            await expect(height).not.toHaveValue('');
            const initial = Number(await height.inputValue());
            const box = await canvas.boundingBox();
            await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
            await page.mouse.wheel(0, -1500);
            await page.locator(PANEL).getByRole('button', { name: 'Capture this view positions' }).click();
            await expect.poll(async() => Number(await height.inputValue()), { timeout: 15000 }).toBeLessThan(initial);
            await expect(page.locator('.ms-map-views-title input')).toHaveValue('E2E renamed view');
        });

        await test.step('Stop editing: the renamed view and its description are in the list', async() => {
            await panelButton(page, 'pencil').click();
            await expect(viewTitle(page)).toHaveText('E2E renamed view');
            await panelButton(page, 'list').click();
            await expect(page.locator('.ms-map-views-list .ms-map-view-item, .ms-map-views-list li').filter({ hasText: /Map View|E2E renamed/ })).toHaveText([/Map View \(1\)/, /E2E renamed view/]);
            await panelButton(page, 'list').click();
            // A view with a description shows it under the panel, with a button to hide it.
            await expect(page.locator(`${PANEL} button:has(.glyphicon-chevron-down)`)).toBeVisible();
            await expect(page.locator('.ms-map-views-description')).toContainText('E2E view description');
            await expect(page.locator(`.ms-map-views-description img[src="${image}"]`)).toBeVisible();
        });
    });

    test('The layers of a view are filtered, changed and connected back to the map', fromScenario('Maps/Options/Map_View — Layers options (@GH-10633)'), async({ page, data }) => {
        test.skip(!hasFeature('geoserverDb'), 'Requires feature geoserverDb');
        const map = await data.map({ data: { version: 2, map: {
            projection: 'EPSG:900913', center: { x: 12.5, y: 41.9, crs: 'EPSG:4326' }, zoom: 6,
            groups: [
                { id: 'e2e_group', title: 'E2E group', expanded: true },
                { id: 'e2e_exclusive', title: 'E2E exclusive', expanded: true, nodesMutuallyExclusive: true }
            ],
            layers: [
                fixtureLayer({ id: 'e2e_background', title: 'E2E background', group: 'background', search: undefined }),
                fixtureLayer({ id: 'e2e_cities', title: 'E2E cities', group: 'e2e_group' }),
                fixtureLayer({ id: 'e2e_events', title: 'E2E events', name: 'e2e:e2e_events', group: 'e2e_group' }),
                fixtureLayer({ id: 'e2e_first', title: 'E2E first choice', group: 'e2e_exclusive' }),
                fixtureLayer({ id: 'e2e_second', title: 'E2E second choice', group: 'e2e_exclusive', visibility: false })
            ]
        } } });
        const options = page.locator(PANEL).first();
        const node = (title) => options.locator('.ms-node-layer').filter({ hasText: title }).first();
        // Position of the handle of the opacity slider, in percent.
        const opacity = async(title) => parseFloat(await node(title).locator('.noUi-origin').evaluate((origin) => origin.style.left));

        await test.step('Click on +: the new view is added', async() => {
            await login(page);
            await openMapViewer(page, map.id);
            await page.locator('button:has(.glyphicon-map-view)').first().click();
            await panelButton(page, 'plus').click();
            await expect(viewTitle(page)).toHaveText('Map View (1)');
        });

        await test.step('Edit the view and open Layers Options: the TOC of the view is shown', async() => {
            await panelButton(page, 'pencil').click();
            await openSection(page, 'Layers Options');
            await expect(options.locator('.ms-node-layer')).toHaveText(['E2E second choice', 'E2E first choice', 'E2E events', 'E2E cities']);
        });

        await test.step('Search', async() => {
            await options.getByPlaceholder('Filter layers').fill('events');
            await expect(options.locator('.ms-node-layer')).toHaveText(['E2E events']);
            await options.getByPlaceholder('Filter layers').fill('');
            await expect(options.locator('.ms-node-layer')).toHaveCount(4);
        });

        await test.step('Change the opacity of a layer: it is disconnected from the TOC', async() => {
            expect(await opacity('E2E cities')).toBe(100);
            await expect(node('E2E cities').locator('.ms-node-header-addons button .glyphicon-plug')).toBeVisible();
            const slider = await node('E2E cities').locator('.noUi-base').boundingBox();
            const handle = await node('E2E cities').locator('.noUi-handle').boundingBox();
            await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
            await page.mouse.down();
            await page.mouse.move(slider.x + slider.width / 2, handle.y + handle.height / 2, { steps: 5 });
            await page.mouse.up();
            await expect.poll(() => opacity('E2E cities')).toBeLessThan(70);
            await expect(node('E2E cities').locator('.ms-node-header-addons button .glyphicon-unplug')).toBeVisible();
        });

        await test.step('Connect the layer: opacity and visibility are those of the TOC', async() => {
            await node('E2E cities').locator('.ms-node-header-addons button:has(.glyphicon-unplug)').click();
            await expect(node('E2E cities').locator('.ms-node-header-addons button .glyphicon-plug')).toBeVisible();
            await expect.poll(() => opacity('E2E cities')).toBe(100);
            await expect(node('E2E cities').locator('.ms-visibility-check')).toHaveClass(/active/);
        });

        await test.step('In a mutually exclusive group, selecting a layer deselects the other', async() => {
            const first = node('E2E first choice').locator('.ms-visibility-check');
            const second = node('E2E second choice').locator('.ms-visibility-check');
            await expect(first).toHaveClass(/active/);
            await expect(second).not.toHaveClass(/active/);
            await second.click();
            await expect(second).toHaveClass(/active/);
            await expect(first).not.toHaveClass(/active/);
        });

        await test.step('Deselect the group: its layers are not visible', async() => {
            await expect(node('E2E second choice')).not.toHaveClass(/\binactive\b/);
            const group = options.locator('.ms-node-group').filter({ hasText: 'E2E exclusive' }).first();
            const groupCheck = group.locator('.ms-visibility-check').first();
            await expect(groupCheck).toHaveClass(/active/);
            await groupCheck.click();
            await expect(groupCheck).not.toHaveClass(/active/);
            // The layer keeps its own check, and is hidden by the group: the TOC marks it inactive.
            await expect(node('E2E second choice').locator('.ms-visibility-check')).toHaveClass(/active/);
            await expect(node('E2E second choice')).toHaveClass(/\binactive\b/);
        });

        // The drawer of the TOC takes the place of the Map Views panel, so it is checked last.
        await test.step('In the TOC of the map, the connected layer has the opacity and visibility shown in the view', async() => {
            await page.locator('button.ms-drawer-menu-button:has(.glyphicon-1-layer)').click();
            const tocNode = page.locator('.ms-node-layer').filter({ hasText: 'E2E cities' });
            await expect(tocNode).toHaveText(/E2E cities\s*100 %/);
            await expect(tocNode.locator('.ms-visibility-check')).toHaveClass(/active/);
        });
    });
});
