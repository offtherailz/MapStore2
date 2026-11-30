# Threat model

The scanner reads this file before it starts. It covers MapStore on the `master` branch, including GeoStore
(`backend/geostore`) and the HTTP Proxy (`backend/proxy`), which are part of this repository and released
with MapStore. Our disclosure policy is in [SECURITY.md](../SECURITY.md).

## What this project does and where untrusted input enters

MapStore is a WebGIS framework: a React/Redux single page application (`web/client/`) and a Java 17
web application (`backend/`, packaged by `product/` as `mapstore.war`). The web application contains:

- MapStore's own services (`backend/services`, `backend/web`): configuration, assets, extensions, printing.
- **GeoStore** (`backend/geostore`, GPL-3.0): storage of maps, dashboards, stories, contexts, users, groups and
  permissions, with a REST API (Spring, Spring Security, Apache CXF JAX-RS, JPA/Hibernate) exposed at
  `/mapstore/rest/geostore/*`. It is also published as a standalone webapp (`geostore-webapp`, at
  `/geostore/rest/*`).
- The **HTTP Proxy** (`backend/proxy`, GPL-3.0): a servlet (`it.geosolutions.httpproxy.HTTPProxy`) mapped at
  `/proxy/*`, called as `/proxy/?url=<target>`, that forwards browser requests to remote OGC services
  (WMS, WFS, WCS, CSW, ...) to work around CORS. It is also published as a standalone war and fat jar
  (`-Pdocker`).

Public instances serve anonymous visitors; logged-in users create and share content; administrators configure
contexts, extensions and users. The REST API and the proxy are usually reachable from the Internet, the proxy
without authentication.

Untrusted input:

- **URLs a victim opens**: the hash routes (`#/viewer/<id>`, `#/context/...`, `#/dashboard/...`,
  `#/geostory/...`), query parameters (`map=`, `config=`, `center`, `zoom`, `bbox`, `actions`, `featureinfo`,
  `addLayers`, ...), permalinks and shared links, the embedded pages (`embedded.html`,
  `dashboard-embedded.html`, `geostory-embedded.html`, `api.html`) and the `/rest/config/setParams` POST
  handler that redirects into the application.
- **Content saved by other users** in GeoStore and rendered for the viewer: map configurations, layer
  options, feature info templates, dashboard widgets (text, charts, tables), GeoStory sections (rich text,
  media, embedded web pages), context configurations, resource names, descriptions, attributes, comments.
- **Responses of remote services** the user or a shared map points to: WMS/WMTS/WFS/CSW capabilities and
  GetFeatureInfo (HTML, text, JSON), feature attributes, catalog records, vector files (GeoJSON, KML, KMZ,
  Shapefile), 3D tilesets, and anything fetched through `/proxy/`.
- **Uploaded files**: vector and map imports in the browser; extension zip archives uploaded by
  administrators (`/rest/config/uploadPlugin`).
- **Anonymous HTTP requests** to the backend: `/configs/*`, `/rest/config/load/*`, `/rest/config/loadasset/*`,
  `/extensions/*`, `/proxy/*`, `/pdf/*` (MapFish Print), `/rest/geostore/*` (some GeoStore endpoints accept
  `ROLE_ANONYMOUS`: public resources, session lookups, misc search).
- **Authenticated GeoStore users** (`USER` role), who control every request body, path and query parameter:
  resource and attribute payloads, stored data, search filters (`SearchFilter` XML/JSON), sort fields,
  pagination, permission (security rule) updates on resources they own.
- **Authentication material**: HTTP Basic credentials, session tokens (`/session`), access and refresh tokens,
  bearer tokens validated against an OAuth2/OIDC provider, LDAP answers, and pre-authentication headers
  when header-based authentication is configured; the **responses of identity providers** (OIDC discovery,
  JWKS, token and userinfo responses).
- **Everything the proxy handles**: the whole incoming request (the `url` parameter, path, query string,
  method, headers including `Host`, `Cookie`, `Authorization`, and the body); the remote server's response
  (status, headers such as `Location`, `Content-Type`, `Set-Cookie`, `Content-Disposition`, and body), which
  the attacker may control by choosing the target and which is served back under the MapStore origin; DNS
  answers for the target host name.

