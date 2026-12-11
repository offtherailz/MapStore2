import { test, expect, fromScenario, GLOBAL_STATE, testDetails } from './fixtures.js';
import { login, logout, expectAccessDenied } from './helpers/auth.js';
import { supports } from './adapter.js';
import { openAppTarget, openDropdown } from './helpers/navigation.js';
import { openDashboard, addWidget, commitTextWidgetBody, saveWidget, saveDashboard } from './helpers/dashboard.js';
import { openGeostory, enterEditMode, addSection, saveGeostory, errors } from './helpers/geostory.js';
import { textDashboard, titledStory } from './helpers/content.js';
import {
    detailsPanel,
    openCardDetails,
    openViewerDetails,
    editOpenDetails,
    saveFromViewer,
    saveDetails,
    editPermissions,
    addPermissions,
    permissionRow,
    setPermission
} from './helpers/details.js';

/**
 * Permissions of dashboards and stories: the same properties panel as maps, opened from
 * their viewers. Each type brings how it is created, opened and edited, what it shows and
 * the error a visitor without access gets.
 */
const TYPES = [
    {
        label: 'Dashboard',
        feature: 'Dashboard/CreateDelete',
        create: (data, text = 'E2E dashboard') => data.dashboard({ data: textDashboard(text) }),
        open: openDashboard,
        // The text widget of textDashboard, the only widget of the dashboard.
        content: (page) => page.locator('.mapstore-widget-card'),
        async expectDenied(page, id) {
            await expectAccessDenied(page, id, () => openAppTarget(page, `#/dashboard/${id}`), async() => {
                await expect(errors(page)).toHaveText([/Error loading dashboard\s*This dashboard is not public\. Please try to login/], { timeout: 20000 });
                await expect(page.locator('.mapstore-widget-card')).toHaveCount(0);
            });
        },
        // The tools sit in the side bar, always visible.
        openTools: async() => {},
        async edit(page) {
            await addWidget(page, 'Text');
            await page.getByPlaceholder('Insert title...').fill('E2E edited by a member');
            await commitTextWidgetBody(page);
            await saveWidget(page);
            await saveDashboard(page);
        }
    },
    {
        label: 'GeoStory',
        feature: 'GeoStory/CreateDelete',
        create: (data, text = 'E2E story') => data.geostory({ data: titledStory([text]) }),
        open: openGeostory,
        // The single title section of titledStory.
        content: (page) => page.locator('.ms-section'),
        async expectDenied(page, id) {
            await expectAccessDenied(page, id, () => openAppTarget(page, `#/geostory/${id}`), async() => {
                await expect(errors(page)).toHaveText([/Error\s*Please login/], { timeout: 20000 });
                await expect(page.locator('.ms-section')).toHaveCount(0);
            });
        },
        // The story is requested a second time right after it shows up, and the navbar drawn
        // again closes a menu opened in between.
        openTools: async(page) => {
            await page.waitForLoadState('networkidle');
            await openDropdown(
                page.locator('.ms-brand-navbar button:has(.glyphicon-menu-hamburger)'),
                page.locator(':is(button, a):has(.glyphicon-download)').first()
            );
        },
        async edit(page) {
            await enterEditMode(page);
            await addSection(page, 'title');
            await saveGeostory(page);
        }
    }
];

async function searchCards(page, name) {
    await openAppTarget(page, '#/');
    await page.getByPlaceholder('Search...').first().fill(name);
    const searched = page.waitForResponse((response) => response.url().includes('extjs/search/list')
        && (response.request().postData() ?? '').includes(name));
    await page.keyboard.press('Enter');
    await searched;

    return page.locator('.ms-resource-card').filter({ hasText: name });
}

async function signOut(page) {
    await openAppTarget(page, '#/');
    await logout(page);
}

const MEMBER_PASSWORD = 'E2ePassword!1';

/**
 * As administrator, checks that everyone can only get the view permission, then gives the
 * edit permission to a new group with one member.
 */
