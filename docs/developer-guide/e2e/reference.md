# E2E reference

Look-up tables for the end-to-end runner in `utility/e2e-test-runner`. To run the tests see
[End-to-end tests](testing-guide.md); to add one see [Writing an E2E test](writing-a-test.md).
Paths without a folder are relative to `utility/e2e-test-runner`.

## Environment variables

### Instance and credentials

| Variable | Default | Purpose |
| --- | --- | --- |
| `BASE_URL` | `http://localhost:8081/` | URL of the application, with its path |
| `MS_USER` | `admin` | Administrator |
| `MS_PASSWORD` | none | Password of the administrator. The run stops before the first test when it is missing or rejected |
| `MS_PASSWORD_FILE` | | File that holds the password, read when `MS_PASSWORD` is not set |
| `MS_USER_STANDARD`, `MS_PASSWORD_STANDARD` | | A user without the administrator role, the `standardUser` identity |
| `E2E_IDENTITIES_JSON` | `{}` | Other named users, for `getIdentity`: `{"ldapUser":{"username":"...","password":"...","role":"USER"}}`. `provider` names the identity provider when the user signs in through one |
| `E2E_SERVICES_JSON` | `{}` | URLs of services, for `getServiceUrl`. The suites read `geoserver` |
| `E2E_RESOURCES_JSON` | `{}` | Resources of the environment, for `getResource` |
| `GEOSERVER_ADMIN_USER`, `GEOSERVER_ADMIN_PASSWORD` | `admin`, `geoserver` | Administrator of the GeoServer in `E2E_SERVICES_JSON`, used to prepare layers and styles |

### What runs

