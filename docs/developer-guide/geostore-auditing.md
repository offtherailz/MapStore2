# GeoStore Auditing

MapStore's back-end (GeoStore) includes an optional **auditing module** that writes a record for every request to the GeoStore REST API (`/rest/geostore/*`, see [GeoStore REST API](geostore-rest-api.md)) to files on disk. Each record contains information about the request (method, path, client, user) and about its result (status code, content type, timing). The format of the records is defined by [Apache FreeMarker](https://freemarker.apache.org/) templates, so the files can be shaped (XML, CSV, JSON lines, ...) for the tool that will consume them.

The module is **not included** in the official MapStore WAR: it has to be added at build time and then enabled with a configuration file.

## How it works

The module registers some [Apache CXF interceptors](https://cxf.apache.org/docs/interceptors.html) on the GeoStore REST services. When a request is completed (successfully or with an error) the collected information is put in an in-memory queue, and a background thread writes it to the current output file using the templates. This way writing the audit files does not slow down the requests.

!!! note
    The queue can hold up to 10000 records. If the writer cannot keep up and the queue is full, new records are discarded.

## Including the module in your build

### MapStore build

The module is added by the `auditing` Maven profile (defined in the GeoStore web application, `backend/geostore/src/web/app/pom.xml`). Pass it to the build script together with the other profiles you need:

```sh
./build.sh [version_identifier] auditing
# or, for example
./build.sh [version_identifier] printing,auditing
```

or, if you build the back-end only:

```sh
mvn clean install -Pauditing
```

The profile adds the `geostore-rest-auditing` library to the GeoStore web application, which is then included in `mapstore.war`.

<!-- TODO(review): confirm that `npm run be:start` (which runs `mvn clean install -Pprinting` and then `mvn cargo:run -f ./product/pom.xml`) cannot take extra profiles; for local development run `mvn clean install -Pprinting,auditing` followed by `mvn cargo:run -f ./product/pom.xml`, with GEOSTORE_AUDITING_CONF set as an environment variable of the shell. Not tested. -->

### MapStore project

A [MapStore project](mapstore-projects.md) takes the GeoStore libraries from `mapstore-webapp`, which does not include the module. Add the library as a dependency of the `web` module of the project (`web/pom.xml`). The version comes from MapStore's root `pom.xml`, imported by the project:

```xml
<dependency>
  <groupId>it.geosolutions.geostore</groupId>
  <artifactId>geostore-rest-auditing</artifactId>
</dependency>
```

The module's Spring context is loaded automatically, because the `web.xml` of MapStore and of the projects loads every `applicationContext.xml` found on the classpath (`classpath*:applicationContext.xml`).

<!-- TODO(review): confirm that geostore-rest-auditing is deployed to the GeoSolutions Maven repository with MapStore's version (CI.yml runs `mvn clean install deploy -f backend/pom.xml -Ppostgres`, which should include it, as it is a module of backend/geostore/src/modules/rest), and test the dependency in a project created from project/standard/templates. -->

## Configuration

The module looks for the path of its configuration file in the Java system property `GEOSTORE_AUDITING_CONF` or, if the system property is not set, in the environment variable with the same name. The value is a plain file system path (not a `file://` URL); use an absolute path.

For example, with Tomcat, in the `JAVA_OPTS` (or `CATALINA_OPTS`):

```sh
JAVA_OPTS="-DGEOSTORE_AUDITING_CONF=/etc/mapstore/datadir/auditing/auditing.properties [other opts]"
```

or as an environment variable:

```sh
export GEOSTORE_AUDITING_CONF=/etc/mapstore/datadir/auditing/auditing.properties
```

!!! note
    The file is not looked up in the [data directory](externalized-configuration.md#using-a-data-directory) nor in `mapstore-ovr.properties`: the property above is the only way to locate it. You can still keep the file (and the templates) inside your data directory, as in the example, to have all the configuration in one place.

If neither the property nor the environment variable is set, auditing is disabled and a warning is written to the log. If it is set but the file does not exist, the application fails to start.

The configuration file is a Java properties file. **All the properties are mandatory**: if one is missing the application fails to start, with an error naming the missing property.

| Property | Description |
|---|---|
| `auditing.enable` | `true` to enable auditing. Any other value disables it (the other properties must be present anyway). |
| `auditing.templates.directory` | Directory containing the templates `header.ftl`, `body.ftl` and `footer.ftl`. It must exist. |
| `auditing.output.directory` | Directory where the audit files are written. It is created if it does not exist. |
| `auditing.output.files.extension` | Extension of the audit files, e.g. `xml`. |
| `auditing.max.requests.per.file` | Number of records after which the current file is closed and a new one is started. |
| `auditing.templates.version` | Version number of the templates (an integer). Currently required but not used. |

Example:

```properties
auditing.enable=true
auditing.templates.directory=/etc/mapstore/datadir/auditing/templates
auditing.output.directory=/var/log/mapstore/auditing
auditing.templates.version=1
auditing.max.requests.per.file=100
auditing.output.files.extension=xml
```

!!! warning
    The configuration and the templates are read only when the application starts: restart MapStore to apply any change.

## Templates

The templates directory must contain three FreeMarker templates:

* `header.ftl`: written at the beginning of each output file;
* `body.ftl`: written once for each request;
* `footer.ftl`: written when an output file is closed.

The header and footer templates receive no variables. The body template receives the following variables (all values are strings):

| Variable | Description |
|---|---|
| `id` | Progressive number of the record in the current file, starting from `0` |
| `httpMethod` | HTTP method of the request |
| `path` | Path of the request <!-- TODO(review): built by CXF as context path + servlet path + path info, so in MapStore it should be the full path, e.g. `/mapstore/rest/geostore/users/user/100` (the module only strips a leading `/geostore/`, which matches the standalone GeoStore, not MapStore). Check on a running instance. --> |
| `basePath` | Base path of the GeoStore REST services <!-- TODO(review): check the actual value on a running instance --> |
| `queryString` | Query string of the request |
| `remoteAddr` | IP address of the client |
| `remoteHost` | Host name of the client (the IP address, unless the servlet container resolves host names) |
| `remoteUser` | User of the request as given by the servlet container, e.g. `User[id=2, name=admin, ...]` <!-- TODO(review): format taken from the wiki and from User.toString(); confirm --> |
| `userName` | Name of the authenticated user, e.g. `admin` (empty for anonymous requests) |
| `userRole` | Role of the authenticated user, e.g. `ADMIN` |
| `userGroups` | Comma-separated groups of the authenticated user, e.g. `everyone,admin` |
| `host` | Server name the request was sent to |
| `bodyAsString` | Body of the request <!-- TODO(review): AuditInfoExtractor.getPayload() returns inputStream.toString(), which is the body only in the unit test mock; with a real request it is probably not the body. Verify and either fix the code or drop this variable from the docs. --> |
| `failed` | `true` if the request failed; not defined otherwise |
| `errorMessage` | Error message, when the request failed |
| `responseStatus` | HTTP status code of the response |
| `responseContentType` | Content type of the response, e.g. `application/json` |
| `responseLength` | Length of the response in bytes <!-- TODO(review): read by casting the response stream to CachedOutputStream; check that it is filled in for successful responses --> |
| `startTime` | Time the request was received, in milliseconds since the epoch |
| `endTime` | Time the request was completed, in milliseconds since the epoch |
| `totalTime` | Time spent processing the request, in milliseconds |

Variables can be missing or empty depending on the request, so use FreeMarker's default operator (`${name!""}`) or `??` tests.

The following templates produce an XML file with all the available information.

`header.ftl`:

```xml
<?xml version="1.0" encoding="UTF-8" ?>
<Requests>
```

`body.ftl`:

```text
<#escape x as x?xml>
<Request id="${id!""}">
   <HttpMethod>${httpMethod!""}</HttpMethod>
   <Path>${path!""}</Path>
   <BasePath>${basePath!""}</BasePath>
   <QueryString>${queryString!""}</QueryString>
   <RemoteAddr>${remoteAddr!""}</RemoteAddr>
   <RemoteHost>${remoteHost!""}</RemoteHost>
   <RemoteUser>${remoteUser!""}</RemoteUser>
   <UserName>${userName!""}</UserName>
   <UserRole>${userRole!""}</UserRole>
   <UserGroups>${userGroups!""}</UserGroups>
   <Host>${host!""}</Host>
   <#if bodyAsString??>
   <Body>${bodyAsString}</Body>
   </#if>
   <#if failed??>
   <Failed>true</Failed>
   <ErrorMessage>${errorMessage!""}</ErrorMessage>
   <#else>
   <Failed>false</Failed>
   </#if>
   <ResponseStatus>${responseStatus!""}</ResponseStatus>
   <ResponseContentType>${responseContentType!""}</ResponseContentType>
   <ResponseLength>${responseLength!""}</ResponseLength>
   <StartTime>${(startTime?number?number_to_datetime?iso_utc_ms)!""}</StartTime>
   <EndTime>${(endTime?number?number_to_datetime?iso_utc_ms)!""}</EndTime>
   <TotalTime>${totalTime!""}</TotalTime>
</Request>
</#escape>
```

`footer.ftl`:

```xml
</Requests>
```

## Output files

The records are written to `audit-geostore.<extension>` in the output directory. The current file is closed (the footer is written) and renamed to `audit-geostore-<yyyyMMdd>-<index>.<extension>` when:

* it reaches `auditing.max.requests.per.file` records;
* the application starts and finds an `audit-geostore.<extension>` file left by a previous run.

`<yyyyMMdd>` is the date the file is renamed and `<index>` is a progressive number, starting from `1` for each date. Files are not renamed at the end of the day. For example:

```text
audit-geostore-20240113-1.xml
audit-geostore-20240113-2.xml
audit-geostore-20240114-1.xml
audit-geostore.xml
```

!!! note
    Records are buffered before being written, so the last records may not be visible in the current file immediately. The footer is written only when the file is renamed or when the Java virtual machine shuts down: until then, and if the application is redeployed without stopping the servlet container, the current file is not complete (for example, it is not a well-formed XML document).