async function shareWithEditingGroup(page, api, data, type, resource) {
    const group = await data.group();
    const member = await data.user({ password: MEMBER_PASSWORD });
    await api.addUserToGroup(member.id, group.id);

    await login(page);
    await type.open(page, resource.id);
    await openViewerDetails(page);
    await editPermissions(page);
    await addPermissions(page, ['everyone']);
    await expect(permissionRow(page, 'everyone').locator('.Select')).toHaveClass(/is-disabled/);
    await permissionRow(page, 'everyone').locator('button:has(.glyphicon-trash)').click();
    await expect(permissionRow(page, 'everyone')).toHaveCount(0);
    await addPermissions(page, [group.groupName]);
    await setPermission(page, group.groupName, 'Edit');
    await saveFromViewer(page);

    return { group, member };
}

/** Gives the view permission on a resource to one IP range, from its homepage card. */
async function setIPRangePermission(page, resource, cidr, previous) {
    const card = await searchCards(page, resource.name);
    await expect(card).toHaveCount(1);
    await openCardDetails(page, card);
    await editPermissions(page);
    if (previous) {
        await permissionRow(page, previous).locator('button:has(.glyphicon-trash)').click();
        await expect(permissionRow(page, previous)).toHaveCount(0);
    }
    await addPermissions(page, [cidr], 'IP Ranges');
    await expect(permissionRow(page, cidr).locator('.Select-value-label')).toHaveText('View');
    await saveDetails(page);
}

