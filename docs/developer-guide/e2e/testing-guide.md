# End-to-end tests

The end-to-end tests drive MapStore in a browser with [Playwright](https://playwright.dev/).
This page tells how to run them and how to read the results. To add a test, see
[Writing an E2E test](writing-a-test.md). Every variable, option and script is listed in
the [reference](reference.md).

## How it is organised

The runner is a package of its own, in `utility/e2e-test-runner`. Playwright and the
reporters are its dependencies; it needs nothing from the MapStore `package.json`.

- **Suite**: a named group of spec files, listed in `suites.json`. One spec file per area
  (`maps`, `catalog`, `print`, ...).
- **Feature**: something an environment has or lacks (a GeoServer, LDAP, a writable data
  directory). `E2E_FEATURES` lists the features of the instance under test. A test that
  needs a missing feature is skipped, not failed.
- **Profile**: a Docker stack the runner can start (`base`, `geoserver`, ...), with the
  suites and the features that fit it.

The tests create the data they need through the GeoStore API and delete it at the end.
Their names start with `E2E_`. Before a run, the runner removes the `E2E_*` resources,
users, groups, tags and extensions that an interrupted run left behind.

## Install

Run every command of this page from the repository root. The runner needs Node.js 18 or
later; the Allure command it installs asks for Node.js 22.

```sh
npm run e2e:install
```

It installs the packages of the runner from its lock file, and Chromium.

## Run on the Docker stack

```sh
npm run e2e:docker
```

For each profile the script builds MapStore, starts the stack, waits for it, runs the
suites of the profile and deletes the stack. It needs Docker and what a MapStore build
needs (the root `npm install`, a JDK, Maven). With `--image` nothing is built.

```sh
# some profiles only
npm run e2e:docker -- --profiles base,geoserver

# reuse the WAR already in product/target/
npm run e2e:docker -- --profiles base --skip-build

# test a published image instead of the local sources
npm run e2e:docker -- --profiles base,geoserver --image geosolutionsit/mapstore2:master-dev
```

Without `--profiles` the script runs `base`, `geoserver`, `oidc` and `ldap`. The exit code
is not zero when a profile fails; the other profiles still run.

To work on tests, keep one stack running:

```sh
npm run e2e:docker -- --profiles geoserver --keep    # start it, run nothing
npm run e2e:docker -- --profiles geoserver --down    # stop and delete it
```

`--keep` prints the variables (`BASE_URL`, credentials, features) to run the tests with.

## Run on an existing instance

Copy the template and fill it:

```sh
cp utility/e2e-test-runner/.env.example utility/e2e-test-runner/.env
```

```dotenv
BASE_URL=https://qa.example.org/mapstore/
MS_USER=admin
MS_PASSWORD=<administrator password>
E2E_FEATURES=geoserverIntegration,cesium
```

`BASE_URL` is the full URL of the application, with its path. `MS_PASSWORD` has no
default. `E2E_FEATURES` lists what the instance has, see the
[features](reference.md#features); leave it empty when unsure, and the tests that need a
feature are skipped. Variables set in the shell win over the file. To keep one file per
environment, see [environment files](reference.md#environment-files).

The tests create and delete resources, users and groups: read
[what a run does to the instance](#what-a-run-does-to-the-instance) before running them on
an instance other people use, and never run them on a production instance without
`--level readonly`.

```sh
npm run e2e -- --suites smoke,maps        # the suites named
npm run e2e -- --all                      # every suite
npm run e2e -- --all --exclude ldap,oidc  # every suite but these
npm run e2e -- --list-suites              # the suites and what they check
```

Without `--suites` or `--all`, `npm run e2e` runs the `defaults` of `suites.json`
(the `auth` suite).

## What a run does to the instance

The suites are written for a disposable stack. They can be repeated on the same instance
as many times as needed, but they are not harmless on one that holds real data.

At startup, a run:

- signs in as `MS_USER`, which must be an administrator;
- deletes every resource, user, group and tag whose name starts with `E2E_`, the IP
  ranges whose description starts with it, and the extensions named `E2E…`: the
  leftovers of an interrupted run. Data of the instance with such a name is deleted too.

Then every test creates what it needs, with a name starting with `E2E_`, and deletes it at
the end, even when it fails. While a run is going, the other users of the instance see
these resources, some of them public or featured.

Each test has a level, by what it does to the instance:

| Level | Tag | What the test does | Tests |
| --- | --- | --- | --- |
| Read only | `@readonly` | Signs in and browses. Nothing is created or changed on the server | 16 |
| Own data | none | Creates resources named `E2E_…` and removes them | about 330 |
| Global state | `@global` | Creates users, groups or IP ranges, uploads an extension, edits features, styles or access rules of the GeoServer of `E2E_SERVICES_JSON`, or leaves something the cleanup does not remove | about 57 |

`--level` (or `E2E_LEVEL`) limits a run to a level:

```sh
npm run e2e -- --all --level readonly   # only the tests that change nothing
npm run e2e -- --all --level owndata    # everything but the tests tagged @global
```

With `--level readonly` the cleanup at startup is skipped as well: the run writes nothing.

| Instance | Suggested run |
| --- | --- |
| Disposable stack, `e2e:docker` | Everything |
| Test instance of a project, shared with other people | `--level owndata`, after checking that nothing of the instance is named `E2E_…` |
| Production | `--level readonly` only |

What the levels do not cover:

- a run that is killed leaves its `E2E_` data until the next run, and the features, styles
  and access rules written on GeoServer by the `@global` tests are not removed by the
  cleanup at all;
- most tests of the GeoServer features expect the layers of the
  [geoserver profile](#profiles): on another GeoServer they are skipped, by leaving
  `geoserverIntegration` and `geoserverDb` out of `E2E_FEATURES`;
- the level is declared by who writes the test. A new test has no tag: tag it `@readonly`
  or `@global` when it is the case, see [writing a test](writing-a-test.md).

## Run one file or one test

```sh
npm run e2e:raw -- utility/e2e-test-runner/tests/maps.spec.js
npm run e2e:raw -- utility/e2e-test-runner/tests/maps.spec.js -g "title of the test"
```

`e2e:raw` calls Playwright with the configuration of the runner, so every
[Playwright option](https://playwright.dev/docs/test-cli) works: `--headed` shows the
browser, `--debug` runs step by step, `--ui` opens the interactive mode.

## Profiles

| Profile | Stack | Features | Suites |
| --- | --- | --- | --- |
| `base` | MapStore and PostgreSQL, on `http://localhost:8081/mapstore/` | `cesium`, `extensions` | `smoke`, `auth`, `accounts`, `homepage`, `maps`, `map-permissions`, `dashboard-views`, `resource-permissions`, `resource-share`, `geostory`, `context`, `context-resources`, `context-plugins`, `annotations`, `measure`, `import-export`, `map-details`, `map-views`, `search-bar` |
| `geoserver` | `base` and a GeoServer on port 8082 that publishes the fixture layer `e2e:e2e_points` | `geoserverIntegration`, `geoserverDb`, `sampleFiles`, `cesium`, `printing` | `smoke`, `geoserver`, `maps`, `context`, `map-views`, `catalog`, `import-export`, `map-toc`, `map-tools`, `map-services`, `map-share`, `context-share`, `context-templates`, `search-bar`, `identify`, `print`, `url-params`, `dashboard`, `backgrounds`, `interoperability`, `attribute-table`, `export-data`, `layer-settings`, `toc-settings`, `filter-layer`, `legend`, `timeline`, `map-widgets`, `filter-widgets`, `dashboard-connections`, `dashboard-map-widgets`, `dashboard-data`, `geostory-media`, `layer-style`, `geostory-maps`, `map-3d`, `cog`, `tiles-3d` |
| `geofence` | `geoserver` with GeoFence in GeoServer | `geoserverIntegration`, `geoserverDb`, `sampleFiles`, `geofence` | `smoke`, `rules-manager` |
| `oidc` | Authentication stack with Keycloak, on `http://localhost/mapstore/` | `oidc`, `oidcSessionCookie` | `smoke`, `oidc` |
| `ldap` | Authentication stack with OpenLDAP and a WAR built with `-Pldap`, on `http://localhost/mapstore/` | `ldap` | `smoke`, `ldap` |

The source of this table is `PROFILE_SUITES` and `PROFILE_ENV` in
`utility/e2e-test-runner/e2e-docker.sh`.

A suite runs in more than one profile when its tests need different features: each test is
skipped where its feature is missing. No suite reaches a service outside the stack.

The `oidc` and `ldap` profiles use the stack of
[Auth docker setup](../integrations/auth-docker-setup.md) with its sample users, so they
need no credentials.

## Results

The reports go to `reports/`, in the folder the command runs from.

| What | Where | When |
| --- | --- | --- |
| HTML report | `reports/html/` | always |
| JSON report | `reports/results.json` | always |
| JUnit report | `reports/junit.xml` | always |
| Screenshots | `reports/test-results/` | on failure |
| Videos and traces | `reports/test-results/` | on the first retry, or always with `E2E_VIDEO=on` and `E2E_TRACE=on` |
| Allure results | `reports/allure-results/` | with `E2E_REPORTERS=allure-playwright` |
| CTRF report | `reports/ctrf-report.json` | with `E2E_REPORTERS=playwright-ctrf-json-reporter` |
| Docker logs | `e2e-docker-logs-<profile>.txt` | when a profile of `e2e:docker` fails |

Tests are retried only when `CI` is set (twice). On a local run, set `E2E_TRACE=on` to
get traces.

```sh
npm run e2e:report                                                    # open the HTML report
npm run e2e:playwright -- show-trace reports/test-results/<test>/trace.zip
```

The HTML report shows each test with its steps, its error, the screenshot and, when
recorded, the video and the trace. A trace replays the test action by action, with the
page and the network at each one.

Every profile of `e2e:docker` writes to the same folder: the HTML report is the one of the
last profile. Set `E2E_REPORTS_DIR` to keep runs apart.

### Allure report

[Allure](https://allurereport.org) gives one page per test with its description, the
steps it executed, the video and the linked issues.

```sh
E2E_REPORTERS=allure-playwright E2E_VIDEO=on npm run e2e:docker -- --profiles base

utility/e2e-test-runner/node_modules/.bin/allure generate \
    --config utility/e2e-test-runner/allurerc.mjs \
    reports/allure-results --output reports/allure-report
utility/e2e-test-runner/node_modules/.bin/allure open reports/allure-report
```

Allure adds to `allure-results` at every run: delete the folder before a new run. For one
report of several profiles, see [reporters](reference.md#reporters).

## Nightly runs

`.github/workflows/e2e-docker.yml` runs every profile each night on the main repository,
one job per profile, from the sources of the branch. It can also be started by hand, with
a list of profiles. Each job uploads the HTML report, the test results and the Docker
logs as the `e2e-report-<profile>` artifact.

`utility/e2e-test-runner/ci/` holds a second workflow, for a repository of its own. It
builds nothing: it runs the profiles on the nightly images of `master` and of the latest
stable branch, and publishes one Allure report per branch. The `README.md` of that folder
tells how to install it.

## Projects built on MapStore

A project with its own login, home page or plugins runs the same suites without copying
them:

- it keeps a copy of `utility/e2e-test-runner` at a fixed commit and installs it with
  `npm ci`;
- it sets `BASE_URL`, the credentials and `E2E_FEATURES` for its instance;
- when it signs in differently, or lacks parts of the MapStore user interface, it
  describes that in an adapter module (`E2E_ADAPTER`);
- it adds its own suites with `--suites-file`.

See [the adapter of a project](reference.md#the-adapter-of-a-project).