Trusted: the data directory (`datadir.location`) and its JSON/properties overrides, `localConfig.json`
and its patches, the deployed extensions (after upload), the Spring configuration
(`applicationContext*.xml`, `geostore-datasource-ovr.properties`, the `*-ovr.properties` override files),
`proxy.properties` (path from the `proxy.properties` init parameter or `PROXY_PROP_PATH`), the database, the
environment (`INITIAL_ADMIN_PASSWORD`), JVM system properties such as `http.proxyHost`, the servlet container
and the reverse proxy in front of the application for the headers it is documented to set.

### Roles and trust

- **ADMIN** is trusted: it manages users, groups, categories, IP ranges, contexts, extensions, backups and
  diagnostics. An admin-only issue matters only if it reaches the host (code execution, file read/write outside
  the allowed roots) or other administrators' credentials, the stored password hashes and secrets.
- **USER** must stay within the permissions of the resources: read only what a security rule lets it read
  (its own rules, its groups' rules, the `everyone` group), write only what it can write, and never change
  users, groups, roles or other users' rules.
- **GUEST / anonymous** reaches only resources published to `everyone`, the endpoints that allow it, and the
  proxy.
- IP range rules (`RESTIPRangeService`) grant group permissions by client address.

### Security goals

1. **No script execution from data.** Content from other users, remote services, files and URL parameters
   must not run script in the MapStore origin. MapStore sanitizes HTML (`utils/HtmlSanitizer.js`), restricts
   template expressions (`utils/TemplateUtils.js`) and URLs in links (`utils/URLUtils.js`). Bypasses of these,
   and rendering paths that skip them (`dangerouslySetInnerHTML`, `innerHTML`, `href`/`src` with `javascript:`
   or `data:`, iframes, OpenLayers/Leaflet/Cesium popups and labels, Markdown) are in scope.
2. **Credential containment.** Credentials MapStore adds to requests (GeoStore session and access tokens,
   `authenticationRules` in `SecurityUtils.js`: bearer, basic, `authkey`) must go only to the services the
   rules target.
3. **No open redirect or navigation hijack** from URL parameters, `setParams` `page`, login/logout flows, or
   the proxy's own redirects (`Location` built from the servlet path).
4. **Backend paths stay inside their roots.** `/configs/*`, `/rest/config/load*` and `/extensions/*` serve only
   allowed files from the data directory or the webapp; extension upload and uninstall are ADMIN only and
   must not write outside the extensions folder (zip slip, JSP or server-side files).
5. **Printing.** `/pdf/*` (MapFish Print) must not read local files or reach destinations the configuration
   forbids.
6. **GeoStore authorization and authentication.** Every service that loads a resource, or data related to it,
   by id applies the permission checks; authentication (session tokens, OAuth2/OIDC, LDAP, header
   pre-authentication) logs a user only into their own account; search filters, sort fields and attribute
   names cannot inject into queries.
7. **Proxy destination control.** The proxy reaches only the destinations the configuration allows. By default
   it refuses non-public addresses (loopback, private, link-local, cloud metadata, ...) unless they are in
   `allowedPrivateHosts` / `allowedPrivateNetworks`, and it applies `hostnameWhitelist` when set. Bypasses
   through redirects, DNS rebinding, alternative IP notations, IPv6 forms, userinfo, encoded characters or
   the outbound JVM proxy are in scope. Method, request type (`reqtypeWhitelist.*`) and MIME type checks
   (`MethodsChecker`, `RequestTypeChecker`, `MimeTypeChecker`, `HostChecker`, `HostNameChecker`) cannot be
   bypassed.
8. **Proxy response and cookie isolation.** A proxied response must not run script in the MapStore origin:
   responses carry a sandboxing `Content-Security-Policy` and `nosniff`; ways around this (header injection,
   response splitting, a content type or disposition that escapes the sandbox) are in scope. The browser's
   cookies are not forwarded (default request header blacklist: `Cookie`); the remote server cannot set or
   clear state on the MapStore origin (default response header blacklist: `Set-Cookie`, `Set-Cookie2`,
   `Clear-Site-Data`, `Strict-Transport-Security`). One HTTP client serves all users, so nothing set by one
   user's target may be replayed for another user. Connection pool limits, timeouts and stream sizes
   (`max_total_connections`, `timeout`, `defaultStreamByteSize`) hold under hostile targets.

## Components that matter most / least

Highest priority:

- Frontend: `web/client/utils/` (`HtmlSanitizer.js`, `TemplateUtils.js`, `URLUtils.js`, `SecurityUtils.js`,
  `PrintUtils.js`), `web/client/libs/ajax.js` (proxy and authentication interceptors),
  `web/client/api/` (service clients that parse remote responses).
- Plugins that render remote or user HTML: Identify/feature info, GeoStory, Dashboard text widgets,
  Details/resource descriptions, Catalog, TOC layer metadata, Annotations, Share/Permalink, Map import.
- URL handling: `web/client/epics/queryparams.js`, `utils/QueryParamsUtils.js`, the routers in
  `web/client/product/`.
- MapStore backend: `backend/services/src/main/java/it/geosolutions/mapstore/controllers/` (configs, assets,
  extensions, `SetParamsController`, `UploadPluginController`), `backend/web/src/main/webapp/WEB-INF/web.xml`
  and the Spring configuration in `backend/web/src/main/resources/` (with the GeoStore security context it
  loads).
- GeoStore (`backend/geostore/src/`):
  1. Authorization in the service layer: `modules/rest/impl/.../services/rest/impl/` and the permission checks
     in `core/services-impl`.
  2. Authentication: `services/rest/security/` (session tokens, `TokenAuthenticationCache`, the header and
     pre-auth filters, LDAP, `FormerDefaultPasswordCheck`) and `services/rest/security/oauth2/` (OAuth2/OIDC
     login, callback, state, bearer token validation, group and role sync).
  3. Persistence and search: `core/persistence` (DAOs, search filters turned into queries).
  4. Password storage in `core/security/.../password`.
- HTTP Proxy (`backend/proxy/src/main/java/it/geosolutions/httpproxy/`): `HTTPProxy.java` (request handling,
  header copy, redirects, response writing), `PrivateAddressDnsResolver.java`, `HostChecker.java`,
  `HostNameChecker.java`, `Utils.java`, `ProxyConfig.java` (parsing of the lists).

Lower priority: the GeoStore auditing module (`backend/geostore/src/modules/rest/auditing`),
`backend/geostore/src/modules/rest/extjs` (legacy UI endpoints, still deployed and in scope), the GeoStore
backup service (admin only), the proxy's standalone launcher (`Main.java`), `ProxyInfo`, logging.

Out of scope: `docs/`, `utility/`, `build/`, `binary/`, test resources, `*-test.js(x)` files and `src/test/`
directories, the `.github/` workflows, and in `backend/geostore` the `qa/`, `doc/`, `LDAP/` sample data and
`geoserver/` integration samples.

`project/` holds the templates a new downstream project is created from. They are meant to reproduce the
product (`product/`, `backend/web/`): report them only where they are not aligned with it, for example a
template that lacks a protection the product configuration has.

Working rules: a test that asserts a behaviour marks it as deliberate. Read the code and probe the running
instance: some defects (URL parsing, redirects, encoded paths, header handling by the container) only show
up by sending requests, so use the instance to explore as well as to confirm. Once a root cause has a
reproducer and a patch, write it up rather than listing variants.

## How to exercise it

- Frontend tests (Karma + headless Chromium, `CHROME_BIN` is set): `npm test` runs all of them and is slow
  on two CPUs. To run a subset, change the regular expression in `build/tests-firefox.webpack.js` (the file
  `npm test` loads, despite its name) so that it matches only the test files you need, for example
  `/utils\/__tests__\/.*-test\.jsx?$/` for the tests of `web/client/utils/`, and run `npm test`.
- Backend tests, MapStore, GeoStore (with H2) and the proxy: `mvn -o test -Pprinting` from `/src`. One
  module only, for example GeoStore's REST services: `mvn -o test -Pprinting -pl backend/geostore/src/modules/rest/impl`.
- Running instance, offline:
  `INITIAL_ADMIN_PASSWORD=<password> CATALINA_OPTS=-XX:-UseBASE64Intrinsics /opt/tomcat/bin/catalina.sh run`, then
  `http://localhost:8080/mapstore/`. The application loads OpenStreetMap tiles and other remote services by
  default; without network those requests fail, which does not affect the security checks.
  - GeoStore's REST API is at `http://localhost:8080/mapstore/rest/geostore/` (for example
    `curl -u admin:<password> .../rest/geostore/users/user/details`). Create a `USER` account and a second one
    through `/mapstore/rest/geostore/users` as admin to test content shared between users and cross-user
    access. The legacy password `admin` is refused by design.
  - The proxy is at `http://localhost:8080/mapstore/proxy/?url=http://<target>/...`; its configuration is
    `/opt/tomcat/webapps/mapstore/WEB-INF/classes/proxy.properties`. Loopback targets are refused by default,
    which is the behavior to test.
  - A small local service (`python3 -m http.server`) can play the remote WMS/WFS server or the proxy target.
