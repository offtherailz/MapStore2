/**
 * Annotations editor helpers.
 */

import { expect } from '@playwright/test';
import { moveAwayFromTooltips } from './navigation.js';
import { annotationLayer } from './content.js';
import { decodePng, findShapes } from './pixels.js';

/** Blue of the default annotation marker (msMarkerIcon, blue). */
const MARKER_BLUE = '#146eb6';

/**
 * Annotations layer whose polygon is a square south of `point`, so that it stays a valid
 * polygon when a vertex is removed.
 *
 * @param {string} title
 * @param {number[]} point [lon, lat] of the marker
 */
function squareAnnotation(title, point) {
    const layer = annotationLayer({ title, point });
    const [lon, lat] = point;
    const polygon = layer.features.find((feature) => feature.geometry.type === 'Polygon');
    polygon.geometry.coordinates = [[[lon - 1, lat - 2], [lon + 1, lat - 2], [lon + 1, lat - 4], [lon - 1, lat - 4], [lon - 1, lat - 2]]];

    return layer;
}

async function openToc(page) {
    await page.locator('button.ms-drawer-menu-button:has(.glyphicon-1-layer)').click();
    await moveAwayFromTooltips(page);
}

/** Opens the annotations editor on an annotations layer of the TOC. */
async function editAnnotations(page, title) {
    await openToc(page);
    await page.locator('.ms-node-layer').filter({ hasText: title }).click();
    await moveAwayFromTooltips(page);
    await page.locator('button.toc-toolbar-button:has(.glyphicon-pencil)').click();
    await expect(page.getByRole('button', { name: /Geometries/ })).toBeVisible({ timeout: 15000 });
}

/** Applies the edited annotations, closes the editor, then saves the map. */
async function applyAndSave(page) {
    await page.locator('[class*="annotation"] button:has(.glyphicon-download)').first().click();
    // Applying keeps the editor open.
    await page.locator('[class*="annotation"] button:has(.glyphicon-1-close)').first().click();
    const discard = page.getByRole('dialog').getByRole('button', { name: /^(Close|Yes|Confirm)$/ });
    if (await discard.isVisible().catch(() => false)) {
        await discard.click();
    }
    await expect(page.getByRole('button', { name: /Geometries/ })).toHaveCount(0, { timeout: 15000 });
    await page.locator('.ms-brand-navbar button:has(.glyphicon-floppy-disk)').first().click();
    await expect(page.getByText('Saved successfully')).toBeVisible({ timeout: 20000 });
}

async function savedAnnotations(api, mapId) {
    const data = await (await api.context.get(`data/${mapId}`)).json();

    return data.map.layers.filter((layer) => String(layer.id).startsWith('annotations:'));
}

/** Point in the map area at an offset from the centre of the viewport. */
async function mapPoint(page, dx, dy) {
    const box = await page.locator('.ol-viewport').boundingBox();

    return [box.x + box.width / 2 + dx, box.y + box.height / 2 + dy];
}

/**
 * Pixels of the annotation marker standing on a point of the map: the shapes of the marker
 * blue whose centre is right above the point, where the body of the marker is drawn. The
 * point is given as an offset from the centre of the map viewport, as for mapPoint; it is
 * read on the screenshot of the viewport, which does not move when the page scrolls.
 *
 * @param {import('@playwright/test').Page} page
 * @param {number} dx
 * @param {number} dy
 * @returns {Promise<number>} 0 when no marker stands there
 */
async function markerPixelsAt(page, dx, dy) {
    const png = await page.locator('.ol-viewport').screenshot();
    const { width, height } = decodePng(png);
    const [x, y] = [width / 2 + dx, height / 2 + dy];

    return findShapes(png, MARKER_BLUE, { tolerance: 30, minSize: 30 })
        .filter((shape) => Math.abs(shape.x - x) < 10 && y - shape.y > 0 && y - shape.y < 60)
        .reduce((total, shape) => total + shape.size, 0);
}

/**
 * Pixels of the triangle of the annotations layer of helpers/content.js, drawn in a colour.
 * The triangle lies 2 to 3 degrees south of the marker: on a map centred on the marker at
 * zoom 6, 100 to 250 px under the centre. Shadows and borders of the controls can hold the
 * same colour, so only that area is looked at.
 *
 * @param {import('@playwright/test').Page} page
 * @param {string} color hex colour
 * @returns {Promise<number>} 0 when no triangle of that colour is drawn there
 */
async function trianglePixels(page, color) {
    const png = await page.locator('.ol-viewport').screenshot();
    const { width, height } = decodePng(png);
    const shapes = findShapes(png, color, { tolerance: 5, minSize: 200 });

    return shapes
        .filter(({ x, y }) => Math.abs(x - width / 2) < 60 && y - height / 2 > 100 && y - height / 2 < 250)
        .reduce((total, shape) => total + shape.size, 0);
}

export { squareAnnotation, openToc, editAnnotations, applyAndSave, savedAnnotations, mapPoint, markerPixelsAt, trianglePixels };
