# MapStore2 — End-to-End Testing Guide (Playwright)

## Introduction

MapStore2's E2E test framework is a centralized [Playwright](https://playwright.dev/) runner (`utility/e2e-test-runner`) for automated browser testing.
This framework is used for validating MapStore2 functionality in various environments (local dev, QA, test deployments) and configurations (with or without GeoServer, LDAP, etc.) through reusable test suites.

**Key concepts:**

- **Suites** — logical groups of tests (for example `auth`, `smoke`...) selectable with `--suites`. By default all configured suites run.
- **Profiles** — when running with Docker, profiles (`base`, `geoserver`, `ldap` ...) determine which services are started and which optional capabilities are enabled.
- **Features** — `features=oidc,ldap,geoserverIntegration`; profile-specific tests are enabled only when the related feature is available.
- **Authoring playbook** — for AI prompt templates and feature-first test design rules, see `test-authoring-playbook.md`.

**Usage modes:**

- **Local** — run against any already-running MapStore2 instance (dev server, QA, customer deployment) by pointing `BASE_URL` to it.
- **npx** — use the published `@mapstore/e2e-test-runner` package to test a specific released version without cloning the repository; suites can be selected with `--suites`.
- **Docker** — use `npm run e2e:docker` to build the WAR, start the full stack, run all profiles sequentially, and tear everything down — identical to CI.

---

## Requirements

| Requirement | Details |
| --- | --- |
| Node.js | ≥ 18 |
| npm | ≥ 9 |
| **Local / npx** | A running MapStore2 instance reachable via `BASE_URL` |
| **Docker** | Docker, Java 17, Maven (the script builds the WAR automatically) |

The runner is a package of its own, in `utility/e2e-test-runner`: Playwright and the
optional reporters are its dependencies, at the versions of its `package-lock.json`, and
the dependencies of MapStore are not needed to run the tests. From the repository root,
install them and the Chromium revision they require:

```bash
npm run e2e:install
```

To update Playwright or a reporter, change its version in
`utility/e2e-test-runner/package.json` and run `npm install` in that folder: the lock
file changes with it.

---

## Quick Start

All commands run from the **repository root**.

### Local — against an existing instance

```bash
# One-time setup: copy and edit credentials
cp utility/e2e-test-runner/.env.example .env
# set BASE_URL, MS_USER, MS_PASSWORD in the file

npm run e2e                          # headless, all default suites
npm run e2e:headed                   # with visible browser
npm run e2e -- --list-suites         # list available suites

npm run e2e -- --suites smoke        # single suite
npm run e2e -- --suites auth,smoke   # multiple suites
npm run e2e:ui                       # interactive Playwright UI
```

### npx — against any instance, no clone required

```bash
BASE_URL=https://mapstore.example.com/mapstore \
  MS_USER=admin MS_PASSWORD=secret \
  npx @mapstore/e2e-test-runner                          # all default suites

BASE_URL=https://mapstore.example.com/mapstore \
  MS_USER=admin MS_PASSWORD=secret \
  npx @mapstore/e2e-test-runner --suites smoke --headed  # single suite, headed
```

### Docker — full stack, all profiles

```bash
npm run e2e:docker                                                   # all profiles
npm run e2e:docker -- --help                                         # list options and available profiles
npm run e2e:docker -- --profiles base                                # base only
npm run e2e:docker -- --profiles base,geoserver --skip-build         # skip WAR build
npm run e2e:docker -- --no-fast-fail --headed --profiles geoserver   # debug mode
```

**Prerequisites for Docker:** Docker, Java 17, Maven.

---

## Reference

### Environment configuration

Create a local `.env` file from the template:

```bash
cp utility/e2e-test-runner/.env.example .env
```

Minimum required variables:

```dotenv
BASE_URL=http://localhost:8081/   # full URL including base path
MS_USER=admin
MS_PASSWORD=<administrator password of the instance>
```

`MS_PASSWORD` has no default. MapStore does not ship default credentials: on an empty
database it creates the `admin` user from the `INITIAL_ADMIN_PASSWORD` environment variable
(or, when it is not set, from a generated password written in the data directory).
Use that password, or the one it was changed to. The global setup checks the credentials
before any suite runs and stops with an explicit message when they are rejected.

Common `BASE_URL` values:

```dotenv
BASE_URL=http://localhost:8081/
BASE_URL=https://qa-mapstore.example/mapstore/
BASE_URL=https://customer.example/sit/mapstore/
```

> **Note:** `.env` is git-ignored; never commit credentials.

#### Multiple environment profiles

```bash
cp utility/e2e-test-runner/.env.example .env.local
cp utility/e2e-test-runner/.env.example .env.qa
cp utility/e2e-test-runner/.env.example .env.customer-acme
```

Select at runtime:

```bash
E2E_ENV=local npm run e2e
E2E_ENV=qa npm run e2e:headed
E2E_ENV_FILE=.env.customer-acme npm run e2e
```

The same root-level `.env` files work with `npx` as well, for example:

```bash
E2E_ENV_FILE=.env.customer-acme npx @mapstore/e2e-test-runner --suites auth
```