for (const type of TYPES) {
    test.describe(`${type.label} permissions`, () => {
        test(`A view permission for everyone opens the ${type.label} to anonymous visitors`, fromScenario(`${type.feature} — Add viewing permission on ${type.label}`), async({ page, data }) => {
            const text = `E2E ${type.label} for everyone`;
            const resource = await type.create(data, text);

            await test.step('Without permission, an anonymous visitor is asked to login', async() => {
                await type.expectDenied(page, resource.id);
            });

            await test.step('As admin, add the view permission for everyone and save', async() => {
                await login(page);
                await type.open(page, resource.id);
                await openViewerDetails(page);
                await editPermissions(page);
                await addPermissions(page, ['everyone']);
                await expect(permissionRow(page, 'everyone').locator('.Select-value-label')).toHaveText('View');
                await saveFromViewer(page);
            });

            await test.step(`Logout: the anonymous visitor views the ${type.label}`, async() => {
                await signOut(page);
                await type.open(page, resource.id);
                await expect(type.content(page)).toHaveCount(1, { timeout: 30000 });
                await expect(type.content(page)).toContainText(text);
                await expect(errors(page)).toHaveCount(0);
            });
        });

        test(`A group with edit permission saves the ${type.label}`, testDetails(fromScenario(`${type.feature} — Add editing permission on ${type.label} (@GH-12013)`), GLOBAL_STATE), async({ page, api, data }) => {
            const resource = await type.create(data);
            const { member } = await test.step('As admin, give the edit permission to a group, not to everyone', () => shareWithEditingGroup(page, api, data, type, resource));

            await test.step(`A member of the group edits and saves the ${type.label}`, async() => {
                await signOut(page);
                await login(page, member.name, MEMBER_PASSWORD);
                await type.open(page, resource.id);
                await type.edit(page);
                await expect(errors(page)).toHaveCount(0);
            });
        });

        test(`A member with edit permission cannot change the permissions of the ${type.label}`, testDetails(fromScenario(`${type.feature} — Add editing permission on ${type.label} (@GH-12013)`), GLOBAL_STATE), async({ page, api, data }) => {
            // A member with the Edit permission switches the properties panel to edit mode
            // (containers/ResourceDetails.jsx shows the edit button whenever resource.canEdit),
            // and the Permissions tab then offers Add Permission, the level select and the
            // remove button of every entry (components/Permissions.jsx). GeoStore accepts the
            // rules the member saves (POST resources/resource/{id}/permissions answers 204).
            test.fail();
            const resource = await type.create(data);
            const { group, member } = await shareWithEditingGroup(page, api, data, type, resource);

            await signOut(page);
            await login(page, member.name, MEMBER_PASSWORD);
            await type.open(page, resource.id);

            await test.step('The member opens the Permissions tab of the properties panel', async() => {
                await openViewerDetails(page);
                await detailsPanel(page).getByRole('tab', { name: 'Permissions' }).click();
                await expect(permissionRow(page, group.groupName)).toHaveText(`${group.groupName}Edit`);
            });

            await test.step('In edit mode the permissions stay read only', async() => {
                await editOpenDetails(page);
                await expect(detailsPanel(page).getByRole('button', { name: /Add Permission/ })).toHaveCount(0);
                await expect(permissionRow(page, group.groupName).locator('.Select')).toHaveClass(/is-disabled/);
                await expect(detailsPanel(page).locator('.ms-permissions-row button:has(.glyphicon-trash)')).toHaveCount(0);
            });
        });

        test(`An IP range permission grants access to the ${type.label} only to matching clients`, testDetails(fromScenario(`${type.feature} — ${type.label} Permissions with IP range (@GH-11332)`), GLOBAL_STATE), async({ page, api, data }) => {
            const resource = await type.create(data);
            const user = await data.user({ password: MEMBER_PASSWORD, reuse: true });
            // The client network cannot change during the test: a range that no client
            // matches stands for being outside the VPN, one that every client matches for
            // being inside.
            const ranges = { all: '0.0.0.0/0', none: '10.250.250.0/24' };

            for (const [key, cidr] of Object.entries(ranges)) {
                const response = await api.context.post('ipranges/', {
                    headers: { 'Content-Type': 'application/xml' },
                    data: `<IPRange><cidr>${cidr}</cidr><description>${data.name(`range_${key}`)}</description></IPRange>`
                });
                expect(response.ok()).toBe(true);
                data.trackIPRange({ id: Number(await response.text()) });
            }

            await test.step('As admin, give the view permission to a range the client is outside of', async() => {
                await login(page);
                await setIPRangePermission(page, resource, ranges.none);
            });

            await test.step('Outside the range, neither an anonymous visitor nor a user finds the resource', async() => {
                await signOut(page);
                await expect(await searchCards(page, resource.name)).toHaveCount(0);
                await login(page, user.name, user.password);
                await expect(await searchCards(page, resource.name)).toHaveCount(0);
            });

            await test.step('As admin, replace it with a range the client is inside of', async() => {
                await signOut(page);
                await login(page);
                await setIPRangePermission(page, resource, ranges.all, ranges.none);
            });

            await test.step('Inside the range, both the anonymous visitor and the user find it', async() => {
                await signOut(page);
                await expect(await searchCards(page, resource.name)).toHaveCount(1);
                await login(page, user.name, user.password);
                await expect(await searchCards(page, resource.name)).toHaveCount(1);
            });
        });

        test(`The ${type.label} viewer offers export, import, share, delete, tutorial and about`, fromScenario(`${type.feature} — Side bar buttons on ${type.label}`), async({ page, data }) => {
            const resource = await type.create(data);

            await login(page);
            await type.open(page, resource.id);
            await type.openTools(page);
            for (const glyph of ['download', 'upload', 'share-alt', 'book']) {
                await expect(page.locator(`:is(button, a):has(.glyphicon-${glyph})`).first(), glyph).toBeVisible();
            }
            await expect(page.locator('.ms-brand-navbar button:has(.glyphicon-trash)')).toBeVisible();
            await test.step('The top bar has the About button', async(step) => {
                step.skip(!supports('about'), 'No About panel here');
                await expect(page.locator('.ms-brand-navbar button:has(.glyphicon-info-sign)')).toBeVisible();
            });
        });
    });
}
