# Folders structure

This is the overall framework folder structure:

```txt
+-- package.json
+-- pom.xml
+-- build.sh
+-- .editorconfig
+-- Dockerfile
+-- ...
+-- build       (build related files)
    +-- karma.conf.*.js
    +-- tests.webpack.js
    +-- webpack.config.js
    +-- prod-webpack.config.js
    +-- docma-config.json
    +-- testConfig.json
    +-- ...
+-- backend     (java backend modules)
    +-- pom.xml
    +-- geostore  (GeoStore: storage of resources, users, groups and permissions)
    +-- proxy     (HTTP proxy)
    +-- services  (MapStore backend services)
    +-- web       (MapStore backend web application)
    +-- printing  (printing module bundle, built only with -Dprintingbundle)
+-- translations (i18n localization files)
    |  +-- data.en-US.json
+-- utility (general utility scripts and functions)
    |  +-- eslint
    |  +-- build
    |  +-- projects
    |  +-- translations
+-- web         (frontend module)
    +-- client
    |   +-- index.html (demo application home page)
        +-- plugins (ReactJS smart components with required reducers)
        +-- components (ReactJS dumb components)
        |   +-- category
        |   |   +-- <component>.jsx (ReactJS component)
        |   |   +-- ...
        |   |   +-- __tests__       (unit tests folder)
        |   |       +-- <component>-test.jsx
        |   +-- ...
        +-- actions    (Redux actions)
        +-- configs    (JSON config files like localConfig.json, pluginsConfig.json, new.json, newgeostory.json, etc)
        +-- epics      (redux-observable epics)
        +-- reducers   (Redux reducers)
        +-- stores     (Redux stores)
           ...
           product (the MapStore main application)
            +...

```

## Backend modules

The backend is a Maven multi-module project, built from the root `pom.xml` (see [Building and deploying](building-and-deploying.md)).

| Folder | Artifact | Content |
|---|---|---|
| `backend/geostore/src/core/model` | `geostore-model` | Entities (resources, categories, users, groups, permissions, ...) |
| `backend/geostore/src/core/persistence` | `geostore-persistence` | Data access (JPA/Hibernate), data source configuration |
| `backend/geostore/src/core/security` | `geostore-security` | Password encoding, LDAP and user/authority mapping utilities |
| `backend/geostore/src/core/services-api` | `geostore-services-api` | Service interfaces |
| `backend/geostore/src/core/services-impl` | `geostore-services-impl` | Service implementations |
| `backend/geostore/src/modules/rest/api` | `geostore-rest-api` | REST API interfaces (see [GeoStore REST API](geostore-rest-api.md)) |
| `backend/geostore/src/modules/rest/impl` | `geostore-rest-impl` | REST services and authentication |
| `backend/geostore/src/modules/rest/extjs` | `geostore-rest-extjs` | Search services used by the MapStore client (`/extjs`) |
| `backend/geostore/src/modules/rest/auditing` | `geostore-rest-auditing` | Optional auditing of the REST requests |
| `backend/geostore/src/modules/rest/test` | `geostore-rest-test` | REST integration tests |
| `backend/geostore/src/web/app` | `geostore-webapp` | GeoStore web application (WAR) |
| `backend/proxy` | `http_proxy` | HTTP proxy web application (WAR) |
| `backend/services` | `mapstore-services` | MapStore backend services (configuration, extensions, ...) |
| `backend/web` | `mapstore-webapp` | MapStore backend WAR: the classes and resources of `geostore-webapp`, `http_proxy` and MapStore, without libraries. Its POM lists the libraries |
| `backend/printing` | `mapstore-print` | Printing extension bundle (`printingbundle` profile) |
| `product` | `mapstore-product` | The final `mapstore.war`: `mapstore-webapp` overlaid, its libraries as dependencies, the default configuration and the front-end. A MapStore project is assembled the same way |

<!-- TODO(review): the one-line descriptions of core/security and services were inferred from package names; check them. -->
