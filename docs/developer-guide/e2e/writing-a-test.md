# Writing an E2E test in five steps

A short path to add one test. [End-to-end tests](testing-guide.md) tells how to run
them; the [reference](reference.md) lists the helpers, the features and the variables.

## 1. Describe the test in plain words

Write three things. No special syntax is needed, but all three must be there.

- **Start**: who is logged in and what exists (map, layers, configuration).
- **Steps**: what the user does, numbered.
- **Expected**: what the user sees, with concrete values ("the table lists 3 rows",
  not "the table works").

A test without a precise expected result passes always and proves nothing. When a
step can be done in more than one way (a button or the keyboard), name the control.

## 2. Start the application

```sh
utility/e2e-test-runner/e2e-docker.sh --profiles geoserver --keep
```

The command prints the variables (`BASE_URL`, credentials, features) to run the tests
against the stack it leaves running. Use `--image <ref>` to test a published image
instead of the local sources.

## 3. Write the test

Tests live in `utility/e2e-test-runner/tests/<area>.spec.js`. Add the test to the file
of its area, or create a file and list it in `suites.json`.

Read the top of the spec file and the block the test goes in before writing: most
selectors and sample layers of an area are small helpers defined there
(`citiesLayer()` below is one of them). When the block already logs in in a
`beforeEach`, the test does not repeat it.

```js
import { test, expect, describedAs } from './fixtures.js';
import { login } from './helpers/auth.js';
import { mapConfig, openMapViewer } from './helpers/map.js';

test('The layers drawer lists the layer of the map', describedAs(`
    **Start**: admin logged in, a map with the layer "E2E cities".

    1. Open the map
    2. Open the layers drawer

    **Expected**: the drawer lists one layer, "E2E cities".
`), async({ page, data }) => {
    const map = await data.map({ data: mapConfig([citiesLayer()]) });

    await login(page);
    await test.step('Open the map', () => openMapViewer(page, map.id));
    await test.step('Open the layers drawer', async() => {
        // ...
    });
    await test.step('Check: the drawer lists one layer, "E2E cities"', async() => {
        await expect(page.locator('.ms-node-layer')).toHaveText(['E2E cities']);
    });
});
```

`describedAs` holds the description of step 1: the report shows it beside what the test
did. Each numbered step becomes a `test.step` with the same words, and each expected
result a step named `Check: ...` that holds its assertions: who reviews the test reads
in the report what was done and what was checked, without reading the code. Tests
converted from the imported manual scenarios use
`fromScenario('<Feature path> — <Scenario name>')` instead, which links them to their
scenario.

A new test comes with a counter-check: the same steps with one expectation that is wrong
on purpose, which must fail. It shows that the test can tell a wrong result from a right
one. Put the steps in a function that takes the expected values, and call it from both:

```js
import { COUNTER_CHECK } from './fixtures.js';

test('The layers drawer lists the layer of the map', describedAs(`...`), ({ page, data }) =>
    layersDrawer(page, data, ['E2E cities']));

test.fail('Counter-check: the drawer lists a layer that is not in the map', COUNTER_CHECK, ({ page, data }) =>
    layersDrawer(page, data, ['E2E rivers']));
```

A counter-check is declared with `test.fail`, because it is expected to fail, and titled
`Counter-check: ...`: give it words of the title of the test, in the same case, so that
one `-g` runs both. Name the `Check: ...` steps from
the expected values, so that the report of the counter-check says what it expected.
Counter-checks run only with `E2E_COUNTERCHECKS=1`, when a test is written or reviewed.
Look in the report at the step where the counter-check stopped: it must be the `Check:`
that was made wrong, not an earlier step.

Some tests need the browser to pretend something, set for a block with `test.use`:

- **a phone**: a device of Playwright (`devices['Pixel 5']` without its
  `defaultBrowserType`). MapStore chooses the mobile viewer from the user agent, a small
  window is not enough, and the page is touched with `tap()` instead of `click()`;
