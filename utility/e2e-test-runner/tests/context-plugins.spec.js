import { test, expect, fromScenario, COUNTER_CHECK, GLOBAL_STATE, testDetails } from './fixtures.js';
import { config, hasFeature } from './config.js';
import { login, logout, ensureSignedIn } from './helpers/auth.js';
import { supports } from './adapter.js';
import { openAppTarget, openDropdown } from './helpers/navigation.js';
import { contextPayload, viewerContextPayload } from './helpers/content.js';
import { routeLocalConfig } from './helpers/localConfig.js';
import {
    CREATOR,
    findCard,
    createContextInWizard,
    enablePlugins,
    activateChildPlugin,
    enableAllPlugins
} from './helpers/context.js';
import {
    openCardDetails,
    openViewerDetails,
    editPermissions,
    addPermissions,
    setPermission,
    saveFromViewer,
    saveDetails
} from './helpers/details.js';

const MEMBER_PASSWORD = 'E2ePassword!1';

/** Opens a context and waits for its map. */
async function openContext(page, name) {
    await openAppTarget(page, `#/context/${name}`);
    await expect(page.locator('.ol-viewport, .cesium-widget').first()).toBeVisible({ timeout: 30000 });
}

async function signOut(page) {
    await openAppTarget(page, '#/');
    await logout(page);
}

/**
 * Sets the configuration of a top level plugin of the enabled column through its wrench
 * editor, which opens inside the card of the plugin.
 */
async function editPluginConfiguration(page, title, configuration) {
    const card = page.locator(`${CREATOR} .ms2-transfer-right > .ms2-transfer-sidegrid > .mapstore-side-card`)
        .filter({ has: page.locator('.mapstore-side-card-title').getByText(title, { exact: true }) });
    const editor = card.locator('.plugin-configuration-editor .CodeMirror');
    const wrench = card.locator('.ms-head button:has(.glyphicon-wrench)').first();
    await wrench.click();
    await expect(editor).toHaveCount(1);
    await editor.evaluate((element, value) => element.CodeMirror.setValue(value), JSON.stringify(configuration, null, 2));
    // The text is validated and stored half a second after the last change, and until then
    // the wrench ignores clicks (epics/contextcreator.js editPluginEpic): the click that
    // closes the editor, and stores the configuration, is repeated until it is taken.
    await expect(async() => {
        await wrench.click();
        await expect(editor).toHaveCount(0, { timeout: 1000 });
    }).toPass({ timeout: 10000 });
}

/**
 * Geoid model in the PGM format of GeographicLib with every sample at 0: with offset 100
 * and scale 1 the geoid is 100 m above the ellipsoid everywhere, so an MSL height is the
 * ellipsoidal one minus 100. Width 4 and height 3 are the smallest grid the parser accepts.
 */
function flatGeoid() {
    return Buffer.concat([Buffer.from('P5\n# Offset 100\n# Scale 1\n4 3\n65535\n'), Buffer.alloc(4 * 3 * 2)]);
}

/** Altitude shown by the camera position, in metres. */
async function cameraAltitude(camera) {
    const text = await camera.textContent();

    return Number(text.match(/Alt: (-?[\d.]+) m/)[1]);
}

const NAVBAR = { name: 'BrandNavbar', cfg: { containerPosition: 'header' } };

/** Containers of the burger menu, home and login buttons. */
const OMNIBAR = [NAVBAR, { name: 'OmniBar' }];

const SAVE = '.ms-brand-navbar button:has(.glyphicon-floppy-disk)';
const SAVE_AS = '.ms-brand-navbar button:has(.glyphicon-floppy-open)';

/** Start of the description of MapStore, the content of the About window. */
const ABOUT_CONTENT = 'MapStore is an open-source WebGIS framework to build, manage and share maps and mashups.';

const shown = (flag) => flag ? 'shown' : 'not shown';

/**
 * Opens the About window in contexts whose About plugin is configured to show or hide its
 * two sections: the version of the application and the description of MapStore.
 *
 * @param {{cfg: object, version: boolean, content: boolean}[]} cases configuration of the
 * About plugin of a context and the sections its window is expected to show
 */
