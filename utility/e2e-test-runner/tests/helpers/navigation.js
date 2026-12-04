import { expect } from '@playwright/test';
import { config } from '../config.js';

// Hash of the home page. A project whose #/ opens something else sets its own, e.g. #/home.
const HOME_HASH = process.env.E2E_HOME_HASH ?? '#/';

function homeTarget(target) {
    return target === '#/' || target === '#' ? HOME_HASH : target;
}

/** Text matched literally inside a regular expression. */
function escapeRegExp(text) {
    return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * URL of the home page, with or without the query of its search and filters.
 *
 * @returns {RegExp}
 */
function homeUrlPattern() {
    return new RegExp(`${escapeRegExp(HOME_HASH)}(\\?.*)?$`);
}

function normalizeBase(baseURL) {
    const base = new URL(baseURL);

    if (!base.pathname.endsWith('/')) {
        base.pathname = `${base.pathname}/`;
    }

    return base;
}

function resolveAppUrl(target, baseURL = config.baseURL) {
    const base = normalizeBase(baseURL);

    if (/^https?:\/\//i.test(target)) {
        const source = new URL(target);

        source.protocol = base.protocol;
        source.host = base.host;
        source.pathname = base.pathname;

        return source.toString();
    }

    return new URL(homeTarget(target), base.toString()).toString();
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} target
 */
async function openAppTarget(page, target) {
    await page.goto(resolveAppUrl(target));
}

/**
 * Moves the pointer to an empty area of the viewport.
 *
 * MapStore renders its button tooltips as overlays that stay under the pointer after a
 * click; they intercept pointer events on the toolbar button next to them, so the next
 * click times out. Call this between two clicks on adjacent toolbar buttons.
 *
 * @param {import('@playwright/test').Page} page
 */
async function moveAwayFromTooltips(page) {
    const viewport = page.viewportSize() ?? { width: 1280, height: 720 };

    await page.mouse.move(Math.round(viewport.width / 2), Math.round(viewport.height / 2));
    await page.locator('[role="tooltip"]').first().waitFor({ state: 'hidden' }).catch(() => {});
}

/**
 * Opens a dropdown menu and waits for one of its entries. A menu opened while the page is
 * still rendering closes again on its own, so the toggle is pressed until the entry stays.
 *
 * @param {import('@playwright/test').Locator} toggle button that opens the menu
 * @param {import('@playwright/test').Locator} entry entry expected in the open menu
 */
async function openDropdown(toggle, entry) {
    await expect(async() => {
        if (!await entry.isVisible()) {
            await toggle.click();
        }
        await expect(entry).toBeVisible({ timeout: 2000 });
    }).toPass({ timeout: 15000 });
}

export { resolveAppUrl, homeUrlPattern, escapeRegExp, openAppTarget, moveAwayFromTooltips, openDropdown };
