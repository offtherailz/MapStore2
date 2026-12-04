/**
 * Environment contract for the E2E suites.
 *
 * Everything environment specific is injected through variables, so the same
 * suites run against a local Docker stack, a QA server or a customer instance.
 * No spec may hardcode a host, a credential or a remote service URL.
 */

/** Feature gates a suite can require through `hasFeature`. */
const KNOWN_FEATURES = [
    'ldap',                  // LDAP user store (WAR built with -Pldap)
    'oidc',                  // OpenID Connect provider configured (Keycloak sample)
    'oidcSessionCookie',     // that provider keeps refresh_token as a session cookie on rest/geostore
    'geoserverIntegration',  // a GeoServer is reachable and preconfigured in the catalog
    'geoserverDb',           // that GeoServer publishes the PostGIS fixture layer
    'geofence',              // that GeoServer has GeoFence, for the Rules Manager
    'sampleFiles',           // the files of profiles/geoserver/www are served at /e2e-www/
    'vectorAttributeTable',  // attribute table of vector layers (not in every version)
    'extensions',            // the data directory is writable: extensions can be installed
    'cesium',                // 3D viewer available
    'printing',              // printing module deployed
    'mobile'                 // run the mobile-viewport variants
];

/**
 * Defects of MapStore that only some versions have. A test of the affected behaviour is
 * expected to fail (`test.fail`) when E2E_KNOWN_ISSUES lists the issue, and to pass
 * otherwise, so the same suites run on a version with the defect and on one without.
 */
const KNOWN_ISSUES = [
    'widgetMaximize',     // #12984: maximizing a widget on a map crashes the application
    'searchAfterSaveAs'   // a search result does not zoom the map right after Save as
];

function parseList(value) {
    return (value ?? '')
        .split(',')
        .map((entry) => entry.trim())
        .filter(Boolean);
}

function parseJsonRecord(value) {
    if (!value) {
        return {};
    }

    try {
        const parsed = JSON.parse(value);
        return typeof parsed === 'object' && parsed ? parsed : {};
    } catch {
        return {};
    }
}

// E2E_EXTRA_FEATURES adds to the features of the environment, e.g. the ones of a version.
const listedFeatures = [...parseList(process.env.E2E_FEATURES), ...parseList(process.env.E2E_EXTRA_FEATURES)].reduce(
    (features, feature) => ({ ...features, [feature]: true }),
    {}
);

// No default password: MapStore no longer ships admin/admin, the administrator
// password is the one the instance was initialized with (INITIAL_ADMIN_PASSWORD).
const admin = {
    username: process.env.MS_USER ?? 'admin',
    password: process.env.MS_PASSWORD ?? '',
    role: 'ADMIN'
};

const standardUser = {
    username: process.env.MS_USER_STANDARD ?? '',
    password: process.env.MS_PASSWORD_STANDARD ?? '',
    role: 'USER'
};

/**
 * Named identities, so specs refer to a role ("ldapUser") instead of raw
 * credentials. `admin` and `standardUser` are always defined; profile specific
 * ones come from E2E_IDENTITIES_JSON, for example:
 *
 *   {"ldapUser":{"username":"ldapuser","password":"…","role":"USER"}}
 *
 * An identity may declare a `provider` when login goes through an external
 * identity provider button instead of the basic login form.
 */
const identities = {
    admin,
    standardUser,
    ...parseJsonRecord(process.env.E2E_IDENTITIES_JSON)
};

const environment = {
    name: process.env.E2E_ENV ?? 'local',
    baseURL: process.env.BASE_URL ?? 'http://localhost:8081/',
    admin,
    user: standardUser,
    identities,
    features: listedFeatures,
    services: parseJsonRecord(process.env.E2E_SERVICES_JSON),
    resources: parseJsonRecord(process.env.E2E_RESOURCES_JSON)
};

const config = {
    baseURL: environment.baseURL,
    adminUser: environment.admin.username,
    adminPassword: environment.admin.password,
    // Former default password of the administrator. Set only by the Docker runner
    // for disposable stacks built from versions that still seeded admin/admin.
    legacyAdminPassword: process.env.E2E_LEGACY_ADMIN_PASSWORD ?? ''
};

function hasKnownIssue(name) {
    return parseList(process.env.E2E_KNOWN_ISSUES).includes(name);
}

function hasFeature(name) {
    return Boolean(environment.features[name]);
}

/**
 * @param {string} name identity name, see `identities`
 * @returns {{username: string, password: string, role?: string, provider?: string}|undefined}
 */
function getIdentity(name) {
    const identity = environment.identities[name];

    return identity && identity.username ? identity : undefined;
}

function getServiceUrl(name) {
    return environment.services[name] ?? '';
}

function getResource(name) {
    return environment.resources[name] ?? '';
}

export {
    KNOWN_FEATURES,
    KNOWN_ISSUES,
    hasKnownIssue,
    environment,
    config,
    hasFeature,
    getIdentity,
    getServiceUrl,
    getResource
};