async function aboutSections(page, data, cases) {
    const about = page.locator('#mapstore-about');
    const version = (await (await page.request.get('version.txt')).text()).trim();
    expect(version).not.toBe('');

    for (const { cfg, version: versionShown, content: contentShown } of cases) {
        const context = await data.context({ data: await viewerContextPayload(page, { cfg: { About: cfg } }) });
        await data.publish(context);

        await test.step(`Open a context whose About plugin has ${JSON.stringify(cfg)}`, () => openContext(page, context.name));

        await test.step('Click on About', async() => {
            await page.locator('.ms-brand-navbar button:has(.glyphicon-info-sign)').click();
            await expect(about.locator('.about-panel-title')).toHaveText('About');
        });

        await test.step(`Check: the version is ${shown(versionShown)}`, async() => {
            await expect(about.locator('.version-panel')).toHaveCount(versionShown ? 1 : 0);
            if (versionShown) {
                await expect(about.locator('.version-panel h1')).toHaveText('MapStore Version');
                await expect(about.locator('.v_version')).toHaveText(version);
            } else {
                await expect(about).not.toContainText('MapStore Version');
                await expect(about).not.toContainText(version);
            }
        });

        await test.step(`Check: the content is ${shown(contentShown)}`, async() => {
            await expect(about.locator('.about-content-section')).toHaveCount(contentShown ? 1 : 0);
            if (contentShown) {
                await expect(about.locator('.about-content-section h1')).toHaveText('MapStore');
                await expect(about.locator('.about-content-section')).toContainText(ABOUT_CONTENT);
            } else {
                await expect(about).not.toContainText(ABOUT_CONTENT);
            }
        });

        await test.step('Close the About window', async() => {
            await about.locator('.about-panel-close').click();
            await expect(about).toHaveCount(0);
        });
    }
}