- **a position**: `test.use({ geolocation: { latitude, longitude }, permissions: ['geolocation'] })`.

A panel covers part of the map: "the centre of the map" in a description means the
centre of the part left free, unless it says otherwise.

Rules that keep a test reliable:

- **Create what the test needs** with the `data` fixture (`data.map`, `data.context`,
  ...): it is deleted at the end. Never rely on resources already in the instance.
- **Reuse the helpers** in `tests/helpers/` (login, opening a map, the layers drawer,
  pixels of the map) before writing new selectors. The reference
  [lists them](reference.md#what-a-test-can-use).
- **Assert values**, not presence: texts, counts, colours of the map, requests sent.
  Assert after each important action, not only at the end, and check that a saved
  change is still there after a reload.
- **No fixed waits** (`waitForTimeout`): wait for what the user would see.
- **Skip what the environment lacks** with `describeIfFeature('<feature>', ...)` for a
  block, or `test.skip(!hasFeature('<feature>'), '<reason>')` for one test. Never skip
  on whether an element happens to be on the page.
- **No host, credential or outside service** in a spec: use `getIdentity('<name>')`,
  `getServiceUrl('geoserver')` and the fixture layer of the `geoserver` profile.
- A step that cannot be automated is left out and said in the description; it is
  never faked.
- **When the application does not do what the description says**, the assertion stays
  as described and the test stays red: report the step, the values seen and the
  screenshot. The description or the application is then corrected; the assertion is
  never loosened to pass.

Selectors, in order of preference:

1. `getByRole` with the accessible name, then `getByLabel` or `getByPlaceholder` for
   form fields;
2. `getByText`, for a text the user reads and that does not change;
3. a CSS selector, when nothing else identifies the element.

Most toolbar buttons of the viewers have no accessible name, only a tooltip: select them
by their icon, as in `button.toc-toolbar-button:has(.glyphicon-wrench)`, not by their
position.

### Say what the test does to the instance

A test that only signs in and browses is tagged `READ_ONLY`. A test that creates users,
groups or IP ranges, uploads an extension, writes on a service (features, styles, access
rules) or leaves something behind is tagged `GLOBAL_STATE`. A test that creates resources
through the `data` fixture and nothing else needs no tag. The tags choose the tests that
run on an instance that is not disposable.

```js
import { test, fromScenario, testDetails, GLOBAL_STATE } from './fixtures.js';

test('Admin creates a user', testDetails(fromScenario('Authentication — Create a user'), GLOBAL_STATE), async({ page }) => {
```

## 4. Run it, then run it again

```sh
BASE_URL=... MS_USER=... MS_PASSWORD=... E2E_FEATURES=... \
  npm run e2e:raw -- utility/e2e-test-runner/tests/<area>.spec.js \
  -g "<title of the test>" --repeat-each 3
```

Add `E2E_COUNTERCHECKS=1` to run the counter-check with the test: the test passes and
its counter-check fails as expected (Playwright reports both as passed; an unexpected
pass of the counter-check is an error).

A test is done when it passes three times in a row. Check that the output says
`passed` and not `skipped`: a test of a feature missing from `E2E_FEATURES` is skipped
without an error. Break the expected value once to see it fail: a test that cannot fail
is not a test. A test that fails because of the application must fail three times at
the same step for the same reason.

Check the style of the code before handing it over:

```sh
npx eslint --no-eslintrc -c package.json --resolve-plugins-relative-to . \
  utility/e2e-test-runner/tests/<area>.spec.js
```

## 5. Have it reviewed

Run it with `E2E_VIDEO=on E2E_REPORTERS=allure-playwright` and open the Allure report:
the page of the test shows the description, the steps performed and the video. The
reviewer checks that the video does what the description says, then the test is merged.

## With an AI assistant

Give the assistant this page, the description of step 1 and the name of the spec file
of the area. Ask it to write the test, run it three times, and report which steps it
covered, which it left out and why, and anything in the application that did not behave
as described. Review its result as in step 5.
