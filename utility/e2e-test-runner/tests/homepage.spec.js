import { test, expect, fromScenario, fromGuide, GLOBAL_STATE, testDetails } from './fixtures.js';
import { config } from './config.js';
import { createGeoStoreClient } from './api/geostore.js';
import { login, logout, openAccountTool } from './helpers/auth.js';
import { supports } from './adapter.js';
import { homeUrlPattern, openAppTarget, moveAwayFromTooltips } from './helpers/navigation.js';
import { openDashboard } from './helpers/dashboard.js';
import { openGeostory } from './helpers/geostory.js';
import { mapConfig, openMapViewer } from './helpers/map.js';
import { servedLocalConfig } from './helpers/localConfig.js';
import { DETAILS, editDetails, saveDetails, openCardDetails, openViewerDetails, editOpenDetails, saveFromViewer } from './helpers/details.js';

/** Searches the homepage grid by name and returns the card of the resource. */
async function findCard(page, name) {
    await openAppTarget(page, '#/');
    // The first one: the filter panel, when open, has its own search box.
    await page.getByPlaceholder('Search...').first().fill(name);
    await page.keyboard.press('Enter');
    const card = page.locator('.ms-resource-card').filter({ hasText: name });
    await expect(card).toBeVisible({ timeout: 15000 });

    return card;
}

/** The thumbnail is loaded when the browser decoded it, not just when the tag exists. */
async function expectThumbnailLoaded(card) {
    const image = card.locator('img.ms-resource-card-img');

    await expect(image).toHaveAttribute('src', /rest\/geostore\/data\/\d+\/raw\?decode=datauri/);
    await expect.poll(() => image.evaluate((element) => element.complete && element.naturalWidth), { timeout: 15000 })
        .toBeGreaterThan(0);
}

/** Opens the filter side panel of the homepage. */
async function openFilters(page) {
    await page.locator('.ms-resources-search .glyphicon-filter').click();
    await expect(page.getByRole('button', { name: 'Clear filters' })).toBeVisible();
}

/** Picks an option of a react-select of the filter panel, addressed by its label. */
async function pickFilter(page, label, option) {
    const combo = page.locator(
        `xpath=//*[normalize-space(text())="${label}"]/following::*[contains(@class,"Select-control")][1]`
    );
    await combo.locator('input').fill(option);
    await page.locator('.Select-option').filter({ hasText: option }).first().click();
}

/** A date in the format of the filter date pickers (MM/DD/YYYY), days from today. */
function pickerDate(days) {
    const date = new Date(Date.now() + days * 24 * 60 * 60 * 1000);

    return `${String(date.getMonth() + 1).padStart(2, '0')}/${String(date.getDate()).padStart(2, '0')}/${date.getFullYear()}`;
}

/** Types a date in a filter date picker: only key events and a blur apply it. */
async function typeFilterDate(page, label, value) {
    const input = page.locator(`xpath=//*[normalize-space(text())="${label}"]/following::input[1]`);
    // The filter panel can render again while it loads, dropping what was typed: the date
    // is typed again until the field keeps it.
    await expect(async() => {
        // The picker restores a date it already applied when the field is emptied, so what is
        // there is selected and typed over.
        await input.click();
        await input.press('ControlOrMeta+a');
        await input.pressSequentially(value, { delay: 20 });
        await input.press('Tab');
        await expect(input).toHaveValue(value, { timeout: 2000 });
    }).toPass({ timeout: 20000 });
}

/** 1x1 PNG uploaded as thumbnail. */
const PNG_FILE = {
    name: 'e2e-thumbnail.png',
    mimeType: 'image/png',
    buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
};

/** Input that follows a field label, for forms whose labels are not bound to inputs. */
function fieldAfterLabel(page, label) {
    return page.locator(`xpath=//*[normalize-space(text())="${label}"]/following::input[1]`);
}

/** Names of the cards listed by the homepage grid, in grid order. */
function cardNames(page) {
    return page.locator('.ms-resource-card').evaluateAll((cards) => cards.map((card) => card.innerText.split('\n')[0].trim()));
}

/** Names of the listed cards, sorted, for checks that do not depend on the grid order. */
async function sortedCardNames(page) {
    return (await cardNames(page)).sort();
}

/** Searches the homepage grid from the search bar at the top of the grid. */
async function searchHome(page, text) {
    await openAppTarget(page, '#/');
    await page.getByPlaceholder('Search...').first().fill(text);
    await page.keyboard.press('Enter');
}

/** The count of the grid, e.g. "3 Resources found": it changes only when a request is answered. */
function resultCount(page, count) {
    // A hidden copy of the count is rendered as well.
    return page.getByText(new RegExp(`^${count} Resources? found$`)).filter({ visible: true });
}

/** Closes the filter side panel with its X. */
async function closeFilters(page) {
    await page.locator('.ms-filters-form button:has(.glyphicon-1-close)').click();
    await expect(page.getByRole('button', { name: 'Clear filters' })).toBeHidden();
}

/** Checks the fields of the Info tab of the properties panel: exactly these labels, in this order. */
async function expectInfoLabels(panel, labels) {
    await expect(panel.locator('.ms-details-info-field > ._label')).toHaveText(labels);
}

/** Value shown by the Info tab of the properties panel next to a label. */
function infoValue(panel, label) {
    return panel.locator('.ms-details-info-field')
        .filter({ has: panel.page().locator('._label', { hasText: new RegExp(`^${label}$`) }) })
        .locator(':scope > :nth-child(2)');
}

/** Card of a resource in the Featured section, the grid between the "Featured" and "Contents" titles. */
function featuredCard(page, name) {
    return page.locator(
        'xpath=//*[normalize-space(text())="Featured"]/following::*[contains(concat(" ", @class, " "), " ms-resource-card ")]'
        + '[following::*[normalize-space(text())="Contents"]]'
    ).filter({ hasText: name });
}