test.describe('Context plugins', () => {
    test.beforeEach(async({ page }) => {
        await login(page);
    });

    test('The burger menu, home and login are available in a context', fromScenario('Context/Plugins — Burger Menu (@GH-10503)'), async({ page, data }) => {
        const context = await data.context({ data: contextPayload({ plugins: [...OMNIBAR, { name: 'BurgerMenu' }, { name: 'Home' }, { name: 'Login' }, { name: 'MapCatalog' }] }) });

        await data.publish(context);

        await openContext(page, context.name);
        await expect(page.locator('#ms-burger-menu-container')).toBeVisible();
        await expect(page.locator('#home-button')).toBeVisible();

        await test.step('The login menu is in the top bar and, signed out, offers the login', async(step) => {
            step.skip(!supports('accountMenu'), 'No MapStore account menu here');
            await expect(page.locator('#mapstore-login-menu')).toBeVisible();
            await signOut(page);
            await openContext(page, context.name);
            await openDropdown(page.locator('#mapstore-login-menu'), page.getByRole('menuitem', { name: 'Login' }));
        });
    });

    test('The brand navbar shows the language and properties buttons', fromScenario('Context/Plugins — Properties panel'), async({ page, api, data }) => {
        const context = await test.step('Create a context enabling Brand Navbar, Language and Resource Details', () => createContextInWizard(page, api, data, async() => {
            await enablePlugins(page, ['Brand Navbar']);
            // Without a language selector the Language plugin is not offered.
            if (supports('languageSelector')) {
                await activateChildPlugin(page, 'Language');
            }
            await activateChildPlugin(page, 'Resource Details');
        }));

        await test.step('The context shows the navbar with the properties button', async() => {
            await openContext(page, context.name);
            await expect(page.locator('.ms-brand-navbar')).toBeVisible();
            await expect(page.locator('.ms-brand-navbar button:has(.glyphicon-details)')).toBeVisible();
        });

        await test.step('The navbar shows the language button', async(step) => {
            step.skip(!supports('languageSelector'), 'No language selector here');
            await expect(page.locator('.ms-brand-navbar #mapstore-langselector')).toBeVisible();
        });
    });

    test('Save as is hidden by its disablePluginIf rule to non administrators', testDetails(fromScenario('Context/Plugins — SaveAs plugin (@GH-9919)'), GLOBAL_STATE), async({ page, api, data }) => {
        const context = await data.context({ data: contextPayload({ plugins: [
            NAVBAR,
            { name: 'ResourceDetails', cfg: { resourceType: 'MAP' } },
            { name: 'Save' },
            { name: 'SaveAs', cfg: { resourceType: 'MAP', disablePluginIf: "{state('userrole') !== 'ADMIN'}" } }
        ] }) });
        await data.publish(context);
        const group = await data.group();
        const member = await data.user({ password: MEMBER_PASSWORD });
        await api.addUserToGroup(member.id, group.id);
        const mapName = data.name('map');

        const map = await test.step('As admin, open the context and save a new map with a title', async() => {
            await openContext(page, context.name);
            await page.locator(SAVE_AS).click();
            const dialog = page.getByRole('dialog').filter({ has: page.getByRole('button', { name: 'Create' }) });
            await dialog.getByRole('textbox').first().fill(mapName);
            await dialog.getByRole('button', { name: 'Create' }).click();
            await expect(page).toHaveURL(new RegExp(`#/context/${context.name}/\\d+$`), { timeout: 20000 });
            const found = await api.findResources('MAP', mapName);
            expect(found, `map ${mapName} found through the API`).toHaveLength(1);
            data.track({ id: found[0].id, name: mapName, category: 'MAP' });

            return found[0];
        });

        await test.step('Give the group the edit permission and save', async() => {
            await openViewerDetails(page);
            await editPermissions(page);
            await addPermissions(page, [group.groupName]);
            await setPermission(page, group.groupName, 'Edit');
            await saveFromViewer(page);
            expect(await api.getPermissionGroups(map.id)).toContain(group.groupName);
        });

        await test.step('A member of the group can save the map, but has no Save as button', async() => {
            await signOut(page);
            await login(page, member.name, MEMBER_PASSWORD);
            await openAppTarget(page, `#/context/${context.name}/${map.id}`);
            await expect(page.locator('.ol-viewport')).toBeVisible({ timeout: 30000 });
            await expect(page.locator('.ms-brand-navbar')).toContainText(mapName);
            await expect(page.locator(SAVE)).toBeVisible();
            await expect(page.locator(SAVE_AS)).toHaveCount(0);
        });
    });

    test('The map catalog of a context opens, edits, shares and deletes its maps', fromScenario('Context/Plugins — Map Catalog'), async({ page, api, data }) => {
        const opened = await data.map();
        const edited = await data.map();
        const renamed = `${edited.name}_renamed`;
        data.track({ id: edited.id, name: renamed, category: 'MAP' });

        const context = await test.step('Create a context with all the available plugins', () => createContextInWizard(page, api, data, () => enableAllPlugins(page)));

        // A project can name the map catalog otherwise: its menu entry and its search box
        // are found by their glyph and their panel.
        const menuEntry = page.locator('a:has(.glyphicon-maps-catalog)').first();
        const searchBox = page.locator('.map-catalog-panel input').first();

        async function openCatalog() {
            await openContext(page, context.name);
            // The menu keeps re-rendering while open: its item never reports as stable and a
            // click can land during a re-render, so the opening is retried.
            await expect(async() => {
                if (!await menuEntry.isVisible()) {
                    await page.locator('#ms-burger-menu-container').click();
                }
                await menuEntry.click({ force: true, timeout: 2000 });
                await expect(searchBox).toBeVisible({ timeout: 2000 });
            }).toPass({ timeout: 20000 });
        }

        function catalogEntry(name) {
            return page.locator('.mapstore-side-card').filter({ hasText: name });
        }

        async function search(name) {
            await searchBox.fill(name);
            await expect(catalogEntry(name)).toHaveCount(1, { timeout: 15000 });
        }

        await test.step('Select a map: it opens in the viewer', async() => {
            await openCatalog();
            await search(opened.name);
            await catalogEntry(opened.name).locator('.mapstore-side-card-title').click();
            // A map not saved in the context opens in the default viewer.
            await expect(page).toHaveURL(new RegExp(`#/(viewer|context/${context.name})/${opened.id}$`), { timeout: 20000 });
            await expect(page.locator('.ol-viewport')).toBeVisible({ timeout: 30000 });
            await expect(page.locator('.ms-brand-navbar')).toContainText(opened.name);
        });

        await test.step('Rename a map from its properties', async() => {
            await openCatalog();
            await search(edited.name);
            await catalogEntry(edited.name).locator('button:has(.glyphicon-wrench)').click();
            const dialog = page.locator('[role="dialog"]').filter({ hasText: 'Edit properties' });
            await dialog.getByPlaceholder('Type a name...').fill(renamed);
            await dialog.getByRole('button', { name: 'Save' }).click();
            await expect(dialog).toHaveCount(0, { timeout: 15000 });
            await search(renamed);
            await expect(catalogEntry(renamed).locator('.mapstore-side-card-title')).toHaveText(renamed);
        });

        await test.step('Share a map and open its link in a new page', async() => {
            await catalogEntry(renamed).locator('button:has(.glyphicon-share-alt)').click();
            const share = page.locator('[role="dialog"]').filter({ hasText: 'Share' }).last();
            const link = share.getByRole('textbox').first();
            await expect(link).toHaveValue(new RegExp(`/${edited.id}$`), { timeout: 15000 });
            const url = await link.inputValue();
            await share.locator('button:has(.glyphicon-1-close)').first().click();
            await expect(share).toHaveCount(0);

            const shared = await page.context().newPage();
            await shared.goto(url);
            await expect(shared.locator('.ol-viewport')).toBeVisible({ timeout: 30000 });
            await expect(shared).toHaveURL(new RegExp(`/${edited.id}$`));
            await expect(shared.locator('.ms-brand-navbar')).toContainText(renamed);
            await shared.close();
        });

        await test.step('Delete a map', async() => {
            await openCatalog();
            await search(renamed);
            await catalogEntry(renamed).locator('button:has(.glyphicon-trash)').click();
            await page.getByRole('dialog').filter({ hasText: 'Are you sure you want to delete' }).getByRole('button', { name: 'Confirm' }).click();
            await expect(catalogEntry(renamed)).toHaveCount(0, { timeout: 15000 });
            expect(await api.findResources('MAP', renamed)).toEqual([]);
        });
    });

    test('The camera position is shown in 3D, in the chosen CRS and height type', fromScenario('Context/Plugins — Camera Position plugin (@GH-11455)'), async({ page, data }) => {
        test.skip(!hasFeature('cesium'), 'Requires feature cesium');
        const geoidUrl = new URL('e2e-flat-geoid.pgm', config.baseURL).href;
        await page.route(geoidUrl, (route) => route.fulfill({ body: flatGeoid(), contentType: 'application/octet-stream' }));
        const context = await data.context({ data: contextPayload({ plugins: [
            { name: 'GlobeViewSwitcher' },
            { name: 'MousePosition', cfg: { editCRS: true, showLabels: true, showToggle: true } },
            { name: 'CameraPosition', cfg: { availableHeightTypes: [
                { value: 'Ellipsoidal', labelId: 'plugins.CameraPosition.ellipsoidal' },
                { value: 'MSL', labelId: 'plugins.CameraPosition.msl', geoidUrl }
            ] } }
        ] }) });
        const pageErrors = [];
        page.on('pageerror', (error) => pageErrors.push(error.message));
        const camera = page.locator('#mapstore-cameraposition');
        const heightType = page.locator('#mapstore-heightselector-cameraposition');

        await test.step('Open the context and click on 3D', async() => {
            await openContext(page, context.name);
            await page.locator('#globeviewswitcher-btn').click();
            await expect(page.locator('.cesium-widget canvas')).toBeVisible({ timeout: 30000 });
        });

        await test.step('The camera button is in the footer, right after the mouse position one', async() => {
            await expect(page.locator('#mapstore-map-footer #mapstore-mouseposition + #mapstore-cameraposition button:has(.glyphicon-camera)')).toBeVisible({ timeout: 15000 });
        });

        await test.step('Click on it: the coordinates of the camera are shown', async() => {
            await camera.locator('button:has(.glyphicon-camera)').click();
            // The camera looks at the centre of the context map, 11.2, 43.4.
            await expect(camera).toContainText('Lat: 43° 23\' 60.00\'\'');
            await expect(camera).toContainText('Lng: 011° 12\' 00.00\'\'');
            await expect(camera).toContainText(/Alt: [\d.]+ m/);
        });

        await test.step('The height types are Ellipsoidal and MSL: MSL removes the geoid height', async() => {
            await expect(heightType.locator('option')).toHaveText(['Ellipsoidal', 'MSL']);
            await expect(heightType).toHaveValue('Ellipsoidal');
            const ellipsoidal = await cameraAltitude(camera);
            const geoid = page.waitForResponse(geoidUrl);
            await heightType.selectOption('MSL');
            await geoid;
            await expect.poll(() => cameraAltitude(camera)).toBeCloseTo(ellipsoidal - 100, 1);
            await heightType.selectOption('Ellipsoidal');
            await expect.poll(() => cameraAltitude(camera)).toBeCloseTo(ellipsoidal, 1);
        });

        await test.step('Zooming changes the altitude of the camera', async() => {
            const before = await cameraAltitude(camera);
            const box = await page.locator('.cesium-widget canvas').boundingBox();
            await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
            await page.mouse.wheel(0, -1500);
            await expect.poll(() => cameraAltitude(camera), { timeout: 15000 }).toBeLessThan(before);
        });

        await test.step('The CRS is selectable: EPSG:3857 shows projected coordinates', async() => {
            const crs = page.locator('#mapstore-crsselector-cameraposition');
            await expect(crs.locator('option')).toHaveText(['EPSG:4326', 'EPSG:3857']);
            await expect(crs).toHaveValue('EPSG:4326');
            await crs.selectOption('EPSG:3857');
            await expect(camera).not.toContainText('Lat:');
            await expect(camera).toContainText(/Alt: [\d.]+ m/);
            expect(pageErrors).toEqual([]);
        });
    });

    test('A broken disablePluginIf is reported in the console and a valid one hides a plugin by role', testDetails(fromScenario('Context/Extension — disablepluginif usage in context'), GLOBAL_STATE), async({ page, api, data }) => {
        const user = await data.user({ password: MEMBER_PASSWORD, reuse: true });
        const consoleErrors = [];
        page.on('console', (message) => {
            if (message.type() === 'error') {
                consoleErrors.push(message.text());
            }
        });
        // Arrow functions are not part of the expression language: parsing fails.
        const brokenRule = "{!(state('usergroups').filter(g => ['geosolutions'].includes(g.groupName)).length)}";
        const backgroundSelector = page.locator('.ms-background-selector-preview');

        const context = await test.step('Create a context: 3D with a broken rule, Background Selector shown to admins', () => createContextInWizard(page, api, data, async() => {
            await enablePlugins(page, ['3D', 'Background Selector']);
            await editPluginConfiguration(page, '3D', { cfg: { disablePluginIf: brokenRule } });
            await editPluginConfiguration(page, 'Background Selector', { cfg: { disablePluginIf: "{state('userrole') !== 'ADMIN'}" }, override: {} });
        }));
        await data.publish(context);

        await test.step('Open the context: the console reports the broken rule', async() => {
            expect(consoleErrors.filter((text) => text.includes('[ExpressionError]'))).toEqual([]);
            await openContext(page, context.name);
            await expect.poll(() => consoleErrors.filter((text) => text.startsWith('[ExpressionError] Plugin Expression Evaluation Failed: Parse error on line 1:')).length).toBeGreaterThan(0);
            const report = consoleErrors.find((text) => text.startsWith('[ExpressionError]'));
            expect(report).toContain(`Source: ${brokenRule.slice(1, -1)}`);
            // A rule that cannot be evaluated leaves the plugin enabled.
            await expect(page.locator('#globeviewswitcher-btn')).toBeVisible();
        });

        await test.step('The administrator sees the background selector', async() => {
            await expect(backgroundSelector).toBeVisible();
        });

        await test.step('A user does not see it', async() => {
            await signOut(page);
            await login(page, user.name, user.password);
            await openContext(page, context.name);
            await expect(page.locator('#globeviewswitcher-btn')).toBeVisible();
            await expect(backgroundSelector).toHaveCount(0);
        });
    });

    test('The session a user saved in a context is removed with the user', testDetails(fromScenario('Context/Plugins — USERSESSION cleanup on deletion user (@GH-12368)'), GLOBAL_STATE), async({ page, api, data }) => {
        // Sessions stored in GeoStore, saved every second instead of every five.
        await routeLocalConfig(page, (localConfig) => ({ ...localConfig, userSessions: { enabled: true, provider: 'server', saveFrequency: 1000 } }));
        await page.reload();
        await ensureSignedIn(page);
        const group = await data.group();
        const user = await data.user({ password: MEMBER_PASSWORD });
        await api.addUserToGroup(user.id, group.id);
        const context = await data.context({ data: await viewerContextPayload(page, { plugins: [{ name: 'UserSession' }] }) });
        // The session of a user in a context without a map is named <context id>.<user name>.
        const sessionName = `${context.id}.${user.name}`;
        const sessions = async() => (await api.findResources('USERSESSION', sessionName)).map(({ name }) => name);

        await test.step('From the context properties, give the group of the user the view permission', async() => {
            await openCardDetails(page, await findCard(page, context.name));
            await editPermissions(page);
            await addPermissions(page, [group.groupName]);
            await saveDetails(page);
        });

        await test.step('As the user, open the context and zoom: the session is saved', async() => {
            expect(await sessions()).toEqual([]);
            await signOut(page);
            await login(page, user.name, MEMBER_PASSWORD);
            await openContext(page, context.name);
            const box = await page.locator('.ol-viewport').boundingBox();
            await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
            await page.mouse.wheel(0, -500);
            await expect.poll(sessions, { timeout: 30000 }).toEqual([sessionName]);
            const [session] = await api.findResources('USERSESSION', sessionName);
            data.track({ id: session.id, name: sessionName, category: 'USERSESSION' });
        });

        await test.step('As admin, delete the user from Manage Accounts: the session is gone', async() => {
            await signOut(page);
            await login(page);
            await page.locator('button.dropdown-toggle.btn-success').click();
            await page.locator('.dropdown-menu li').filter({ hasText: 'Manage Accounts' }).first().click();
            await expect(page).toHaveURL(/#\/manager\/usermanager/, { timeout: 20000 });
            await page.getByPlaceholder('Search users...').fill(user.name);
            await expect(page.getByText(/^1 Users? found$/)).toBeVisible({ timeout: 20000 });
            const entry = page.locator('[role="tabpanel"] li').filter({ hasText: user.name });
            await entry.locator('button:has(.glyphicon-trash)').click();
            await page.locator('[role="dialog"]').filter({ hasText: 'Are you sure you want to delete' }).last().getByRole('button', { name: 'Delete' }).click();
            await expect(entry).toHaveCount(0, { timeout: 20000 });
            await expect.poll(sessions, { timeout: 15000 }).toEqual([]);
        });
    });

    test('The About window of a context shows the version or the content as configured', fromScenario('Maps/Options/About — About plugin show/hide version/content'), async({ page, data }) => {
        test.skip(!supports('about'), 'No About panel here');
        await aboutSections(page, data, [
            { cfg: { showAboutContent: false, showVersionInfo: true }, version: true, content: false },
            { cfg: { showAboutContent: true, showVersionInfo: false }, version: false, content: true }
        ]);
    });

    test.fail('Counter-check: The About window of a context shows the version that its configuration hides', COUNTER_CHECK, async({ page, data }) => {
        test.skip(!supports('about'), 'No About panel here');
        await aboutSections(page, data, [
            { cfg: { showAboutContent: false, showVersionInfo: true }, version: true, content: false },
            { cfg: { showAboutContent: true, showVersionInfo: false }, version: true, content: true }
        ]);
    });
});