- The documentation is in `docs/`; its index is the `nav` section of `mkdocs.yml` at the repository root.

## How we rate severity

Rate against a default deployment. Name the role the attacker starts with and what they gain.

- **Critical**: unauthenticated code execution on the server; script execution in the MapStore origin that
  needs no user interaction beyond opening a MapStore link and that leads to an admin account takeover;
  unauthenticated full read or write of other users' private resources or stored data; authentication bypass
  to any account; anonymous or `USER` promotion to `ADMIN`; unauthenticated request through the proxy to a
  non-public or explicitly denied destination with the response readable by the attacker (full-read SSRF,
  e.g. cloud metadata).
- **High**: stored XSS from content a `USER` can save and others open (maps, dashboards, stories, contexts);
  reflected or DOM XSS through a MapStore link; script execution in the MapStore origin through a proxied
  response despite the sandboxing headers; leak of session tokens, stored credentials or the MapStore origin's
  cookies to a third party; path traversal reading files outside the allowed roots; zip slip in extension
  upload; a `USER` reading or modifying another user's private resources, stored data, attributes or
  permissions; injection in queries (SQL/HQL/JPQL) reachable by a `USER`; OIDC/OAuth2 flaws that log a user
  into another account (missing state/nonce binding, token confusion, cache shared across users or
  providers); blind SSRF bypassing the proxy's default destination checks.
