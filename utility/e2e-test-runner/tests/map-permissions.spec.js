import { test, expect, fromScenario, GLOBAL_STATE, testDetails } from './fixtures.js';
import { createGeoStoreClient } from './api/geostore.js';
import { login, logout, expectAccessDenied } from './helpers/auth.js';
import { supports } from './adapter.js';
import { openAppTarget } from './helpers/navigation.js';
import { openMapViewer } from './helpers/map.js';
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

/** Top bar buttons of the map viewer, identified by their glyph. */
const TOOLBAR = {
    save: '.ms-brand-navbar button:has(.glyphicon-floppy-disk)',
    saveAs: '.ms-brand-navbar button:has(.glyphicon-floppy-open)',
    remove: '.ms-brand-navbar button:has(.glyphicon-trash)'
};

const MEMBER_PASSWORD = 'E2ePassword!1';

/** Searches the homepage and tells whether the resource is listed. */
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

/** Waits for the configuration of a map to be read, and returns the response status. */
function mapDataStatus(page, id) {
    return page.waitForResponse((response) => new RegExp(`rest/geostore/data/${id}(\\?|$)`).test(response.url()))
        .then((response) => response.status());
}

/** Opens a map the visitor cannot read: GeoStore refuses its configuration and the visitor is asked to log in. */
async function expectMapDenied(page, id) {
    await expectAccessDenied(page, id, () => openAppTarget(page, `#/viewer/${id}`));
}

/** Opens a map the visitor can read. */
async function expectMapOpens(page, id) {
    const status = mapDataStatus(page, id);
    await openMapViewer(page, id);
    expect(await status).toBe(200);
    await expect(page.getByRole('heading', { name: 'Login' })).toHaveCount(0);
}

/**
 * As administrator, checks that everyone can only get the view permission, then gives the
 * edit permission to a new group with one member.
 */