test.describe('Homepage', () => {
    test('Order by sorts the resources by creation date and by name', fromScenario('Homepage — Order Resources by'), async({ page, data }) => {
        const base = data.name('order');
        // Created in the order b, c, a: the creation order differs from the name order.
        const [b, c, a] = ['b', 'c', 'a'].map((suffix) => `${base}_${suffix}`);
        for (const name of [b, c, a]) {
            await data.publish(await data.map({ name }));
        }
        const toggle = page.getByRole('button', { name: /^(Order by|Most recent|Less recent|A Z|Z A)$/ });

        async function orderBy(option, sort) {
            await toggle.click();
            await page.getByRole('menuitem', { name: option, exact: true }).click();
            await expect(page).toHaveURL(new RegExp(`[?&]sort=${sort}(&|$)`));
            await expect(toggle).toHaveText(option);
        }

        await test.step('Open MapStore: the three maps are listed', async() => {
            await searchHome(page, base);
            await expect(resultCount(page, 3)).toBeVisible({ timeout: 15000 });
        });

        await test.step('Order by Most recent: newest first', async() => {
            await orderBy('Most recent', '-creation');
            await expect.poll(() => cardNames(page)).toEqual([a, c, b]);
        });

        await test.step('Order by Less recent: oldest first', async() => {
            await orderBy('Less recent', 'creation');
            await expect.poll(() => cardNames(page)).toEqual([b, c, a]);
        });

        await test.step('Order by A Z', async() => {
            await orderBy('A Z', 'name');
            await expect.poll(() => cardNames(page)).toEqual([a, b, c]);
        });

        await test.step('Order by Z A', async() => {
            await orderBy('Z A', '-name');
            await expect.poll(() => cardNames(page)).toEqual([c, b, a]);
        });
    });

    test('Resource filters narrow the grid to the own resources and to the selected types', testDetails(fromScenario('Homepage — Filter Resource'), GLOBAL_STATE), async({ page, data }) => {
        // A context name ends up in the URL: the shared prefix stays free of dots.
        const prefix = `E2E_filter${Math.random().toString(36).slice(2, 8)}`;
        const map = await data.map({ name: `${prefix}_map` });
        const dashboard = await data.dashboard({ name: `${prefix}_dashboard` });
        const story = await data.geostory({ name: `${prefix}_geostory` });
        const context = await data.context({ name: `${prefix}_context` });
        const owner = await data.user({ password: 'E2ePassword!1', reuse: true });
        const ownerApi = await createGeoStoreClient({ username: owner.name, password: owner.password });
        const others = await ownerApi.createResource({ name: `${prefix}_others`, category: 'MAP', data: mapConfig([]) });
        await ownerApi.dispose();
        data.track(others);
        const own = [map.name, dashboard.name, story.name, context.name];

        /** Clears the filters, which also empties the search, then searches the fixtures again. */
        async function clearFilters() {
            await page.getByRole('button', { name: 'Clear filters' }).click();
            await expect(page).not.toHaveURL(/[?&]f=/);
            await page.getByPlaceholder('Search...').first().fill(prefix);
            await page.keyboard.press('Enter');
            await expect(resultCount(page, 5)).toBeVisible({ timeout: 15000 });
        }

        async function enable(label, value) {
            await page.getByLabel(label, { exact: true }).check();
            await expect(page).toHaveURL(new RegExp(`[?&]f=${value}`));
        }

        await test.step('Login as admin: the resources of the admin and of another user are listed', async() => {
            await login(page);
            await searchHome(page, prefix);
            await expect(resultCount(page, 5)).toBeVisible({ timeout: 15000 });
            await expect.poll(() => sortedCardNames(page)).toEqual([...own, others.name].sort());
            await openFilters(page);
        });

        await test.step('My resources: only the resources of the admin', async() => {
            await enable('My resources', 'my-resources');
            await expect(resultCount(page, 4)).toBeVisible({ timeout: 15000 });
            await expect.poll(() => sortedCardNames(page)).toEqual([...own].sort());
            await clearFilters();
        });

        for (const [label, value, resource] of [['Maps', 'map', map], ['Dashboards', 'dashboard', dashboard], ['Geostories', 'geostory', story]]) {
            await test.step(`${label}: only the ${value} is listed`, async() => {
                await enable(label, value);
                await expect(resultCount(page, value === 'map' ? 2 : 1)).toBeVisible({ timeout: 15000 });
                await expect.poll(() => sortedCardNames(page))
                    .toEqual((value === 'map' ? [resource.name, others.name] : [resource.name]).sort());
                await clearFilters();
            });
        }

        await test.step('Contexts: only the context is listed', async() => {
            await enable('Contexts', 'context');
            await expect(resultCount(page, 1)).toBeVisible({ timeout: 15000 });
            await expect.poll(() => cardNames(page)).toEqual([context.name]);
        });

        await test.step('Contexts and Geostories: the context and the story are listed', async() => {
            await enable('Geostories', 'geostory');
            await expect(resultCount(page, 2)).toBeVisible({ timeout: 15000 });
            await expect.poll(() => sortedCardNames(page)).toEqual([context.name, story.name].sort());
        });
    });

    test('Search narrows the grid to the matching resource, from the search bar and from the filter panel', fromScenario('Homepage — Filter resource with the Search bar'), async({ page, data }) => {
        await login(page);
        const map = await data.map();
        const other = await data.map();
        const card = (resource) => page.locator('.ms-resource-card').filter({ hasText: resource.name });

        await test.step('Search a resource from the search bar: only that resource is listed', async() => {
            await searchHome(page, map.name);
            await expect(resultCount(page, 1)).toBeVisible({ timeout: 15000 });
            await expect(card(map)).toBeVisible();
            await expect(card(other)).toHaveCount(0);
        });

        await test.step('Click on X: the search is cleared', async() => {
            await page.locator('.ms-resources-search button:has(.glyphicon-1-close)').click();
            await expect(page.getByPlaceholder('Search...').first()).toHaveValue('');
            await expect(page).not.toHaveURL(/[?&]q=/);
        });

        await test.step('Search from the search box of the filter panel: only that resource is listed', async() => {
            await openFilters(page);
            const panelSearch = page.locator('.ms-filters-form').getByPlaceholder('Search...');
            await panelSearch.fill(other.name);
            await panelSearch.press('Enter');
            await expect(page).toHaveURL(new RegExp(`[?&]q=${other.name}`));
            await expect(resultCount(page, 1)).toBeVisible({ timeout: 15000 });
            await expect(card(other)).toBeVisible();
            await expect(card(map)).toHaveCount(0);
        });
    });

    test('The Favorites filter lists only the resources the user bookmarked', testDetails(fromScenario('Homepage — Filter Resource by Favorites'), GLOBAL_STATE), async({ page, data }) => {
        const user = await data.user({ password: 'E2ePassword!1', reuse: true });
        const base = data.name('favorite');
        const favorite = await data.map({ name: `${base}_a` });
        const other = await data.map({ name: `${base}_b` });
        await data.publish(favorite);
        await data.publish(other);
        const favorites = page.getByLabel('Favorites', { exact: true });

        await test.step('Login as a user: both public maps are listed', async() => {
            await login(page, user.name, user.password);
            await searchHome(page, base);
            await expect(resultCount(page, 2)).toBeVisible({ timeout: 15000 });
        });

        await test.step('Filter by Favorites: nothing is bookmarked yet', async() => {
            await openFilters(page);
            await favorites.check();
            await expect(page).toHaveURL(/[?&]f=favorite/);
            await expect(resultCount(page, 0)).toBeVisible({ timeout: 15000 });
            await favorites.uncheck();
            await expect(resultCount(page, 2)).toBeVisible({ timeout: 15000 });
            await closeFilters(page);
        });

        await test.step('Add a map to the favorites from its card', async() => {
            const card = page.locator('.ms-resource-card').filter({ hasText: favorite.name });
            // An empty heart is not a favorite yet; the filled one is.
            await card.locator('button:has(.glyphicon-heart-o)').click();
            await expect(card.locator('.glyphicon-heart')).toBeVisible({ timeout: 15000 });
        });

        await test.step('Filter by Favorites: only the bookmarked map is listed', async() => {
            await openFilters(page);
            await favorites.check();
            await expect(resultCount(page, 1)).toBeVisible({ timeout: 15000 });
            await expect.poll(() => cardNames(page)).toEqual([favorite.name]);
        });
    });

    test('The resources are shown as cards, as a list and as a table', fromGuide('home-page.md', 'Anonymous user'), async({ page, data }) => {
        const base = data.name('layout');
        const first = await data.map({ name: `${base}_a` });
        const second = await data.map({ name: `${base}_b` });
        await data.publish(first);
        await data.publish(second);
        const container = page.locator('[class*="ms-resources-container-"]').filter({ visible: true }).first();
        const layout = async(index) => {
            await page.locator('#ms-resources-card-layout-style').filter({ visible: true }).first().click();
            await page.locator('.dropdown-menu:visible [role="menuitem"]').nth(index).click();
        };

        await searchHome(page, base);
        await expect(resultCount(page, 2)).toBeVisible({ timeout: 20000 });
        await expect(container).toHaveClass(/ms-resources-container-grid/);

        for (const [index, style] of [[1, 'list'], [2, 'table'], [0, 'grid']]) {
            await test.step(`Check: the ${style} layout shows the same two resources`, async() => {
                await layout(index);
                await expect(container).toHaveClass(new RegExp(`ms-resources-container-${style}`));
                await expect(page.getByText(first.name).filter({ visible: true }).first()).toBeVisible();
                await expect(page.getByText(second.name).filter({ visible: true }).first()).toBeVisible();
            });
        }
    });

    test('Resource thumbnails load for anonymous and signed in visitors', async({ page, data }) => {
        const map = await data.map();
        await data.publish(map);
        await data.thumbnail(map, { everyone: true });

        await test.step('Anonymous visitor', async() => {
            await expectThumbnailLoaded(await findCard(page, map.name));
        });

        await test.step('Signed in administrator', async() => {
            await login(page);
            await expectThumbnailLoaded(await findCard(page, map.name));
            await logout(page);
        });
    });

    test('A tag can be added to a resource, used as filter and removed', fromScenario('Homepage — Filter Resources by Tags'), async({ page, data }) => {
        const tag = await data.tag();
        const tagged = await data.map();
        const other = await data.map();
        // Both names share the bundle prefix, so the search lists both of them.
        const search = tagged.name.slice(0, tagged.name.lastIndexOf('_'));

        await login(page);

        await test.step('Add the tag from the details panel', async() => {
            const card = await findCard(page, tagged.name);
            const panel = await editDetails(page, card);
            await panel.locator('.Select input[role="combobox"]').fill(tag.name);
            await page.locator('.Select-option').filter({ hasText: tag.name }).click();
            await saveDetails(page);
            await expect(card.locator('.ms-tag').filter({ hasText: tag.name })).toBeVisible({ timeout: 15000 });
        });

        await test.step('The tag on the card filters the grid', async() => {
            await openAppTarget(page, '#/');
            await page.getByPlaceholder('Search...').fill(search);
            await page.keyboard.press('Enter');
            await expect(page.locator('.ms-resource-card').filter({ hasText: other.name })).toBeVisible({ timeout: 15000 });
            await page.locator('.ms-resource-card').filter({ hasText: tagged.name })
                .locator('.ms-tag').filter({ hasText: tag.name }).click();
            await expect(page).toHaveURL(/filter%7Btag\.in%7D=|filter\{tag\.in\}=/);
            await expect(page.locator('.ms-resource-card').filter({ hasText: tagged.name })).toBeVisible({ timeout: 15000 });
            await expect(page.locator('.ms-resource-card').filter({ hasText: other.name })).toHaveCount(0);
        });

        await test.step('Click on Filter and select the tag: only the tagged resource is listed', async() => {
            await searchHome(page, search);
            await expect(resultCount(page, 2)).toBeVisible({ timeout: 15000 });
            await openFilters(page);
            await pickFilter(page, 'Tags', tag.name);
            await expect(page).toHaveURL(/filter%7Btag\.in%7D=|filter\{tag\.in\}=/);
            await expect(resultCount(page, 1)).toBeVisible({ timeout: 15000 });
            await expect.poll(() => cardNames(page)).toEqual([tagged.name]);
        });

        await test.step('Remove the tag', async() => {
            const card = await findCard(page, tagged.name);
            const panel = await editDetails(page, card);
            await panel.locator('.Select-value').filter({ hasText: tag.name }).locator('.Select-value-icon').click();
            await saveDetails(page);
            await expect(card.locator('.ms-tag')).toHaveCount(0, { timeout: 15000 });
        });
    });

    test('A group permission set from the properties panel filters the grid by group', testDetails(fromScenario('Homepage — Filter Resources by Groups'), GLOBAL_STATE), async({ page, data }) => {
        const group = await data.group();
        const shared = await data.map();
        const other = await data.map();
        const search = shared.name.slice(0, shared.name.lastIndexOf('_'));

        await login(page);

        await test.step('Give the group a permission from the properties panel', async() => {
            const card = await findCard(page, shared.name);
            await card.locator('button:has(.glyphicon-details)').click();
            const panel = page.locator(DETAILS);
            await panel.getByRole('tab', { name: 'Permissions' }).click();
            await panel.locator('button:has(.glyphicon-edit)').click();
            await panel.getByRole('button', { name: /Add Permission/ }).click();
            await page.getByPlaceholder('Filter...').fill(group.groupName);
            await page.locator('li').filter({ hasText: group.groupName }).locator('button:has(.glyphicon-plus)').click();
            await expect(panel.getByText(group.groupName)).toBeVisible();
            await saveDetails(page);
        });

        await test.step('Filter the grid by the group', async() => {
            await openAppTarget(page, '#/');
            await page.getByPlaceholder('Search...').fill(search);
            await page.keyboard.press('Enter');
            await expect(page.locator('.ms-resource-card').filter({ hasText: other.name })).toBeVisible({ timeout: 15000 });
            await openFilters(page);
            await pickFilter(page, 'Groups', group.groupName);
            await expect(page.locator('.ms-resource-card').filter({ hasText: shared.name })).toBeVisible({ timeout: 15000 });
            await expect(page.locator('.ms-resource-card').filter({ hasText: other.name })).toHaveCount(0);
        });
    });

    test('Tags are created and recoloured in the tags manager, then used on a resource', fromScenario('Homepage — Manage the Tags (@GH-10782 @GH-11105)'), async({ page, api, data }) => {
        const tagName = data.name('tag');
        const map = await data.map();

        await login(page);
        await openAccountTool(page, 'Manage Tags', '#/manager/tagsmanager');

        await test.step('Create the tag', async() => {
            await page.getByRole('button', { name: 'New tag' }).click();
            // The inputs are debounced and each one writes the whole tag: typing the
            // description before the name is applied resets the name. The preview shows
            // when the name is in.
            await fieldAfterLabel(page, 'Name').pressSequentially(tagName);
            await expect(page.getByText(tagName, { exact: true }).first()).toBeVisible();
            await fieldAfterLabel(page, 'Description').pressSequentially('Created by the E2E suite');
            // The fields are debounced: the save button enables once they are applied.
            const save = page.locator('button:has(.glyphicon-floppy-disk)');
            await expect(save).toBeEnabled();
            await save.click();
            const findTag = async() => (await api.findTags(tagName)).find((entry) => entry.name === tagName);
            await expect.poll(findTag, { timeout: 15000 }).toBeTruthy();
            data.trackTag(await findTag());
            await expect(page.locator('li, .ms-tags-manager-entry').filter({ hasText: tagName }).last()
                .locator('button:has(.glyphicon-edit)')).toBeVisible({ timeout: 15000 });
        });

        await test.step('Change its colour', async() => {
            const entry = page.locator('.ms-tags-manager-entry').filter({ hasText: tagName });
            await expect(entry.locator('.ms-tag')).not.toHaveCSS('border-top-color', 'rgb(255, 0, 0)');
            await entry.locator('button:has(.glyphicon-edit)').click();
            await page.locator('.ms-color-picker-swatch').click();
            const hex = page.locator('input[spellcheck="false"]').first();
            await hex.fill('FF0000');
            await hex.press('Enter');
            // The colour is applied when the picker closes, on a click outside of it.
            await fieldAfterLabel(page, 'Name').click();
            await expect(page.locator('.ms-color-picker-swatch + *, .sketch-picker')).toHaveCount(0);
            const save = page.locator('button:has(.glyphicon-floppy-disk)');
            await expect(save).toBeEnabled();
            await save.click();
            await expect.poll(async() => (await api.findTags(tagName)).find((candidate) => candidate.name === tagName)?.color?.toLowerCase(),
                { timeout: 15000 }).toBe('#ff0000');
        });

        await test.step('The tag is listed with its new colour', async() => {
            // Saving ends the editing of the entry.
            const entry = page.locator('.ms-tags-manager-entry').filter({ hasText: tagName });
            await expect(entry.locator('button:has(.glyphicon-edit)')).toBeVisible({ timeout: 15000 });
            await expect(entry.locator('.ms-tag')).toHaveCSS('border-top-color', 'rgb(255, 0, 0)');
        });

        await test.step('The tag is offered on the resource and shown on its card', async() => {
            const card = await findCard(page, map.name);
            const panel = await editDetails(page, card);
            await panel.locator('.Select input[role="combobox"]').fill(tagName);
            await page.locator('.Select-option').filter({ hasText: tagName }).click();
            await saveDetails(page);
            await expect(card.locator('.ms-tag').filter({ hasText: tagName })).toBeVisible({ timeout: 15000 });
            await expect(card.locator('.ms-tag').filter({ hasText: tagName })).toHaveCSS('border-top-color', 'rgb(255, 0, 0)');
        });
    });

    test('IP ranges are managed and offered as permissions', testDetails(fromScenario('Homepage — Manage the IP Ranges (@GH-11332)'), GLOBAL_STATE), async({ page, api, data }) => {
        // The CIDR is unique on the instance: a random one keeps clear of the ranges of other tests.
        const cidr = `10.251.${Math.floor(Math.random() * 256)}.0/24`;
        const description = data.name('iprange');
        const changed = `${description}_edited`;
        const map = await data.map();

        await login(page);
        await openAccountTool(page, 'Manage IP Ranges', '#/manager/ipmanager');

        await test.step('Create the IP range', async() => {
            await page.getByRole('button', { name: 'New IP range' }).click();
            const dialog = page.locator('[role="dialog"]').filter({ hasText: 'New IP range' });
            await dialog.getByPlaceholder('e.g., 192.168.1.1/32 or 192.168.1.0/24').fill(cidr);
            await dialog.getByPlaceholder('(Optional) Enter description').fill(description);
            await dialog.getByRole('button', { name: 'Save' }).click();
            await expect(page.getByText(description)).toBeVisible({ timeout: 15000 });

            const range = (await api.listIPRanges()).find((entry) => entry.description === description);
            expect(range, 'IP range not found through the API').toBeTruthy();
            data.trackIPRange(range);
        });

        await test.step('Edit its description', async() => {
            const entry = page.locator('[role="tabpanel"] li').filter({ hasText: description });
            await entry.locator('button:has(.glyphicon-wrench)').click();
            const dialog = page.locator('[role="dialog"]').last();
            await dialog.getByPlaceholder('(Optional) Enter description').fill(changed);
            await dialog.getByRole('button', { name: 'Save' }).click();
            await expect(page.getByText(changed)).toBeVisible({ timeout: 15000 });
        });

        await test.step('The range is offered in the permissions of a resource', async() => {
            const card = await findCard(page, map.name);
            await card.locator('button:has(.glyphicon-details)').click();
            const panel = page.locator(DETAILS);
            await panel.getByRole('tab', { name: 'Permissions' }).click();
            await panel.locator('button:has(.glyphicon-edit)').click();
            await panel.getByRole('button', { name: /Add Permission/ }).click();
            await page.getByRole('button', { name: 'IP Ranges' }).click();
            await page.locator('li').filter({ hasText: cidr }).locator('button:has(.glyphicon-plus)').click();
            await expect(panel.getByText(cidr)).toBeVisible();
            await saveDetails(page);
        });
    });

    test('The About panel opens from the right of the top bar of every page', fromScenario('Homepage — About in Brand Navbar (@GH-10897)'), async({ page, data }) => {
        test.skip(!supports('about'), 'No About panel here');
        const map = await data.map();
        const dashboard = await data.dashboard();
        const story = await data.geostory();
        const navbar = page.locator('.ms-brand-navbar');
        const aboutButton = navbar.locator('button:has(.glyphicon-info-sign)');

        /**
         * The About button sits in the group of buttons at the right end of the top bar,
         * on the row of the account menu; in the viewers the home button is in that group.
         */
        async function expectAboutOnTheRight({ home }) {
            const accountMenu = page.locator('#mapstore-login-menu');
            const homeButton = navbar.locator('button:has(.glyphicon-home)');
            await expect(aboutButton).toHaveCount(1);
            // The top bar of a viewer is drawn again while the resource loads: measured
            // until the buttons stay in place.
            await expect(async() => {
                const bar = await navbar.boundingBox();
                const about = await aboutButton.boundingBox();
                const account = await accountMenu.boundingBox();
                expect(about.x).toBeGreaterThan(bar.x + bar.width * 0.75);
                expect(Math.abs(about.y - account.y)).toBeLessThan(2);
                expect(about.x).toBeLessThan(account.x);
                if (home) {
                    const homeBox = await homeButton.boundingBox();
                    expect(Math.abs(about.y - homeBox.y)).toBeLessThan(2);
                    expect(Math.abs(homeBox.x - about.x)).toBeLessThan(4 * about.width);
                }
            }).toPass({ timeout: 15000 });
            if (!home) {
                await expect(homeButton).toHaveCount(0);
            }
        }

        async function expectAbout() {
            await moveAwayFromTooltips(page);
            await aboutButton.click();
            const about = page.locator('[role="dialog"]').filter({ hasText: 'MapStore Version' });
            await expect(about).toBeVisible({ timeout: 15000 });
            await about.locator('button:has(.glyphicon-1-close)').first().click();
            await expect(about).toHaveCount(0);
        }

        async function backToHomepage() {
            await moveAwayFromTooltips(page);
            await navbar.locator('button:has(.glyphicon-home)').click();
            await expect(page).toHaveURL(homeUrlPattern());
            await expect(aboutButton).toBeVisible();
        }

        await login(page);
        await test.step('Homepage: the About button is on the right of the top bar and opens the About panel', async() => {
            await openAppTarget(page, '#/');
            await expect(aboutButton).toBeVisible({ timeout: 15000 });
            await expectAboutOnTheRight({ home: false });
            await expectAbout();
        });
        await test.step('Map viewer: the About button is near the home button', async() => {
            await openMapViewer(page, map.id);
            await expectAboutOnTheRight({ home: true });
            await expectAbout();
            await backToHomepage();
        });
        await test.step('Dashboard: the About button is near the home button', async() => {
            await openDashboard(page, dashboard.id);
            await expectAboutOnTheRight({ home: true });
            await expectAbout();
            await backToHomepage();
        });
        await test.step('GeoStory: the About button is near the home button', async() => {
            await openGeostory(page, story.id);
            await expectAboutOnTheRight({ home: true });
            await expectAbout();
        });
    });

    test('The language selector lists the configured languages and translates the interface', fromScenario('Homepage — Set Language'), async({ page, data }) => {
        test.skip(!supports('languageSelector'), 'No language selector here');
        const map = await data.map();
        const dashboard = await data.dashboard();
        const story = await data.geostory();
        for (const resource of [map, dashboard, story]) {
            await data.publish(resource);
        }
        const selector = page.locator('#mapstore-langselector');
        const served = await servedLocalConfig(page);
        const languages = Object.values(served.initialState.defaultState.locales.supportedLocales).map(({ description }) => description);
        expect(languages).toContain('Italiano');

        /** The menu lists every configured language but the current one. */
        async function expectLanguages(current) {
            await selector.click();
            await expect(page.getByRole('menuitem')).toHaveCount(languages.length - 1);
            expect((await page.getByRole('menuitem').allInnerTexts()).map((text) => text.trim()).sort())
                .toEqual(languages.filter((language) => language !== current).sort());
        }

        async function expectSelectorOnTheRight() {
            const bar = await page.locator('.ms-brand-navbar').boundingBox();
            const button = await selector.boundingBox();
            expect(button.x).toBeGreaterThan(bar.x + bar.width * 0.75);
        }

        await test.step('Homepage: the language button is on the right of the top bar and lists the languages', async() => {
            await openAppTarget(page, '#/');
            await expect(selector).toBeVisible({ timeout: 15000 });
            await expectSelectorOnTheRight();
            await expectLanguages('English');
        });

        await test.step('Select Italiano: the interface is translated', async() => {
            await page.getByRole('menuitem', { name: /Italiano/ }).click();
            await expect(page.getByRole('button', { name: 'Ordina per' })).toBeVisible({ timeout: 15000 });
            await expect(page.getByRole('button', { name: 'Order by' })).toHaveCount(0);
        });

        await test.step('Map viewer: the language button lists the languages', async() => {
            await openMapViewer(page, map.id);
            await expect(selector).toBeVisible();
            await expectSelectorOnTheRight();
            await expectLanguages('Italiano');
            await page.keyboard.press('Escape');
        });

        await test.step('Dashboard: the language button is on the right of the top bar', async() => {
            await openAppTarget(page, '#/');
            await openDashboard(page, dashboard.id);
            await expect(selector).toBeVisible();
            await expectSelectorOnTheRight();
        });

        await test.step('GeoStory: the language button is on the right of the top bar', async() => {
            await openAppTarget(page, '#/');
            await openGeostory(page, story.id);
            await expect(selector).toBeVisible();
            await expectSelectorOnTheRight();
        });
    });

    test('The fixed footer links to the documentation and hides in the viewers', fromScenario('Homepage — Footer (@GH-10785)'), async({ page, data }) => {
        test.skip(!supports('productFooter'), 'No MapStore footer here');
        const map = await data.map();
        const footer = page.getByRole('contentinfo');
        // The linked sites are outside the stack: the new page gets a stub answer instead.
        await page.context().route(/^https:\/\/(docs\.mapstore\.geosolutionsgroup\.com|github\.com)\//, (route) => route.fulfill({ contentType: 'text/html', body: '<p>stub</p>' }));

        await test.step('The footer is fixed at the bottom of the page', async() => {
            await openAppTarget(page, '#/');
            await expect(footer).toBeVisible();
            await expect(footer).toHaveCSS('position', 'fixed');
            const box = await footer.boundingBox();
            expect(Math.round(box.y + box.height)).toBe(page.viewportSize().height);
        });

        await test.step('Documentation and GitHub open in a new page', async() => {
            const documentation = footer.getByRole('link', { name: /Documentation/ });
            const github = footer.getByRole('link', { name: 'GitHub' });
            await expect(documentation).toHaveAttribute('href', /docs\.mapstore/);
            await expect(github).toHaveAttribute('href', /github\.com\/geosolutions-it\/MapStore2/);
            const [popup] = await Promise.all([page.context().waitForEvent('page'), documentation.click()]);
            await expect(popup).toHaveURL(await documentation.getAttribute('href'));
            // Both links target the same named tab ("blank"): the second one reuses it.
            await github.click();
            await expect(popup).toHaveURL(await github.getAttribute('href'));
            expect(page.context().pages()).toHaveLength(2);
            await popup.close();
        });

        await test.step('Open a resource: the footer is not visible', async() => {
            await login(page);
            await openMapViewer(page, map.id);
            await expect(page.getByRole('contentinfo')).toHaveCount(0);
        });
    });

    test('Maps are filtered by the context they use', fromScenario('Homepage — Filter Maps by context'), async({ page, api, data }) => {
        const context = await data.context();
        const inContext = await data.map();
        const other = await data.map();
        const search = inContext.name.slice(0, inContext.name.lastIndexOf('_'));
        await api.setAttribute(inContext.id, 'context', String(context.id));

        await login(page);
        await openAppTarget(page, '#/');
        await page.getByPlaceholder('Search...').fill(search);
        await page.keyboard.press('Enter');
        await expect(page.locator('.ms-resource-card').filter({ hasText: other.name })).toBeVisible({ timeout: 15000 });

        await openFilters(page);
        await pickFilter(page, 'Maps by context', context.name);
        await expect(page.locator('.ms-resource-card').filter({ hasText: inContext.name })).toBeVisible({ timeout: 15000 });
        await expect(page.locator('.ms-resource-card').filter({ hasText: other.name })).toHaveCount(0);
    });

    for (const kind of ['map', 'dashboard', 'geostory']) {
        test(`A ${kind} marked as featured from its card shows in the featured section`, fromScenario('Homepage — Add a contents on Featured'), async({ page, data }) => {
            const resource = await data[kind]();
            await data.publish(resource);

            await login(page);
            await test.step('Enable Featured from the properties panel of the card and apply', async() => {
                const card = await findCard(page, resource.name);
                const panel = await editDetails(page, card);
                await panel.getByRole('checkbox', { name: 'Featured' }).check();
                await saveDetails(page);
            });

            await test.step(`The ${kind} is listed in the Featured section of the homepage`, async() => {
                await openAppTarget(page, '#/');
                await expect(featuredCard(page, resource.name)).toBeVisible({ timeout: 20000 });
            });
        });
    }

    for (const [kind, open] of [['map', openMapViewer], ['dashboard', openDashboard], ['geostory', openGeostory]]) {
        test(`A ${kind} marked as featured from its viewer shows in the featured section`, fromScenario('Homepage — Add a contents on Featured'), async({ page, data }) => {
            const resource = await data[kind]();
            await data.publish(resource);

            await login(page);
            await test.step(`The ${kind} is not featured yet`, async() => {
                await openAppTarget(page, '#/');
                await expect(page.getByText('Contents', { exact: true })).toBeVisible({ timeout: 20000 });
                await expect(featuredCard(page, resource.name)).toHaveCount(0);
            });

            await test.step(`Open the ${kind}, enable Featured in its properties and save`, async() => {
                await open(page, resource.id);
                await openViewerDetails(page);
                const panel = await editOpenDetails(page);
                await panel.getByRole('checkbox', { name: 'Featured' }).check();
                await expect(panel.getByRole('checkbox', { name: 'Featured' })).toBeChecked();
                await saveFromViewer(page);
            });

            await test.step('Back on the homepage the resource is in the Featured section', async() => {
                await openAppTarget(page, '#/');
                await expect(featuredCard(page, resource.name)).toBeVisible({ timeout: 20000 });
            });
        });
    }

    test('Resources are filtered by creation date', fromScenario('Homepage — Filter Resources by Data'), async({ page, data }) => {
        const map = await data.map();
        const cards = page.locator('.ms-resource-card').filter({ hasText: map.name });

        /** Clears the filters, which also empties the search and the dates, and searches the map again. */
        async function clearFilters() {
            await page.getByRole('button', { name: 'Clear filters' }).click();
            await expect(page).not.toHaveURL(/creation\./);
            for (const label of ['Creation date from', 'Creation date to']) {
                await expect(page.locator(`xpath=//*[normalize-space(text())="${label}"]/following::input[1]`)).toHaveValue('');
            }
            await page.getByPlaceholder('Search...').first().fill(map.name);
            await page.keyboard.press('Enter');
            await expect(cards).toBeVisible({ timeout: 15000 });
        }

        // The bounds are two days away from now: the dates are typed in the time zone of the
        // browser and compared in the one of the server, a day apart around midnight.
        await login(page);
        await findCard(page, map.name);
        await openFilters(page);

        await test.step('Created from two days ago: the map is listed', async() => {
            await typeFilterDate(page, 'Creation date from', pickerDate(-2));
            await expect(page).toHaveURL(/creation\.gte/);
            await expect(resultCount(page, 1)).toBeVisible({ timeout: 15000 });
            await expect(cards).toBeVisible();
        });

        await test.step('Created from the day after tomorrow: the map is not listed', async() => {
            await typeFilterDate(page, 'Creation date from', pickerDate(2));
            await expect(resultCount(page, 0)).toBeVisible({ timeout: 15000 });
        });

        await test.step('Created up to the day after tomorrow: the map is listed', async() => {
            await clearFilters();
            await typeFilterDate(page, 'Creation date to', pickerDate(2));
            await expect(page).toHaveURL(/creation\.lte/);
            await expect(resultCount(page, 1)).toBeVisible({ timeout: 15000 });
            await expect(cards).toBeVisible();
        });

        await test.step('Created up to two days ago: the map is not listed', async() => {
            await typeFilterDate(page, 'Creation date to', pickerDate(-2));
            await expect(resultCount(page, 0)).toBeVisible({ timeout: 15000 });
        });

        await test.step('Created between two days ago and the day after tomorrow: the map is listed', async() => {
            // The upper bound first: typing a bound equal to the other one drops its first digit.
            await typeFilterDate(page, 'Creation date to', pickerDate(2));
            await typeFilterDate(page, 'Creation date from', pickerDate(-2));
            await expect(page).toHaveURL(/creation\.gte.*creation\.lte|creation\.lte.*creation\.gte/);
            await expect(resultCount(page, 1)).toBeVisible({ timeout: 15000 });
            await expect(cards).toBeVisible();
        });
    });

    test('The properties panel adapts to the visitor and edits thumbnail and description', testDetails(fromScenario('Homepage — Properties panel form homepage'), GLOBAL_STATE), async({ page, api, data }) => {
        const map = await data.map({ description: 'Description set by the E2E suite' });
        await data.publish(map);
        await data.details(map, '<p>E2E about text</p>', { everyone: true });
        const tag = await data.tag();
        await api.tagResource(tag.id, map.id);
        const description = 'Description written by the E2E suite';

        await test.step('Anonymous visitor: read only, with Info and About', async() => {
            const card = await findCard(page, map.name);
            const panel = await openCardDetails(page, card);
            await expectInfoLabels(panel, ['Name', 'Description', 'Created', 'Modified']);
            await expect(infoValue(panel, 'Name')).toHaveText(map.name);
            await expect(infoValue(panel, 'Description')).toHaveText('Description set by the E2E suite');
            await expect(panel.locator('button:has(.glyphicon-edit)')).toHaveCount(0);
            await expect(panel.getByRole('tab', { name: 'Permissions' })).toHaveCount(0);
            await panel.getByRole('tab', { name: 'About' }).click();
            await expect(panel.getByText('E2E about text')).toBeVisible({ timeout: 15000 });
        });

        await test.step('Administrator: owner details, tags, flags and permissions', async() => {
            await login(page);
            const card = await findCard(page, map.name);
            const panel = await openCardDetails(page, card);
            // Setting up the tag and the details through the API already modified the map.
            await expectInfoLabels(panel, ['Name', 'Description', 'Created by', 'Created', 'Modified by', 'Modified', 'Tags']);
            await expect(infoValue(panel, 'Created by')).toHaveText(config.adminUser);
            await expect(infoValue(panel, 'Modified by')).toHaveText(config.adminUser);
            for (const flag of ['Advertised', 'Featured']) {
                await expect(panel.getByText(flag, { exact: true })).toBeVisible();
            }
            await expect(infoValue(panel, 'Tags')).toHaveText(tag.name);
            await expect(panel.getByRole('tab', { name: 'Permissions' })).toBeVisible();
        });

        await test.step('Upload a thumbnail and change the description', async() => {
            const panel = page.locator(DETAILS);
            await panel.locator('button:has(.glyphicon-edit)').click();
            await panel.locator('input[type="file"]').setInputFiles(PNG_FILE);
            await panel.getByRole('tab', { name: 'Info' }).click();
            await fieldAfterLabel(page, 'Description').fill(description).catch(async() => {
                await panel.locator('textarea').first().fill(description);
            });
            await saveDetails(page);
        });

        await test.step('The card shows the thumbnail and the panel the new description, modified by the admin', async() => {
            const card = await findCard(page, map.name);
            await expectThumbnailLoaded(card);
            const panel = await openCardDetails(page, card);
            await expect(infoValue(panel, 'Description')).toHaveText(description);
            await expect(infoValue(panel, 'Modified by')).toHaveText(config.adminUser);
        });
    });

    test('Details written in the About tab are shown to visitors and edited from the viewer', testDetails(fromScenario('Homepage — Details from Properties panel (@GH-11137 @GH-11136)'), GLOBAL_STATE), async({ page, data }) => {
        const map = await data.map();
        await data.publish(map);
        const text = 'Details written by the E2E suite';
        const viewerText = 'Added from the map viewer';

        await login(page);
        await test.step('Write the details in the About tab of the card and save', async() => {
            const card = await findCard(page, map.name);
            const panel = await editDetails(page, card);
            await panel.getByRole('tab', { name: 'About' }).click();
            const editor = panel.locator('.public-DraftEditor-content');
            await editor.click();
            await editor.pressSequentially(text, { delay: 10 });
            await saveDetails(page);
        });

        await test.step('The admin reads them in the About tab', async() => {
            const panel = await openCardDetails(page, await findCard(page, map.name));
            await panel.getByRole('tab', { name: 'About' }).click();
            await expect(panel.getByText(text)).toBeVisible({ timeout: 15000 });
        });

        await test.step('An anonymous visitor reads them', async() => {
            await openAppTarget(page, '#/');
            await logout(page);
            const anonymousPanel = await openCardDetails(page, await findCard(page, map.name));
            await anonymousPanel.getByRole('tab', { name: 'About' }).click();
            await expect(anonymousPanel.getByText(text)).toBeVisible({ timeout: 15000 });
        });

        await test.step('The admin opens the map and adds a text in the About tab of its properties', async() => {
            await login(page);
            await openMapViewer(page, map.id);
            const panel = await openViewerDetails(page);
            await panel.getByRole('tab', { name: 'About' }).click();
            await expect(panel.getByText(text)).toBeVisible({ timeout: 15000 });
            await editOpenDetails(page);
            const editor = panel.locator('.public-DraftEditor-content');
            await editor.click();
            await page.keyboard.press('ControlOrMeta+End');
            await page.keyboard.press('Enter');
            await page.keyboard.type(viewerText, { delay: 10 });
        });

        await test.step('Leaving the edit mode, the panel shows the new text', async() => {
            const panel = page.locator(DETAILS);
            const edit = panel.locator('button:has(.glyphicon-edit)');
            await edit.click();
            await expect(edit).not.toHaveClass(/btn-success/);
            await expect(panel.locator('.public-DraftEditor-content')).toHaveCount(0);
            await expect(panel.getByText(text)).toBeVisible();
            await expect(panel.getByText(viewerText)).toBeVisible();
        });
    });
});