- **Medium**: XSS that needs the victim to add an attacker's service or file themselves (catalog URL,
  imported file) or to click inside the map after opening it; open redirect; content injection without
  script execution; SSRF through printing to public hosts only; bypass of the proxy's `hostnameWhitelist`,
  method or request type filters toward public hosts; a remote server able to set cookies on the MapStore
  origin; denial of service of the proxy by a single client with little traffic; disclosure of private
  GeoStore metadata (names, descriptions, attributes, owner) without the data; user enumeration or disclosure
  of user attributes beyond what the API already exposes to users; session tokens that survive logout or
  password change; stored content that the API returns with a type a browser would execute.
- **Low**: missing hardening headers that the default deployment sets elsewhere, information disclosure
  without impact (versions, stack traces, verbose errors), self-XSS, issues that need a non-default
  configuration the documentation warns against.
- A script blocked by the deployed Content Security Policy still counts if the payload reaches an
  executable sink, but at one level lower.
- Admin-only issues (localConfig, context or extension content written by an administrator, GeoStore
  administration) are not findings unless they reach the server host, other administrators' credentials or
  the stored password hashes and secrets.
- Behavior a documented configuration enables is not a finding unless the code applies it wrongly: GeoStore
  header authentication trusting a header, public resources, a provider's group sync rules; in the proxy
  `allowPrivateDestinations = true`, a private host in `allowedPrivateHosts`, `checkResponseContentType = false`,
  a destination reached through a JVM outbound proxy when `allowForwardProxy = true` and the name does not
  resolve locally.

## Anything to leave alone

- Dependabot and CodeQL already scan this project: do not report dependency CVEs or plain CodeQL patterns
  unless you show they are reachable and exploitable. Focus on logic flaws: authorization, permission checks,
  sanitizer bypasses, credential and token handling, path handling, host and port checks, redirects, header
  and credential forwarding.
- Do not report the fact that the proxy is unauthenticated: that is the design. Report what it lets an
  anonymous caller reach.
- Generic DoS by volume of requests and missing rate limiting on login.
- Findings only in tests, docs, examples or build scripts.