#### Optional environment variables

| Variable | Purpose |
| --- | --- |
| `E2E_FEATURES` | Comma-separated feature list (for example `oidc,ldap,geoserverIntegration`), see `KNOWN_FEATURES` in `tests/config.js` |
| `E2E_EXTRA_FEATURES` | Features added to `E2E_FEATURES`, for what only a version has (for example `vectorAttributeTable`) without repeating the features of the environment |
| `E2E_SERVICES_JSON` | JSON map of third-party service endpoints |
| `E2E_RESOURCES_JSON` | JSON map of environment-specific resources |
| `E2E_IDENTITIES_JSON` | JSON map of named identities, for example `{"ldapUser":{"username":"ldapuser","password":"…","role":"USER"}}` |
| `MS_USER_STANDARD` | Non-admin user for LDAP / mixed-auth tests, exposed as the `standardUser` identity |
| `MS_PASSWORD_STANDARD` | Password for `MS_USER_STANDARD` |
| `E2E_ADAPTER` | Module of a project built on MapStore that replaces sign in, the authentication of the API clients and adds its own setup, see [Projects built on MapStore](#projects-built-on-mapstore) |
| `E2E_HOME_HASH` | Hash of the home page when it is not `#/` (for example `#/home`) |
| `E2E_VIEWPORT` | Window size, `<width>x<height>` (default `1280x720`). The suites expect the map of MapStore in that window, 1280x638 px: a project with a taller header adds its height |
| `E2E_KNOWN_ISSUES` | Comma-separated defects the version under test is known to have (`KNOWN_ISSUES` in `tests/config.js`): their tests are expected to fail |
| `E2E_REPORTS_DIR` | Folder of the reports (default `reports`), to keep the ones of several runs apart |
| `E2E_REPORTERS` | Comma-separated packages of Playwright reporters added to the ones of the runner (for example `allure-playwright,playwright-ctrf-json-reporter`), see [Other reporters](#other-reporters) |
| `E2E_REPORTER_OPTIONS` | JSON object of options by reporter package, merged over the defaults of the runner |
| `E2E_RUN_NAME`, `E2E_TARGET_VERSION`, `E2E_RUNNER_REF` | Name of the run, version of the application under test and commit of the suites, kept with the results by the reporters that describe the run |
| `E2E_SCENARIO_PLANS` | Comma-separated plan files (see [Reviewing a run](#reviewing-a-run-scenario-by-scenario)): the steps of the scenarios a test covers become its description in the reports |
| `E2E_ISSUES_URL` | Issue tracker of the `@GH-<number>` tags of the scenarios (default: the MapStore2 issues) |
| `E2E_KEEP_FIXTURES` | Skips the removal of the `E2E_*` fixtures at startup, when another run is using the same instance |
| `E2E_TRACE`, `E2E_VIDEO` | Playwright `trace` and `video` modes; `on` records every test, to [review a run](#reviewing-a-run-scenario-by-scenario) |

---

### npm scripts

| Command | Description |
| --- | --- |
| `npm run e2e:install` | Install the packages of the runner and Chromium |
| `npm run e2e` | Run all default suites headlessly |
| `npm run e2e:headed` | Run with a visible browser window |
| `npm run e2e:ui` | Open the Playwright interactive UI |
| `npm run e2e -- --suites <name>` | Run one or more named suites |
| `npm run e2e -- --list-suites` | List all configured suites |
| `npm run e2e:raw` | Run Playwright directly, bypassing suite selection |
| `npm run e2e:playwright -- <command>` | Any command of the Playwright of the runner (`show-trace`, `install`, ...) |
| `npm run e2e:report` | Open the HTML report from the last run |
| `npm run e2e:codegen` | Open Playwright Codegen for recording tests |
| `npm run e2e:docker` | Build WAR, run all Docker profiles, tear down |
| `npm run e2e:docker -- --help` | Show Docker runner help (includes available profiles) |
| `npm run e2e:docker -- --profiles <p>` | Run specific Docker profiles |
| `npm run e2e:docker -- --skip-build` | Reuse existing WAR |
| `npm run e2e:docker -- --no-fast-fail` | Wait full timeout even on startup errors |
| `npm run e2e:docker -- --headed` | Run Docker tests with a visible browser |

### Running specific tests

```bash
# By file
npm run e2e -- utility/e2e-test-runner/tests/auth.spec.js

# By test name
npm run e2e -- -g "admin can log in"

# By file + line
npm run e2e -- utility/e2e-test-runner/tests/auth.spec.js:10

# Single browser
npm run e2e -- --project=chromium
```

---

### Suites

List available suites:

```bash
npm run e2e -- --list-suites
```

`suites.json` defines suite names, test file mappings, and `grep` patterns. The `title` and `why` fields document what is validated and why.

Default suite mapping by Docker profile:

| Docker profile | Suites |
| --- | --- |
| `base` | What needs no GeoServer: `smoke`, `auth`, `accounts`, `homepage`, `maps`, permissions, sharing, `geostory`, the `context` suites, `annotations`, `measure`, `import-export`, `map-details`, `map-views`, `search-bar` |
| `geoserver` | What reads data: `geoserver`, `catalog`, the map tools and services, `print`, the dashboard and widget suites, the layer suites, `timeline`, the GeoStory media and map suites, `map-3d`, and `maps`, `context`, `map-views`, `import-export`, `search-bar` again for their tests that add a layer |
| `geofence` | `smoke`, `rules-manager` |
| `oidc` | `smoke`, `oidc` |
| `ldap` | `smoke`, `ldap` |

The exact lists are `PROFILE_SUITES` in `e2e-docker.sh`. A suite whose tests need
different features runs in every profile that has one of them: each test is skipped where
its feature is missing, so check that a new gated test runs in at least one profile.

The suites of the `geoserver` profile read data, so they are gated on the
`geoserverIntegration` and `geoserverDb` features and are skipped elsewhere. Everything
they display comes from the `e2e:e2e_points` layer the profile publishes; no suite reaches
a service outside the stack (backgrounds, place search and 3D use the local GeoServer too).

The profile installs the GeoServer WPS and CSW extensions (`STABLE_EXTENSIONS=wps,csw`):
chart and counter widgets aggregate through `gs:Aggregate`, and the `catalog` suite searches
the CSW service. The extensions are fetched when the container starts, so that profile needs
registry access on a cold start.

The `print` suite points its layer to `http://e2e-geoserver:8080`, the GeoServer container
on the Docker network: the print service downloads the layers from inside the MapStore
container, where `localhost:8082` is not reachable.

Other behaviours the suites rely on:

- every page starts with the cookie policy accepted, so the banner never covers the UI;
- the `context` suite builds a minimal extension in memory and uploads it, so that test needs
  a writable datadir, the `extensions` feature (the `base` profile has it; in the `geoserver`
  profile `datadir/configs` is created by Docker as root to mount the patch file);
- the global setup uninstalls extensions whose name starts with `E2E`, and removes
  `E2E_*` resources, thumbnails, details, users, groups and tags left by an interrupted run.

---

### npx — full reference

```bash
# All default suites
BASE_URL=https://mapstore.example.com/mapstore \
  MS_USER=admin MS_PASSWORD=secret123 \
  npx @mapstore/e2e-test-runner

# Specific suites, headed
BASE_URL=... MS_USER=... MS_PASSWORD=... \
  npx @mapstore/e2e-test-runner --suites auth --headed

# With optional capabilities
BASE_URL=... MS_USER=... MS_PASSWORD=... \
  E2E_FEATURES=geoserverIntegration \
  npx @mapstore/e2e-test-runner --suites auth,geoserver

# Using a .env file
E2E_ENV_FILE=.env.customer-acme npx @mapstore/e2e-test-runner --suites auth

# List available suites
npx @mapstore/e2e-test-runner --list-suites

# Dry-run (list tests without running)
npx @mapstore/e2e-test-runner --suites auth --list

# Custom suites manifest
BASE_URL=... npx @mapstore/e2e-test-runner \
  --suites-file ./my-suites.json --suites my-feature
```

#### Custom suites manifest format

```json
{
  "version": 1,
  "defaults": ["my-feature"],
  "suites": {
    "my-feature": {
      "title": "My custom feature",
      "why": "Validate a custom workflow not covered by standard suites.",
      "files": ["tests/my-feature.spec.js"],
      "grep": "My custom feature"
    }
  }
}
```

#### Local execution without publishing

```bash
node utility/e2e-test-runner/bin/e2e-test-runner.js --list-suites
node utility/e2e-test-runner/bin/e2e-test-runner.js --suites auth --list
```

---

### Docker — full reference

The `utility/e2e-test-runner/e2e-docker.sh` script handles everything: WAR build, stack startup, test run, and teardown. Compose overlays are selected automatically per profile.

```bash
# Run all profiles sequentially
npm run e2e:docker

# Single profile
npm run e2e:docker -- --profiles base

# Multiple profiles, skip build
npm run e2e:docker -- --profiles base,geoserver --skip-build

# LDAP profile with credentials
MS_USER_STANDARD=ldapuser MS_PASSWORD_STANDARD=secret \
  npm run e2e:docker -- --profiles ldap

# Debug mode (no fast-fail, visible browser)
npm run e2e:docker -- --no-fast-fail --headed --profiles geoserver
```

The stack is created with the administrator password taken from `INITIAL_ADMIN_PASSWORD`
(a disposable test value when unset), which the profiles with a database user store also use
as `MS_PASSWORD`. When the WAR comes from a version that still created `admin`/`admin`, the
global setup changes that password to `INITIAL_ADMIN_PASSWORD` before the suites start, so the
same command runs on every version. This happens only inside the disposable Docker stack
(`E2E_LEGACY_ADMIN_PASSWORD` is set by the script, never by default).

On failure the script saves Docker logs to `e2e-docker-logs-<profile>.txt` and continues with remaining profiles before exiting non-zero.

Options for a machine that already runs other stacks:

| Variable | Purpose |
| --- | --- |
| `E2E_MAPSTORE_PORT` | Host port of the `base`, `geoserver` and `geofence` stacks (default `8081`) |
| `E2E_GEOSERVER_PORT` | Host port of the local GeoServer (default `8082`) |
| `E2E_COMPOSE_EXTRA` | Space-separated compose files added after the ones of the profile, for example to give the network a fixed subnet |

`--image <ref>` runs a published MapStore image instead of building the WAR, for example the
nightly `geosolutionsit/mapstore2:master-dev`:

```bash
npm run e2e:docker -- --profiles base,geoserver --image geosolutionsit/mapstore2:master-dev
```

---

### Projects built on MapStore

A project with its own login, home page or plugins runs the same suites without copying
them. It keeps a small folder with:

- a copy of this runner at a fixed commit (for example in `.mapstore-runner`);
- a Playwright configuration that sets the environment and exports the one of the runner;
- when sign in is not the MapStore login form, an adapter module (`E2E_ADAPTER`) exporting
  any of `login(page, username, password)`, `logout(page)`, `ensureSignedIn(page)`,
  `apiContextOptions({ username, password, baseURL })` (options of the Playwright request
  context of the API clients, in place of Basic authentication), `beforeSetup()` and
  `afterSetup()` (run around the global setup), `expectLoginRequired(page, open)` (calls
  `open`, which opens a resource the visitor cannot read, and checks how the project asks
  to sign in, e.g. a redirection to its login page) and `unsupported`, the list of what
  the project does not have (see below);
- its own suites manifest and specs for what only the project has, importing `test`,
  `expect` and `fromScenario` from `tests/fixtures.js` of the runner.

A test that needs something listed in `unsupported` is skipped; when only one of its steps
needs it, that step is skipped and the rest of the test runs. The names, documented in
`tests/adapter.js`:

| Capability | What the project lacks | Effect |
| --- | --- | --- |
| `accounts` | Users and groups created in GeoStore (e.g. they belong to a directory) | The tests that create, change or remove them are skipped. A test that only needs a user other than the administrator signs in as `MS_USER_STANDARD` |
| `loginForm` | The MapStore login dialog | A visitor without access is checked with `expectLoginRequired` of the adapter |
| `accountMenu` | The MapStore account menu of the top bar (`#mapstore-login-menu`) | The tools of the administrator (tags, IP ranges...) are opened by their route |
| `languageSelector` | The language selector of the top bar | The language is chosen with the `locale` parameter of the URL; the test of the selector is skipped |
| `about` | The About button and panel | Skipped where the About panel is checked |
| `productFooter` | The MapStore footer of the homepage | Footer test skipped |
| `anonymousDetails` | The properties panel of a resource for anonymous visitors | Skipped where an anonymous visitor opens it |
| `mapViews` | The Map Views tool | Map views suite skipped |
| `dashboardSpatialFilter` | The area filter of the dashboard widgets | Area filter tests skipped |

Expectations that depend on how a plugin is configured (the projections of the CRS
selector, the zoom of the catalog to an added layer, the fixed scales of the print tool)
are read from the `localConfig.json` the instance serves (`servedPluginCfg` in
`tests/helpers/localConfig.js`), so they hold for the project configuration too.

```bash
# every active suite of the runner, except the ones that do not apply to the project
node .mapstore-runner/bin/e2e-test-runner.js --suites-file .mapstore-runner/suites.json \
    --config playwright.config.js --all --exclude accounts,auth,ldap,oidc
```

---

### Reviewing a run scenario by scenario

Every test names the scenarios of the functional test plan it covers (`fromScenario`). The
JSON report of a run (`reports/results.json`) and the Cucumber feature files of the plan
give a page with each scenario next to its tests: the steps of the scenario, the steps the
test executed, the outcome and the recordings. The reviewer marks each scenario as checked;
the marks are kept in the browser and can be saved to a file.

```bash
# record a video and a trace of every test
E2E_TRACE=on E2E_VIDEO=on npm run e2e:docker -- --profiles base --skip-build

node utility/e2e-test-runner/scripts/scenario-report.mjs \
    --features <folder of the .feature files> \
    --results base=reports/results.json \
    --out reports/review.html
```

`--results` can be repeated, one per profile.

#### Manual Docker steps (without the script)

**Build the WAR:**

```bash
mvn -pl product -am -DskipTests package          # base or geoserver
mvn -pl product -am -DskipTests -Pldap package   # LDAP profile
```

**Start the stack:**

```bash
export INITIAL_ADMIN_PASSWORD=changeme-e2e-admin-pw-123   # required by the e2e overlays

# base
docker compose -f docker-compose.yml -f utility/e2e-test-runner/profiles/base/docker-compose.e2e.yml up -d --build

# geoserver
docker compose -f docker-compose.yml -f utility/e2e-test-runner/profiles/base/docker-compose.e2e.yml \
  -f utility/e2e-test-runner/profiles/geoserver/docker-compose.e2e.yml up -d --build

# ldap or oidc: the authentication stack of docker/docker-compose.auth.yml (OpenLDAP,
# Keycloak), on http://localhost/mapstore/. e2e-docker.sh also generates the datadir
# each profile mounts (DATADIR_PATH).
docker compose --env-file utility/e2e-test-runner/profiles/auth/.env.e2e \
  -f docker-compose.yml -f docker/docker-compose.auth.yml \
  -f utility/e2e-test-runner/profiles/auth/docker-compose.e2e.yml up -d --build
```

**Wait for services:**

```bash
until curl -fsS http://localhost:8081/mapstore/ > /dev/null; do sleep 5; done
# GeoServer only:
until curl -fsS http://localhost:8082/geoserver/web/ > /dev/null; do sleep 5; done
```

**Run tests:**

```bash
export MS_USER=admin MS_PASSWORD="$INITIAL_ADMIN_PASSWORD"
# versions that still create admin/admin: let the global setup change it
export E2E_LEGACY_ADMIN_PASSWORD=admin

# base
BASE_URL=http://localhost:8081/mapstore/ \
  npm run e2e -- --suites auth,smoke,homepage,maps

# geoserver
BASE_URL=http://localhost:8081/mapstore/ \
  E2E_FEATURES=geoserverIntegration \
  E2E_SERVICES_JSON='{"geoserver":"http://localhost:8082/geoserver"}' \
  npm run e2e -- --suites auth,smoke,homepage,maps,geoserver

# ldap
BASE_URL=http://localhost:8081/mapstore/ \
  E2E_FEATURES=ldap \
  MS_USER_STANDARD=<ldap-user> MS_PASSWORD_STANDARD=<ldap-password> \
  npm run e2e -- --suites auth,smoke,homepage,maps,ldap
```

**Tear down:**

```bash
docker compose -f docker-compose.yml -f utility/e2e-test-runner/profiles/base/docker-compose.e2e.yml down -v
```

---

### Repository structure

```text
utility/e2e-test-runner/
├── e2e-docker.sh            # Docker profile runner (build, up, test, teardown)
├── profiles/
│   ├── base/
│   │   ├── docker-compose.e2e.yml   # WAR, port 8081, INITIAL_ADMIN_PASSWORD
│   │   └── nginx.conf               # Proxy forwarding the Host header with its port
│   ├── geoserver/
│   │   ├── docker-compose.e2e.yml   # Local GeoServer (WPS, CSW) on port 8082
│   │   ├── 02-init-gisdata.sh       # PostGIS fixture table
│   │   ├── seed-geoserver.sh        # Publishes e2e:e2e_points
│   │   ├── www/                     # Sample files served at /e2e-www/ (see below)
│   │   └── localConfig.e2e.geoserver.patch.json
│   └── auth/
│       ├── docker-compose.e2e.yml   # Overlay of docker/docker-compose.auth.yml (ldap, oidc)
│       └── .env.e2e                 # Compose variables of the auth stack
├── playwright.config.js      # Main Playwright configuration
├── suites.json               # Named test suites and their file mappings
├── loadEnv.js                # Loads the selected environment profile
├── .env.example              # Template for environment profiles
├── bin/
│   └── e2e-test-runner.js   # CLI entry point (used by npx)
├── scripts/
│   └── make-3dtiles-fixture.mjs  # Writes the 3D Tiles sample of profiles/geoserver/www
├── src/
│   └── cli.js               # Suite resolution and Playwright invocation logic
└── tests/
    ├── config.js             # Reads env variables, features, identities and services
    ├── fixtures.js           # test/expect with the GeoStore client and the data factory
    ├── globalSetup.js        # Credential check and cleanup of leftovers
    ├── api/
    │   ├── geostore.js       # GeoStore REST client used for setup and teardown
    │   └── extensions.js     # Extension upload service client
    ├── helpers/              # auth, navigation, map, dashboard, geostory, context, extension
    └── *.spec.js             # One file per suite, see suites.json
```

The base `docker-compose.yml` at repository root is always used as the first `-f` argument.

All test files must end in `.spec.js`.

#### Sample files of the geoserver profile

The proxy of the geoserver profile serves `profiles/geoserver/www/` at `/e2e-www/`, on the
origin of MapStore and with range requests, for the layers that read a file by its URL.
The tests that read them require the `sampleFiles` feature: an environment that serves
the folder at that path declares it, the others skip those tests.

| File | Content |
|------|---------|
| `e2e_points.fgb` | FlatGeobuf with the cities of the fixture layer |
| `e2e_cog.tif` | COG of 256x256 pixels in EPSG:3857 over Tuscany (longitude 10 to 11, latitude 43 to 44). Band 1 grows with the column from 0 to 255, band 2 with the row, band 3 is a chessboard of 30 and 230 |
| `e2e_3dtiles/tileset.json` | 3D Tiles with two boxes near Pisa: "E2E building" (100 m, residential) and "E2E shed" (10 m, commercial). `tileset-lit.json` holds the same boxes with normals, for the tests on lighting |
| `e2e_image.png`, `e2e_video.mp4` | Media of the stories, published in GeoServer by `seed-geoserver.sh` |

The files are a few KB each. `scripts/make-3dtiles-fixture.mjs` writes the 3D Tiles again.

---

## 5. Recording a new test with Codegen

Playwright's **Codegen** tool opens a browser and records your actions into a test file automatically.

### Step-by-step

1. Make sure MapStore2 is running and `.env` contains the correct `BASE_URL`.

2. Start the recorder:

   ```bash
   npm run e2e:codegen
   ```

   This opens two windows:
   - **Browser window** — navigate MapStore2 as you would normally.
   - **Playwright Inspector** — shows the generated code in real time.

3. Interact with the application (click buttons, fill forms, navigate pages).
   Each action is captured as a line of JavaScript in the Inspector.

4. When done, click **Copy** in the Inspector and paste the code into a new file inside `utility/e2e-test-runner/tests/`, for example `tests/my-feature.spec.js`.

5. Wrap the recorded code in a proper test structure (see [Section 6](#6-writing-tests-manually)).

6. Run your new test to verify it passes:

   ```bash
   npm run e2e -- utility/e2e-test-runner/tests/my-feature.spec.js --headed
   ```

## 6. Writing tests manually

### npx — running against any instance

`npx @mapstore/e2e-test-runner` accepts exactly the same environment variables described in
[Environment configuration](#environment-configuration): use inline exports, a `.env` file
(via `E2E_ENV_FILE`), or an environment profile (via `E2E_ENV`).

```bash
# All default suites against a remote instance
BASE_URL=https://mapstore.example.com/mapstore \
  MS_USER=admin MS_PASSWORD=secret \
  npx @mapstore/e2e-test-runner

# Specific suite, headed, using a named environment profile
E2E_ENV_FILE=.env.customer-acme \
  npx @mapstore/e2e-test-runner --suites smoke --headed
```

#### Extending with custom suites

Pass `--suites-file` to add project-specific suites on top of the bundled ones:

```bash
BASE_URL=... npx @mapstore/e2e-test-runner \
  --suites-file ./my-suites.json --suites my-feature
```

The custom manifest follows the same format as `suites.json`:

```json
{
  "version": 1,
  "defaults": ["my-feature"],
  "suites": {
    "my-feature": {
      "title": "My custom feature",
      "why": "Validate a custom workflow not covered by standard suites.",
      "files": ["tests/my-feature.spec.js"],
      "grep": "My custom feature"
    }
  }
}
```

#### Local execution without publishing

```bash
node utility/e2e-test-runner/bin/e2e-test-runner.js --list-suites
node utility/e2e-test-runner/bin/e2e-test-runner.js --suites auth --list
```

### Assertions

```javascript
await expect(element).toBeVisible();
await expect(element).toBeHidden();
await expect(element).toContainText('Expected text');
await expect(page).toHaveURL(/\/mapstore\/home/);
```

### Waiting for network calls

For pages that load data asynchronously (maps, dashboards):

```javascript
await page.waitForLoadState('networkidle');
// or wait for a specific request:
await page.waitForResponse(resp => resp.url().includes('/geostore/') && resp.status() === 200);
```

---

## 7. Page helpers and utilities

### `login(page, username?, password?)`

Navigates to the home page, opens the login dialog, fills in the credentials, and waits for the user to be authenticated.

```javascript
import { login } from './helpers/auth.js';

await login(page);                         // uses .env credentials
await login(page, 'user1', 'password1');   // custom credentials
```

### `logout(page)`

Clicks the user menu and confirms logout.

```javascript
import { logout } from './helpers/auth.js';

await logout(page);
```

### `config`

Provides the base URL and default credentials:

```javascript
import { config } from './config.js';

console.log(config.baseURL);       // http://localhost:8081/
console.log(config.adminUser);     // admin
```

---

## 8. Reports and artifacts

After a test run, artifacts are saved under `utility/e2e-test-runner/reports/`:

| Artifact | Location | When created |
| --- | --- | --- |
| HTML report | `reports/html/` | Always |
| JSON report | `reports/results.json` | Always |
| JUnit XML report | `reports/junit.xml` | Always |
| Screenshots | `reports/test-results/` | On failure |
| Videos | `reports/test-results/` | On first retry |
| Traces | `reports/test-results/` | On first retry |

Open the HTML report with:

```bash
npm run e2e:report
```

To view a trace file (step-by-step replay of a failed test):

```bash
npm run e2e:playwright -- show-trace reports/test-results/<test-name>/trace.zip
```

### Other reporters

`E2E_REPORTERS` adds Playwright reporters to the ones above. The runner does not depend on
them: install their packages where the runner resolves `@playwright/test` (next to it).
The runner gives them a folder under the reports and, to the ones that describe the run,
its name, target and versions (`E2E_RUN_NAME`, `BASE_URL`, `E2E_TARGET_VERSION`,
`E2E_RUNNER_REF`).

| Reporter | Output | Use |
| --- | --- | --- |
| `allure-playwright` | `reports/allure-results/` | [Allure Report](https://allurereport.org): one page per test with the steps of its scenario, the steps it executed, video and trace, the issues of its `@GH-<number>` tags; tests grouped by feature and scenario |
| `playwright-ctrf-json-reporter` | `reports/ctrf-report.json` | [CTRF](https://ctrf.io), a common JSON format: `github-actions-ctrf` writes it in the summary of a GitHub Actions job |

Both reporters and the Allure command line are optional dependencies of the runner,
installed with it.

```bash
E2E_REPORTERS=allure-playwright,playwright-ctrf-json-reporter \
E2E_RUN_NAME="release check" E2E_TARGET_VERSION=2026.03.00 E2E_VIDEO=on \
    npm run e2e:docker -- --profiles base --skip-build

# one report of one or more results folders (one per profile)
utility/e2e-test-runner/node_modules/.bin/allure generate \
    --config utility/e2e-test-runner/allurerc.mjs \
    reports/allure-results --output reports/allure-report
npx allure open reports/allure-report
```

Allure adds to `allure-results` at every run: use a new `E2E_REPORTS_DIR`, or remove the
folder, to keep runs apart. Its report lists the steps of the tests (`test.step`), not the
single actions, which would show what the tests type. With the results of several profiles
in one report, give each a `profile` label, which `allurerc.mjs` turns into an environment
of the report, or a test that runs in two profiles is shown as one test retried:
`E2E_REPORTER_OPTIONS='{"allure-playwright":{"globalLabels":{"profile":"base"}}}'`.

---

## 9. CI environment variables

When running in a CI pipeline (GitHub Actions, Jenkins, etc.), pass the variables as environment variables instead of using `.env`:

```yaml
# GitHub Actions example
- name: Run E2E tests
  env:
    BASE_URL: ${{ secrets.MS_BASE_URL }}
    MS_USER: ${{ secrets.MS_USER }}
    MS_PASSWORD: ${{ secrets.MS_PASSWORD }}
    CI: true
  run: npm run e2e
```

The `CI=true` variable activates stricter settings (no `test.only`, 2 retries, 1 worker).

### GitHub Actions with Docker profiles

This repository includes a workflow that starts MapStore in Docker (with PostgreSQL) and runs Playwright suites by profile:

- Workflow: `.github/workflows/e2e-docker.yml`
- Base compose: `docker-compose.yml`
- CI override (WAR + port): `utility/e2e-test-runner/profiles/base/docker-compose.e2e.yml`
- Optional GeoServer profile: `utility/e2e-test-runner/profiles/geoserver/docker-compose.e2e.yml`
- Optional LDAP and OpenID profiles: `docker/docker-compose.auth.yml` (OpenLDAP and Keycloak with their sample fixtures) plus `utility/e2e-test-runner/profiles/auth/docker-compose.e2e.yml`

The workflow runs automatically every night (all profiles discovered by the Docker runner). It can also be triggered
on demand from GitHub Actions > **E2E Docker Profiles** with these inputs:

- `profiles`: optional comma-separated profile list (`base`, `geoserver`, `geofence`, `oidc`, `ldap`); if omitted, the workflow discovers profiles from `utility/e2e-test-runner/e2e-docker.sh --list-profiles`
- `ldap_user` / `ldap_password`: credentials used by the LDAP login suite (`MS_USER_STANDARD`, `MS_PASSWORD_STANDARD`)

The workflow runs one job per profile in parallel, and each profile runs the full suite set configured by the Docker runner for that profile.

Suggested suite mapping pattern:

- `base`: `auth,smoke,homepage,maps`
- `geoserver`: `auth,smoke,homepage,maps,geoserver`
- `ldap`: `auth,smoke,homepage,maps,ldap`

Important for LDAP profile: MapStore is built with Maven profile `ldap` in CI, not only with the LDAP container enabled.

For profile-specific tests, gate the suite or test using features (`hasFeature('geoserverIntegration')`, `hasFeature('ldap')`) to avoid false failures when a profile is not enabled.

Each profile job publishes a job summary showing the test status and uploads:

- **Playwright HTML report** (`reports/html/`) — interactive test results with screenshots and videos
- **Playwright test results** (`reports/test-results/`) — structured data and debug artifacts
- **Docker logs** (`e2e-docker-logs-<profile>.txt`) — container logs from the run

Click the Playwright HTML report link in the job summary to view detailed test results for each profile, including:

- Pass/fail status and error messages
- Screenshots and videos (on failure)
- Traces for step-by-step replay (on first retry)

### Nightly run on the published images

`utility/e2e-test-runner/ci/e2e-nightly.yml` is a second workflow, for a repository of its
own: it builds nothing and runs every profile on the nightly MapStore images of `master`
and of the latest stable branch, with the runner taken from the branch where it lives.
For each tested branch it sets the known issues (`E2E_KNOWN_ISSUES`) and the features only
that branch has (`E2E_EXTRA_FEATURES`).

Each job writes its results in its summary (from the CTRF report) and uploads the
Playwright, JUnit, CTRF and Allure results; a last job builds one Allure report per tested
branch, with all its profiles, uploaded as the `allure-reports` artifact.

---

## 10. Running tests locally with Docker

The repository includes `utility/e2e-test-runner/e2e-docker.sh`, a script that builds the WAR, starts each Docker profile,
waits for the services, runs the tests, and tears everything down — identical to what GitHub Actions does.

### Quick start

```bash
# Run all profiles (base → geoserver → ldap)
npm run e2e:docker

# Run a single profile
npm run e2e:docker -- --profiles base

# Run two profiles, skip the Maven build (WAR already built)
npm run e2e:docker -- --profiles base,geoserver --skip-build

# Print available profiles (used by CI profile discovery)
npm run e2e:docker -- --list-profiles

# Run the LDAP profile with credentials
MS_USER_STANDARD=ldapuser MS_PASSWORD_STANDARD=secret \
  npm run e2e:docker -- --profiles ldap
```

**Prerequisites:** Docker, Java 17, Maven.

The script resolves the correct compose file combination, Maven flag (`-Pldap` only for the LDAP profile),
and environment variables for each profile automatically. On failure it saves Docker logs to
`e2e-docker-logs-<profile>.txt` and writes markdown reports under `reports/e2e-docker/`:

- `reports/e2e-docker/summary.md` — overall run summary
- `reports/e2e-docker/profiles/<profile>.md` — per-profile outcome

This makes it easier to understand whether a failure happened during startup, GeoServer readiness, or Playwright test execution.

---

### Manual step-by-step (without the script)

### Step 1 — build the WAR

```bash
# base or geoserver profile
mvn -pl product -am -DskipTests package

# LDAP profile (enables Spring Security LDAP configuration)
mvn -pl product -am -DskipTests -Pldap package
```

The WAR will be at `product/target/mapstore.war`.

### Step 2 — start the stack

Pick the compose files for the profile you want to test:

**Base (PostgreSQL + MapStore only):**

```bash
docker compose \
  -f docker-compose.yml \
  -f utility/e2e-test-runner/profiles/base/docker-compose.e2e.yml \
  up -d --build
```

**GeoServer integration:**

```bash
docker compose \
  -f docker-compose.yml \
  -f utility/e2e-test-runner/profiles/base/docker-compose.e2e.yml \
  -f utility/e2e-test-runner/profiles/geoserver/docker-compose.e2e.yml \
  up -d --build
```

**LDAP or OpenID authentication** (the committed auth stack, see [Auth docker setup](../integrations/auth-docker-setup.md)):

```bash
docker compose --env-file utility/e2e-test-runner/profiles/auth/.env.e2e \
  -f docker-compose.yml -f docker/docker-compose.auth.yml \
  -f utility/e2e-test-runner/profiles/auth/docker-compose.e2e.yml up -d --build
```

The proxy is exposed on port `8081`. Wait for MapStore to be ready:

```bash
# poll until the home page responds
until curl -fsS http://localhost:8081/mapstore/ > /dev/null; do sleep 5; done
```

For the GeoServer profile also wait for GeoServer on port `8082`:

```bash
until curl -fsS http://localhost:8082/geoserver/web/ > /dev/null; do sleep 5; done
```

### Step 3 — run the tests

Set the required environment variables and run the suites you need:

**Base profile:**

```bash
BASE_URL=http://localhost:8081/mapstore/ \
  npm run e2e -- --suites auth,smoke,homepage,maps
```

**GeoServer profile:**

```bash
BASE_URL=http://localhost:8081/mapstore/ \
  E2E_FEATURES=geoserverIntegration \
  E2E_SERVICES_JSON='{"geoserver":"http://localhost:8082/geoserver"}' \
  npm run e2e -- --suites auth,smoke,homepage,maps,geoserver
```

**LDAP profile:**

```bash
BASE_URL=http://localhost:8081/mapstore/ \
  E2E_FEATURES=ldap \
  MS_USER_STANDARD=<ldap-user> \
  MS_PASSWORD_STANDARD=<ldap-password> \
  npm run e2e -- --suites auth,smoke,homepage,maps,ldap
```

Or put the variables in a local `.env` file (see [Environment configuration](#environment-configuration)) and omit the inline exports.

### Step 4 — stop and clean up

```bash
docker compose \
  -f docker-compose.yml \
  -f utility/e2e-test-runner/profiles/base/docker-compose.e2e.yml \
  down -v
```

Add the same `-f` flags you used to start the stack if you added extra overlays.

---

## 11. Troubleshooting

### Tests fail with "net::ERR_CONNECTION_REFUSED"

MapStore2 is not reachable at `BASE_URL`. Check:

- The Docker stack is running: `docker compose ps`
- The URL in `.env` is correct.

### Login helper cannot find the "Sign in" button

The selector may differ from the default. Use the **Playwright Inspector** to identify the correct selector:

```bash
npm run e2e:ui
```

Then refine `utility/e2e-test-runner/tests/helpers/auth.js` accordingly.

### Tests are flaky on map pages

Map tiles load asynchronously. Add a `waitForLoadState` or a `waitForResponse` call:

```javascript
await page.waitForLoadState('networkidle');
```

### How to debug a single failing test

```bash
npm run e2e -- utility/e2e-test-runner/tests/auth.spec.js --headed --debug
```

This opens the Playwright Inspector in step-through mode.