async function shareWithEditingGroup(page, api, data, map) {
    const group = await data.group();
    const member = await data.user({ password: MEMBER_PASSWORD });
    await api.addUserToGroup(member.id, group.id);

    await login(page);
    await openMapViewer(page, map.id);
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

/**
 * Creates an IP range through the API. Ranges are unique by CIDR and other suites create
 * theirs on the same instance, so each address is random.
 *
 * A /0 prefix matches every client whatever its base address; a single address of the
 * benchmarking network 198.18.0.0/15 (RFC 2544) is never the address of a client.
 */
async function createIPRange(api, data, matchesClient) {
    const byte = () => Math.floor(Math.random() * 256);
    const cidr = matchesClient
        ? `${1 + Math.floor(Math.random() * 223)}.${byte()}.${byte()}.${byte()}/0`
        : `198.${18 + Math.floor(Math.random() * 2)}.${byte()}.${byte()}/32`;
    const response = await api.context.post('ipranges/', {
        headers: { 'Content-Type': 'application/xml' },
        data: `<IPRange><cidr>${cidr}</cidr><description>${data.name('range')}</description></IPRange>`
    });
    expect(response.ok(), `IP range ${cidr} created`).toBe(true);
    data.trackIPRange({ id: Number(await response.text()) });

    return cidr;
}

/** Gives the view permission on a map to one IP range, from its homepage card. */
async function setIPRangePermission(page, map, cidr, previous) {
    const card = await searchCards(page, map.name);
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

test.describe('Map permissions', () => {
    test('A view permission for everyone opens the map to anonymous visitors', fromScenario('Maps/CreateDelete — Add viewing permission'), async({ page, data }) => {
        const map = await data.map();

        await test.step('Without permission, an anonymous visitor is asked to login', async() => {
            await expectMapDenied(page, map.id);
        });

        await test.step('As admin, add the view permission for everyone and save', async() => {
            await login(page);
            await openMapViewer(page, map.id);
            await openViewerDetails(page);
            await editPermissions(page);
            await addPermissions(page, ['everyone']);
            await expect(permissionRow(page, 'everyone').locator('.Select-value-label')).toHaveText('View');
            await saveFromViewer(page);
        });

        await test.step('Logout: the anonymous visitor views the map', async() => {
            await signOut(page);
            await expectMapOpens(page, map.id);
        });

        await test.step('The properties panel shows the map without its permissions', async(step) => {
            step.skip(!supports('anonymousDetails'), 'No properties panel for anonymous visitors here');
            await openViewerDetails(page);
            await expect(detailsPanel(page).getByText(map.name).first()).toBeVisible();
            await expect(detailsPanel(page).getByRole('tab', { name: 'Permissions' })).toHaveCount(0);
        });
    });

    test('A group with edit permission saves the map', testDetails(fromScenario('Maps/CreateDelete — Add editing permission (@GH-11146 @GH-11404 @GH-12013)'), GLOBAL_STATE), async({ page, api, data }) => {
        const map = await data.map();
        const { member } = await test.step('As admin, give the edit permission to a group, not to everyone', () => shareWithEditingGroup(page, api, data, map));
        const zoom = page.locator('select').first();

        await test.step('A member of the group zooms in and saves the map', async() => {
            await signOut(page);
            await login(page, member.name, MEMBER_PASSWORD);
            await openMapViewer(page, map.id);
            await expect(zoom).toHaveValue('5');
            await page.locator('button.square-button.btn-primary:has(.glyphicon-plus)').click();
            await expect(zoom).toHaveValue('6');
            await page.locator(TOOLBAR.save).click();
            await expect(page.getByText('Saved successfully')).toBeVisible({ timeout: 20000 });
        });

        await test.step('The saved map reopens at the new zoom', async() => {
            await openAppTarget(page, '#/');
            await openMapViewer(page, map.id);
            await expect(zoom).toHaveValue('6');
        });
    });

    test('A member with edit permission cannot change the permissions of the map', testDetails(fromScenario('Maps/CreateDelete — Add editing permission (@GH-11146 @GH-11404 @GH-12013)'), GLOBAL_STATE), async({ page, api, data }) => {
        // A member with the Edit permission switches the properties panel to edit mode
        // (plugins/ResourcesCatalog/containers/ResourceDetails.jsx shows the edit button
        // whenever resource.canEdit), and the Permissions tab then offers Add Permission, the
        // level select and the remove button of every entry (components/Permissions.jsx).
        // GeoStore accepts the rules the member saves.
        test.fail();
        const map = await data.map();
        const { group, member } = await shareWithEditingGroup(page, api, data, map);

        await signOut(page);
        await login(page, member.name, MEMBER_PASSWORD);
        await openMapViewer(page, map.id);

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

    test('An unadvertised map is not listed, even when shared', testDetails(fromScenario('Maps/CreateDelete — Unadvertised map (@GH-9583)'), GLOBAL_STATE), async({ page, api, data }) => {
        const map = await data.map();
        const group = await data.group();
        const member = await data.user({ password: MEMBER_PASSWORD });
        await api.addUserToGroup(member.id, group.id);

        await test.step('As admin, disable Advertised, let everyone view and the group edit', async() => {
            await login(page);
            await openMapViewer(page, map.id);
            await openViewerDetails(page);
            const panel = await editOpenDetails(page);
            await panel.getByRole('checkbox', { name: 'Advertised' }).uncheck();
            await panel.getByRole('tab', { name: 'Permissions' }).click();
            await addPermissions(page, ['everyone', group.groupName]);
            await setPermission(page, group.groupName, 'Edit');
            await expect(permissionRow(page, 'everyone').locator('.Select-value-label')).toHaveText('View');
        });

        await test.step('Disable the edit mode and save', async() => {
            const edit = detailsPanel(page).locator('button:has(.glyphicon-edit)');
            await edit.click();
            await expect(edit).not.toHaveClass(/btn-success/);
            await saveFromViewer(page);
        });

        await test.step('The administrator still finds the map, and the group can edit it', async() => {
            await expect(await searchCards(page, map.name)).toHaveCount(1);
            await openMapViewer(page, map.id);
            await openViewerDetails(page);
            await detailsPanel(page).getByRole('tab', { name: 'Permissions' }).click();
            await expect(permissionRow(page, group.groupName)).toHaveText(`${group.groupName}Edit`);
            await expect(permissionRow(page, 'everyone')).toHaveText('everyoneView');
        });

        await test.step('Logout: the anonymous visitor does not find the map', async() => {
            await signOut(page);
            await expect(await searchCards(page, map.name)).toHaveCount(0);
        });

        await test.step('A member of the group does not find the map either', async() => {
            await login(page, member.name, MEMBER_PASSWORD);
            await expect(await searchCards(page, map.name)).toHaveCount(0);
        });

        await test.step('Not listed, the map is still readable with its link', async() => {
            await expectMapOpens(page, map.id);
            // A member of the editing group gets the save button.
            await expect(page.locator(TOOLBAR.save)).toBeVisible();
        });
    });

    test('A standard user with view permission cannot save, delete or edit permissions', testDetails(fromScenario(
        'Maps/CreateDelete — Save as for normal user with view permission',
        'Maps/CreateDelete — Permissions panel and Nav bar for Normal user (@GH-11459 @GH-11436)'
    ), GLOBAL_STATE), async({ page, data }) => {
        const map = await data.map();
        await data.publish(map);
        await data.details(map, '<p>E2E about text</p>', { everyone: true });
        const viewer = await data.user({ password: MEMBER_PASSWORD, reuse: true });

        await login(page, viewer.name, viewer.password);
        await openMapViewer(page, map.id);
        // Save as stays: GeoStore lets any signed in reader copy the resource (canCopy).
        await expect(page.locator(TOOLBAR.saveAs).first()).toBeVisible();
        await expect(page.locator(TOOLBAR.save)).toHaveCount(0);
        await expect(page.locator(TOOLBAR.remove)).toHaveCount(0);

        await openViewerDetails(page);
        await expect(detailsPanel(page).getByRole('tab', { name: 'Info' })).toBeVisible();
        await expect(detailsPanel(page).getByRole('tab', { name: 'About' })).toBeVisible();
        await expect(detailsPanel(page).getByRole('tab', { name: 'Permissions' })).toHaveCount(0);
    });

    test('A standard user shares its own map with everyone', testDetails(fromScenario('Maps/CreateDelete — Permissions panel and Nav bar for Normal user (@GH-11459 @GH-11436)'), GLOBAL_STATE), async({ page, data }) => {
        const owner = await data.user({ password: MEMBER_PASSWORD, reuse: true });
        // The map belongs to the standard user, so it is created with its credentials.
        const ownerApi = await createGeoStoreClient({ username: owner.name, password: owner.password });
        const map = await ownerApi.createResource({ name: data.name('map'), category: 'MAP', data: { version: 2, map: { center: { x: 11, y: 43, crs: 'EPSG:4326' }, zoom: 5, layers: [] } } });
        data.track(map);
        await ownerApi.dispose();

        await login(page, owner.name, owner.password);
        await openMapViewer(page, map.id);
        await openViewerDetails(page);
        await editPermissions(page);
        await addPermissions(page, ['everyone']);
        await saveFromViewer(page);

        await openViewerDetails(page);
        await detailsPanel(page).getByRole('tab', { name: 'Permissions' }).click();
        await expect(permissionRow(page, 'everyone')).toHaveText('everyoneView');
    });

    test('Anonymous visitors see neither editing tools nor permissions', fromScenario('Maps/CreateDelete — Permissions panel and Nava bar for anonymous user (@GH-11459)'), async({ page, data }) => {
        const map = await data.map();
        await data.publish(map);

        await openMapViewer(page, map.id);
        await expect(page.locator(TOOLBAR.saveAs)).toHaveCount(0);
        await expect(page.locator(TOOLBAR.save)).toHaveCount(0);
        await expect(page.locator(TOOLBAR.remove)).toHaveCount(0);
        await test.step('The properties panel shows the map without permissions or editing', async(step) => {
            step.skip(!supports('anonymousDetails'), 'No properties panel for anonymous visitors here');
            await openViewerDetails(page);
            await expect(detailsPanel(page).getByText(map.name).first()).toBeVisible();
            await expect(detailsPanel(page).getByRole('tab', { name: 'Permissions' })).toHaveCount(0);
            await expect(detailsPanel(page).locator('button:has(.glyphicon-edit)')).toHaveCount(0);
        });
    });

    test('An IP range permission grants access only to matching clients', testDetails(fromScenario('Maps/CreateDelete — Map Permissions with IP range (@GH-11332)'), GLOBAL_STATE), async({ page, api, data }) => {
        const map = await data.map();
        const user = await data.user({ password: MEMBER_PASSWORD, reuse: true });
        // The client network cannot change during the test: a range that no client matches
        // stands for being outside the VPN, one that every client matches for being inside.
        const outside = await createIPRange(api, data, false);
        const inside = await createIPRange(api, data, true);

        await test.step('As admin, give the view permission to a range the client is outside of', async() => {
            await login(page);
            await setIPRangePermission(page, map, outside);
        });

        await test.step('Outside the range, neither an anonymous visitor nor a user finds the map', async() => {
            await signOut(page);
            await expect(await searchCards(page, map.name)).toHaveCount(0);
            await login(page, user.name, user.password);
            await expect(await searchCards(page, map.name)).toHaveCount(0);
        });

        await test.step('As admin, replace it with a range the client is inside of', async() => {
            await signOut(page);
            await login(page);
            await setIPRangePermission(page, map, inside, outside);
        });

        await test.step('Inside the range, both the user and the anonymous visitor find it', async() => {
            await signOut(page);
            await login(page, user.name, user.password);
            await expect(await searchCards(page, map.name)).toHaveCount(1);
            await signOut(page);
            await expect(await searchCards(page, map.name)).toHaveCount(1);
        });
    });
});