| Variable | Default | Purpose |
| --- | --- | --- |
| `E2E_FEATURES` | | Comma-separated [features](#features) of the instance |
| `E2E_EXTRA_FEATURES` | | Features added to `E2E_FEATURES`, for example the ones only a version has |
| `E2E_KNOWN_ISSUES` | | Comma-separated [known issues](#known-issues) of the version under test |
| `E2E_ADAPTER` | | Module of [the adapter of a project](#the-adapter-of-a-project), relative to the working directory |
| `E2E_HOME_HASH` | `#/` | Hash of the home page |
| `E2E_VIEWPORT` | `1280x720` | Window size, `<width>x<height>`. The suites expect a map of 1280x638 px: a project with a taller header adds the difference to the height |
| `E2E_SLOWMO` | `0` | Milliseconds to wait after every action of the browser, to follow a run with `--headed`. Each test keeps its timeout of 60 seconds |
| `E2E_LEVEL` | | `readonly` or `owndata`: what `--level` sets. With `readonly` the leftovers are not removed at startup |
| `E2E_KEEP_FIXTURES` | | When set, the `E2E_*` leftovers are not removed at startup. For an instance another run is using |
| `CI` | | When set, a failed test is retried twice and `test.only` is an error |

### Environment files

| Variable | Default | Purpose |
| --- | --- | --- |
| `E2E_ENV` | `local` | Name of the environment: the runner reads `.env.<name>` |
| `E2E_ENV_FILE` | | Path of the file to read, relative to the working directory |

The runner reads the first file that exists among `E2E_ENV_FILE`, `.env.<E2E_ENV>` and
`.env`. The last two are in `utility/e2e-test-runner`. A variable already set in the shell
keeps its value. `.env.example` is the template.

```sh
cp utility/e2e-test-runner/.env.example utility/e2e-test-runner/.env.qa
E2E_ENV=qa npm run e2e -- --suites smoke
```

### Reports

| Variable | Default | Purpose |
| --- | --- | --- |
| `E2E_REPORTS_DIR` | `reports` | Folder of the reports, relative to the working directory |
| `E2E_TRACE`, `E2E_VIDEO` | `on-first-retry` | Playwright `trace` and `video` modes. `on` records every test |
| `E2E_COUNTERCHECKS` | | Set to `1` to run the counter-checks too (tests tagged `@countercheck`, expected to fail); the other runs leave them out |
| `E2E_REPORTERS` | | Comma-separated [reporters](#reporters) added to the HTML, JSON and JUnit ones |
| `E2E_REPORTER_OPTIONS` | `{}` | JSON object of options by reporter package, merged over the defaults of the runner |
| `E2E_RUN_NAME` | value of `E2E_ENV` | Name of the run, given to the reporters |
| `E2E_TARGET_VERSION` | | Version of the application under test, given to the reporters |
| `E2E_RUNNER_REF` | | Commit of the suites, given to the reporters |
| `E2E_SCENARIO_PLANS` | | Comma-separated plan files (see [scenario review page](#scenario-review-page)). The steps of the scenarios a test covers become its description in the reports |
| `E2E_ISSUES_URL` | `https://github.com/geosolutions-it/MapStore2/issues/` | Issue tracker of the `@GH-<number>` tags and of `describedAs(..., { issues })` |

### Docker script

Read by `e2e-docker.sh` and the compose files of the profiles.

| Variable | Default | Purpose |
| --- | --- | --- |
| `INITIAL_ADMIN_PASSWORD` | a test value | Password the administrator of the stack is created with. Also the `MS_PASSWORD` of the profiles with a database user store |
| `E2E_MAPSTORE_PORT` | `8081` | Host port of the `base`, `geoserver` and `geofence` stacks |
| `E2E_GEOSERVER_PORT` | `8082` | Host port of the GeoServer |
| `E2E_COMPOSE_EXTRA` | | Space-separated compose files added after the ones of the profile, relative to the repository root |
| `E2E_GEOSERVER_EXTENSIONS` | `utility/e2e-test-runner/.tmp/geoserver-extensions` | Folder that keeps the GeoServer extension archives between runs |

The script gives each profile its `BASE_URL`, credentials, features, services and
identities. `MS_USER`, `MS_PASSWORD`, `MS_USER_STANDARD`, `MS_PASSWORD_STANDARD`,
`E2E_FEATURES`, `E2E_EXTRA_FEATURES`, `E2E_KNOWN_ISSUES`, `E2E_SERVICES_JSON` and
`E2E_IDENTITIES_JSON` set in the shell replace the values of the profile. The other
variables of this page reach the tests unchanged.

## Command line

### Runner

`npm run e2e -- <options>`, or `node utility/e2e-test-runner/bin/e2e-test-runner.js <options>`.

| Option | Effect |
| --- | --- |
| `--suites <a,b>` | Run these suites |
| `--all` | Run every active suite |
| `--exclude <a,b>` | Leave these suites out of the selection |
| `--list-suites` | Print the suites and what they check, run nothing |
| `--list` | Print the selected tests, run nothing |
| `--grep <text>` | Only the tests whose title matches |
| `--level <level>` | `readonly`: only the tests that change nothing on the instance. `owndata`: every test but the ones tagged `@global`. See [what a run does to the instance](testing-guide.md#what-a-run-does-to-the-instance) |
| `--project <name>` | Playwright project. The runner defines `chromium` only |
| `--headed` | Show the browser |
| `--ui` | Open the interactive mode of Playwright |
| `--suites-file <path>` | Suites manifest, in place of `suites.json` |
| `--config <path>` | Playwright configuration, in place of `playwright.config.js` |
| `-h`, `--help` | Print the usage |

Any other argument goes to Playwright. A spec file given as an argument is added to the
files of the selected suites; to run one file alone use `npm run e2e:raw`.

Without `--suites` the runner selects the `defaults` of the manifest. With `--all`,
`--headed` or `--ui` it selects every active suite.

### Suites manifest

```json
{
    "version": 1,
    "defaults": ["my-feature"],
    "suites": {
        "my-feature": {
            "title": "My feature",
            "why": "What the suite checks.",
            "active": true,
            "files": ["tests/my-feature.spec.js"]
        }
    }
}
```

`files` are relative to the manifest. `title` and `why` are printed by `--list-suites`.

### Docker script

`npm run e2e:docker -- <options>`, from the repository root.

| Option | Effect |
| --- | --- |
| `--profiles <a,b>` | Profiles to run. Default: `base,geoserver,oidc,ldap` |
| `--list-profiles` | Print the profiles and exit |
| `--skip-build` | Do not build: reuse `product/target/mapstore.war` |
| `--image <ref>` | Run a published MapStore image, without a build. The `ldap` profile uses `<ref>-ldap` |
| `--keep` | Start the stack of the first profile and leave it running. Print the variables to run the suites with |
| `--down` | Stop and delete the stack of the profiles |
| `--no-fast-fail` | Wait the whole timeout when MapStore fails to start |
| `--headed` | Show the browser |
| `-h`, `--help` | Print the usage |

The [profiles](testing-guide.md#profiles) are described in the guide.

## npm scripts

From the repository root:

| Script | Effect |
| --- | --- |
| `npm run e2e:install` | Install the packages of the runner (`npm ci`) and Chromium |
| `npm run e2e` | Run the runner, see [its options](#runner) |
| `npm run e2e:headed` | The same, with `--headed` |
| `npm run e2e:ui` | The same, with `--ui` |
| `npm run e2e:raw -- <args>` | `playwright test` with the configuration of the runner and no suite selection |
| `npm run e2e:playwright -- <command>` | Any command of the Playwright of the runner (`show-trace`, `install`, ...) |
| `npm run e2e:report` | Open `reports/html` |
| `npm run e2e:codegen -- <url>` | Open the Playwright recorder |
| `npm run e2e:docker` | Run `e2e-docker.sh`, see [its options](#docker-script) |

In the runner package (`npm --prefix utility/e2e-test-runner run <script>`), for a checkout
without the root scripts. These run in the runner folder, so `reports/` is there:

| Script | Effect |
| --- | --- |
| `test`, `headed`, `ui` | As `e2e`, `e2e:headed`, `e2e:ui` |
| `browsers` | Install Chromium |
| `codegen` | Open the Playwright recorder |
| `report` | Open `reports/html` |

To update Playwright or a reporter, change its version in the `package.json` of the runner
and run `npm install` in that folder.

## Features

`KNOWN_FEATURES` in `tests/config.js`. List them in `E2E_FEATURES`.

| Feature | The instance has | Docker profiles |
| --- | --- | --- |
| `geoserverIntegration` | A GeoServer, at the `geoserver` URL of `E2E_SERVICES_JSON` | `geoserver`, `geofence` |
| `geoserverDb` | The fixture layer `e2e:e2e_points` published by that GeoServer | `geoserver`, `geofence` |
| `sampleFiles` | The [sample files](#sample-files) served at `/e2e-www/` | `geoserver`, `geofence` |
| `geofence` | GeoFence in that GeoServer, for the Rules Manager | `geofence` |
| `printing` | The printing module | `geoserver` |
| `cesium` | The 3D viewer | `base`, `geoserver` |
| `extensions` | A writable data directory: extensions can be installed | `base` |
| `oidc` | An OpenID Connect provider (the Keycloak sample) | `oidc` |
| `oidcSessionCookie` | That provider keeps `refresh_token` as a session cookie on `rest/geostore` | `oidc` |
| `ldap` | An LDAP user store (WAR built with `-Pldap`) | `ldap` |
| `vectorAttributeTable` | The attribute table of vector layers, which not every version has | none: set it with `E2E_EXTRA_FEATURES` |
| `mobile` | Reserved for mobile variants; no suite reads it | none |

## Known issues

`KNOWN_ISSUES` in `tests/config.js`. A test of a behaviour listed in `E2E_KNOWN_ISSUES` is
expected to fail; it passes on a version without the defect.

| Name | Defect |
| --- | --- |
| `widgetMaximize` | Maximizing a widget on a map crashes the application ([#12984](https://github.com/geosolutions-it/MapStore2/issues/12984)) |
| `searchAfterSaveAs` | A search result does not zoom the map right after Save as |

## What a test can use

Specs import `test` and `expect` from `tests/fixtures.js`, not from `@playwright/test`.

| Name | From | Purpose |
| --- | --- | --- |
| `page` | fixture | A page with the cookie banner accepted, the guided tours off and the privacy panel answered |
| `data` | fixture | Creates `map`, `dashboard`, `geostory`, `context`, `user`, `group`, `tag`, `thumbnail`, `details` and deletes them after the test. `data.publish(resource)` makes a resource public. `data.name(label)` gives a unique name and `data.track(resource)` adopts a resource created through the user interface, so it is deleted too. `data.user({ reuse: true })` returns the standard user where accounts cannot be created |
| `api` | fixture | GeoStore client with the administrator credentials (`tests/api/geostore.js`) |
| `describedAs(text, { issues })` | `fixtures.js` | Description of the test, shown in the reports |
| `fromScenario(...names)` | `fixtures.js` | Links a test to the manual scenarios it comes from |
| `describeIfFeature(feature, title, body)` | `fixtures.js` | A `describe` block skipped when the feature is missing |
| `hasFeature`, `hasKnownIssue`, `getIdentity`, `getServiceUrl`, `getResource` | `config.js` | Read the environment |
| `supports(capability)` | `adapter.js` | False when the project lacks a part of the user interface |

Helpers, in `tests/helpers/`:

| File | Covers |
| --- | --- |
| `auth.js` | `login`, `logout`, `ensureSignedIn`, the account menu, the check that a visitor is asked to sign in |
| `navigation.js` | `openAppTarget(page, '#/...')`, `homeUrlPattern()`, moving the pointer away from tooltips |
| `map.js` | The fixture layer, `mapConfig`, `openMapViewer`, the layers drawer and the layer toolbar |
| `map.js` | `scaleDenominator(page)`: the scale of the map read in the footer, as a number (`18489335` for "1 : 18489335") |
| `map.js` | `importFile(page, file)`: opens the import tool of the map and selects a file, given as a path or as `{ name, mimeType, buffer }` |
| `pixels.js` | Colours and shapes drawn on the map (`mapPixels`, `countColor`, `findShapes`) |
| `dashboard.js`, `geostory.js`, `context.js` | Editors and wizards of dashboards, stories and contexts |
| `content.js` | Ready-made contents of dashboards, stories and contexts |
| `annotations.js`, `details.js` | Annotations and details panels |
| `language.js` | `switchLanguage(page, ITALIAN)` |
| `localConfig.js` | `servedPluginCfg` reads the configuration of a plugin as the instance serves it; `routeLocalConfig` serves a changed one |
| `extension.js` | A minimal extension to upload |

`tests/api/` holds the clients used for setup: GeoStore, GeoServer (REST and WFS), GeoFence
and the extensions service.

## The adapter of a project

`E2E_ADAPTER` is the path of a JavaScript module. It can export any of these; without it,
every function is the MapStore one. The contract is documented in `tests/adapter.js`.

| Export | Purpose |
| --- | --- |
| `login(page, username, password)`, `logout(page)`, `ensureSignedIn(page)` | Sign in and out, when it is not done with the MapStore login form |
| `apiContextOptions({ username, password, baseURL })` | Options of the Playwright request context of the API clients, in place of Basic authentication (for example `{ storageState }` or `{ extraHTTPHeaders }`) |
| `beforeSetup()`, `afterSetup()` | Run before and after the checks and the cleanup the runner does at startup |
| `expectLoginRequired(page, open)` | Calls `open`, which opens a resource the visitor cannot read, and checks how the project asks to sign in. Used when `loginForm` is unsupported |
| `unsupported` | Array of the names below |

A test that needs something in `unsupported` is skipped. When only one of its steps needs
it, that step is skipped.

| Name | The project lacks | Effect |
| --- | --- | --- |
| `accounts` | Users and groups created in GeoStore | Tests that create, change or remove them are skipped. A test that only needs another user signs in as `MS_USER_STANDARD` |
| `loginForm` | The MapStore login dialog | A visitor without access is checked with `expectLoginRequired` |
| `accountMenu` | The account menu of the top bar | The tools of the administrator are opened by their route |
| `languageSelector` | The language selector of the top bar | The language is set with the `locale` parameter of the URL |
| `about` | The About button and panel | Their checks are skipped |
| `productFooter` | The MapStore footer of the home page | Its test is skipped |
| `anonymousDetails` | The properties panel of a resource for anonymous visitors | Its checks are skipped |
| `mapViews` | The Map Views tool | Its tests are skipped |
| `dashboardSpatialFilter` | The area filter of the dashboard widgets | Its tests are skipped |

The login tests of the `auth` and `accounts` suites are skipped when the adapter exports
`login`.

A project runs the suites of the runner and its own from its folder:

```sh
E2E_ADAPTER=./adapter.js node .mapstore-runner/bin/e2e-test-runner.js \
    --suites-file .mapstore-runner/suites.json --all --exclude accounts,ldap,oidc
```

Its own specs import `test`, `expect` and the helpers from `tests/` of the runner, and are
listed in a manifest of the project, passed with `--suites-file`.

## Reporters

HTML, JSON, JUnit and the console list are always on. `E2E_REPORTERS` adds others by
package name. These two are dependencies of the runner and get defaults from it:

| Reporter | Output | Notes |
| --- | --- | --- |
| `allure-playwright` | `<reports>/allure-results/` | Lists the steps of the tests (`test.step`), not the single actions, which would show what the tests type |
| `playwright-ctrf-json-reporter` | `<reports>/ctrf-report.json` | [CTRF](https://ctrf.io), a common JSON format |

One Allure report can hold the results of several profiles. Give each run a `profile`
label, which `allurerc.mjs` turns into an environment of the report; without it, a test
that runs in two profiles is shown as one test retried:

```sh
E2E_REPORTERS=allure-playwright \
E2E_REPORTER_OPTIONS='{"allure-playwright":{"globalLabels":{"profile":"base"}}}' \
    npm run e2e:docker -- --profiles base
```

### Scenario review page

`scripts/scenario-report.mjs` builds a page with every scenario of a functional test plan
next to the tests that cover it (`fromScenario`): the steps of the scenario, the steps the
test executed, the outcome and the recordings.

```sh
node utility/e2e-test-runner/scripts/scenario-report.mjs \
    --features <folder of .feature files> \
    --results base=reports/results.json \
    --out reports/review.html
```

`--plan <plan.json>` replaces `--features`; `--results` and `--plan` can be repeated;
`--title` sets the title. The header of the script describes the plan format.

## Sample files

The proxy of the `geoserver` and `geofence` stacks serves `profiles/geoserver/www/` at
`/e2e-www/`, on the origin of MapStore and with range requests. An instance that serves the
folder at that path declares the `sampleFiles` feature.

| File | Content |
| --- | --- |
| `e2e_points.fgb` | FlatGeobuf with the cities of the fixture layer |
| `e2e_cog.tif` | COG of 256x256 pixels in EPSG:3857 over Tuscany. Band 1 grows with the column from 0 to 255, band 2 with the row, band 3 is a chessboard of 30 and 230 |
| `e2e_3dtiles/tileset.json` | 3D Tiles with two boxes near Pisa: "E2E building" (100 m) and "E2E shed" (10 m). `tileset-lit.json` holds the same boxes with normals |
| `e2e_3dtiles/tileset-points.json` | Point cloud of 72 points near Pisa: a grid of 36 red points 40 m apart and 36 blue points 10 m above them |
| `e2e_model.ifc` | IFC model of a flat square of 1 km, georeferenced in EPSG:5834 |
| `e2e_image.png`, `e2e_video.mp4` | Media of the stories, also published in GeoServer by `seed-geoserver.sh` |

`scripts/make-3dtiles-fixture.mjs` writes the 3D Tiles and the point cloud again.

## Repository structure

```text
utility/e2e-test-runner/
├── package.json, package-lock.json   the runner package and its dependencies
├── bin/e2e-test-runner.js            command line entry point
├── src/cli.js                        suite selection, then Playwright
├── suites.json                       suites and their spec files
├── playwright.config.js              Playwright configuration
├── loadEnv.js                        reads the environment file
├── .env.example                      template of an environment file
├── allurerc.mjs                      configuration of the Allure report
├── e2e-docker.sh                     builds, starts a profile, runs, stops
├── profiles/
│   ├── base/                         compose overlay and proxy of the plain stack
│   ├── geoserver/                    GeoServer, fixture layer, sample files (www/)
│   ├── geofence/                     GeoFence in GeoServer
│   ├── auth/                         overlay of docker/docker-compose.auth.yml (oidc, ldap)
│   └── image/                        overlay used by --image
├── ci/                               nightly workflow for a repository of its own
├── scripts/                          scenario review page, 3D Tiles fixture
└── tests/
    ├── *.spec.js                     one file per suite
    ├── config.js                     environment, features, identities, known issues
    ├── fixtures.js                   test, expect, the data and api fixtures
    ├── adapter.js                    project adapter contract
    ├── globalSetup.js                credentials check and cleanup before a run
    ├── api/                          REST clients used for setup
    └── helpers/                      shared steps and selectors
```

## Troubleshooting

| Symptom | Cause and fix |
| --- | --- |
| `MS_PASSWORD is not set` | MapStore has no default administrator password. Set `MS_PASSWORD`, or `MS_PASSWORD_FILE` |
| `the instance at ... rejects MS_USER` | Wrong `BASE_URL`, `MS_USER` or `MS_PASSWORD`. `BASE_URL` must include the path of the application |
| Tests are `skipped` | Their feature is not in `E2E_FEATURES`, or the adapter lists what they need as `unsupported` |
| `Unknown suites` | The name is not in the manifest: `npm run e2e -- --list-suites` |
| `npm run e2e` runs only the `auth` suite | It runs the `defaults` of `suites.json`. Use `--suites` or `--all` |
| No trace or video of a failed test | They are recorded on a retry, and tests are retried only with `CI` set. Set `E2E_TRACE=on E2E_VIDEO=on` |
| A profile fails at startup | Read `e2e-docker-logs-<profile>.txt`. `--no-fast-fail` waits the whole timeout on a slow machine |
| A port is already in use | Set `E2E_MAPSTORE_PORT` or `E2E_GEOSERVER_PORT`. The `oidc` and `ldap` stacks need port 80 |
| A stack is still running | `npm run e2e:docker -- --down --profiles <profile>` |
| The `geoserver` profile is slow to start the first time | GeoServer downloads its extensions, so it needs network access. They are kept in `.tmp/geoserver-extensions` for the next runs |
| The `print` suite fails outside the Docker stack | It gives the print service the address of GeoServer inside the Docker network (`e2e-geoserver:8080`) |
| Leftovers disappear during a run | A second run on the same instance removed the `E2E_*` data at its startup. Set `E2E_KEEP_FIXTURES=1` on the second run |
| Map checks fail in a project with its own header | The map is not 1280x638 px: set `E2E_VIEWPORT` |
