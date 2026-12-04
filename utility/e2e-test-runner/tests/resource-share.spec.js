import { test, expect, fromScenario } from './fixtures.js';
import { login } from './helpers/auth.js';
import { openAppTarget } from './helpers/navigation.js';
import { openDashboard } from './helpers/dashboard.js';
import { openGeostory, enterEditMode, addSection } from './helpers/geostory.js';
import { textDashboard, titledStory } from './helpers/content.js';

/**
 * Sharing of dashboards and stories: the share dialog is the one of the maps, opened from
 * the side bar of a dashboard and from the menu of a story.
 */
const TYPES = [
    {
        label: 'Dashboard',
        feature: 'Dashboard/Share',
        names: { link: 'Share via direct link a dashboard', embed: 'Share via Embed code a dashboard', permalink: 'Dash - Share via Permalink (@GH-9250 @GH-9335)' },
        create: (data, text) => data.dashboard({ data: textDashboard(text) }),
        open: openDashboard,
        // The single text widget of textDashboard.
        async expectContent(target, text) {
            const widgets = target.locator('.mapstore-widget-card');
            await expect(widgets).toHaveCount(1, { timeout: 30000 });
            await expect(widgets).toContainText(text);
        },
        openShare: (page) => page.locator('button:has(.glyphicon-share-alt)').first().click()
    },
    {
        label: 'GeoStory',
        feature: 'GeoStory/Share',
        names: { link: 'Share via direct link a gesotory', embed: 'Share via Embed code a geostory', permalink: 'Geostory - Share via Permalink (@GH-9250 @GH-9335)' },
        create: (data, text) => data.geostory({ data: titledStory([text, `${text} second`]) }),
        open: openGeostory,
        // Adds a title section, left empty, without saving the story.
        async customize(page) {
            await enterEditMode(page);
            await addSection(page, 'title');
        },
        // The two title sections of the story, then the empty one of a customized story.
        async expectContent(target, text, { customized = false } = {}) {
            const texts = [text, `${text} second`, ...(customized ? [''] : [])];
            const sections = target.locator('.ms-section');
            await expect(sections).toHaveCount(texts.length, { timeout: 30000 });
            await expect(sections).toHaveText(texts);
        },
        async openShare(page) {
            // The menu of the story can ignore a click while the story is still loading.
            await expect(async() => {
                if (!await page.locator('a:has(.glyphicon-share-alt)').first().isVisible()) {
                    await page.locator('.ms-brand-navbar button:has(.glyphicon-menu-hamburger)').click();
                }
                await page.locator('a:has(.glyphicon-share-alt)').first().click({ timeout: 2000 });
            }).toPass({ timeout: 20000 });
        }
    }
];

async function shareDialog(page, type) {
    await type.openShare(page);
    const dialog = page.locator('[role="dialog"]').filter({ has: page.getByRole('tab', { name: 'Embed' }) }).last();
    await expect(dialog).toBeVisible();

    return dialog;
}

/**
 * Presses the copy button of the open tab and reads the clipboard back, as a user
 * pasting the link somewhere else does.
 */
async function copyFrom(dialog, tab) {
    const page = dialog.page();
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await dialog.getByRole('tabpanel', { name: tab, exact: true }).locator('button:has(.glyphicon-copy)').first().click();

    return page.evaluate(() => navigator.clipboard.readText());
}

async function linkOf(dialog) {
    await dialog.getByRole('tab', { name: 'Link', exact: true }).click();
    const input = dialog.getByRole('tabpanel', { name: 'Link', exact: true }).getByRole('textbox');
    await expect(input).toHaveValue(/#\//);
    const link = await input.inputValue();
    expect(await copyFrom(dialog, 'Link'), 'copied link').toBe(link);

    return link;
}

async function embedOf(dialog) {
    await dialog.getByRole('tab', { name: 'Embed' }).click();
    const code = dialog.locator('pre').filter({ hasText: '<iframe' }).first();
    await expect(code).toBeVisible();
    const copied = await copyFrom(dialog, 'Embed');
    expect(copied, 'copied embed code').toMatch(/^<iframe/);
    expect(await code.innerText()).toContain(copied.match(/src="([^"]+)"/)[1]);

    return code.innerText();
}

for (const type of TYPES) {
    test.describe(`${type.label} sharing`, () => {
        test.beforeEach(async({ page }) => {
            await login(page);
        });

        test(`The direct link opens the ${type.label}`, fromScenario(`${type.feature} — ${type.names.link}`), async({ page, browser, data }) => {
            const text = `E2E shared ${type.label}`;
            const resource = await type.create(data, text);
            await data.publish(resource);

            await type.open(page, resource.id);
            const link = await linkOf(await shareDialog(page, type));

            // Whoever receives the link has no session: it is opened in a browser of its own.
            const visitor = await browser.newContext();
            try {
                const shared = await visitor.newPage();
                await shared.goto(link);
                await type.expectContent(shared, text);
            } finally {
                await visitor.close();
            }
        });

        test(`The embed code opens the ${type.label}`, fromScenario(`${type.feature} — ${type.names.embed}`), async({ page, data }) => {
            const text = `E2E embedded ${type.label}`;
            const resource = await type.create(data, text);
            await data.publish(resource);

            await type.open(page, resource.id);
            const code = await embedOf(await shareDialog(page, type));
            expect(code).toMatch(/<iframe/);

            const host = await page.context().newPage();
            await host.setContent(`<!DOCTYPE html><html><body style="margin:0">${code}</body></html>`);
            await type.expectContent(host.frameLocator('iframe'), text);
            await host.close();
        });

        test(`A permalink opens the ${type.label}`, fromScenario(`${type.feature} — ${type.names.permalink}`), async({ page, api, data }) => {
            const text = `E2E permalinked ${type.label}`;
            const resource = await type.create(data, text);
            let dialog;
            let link;

            await test.step(`Open the ${type.label}`, () => type.open(page, resource.id));

            if (type.customize) {
                await test.step(`Customize the ${type.label} without saving it`, () => type.customize(page));
            }

            await test.step('Open the share dialog on the Permalink tab', async() => {
                dialog = await shareDialog(page, type);
                await dialog.getByRole('tab', { name: 'Permalink' }).click();
            });

            await test.step('Enter a title and a description, generate the permalink', async() => {
                await dialog.getByPlaceholder('Enter a title').fill(data.name('permalink'));
                await dialog.getByPlaceholder('Enter a description').fill('Created by the E2E suite');
                await dialog.getByRole('button', { name: 'Generate permalink' }).click();
                await expect(dialog.getByRole('heading', { name: 'Permalink generated' })).toBeVisible({ timeout: 20000 });
            });

            await test.step('Click to copy the permalink', async() => {
                const shown = dialog.getByRole('tabpanel', { name: 'Permalink' }).getByRole('textbox');
                await expect(shown).toHaveValue(/\/permalink\/[^/]+$/);
                link = await copyFrom(dialog, 'Permalink');
                expect(link, 'copied permalink').toBe(await shown.inputValue());
            });

            await test.step('The permalink keeps the description and is readable by everyone', async() => {
                const permalinks = await api.findResources('PERMALINK', link.split('/').pop());
                expect(permalinks).toHaveLength(1);
                const [permalink] = permalinks;
                data.track({ id: permalink.id, name: permalink.name, category: 'PERMALINK' });
                expect(permalink.description).toBe('Created by the E2E suite');
                expect(await api.getPermissionGroups(permalink.id)).toContain('everyone');
            });

            await test.step('Paste the link on a new page', async() => {
                const opened = await page.context().newPage();
                try {
                    await opened.goto(link);
                    await test.step(`Check: the ${type.label} is shown${type.customize ? ', with the unsaved customization' : ''}`, () =>
                        type.expectContent(opened, text, { customized: Boolean(type.customize) }));
                } finally {
                    await opened.close();
                }
            });
        });
    });
}

test.describe('GeoStory sharing', () => {
    test('The shared link can reopen the story on the current section', fromScenario('GeoStory/Share — Include scroll position (@GH-1039)'), async({ page, data }) => {
        const titles = ['E2E story start', 'E2E story middle', 'E2E story end'];
        const story = await data.geostory({ data: titledStory(titles, { cover: true }) });
        const geostoryType = TYPES[1];

        await login(page);
        // The page of the story records the current section in its URL while it is read.
        await openAppTarget(page, `#/geostory/${story.id}`);
        await expect(page.getByText(titles[0]).first()).toBeVisible({ timeout: 30000 });
        // Scrolled as a reader does: the story tracks the current section from wheel scrolling.
        await page.mouse.move(640, 400);
        await expect(async() => {
            await page.mouse.wheel(0, 600);
            await expect(page.getByText(titles[2]).first()).toBeInViewport({ timeout: 1000 });
        }).toPass({ timeout: 20000 });
        await expect(page).toHaveURL(/\/section\//);

        const dialog = await shareDialog(page, geostoryType);
        await dialog.getByRole('tab', { name: 'Link', exact: true }).click();
        await dialog.getByRole('checkbox', { name: /scroll position/i }).check();
        const link = await linkOf(dialog);
        expect(link).toMatch(/section/);

        const shared = await page.context().newPage();
        await shared.goto(link);
        await expect(shared.getByText(titles[2]).first()).toBeInViewport({ timeout: 30000 });
        await shared.close();
    });
});
