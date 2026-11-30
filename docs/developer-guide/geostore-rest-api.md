# GeoStore REST API

MapStore stores its content (maps, dashboards, stories, contexts, ...), users, groups and permissions in [GeoStore](https://github.com/geosolutions-it/MapStore2/tree/master/backend/geostore), which is part of the MapStore backend (`backend/geostore`). GeoStore exposes a REST API, used by the MapStore client and available to any other application that needs to read or manage MapStore content.

This page describes the API as deployed in MapStore. The source of truth is the code: the JAX-RS interfaces in `backend/geostore/src/modules/rest/api/src/main/java/it/geosolutions/geostore/services/rest/` and their registration in `backend/geostore/src/modules/rest/impl/src/main/resources/applicationContext.xml`.

## General information

### Base URL

The API is available under `rest/geostore` in the MapStore web application, for example:

```text
http://localhost:8080/mapstore/rest/geostore
```

The examples on this page use the shell variables `B` for the base URL, `ADMIN` for the credentials of an administrator and `USR` for those of a normal user:

```sh
B=http://localhost:8080/mapstore/rest/geostore
ADMIN='<admin-user>:<admin-password>'
USR='<user>:<password>'
```

!!! note
    MapStore has no default credentials: the `admin` password is set at the first start, see [Initial Administrator Password](initial-admin-password.md#initial-administrator-password). The former sample passwords (`admin`/`admin`, `user`/`user`, ...) are refused, both at login and when a password is set.

The API is grouped in services, each one under its own path:

| Path | Content |
|---|---|
| `/resources` | Resources (maps, dashboards, stories, ...), their attributes, permissions and tags |
| `/data` | The data (configuration) stored with each resource |
| `/categories` | Categories of resources |
| `/users` | Users and the favorites of the current user |
| `/usergroups` | Groups of users |
| `/ipranges` | IP ranges, used in permissions |
| `/misc` | Access to resources by category and name, administration utilities |
| `/session` | Login, token refresh and logout |
| `/openid` | Login with OpenID Connect / OAuth2 identity providers |
| `/extjs` | Search services used by the MapStore client |
| `/backup` | Export and import of the resources (administrators only) |
| `/diagnostics` | Logging levels of the security components (administrators only) |

### Formats

Most services produce XML (`text/xml`) or JSON (`application/json`), according to the `Accept` header of the request. Many services accept only XML request bodies: the tables below give the accepted content types, and a request with an unsupported `Content-Type` is answered with `415`.

Services that create an object return its `id` as plain text.

JSON documents are produced from the same model as the XML ones, with these rules:

- the root element is kept: `{"Resource": {...}}`, `{"User": {...}}`, `{"sessionToken": {...}}`;
- a list with a single element is serialized as an object, not as an array, and an empty list as an empty string. For example `{"CategoryList": {"Category": {"id": 1, "name": "MAP"}}}` with one category, `{"CategoryList": {"Category": [{...}, {...}]}}` with two. Clients should accept both forms;
- XML attributes get a `@` prefix, for example the type of a resource attribute: `{"@type": "STRING", "name": "owner", "value": "jdoe"}`;
- values that look like numbers or booleans are written as JSON numbers or booleans;
- dates use the `xsd:dateTime` format, for example `2026-11-30T10:15:00+01:00`.

### Errors

| Status | Meaning |
|---|---|
| `400` | Bad request: missing or invalid parameters or body |
| `401` | Authentication failed (wrong credentials, expired token) |
| `403` | The authenticated user (or an anonymous user) has not the role or the permission needed |
| `404` | The object does not exist |
| `409` | Conflict, for example a resource or tag with the same name |
| `500` | Internal error |

The body of an error response, when present, is a plain text message.

### Paging

The services that return lists accept the query parameters `page` and `entries`:

- `entries` is the number of items per page;
- `page` is the index of the page, starting from `0`;
- they must be used together (otherwise the response is `400`), or not at all to get the whole list.

The `/extjs` services use `start` (index of the first item) and `limit` (number of items) instead.

### Name filters

In the `{nameLike}` path parameters of `/resources`, `/categories`, `/users` and `/extjs`, `*` is a wildcard: `count/*map*` counts all the names containing `map`. The match is case insensitive. Without `*` the name must match exactly (case insensitive).

The `nameLike` query parameter of `GET /usergroups` and the values of the search filters use the SQL wildcard `%` instead.

## Authentication and authorization

### Roles

Each service requires one of these roles:

- `ADMIN`: administrators, who can do everything;
- `USER`: authenticated users;
- anonymous: requests without credentials, handled as the `guest` user, member of the `everyone` group.

A request without the required role is answered with `403`.

On top of the roles, the access to each resource is controlled by its permissions (security rules): a user can read or write a resource only if a rule grants it to the user, to one of the user's groups (including `everyone`, for public resources) or to an IP range of the request. The user who creates a resource is granted read and write on it. Administrators can access every resource. See [Permissions](#permissions).

### HTTP Basic authentication

Every service accepts the credentials of a GeoStore user with HTTP Basic authentication:

```sh
curl -u "$USR" "$B/users/user/details"
```

### Session tokens

A client can log in once and then use a token:

1. log in with HTTP Basic authentication:

    ```sh
    curl -u "$USR" -X POST "$B/session/login"
    ```

    The response contains the tokens and their duration in seconds (24 hours by default):

    ```json
    {"sessionToken": {"access_token": "<access-token>", "refresh_token": "<refresh-token>", "expires": 86400, "token_type": "bearer"}}
    ```

2. send the access token in the `Authorization` header of the next requests:

    ```sh
    curl -H "Authorization: Bearer <access-token>" "$B/users/user/details"
    ```

3. before it expires, extend the session by posting the same document with the two tokens:

    ```sh
    curl -X POST -H 'Content-Type: application/json' \
      -d '{"sessionToken": {"access_token": "<access-token>", "refresh_token": "<refresh-token>"}}' \
      "$B/session/refreshToken"
    ```

4. log out:

    ```sh
    curl -X DELETE -H "Authorization: Bearer <access-token>" "$B/session/logout"
    ```

Sessions are kept in memory: they are lost when MapStore restarts. Their duration can be changed with the `restSessionService.sessionTimeout` property (seconds) in the `mapstore-ovr.properties` file of the [data directory](externalized-configuration.md#using-a-data-directory).

This is how the MapStore client works: it logs in with `POST /session/login` and adds the `Authorization: Bearer` header to the requests to `rest/geostore` (see `requestsConfigurationRules` in [Application Configuration](local-config.md#explanation-of-some-config-properties)).

### User attribute token

A user attribute named `UUID` can also be sent as a token, in the same `Authorization: Bearer <value>` header, if exactly one user has that value. The MapStore client adds this attribute to the users it creates. Unlike session tokens, it does not expire: treat it as a password.

The check is done by the `authenticationTokenProcessingFilter` bean (class `UserAttributeTokenAuthenticationFilter`) of `geostore-spring-security.xml`. Its properties can be changed, like those of any other bean, in the `mapstore-ovr.properties` file of the [data directory](externalized-configuration.md#using-a-data-directory):

| Property | Default | Description |
|---|---|---|
| `attributeName` | `UUID` | Name of the user attribute that holds the token |
| `tokenHeader` | `Authorization` | Header that carries the token |
| `tokenPrefix` | `Bearer` followed by a space | Prefix of the header value (compared ignoring case); headers without it are ignored |
| `cacheSize` | `1000` | Maximum number of tokens kept in memory |
| `cacheExpiration` | `60` | Seconds after which a cached token is checked again against the database |

```properties
authenticationTokenProcessingFilter.attributeName=UUID
authenticationTokenProcessingFilter.cacheExpiration=30
```

<!-- TODO(review): runtime test of the two properties above in mapstore-ovr.properties. -->

!!! note
    `tokenHeader` and `tokenPrefix` apply to this filter only: [session tokens](#session-tokens) are read by the `sessionTokenProcessingFilter` bean, which has the same properties and keeps `Authorization: Bearer`. The MapStore client sends its session token as `Authorization: Bearer`, so leave these defaults unless the user attribute token is used only by other clients.

#### Validating tokens with an external service

Instead of a user attribute, tokens can be validated by an external web service, with the `WebServiceTokenAuthenticationFilter` class. It calls a URL with the token and reads the user name from the response. To use it, replace the `authenticationTokenProcessingFilter` bean in `geostore-spring-security.xml` (`WEB-INF/classes` in the MapStore WAR, or `src/main/resources` in a [MapStore project](configuration-files.md#back-end-security-configuration-files)): the user attribute token is then no longer accepted.

```xml
<bean id="authenticationTokenProcessingFilter"
      class="it.geosolutions.geostore.services.rest.security.WebServiceTokenAuthenticationFilter">
    <!-- URL of the service; {token} is replaced by the token -->
    <constructor-arg value="https://auth.example.com/session/username/{token}"/>
    <!-- optional: regular expression whose first group is the user name -->
    <property name="searchUser" value="^.*?&quot;user&quot;\s*:\s*&quot;([^&quot;]+)&quot;.*$"/>
    <property name="connectTimeout" value="5"/>
    <property name="readTimeout" value="10"/>
</bean>
```

- The service must answer `200` with the user name, or with a document that contains it: `searchUser` is applied to the whole response, with line breaks removed, and its first group is the user name. Without `searchUser`, the whole response is the user name. Examples: `^\s*(.*)\s*$` (the trimmed text), `^.*?<username>(.*?)</username>.*$` (an XML element).
- `connectTimeout` and `readTimeout` are in seconds (defaults `5` and `10`).
- `tokenHeader`, `tokenPrefix`, `cacheSize` and `cacheExpiration` are the same as above.
- With `autoCreateUser` set to `true` (default `false`), users that do not exist are created, with role `USER`, no password and no groups. `enableAutoCreatedUsers` (default `true`) sets whether they are created enabled. A `userMapper` can fill their attributes from the response, for example a `it.geosolutions.geostore.core.security.JSONExpressionUserMapper` for JSON responses: it maps attribute names to [SpEL](https://docs.spring.io/spring-framework/reference/core/expressions.html) expressions evaluated on the parsed JSON. The response is passed to the mapper only when `searchUser` is set.

```xml
<bean id="authenticationTokenProcessingFilter"
      class="it.geosolutions.geostore.services.rest.security.WebServiceTokenAuthenticationFilter">
    <constructor-arg value="https://auth.example.com/session/{token}"/>
    <property name="searchUser" value="^.*?&quot;user&quot;\s*:\s*&quot;([^&quot;]+)&quot;.*$"/>
    <property name="autoCreateUser" value="true"/>
    <property name="userMapper">
        <bean class="it.geosolutions.geostore.core.security.JSONExpressionUserMapper">
            <constructor-arg>
                <map>
                    <entry key="email" value="email"/>
                </map>
            </constructor-arg>
        </bean>
    </property>
</bean>
```

!!! warning
    Use an `https` URL of a service you control: whoever answers it decides which user the request is authenticated as.

### OpenID Connect and OAuth2

When OpenID Connect is configured, users log in through the identity provider with the `/openid` services, and the access token of the identity provider can then be used as `Authorization: Bearer` token. See [OpenID Connect](integrations/users/openId.md#integration-with-openid-connect) for the configuration, and [/openid](#openid) for the services.

## Resources

A resource is any content saved by MapStore: a map, a dashboard, a story, a context, ... The kind of a resource is given by its category (`MAP`, `DASHBOARD`, `GEOSTORY`, `CONTEXT`, ...).

A resource has:

- `id`, `name` (unique), `description`, `metadata`, `creation` and `lastUpdate` dates, `creator` and `editor` (user names), `advertised` (whether it is listed in searches, `true` by default);
- a `category`;
- a list of attributes, each one with a `name`, a `value` and a `type`: `STRING`, `NUMBER` or `DATE`;
- its data: the configuration of the map, dashboard, ..., as a string, managed with the [/data](#data) services;
- permissions (security rules), see [Permissions](#permissions);
- tags, see [Tags](#tags).

### /resources

| Method | Path | Roles | Description |
|---|---|---|---|
| `GET` | `/resources` | anonymous, `USER`, `ADMIN` | List of the resources the user can read, sorted by name. Paging with `page` and `entries` |
| `POST` | `/resources` | `USER`, `ADMIN` | Creates a resource (XML body, see below). Returns its id |
| `GET` | `/resources/resource/{id}` | anonymous, `USER`, `ADMIN` | A resource, with its attributes and tags. With `?full=true` also its data |
| `PUT` | `/resources/resource/{id}` | `USER`, `ADMIN` | Updates a resource (XML body) |
| `DELETE` | `/resources/resource/{id}` | `USER`, `ADMIN` | Deletes a resource |
| `DELETE` | `/resources` | `ADMIN` | Deletes all the resources that match the [search filter](#search-filters) in the body |
| `GET` | `/resources/search/{nameLike}` | anonymous, `USER`, `ADMIN` | Resources the user can read whose name matches. Paging with `page` and `entries` |
| `POST` | `/resources/search/list` | anonymous, `USER`, `ADMIN` | Resources the user can read that match the [search filter](#search-filters) in the body. Paging with `page` and `entries`; `includeAttributes=true` and `includeData=true` add attributes and data |
| `POST` | `/resources/search` | anonymous, `USER`, `ADMIN` | Deprecated: like `/resources/search/list`, without paging |
| `GET` | `/resources/count/{nameLike}` | anonymous, `USER`, `ADMIN` | Number of resources whose name matches |

`GET /resources` and `GET /resources/search/{nameLike}` return short descriptions of the resources, with the flags `canEdit`, `canDelete` and `canCopy` computed for the user:

```json
{"ResourceList": {"Resource": [{"id": 10, "name": "my map", "description": "a map", "creation": "2026-11-30T10:15:00+01:00", "creator": "jdoe", "advertised": true, "canEdit": true, "canDelete": true, "canCopy": true}]}}
```

A resource is created with an XML document like this one. The category must exist, and it can be given by `name` or `id`:

```xml
<Resource>
  <name>my map</name>
  <description>a map</description>
  <metadata></metadata>
  <advertised>true</advertised>
  <category><name>MAP</name></category>
  <Attributes>
    <attribute><name>thumbnail</name><type>STRING</type><value>rest/geostore/data/12/raw?decode=datauri</value></attribute>
  </Attributes>
  <store><data><![CDATA[{"version": 2, "map": {}}]]></data></store>
</Resource>
```

```sh
curl -u "$USR" -X POST -H 'Content-Type: text/xml' -d @resource.xml "$B/resources"
```

The update (`PUT /resources/resource/{id}`) uses the same document, with these rules:

- `name`, `description` and `metadata` are changed only if present;
- attributes: without `<Attributes>` they are not changed, with an empty `<Attributes/>` they are all removed, otherwise they are replaced by the given list;
- `advertised` is always set, and it is `true` if missing: send `<advertised>false</advertised>` again to keep a resource unadvertised;
- the category cannot be changed (`400`);
- the data (`<store>`) is ignored: use [/data](#data).

`GET /resources/resource/{id}` returns the resource with its attributes and tags; here the attribute type is an XML attribute:

```xml
<Resource>
  <id>10</id>
  <name>my map</name>
  <description>a map</description>
  <advertised>true</advertised>
  <category><id>1</id><name>MAP</name></category>
  <creation>2026-11-30T10:15:00+01:00</creation>
  <lastUpdate>2026-11-30T10:15:00+01:00</lastUpdate>
  <creator>jdoe</creator>
  <editor>jdoe</editor>
  <Attributes>
    <attribute type="STRING"><name>thumbnail</name><value>rest/geostore/data/12/raw?decode=datauri</value></attribute>
  </Attributes>
  <tags><id>3</id><name>tag1</name><color>#ff0000</color><description>a tag</description></tags>
</Resource>
```

### Attributes

| Method | Path | Roles | Description |
|---|---|---|---|
| `GET` | `/resources/resource/{id}/attributes` | anonymous, `USER`, `ADMIN` | All the attributes of the resource |
| `GET` | `/resources/resource/{id}/attributes/{name}` | anonymous, `USER`, `ADMIN` | The value of an attribute, as plain text |
| `PUT` | `/resources/resource/{id}/attributes/` | anonymous, `USER`, `ADMIN` | Creates or updates an attribute, from a JSON body |
| `PUT` | `/resources/resource/{id}/attributes/{name}/{value}` | anonymous, `USER`, `ADMIN` | Creates (as `STRING`) or updates an attribute |
| `PUT` | `/resources/resource/{id}/attributes/{name}/{value}/{type}` | anonymous, `USER`, `ADMIN` | Creates (with the given type) or updates an attribute |

Reading requires the read permission on the resource, writing the write permission. When an existing attribute is updated, its type does not change.

```sh
curl -u "$USR" -X PUT -H 'Content-Type: application/json' \
  -d '{"restAttribute": {"name": "featured", "value": "true", "type": "STRING"}}' \
  "$B/resources/resource/10/attributes/"
```

Date values are written `yyyy-MM-dd'T'HH:mm:ss.SSSZ` in the resource document (for example `2026-11-30T10:15:00.000+0100`) and `yyyy-MM-dd HH:mm:ss.SSS` in the attribute services and in the search filters.

### Permissions

| Method | Path | Roles | Description |
|---|---|---|---|
| `GET` | `/resources/resource/{id}/permissions` | `USER`, `ADMIN` | Security rules of the resource |
| `POST` | `/resources/resource/{id}/permissions` | `USER`, `ADMIN` | Replaces the security rules of the resource (XML or JSON body) |

Both services can be used by administrators and by the owner of the resource (the user named in its `owner` attribute, if present, with write permission).

Each rule grants read (`canRead`) and/or write (`canWrite`) to a user, a group or an IP range, identified by their `id`. The `POST` replaces **all** the rules, those of the owner included: send them all.

```xml
<SecurityRuleList>
  <SecurityRule>
    <canRead>true</canRead><canWrite>true</canWrite>
    <user><id>5</id><name>jdoe</name></user>
  </SecurityRule>
  <SecurityRule>
    <canRead>true</canRead><canWrite>false</canWrite>
    <group><id>7</id><groupName>editors</groupName></group>
  </SecurityRule>
  <SecurityRule>
    <canRead>true</canRead><canWrite>false</canWrite>
    <ipRanges><ipRange><id>4</id></ipRange></ipRanges>
  </SecurityRule>
</SecurityRuleList>
```

```sh
curl -u "$USR" -X POST -H 'Content-Type: text/xml' -d @rules.xml "$B/resources/resource/10/permissions"
```

To make a resource public, grant read to the `everyone` group. To grant a group access to many resources at once, see `update_security_rules` in [/usergroups](#usergroups).

#### How permissions are evaluated

- Administrators can read and write every resource; the rules are not checked.
- For the other users, including the anonymous `guest`, the access is the **union** of the rules that apply to the request: the rules of the user, those of any group of the user (`everyone` included) and those of an IP range that contains the address of the request. A user can read if at least one of them has `canRead`, and write if at least one has `canWrite`. Rules only grant access: an IP range cannot restrict what a user or group rule allows.
- `canRead` and `canWrite` are independent: a rule with only `canWrite` does not give read access.
- The user who creates a resource gets a rule with read and write. It is an ordinary rule: the `POST` on the permissions replaces it too.
- In searches and lists, resources shared with a group of the user are returned only if they are `advertised`; they can still be read by id. <!-- TODO(review): check this for every search service. -->

For example, `jdoe` created `resource1`, `user1` is in `groupA`, `user2` in `groupB`, and `resource1` has these rules:

| Rule | `canRead` | `canWrite` |
|---|---|---|
| user `jdoe` (creator) | yes | yes |
| group `groupA` | no | yes |
| group `groupB` | yes | yes |
| IP range `10.0.0.0/8` | yes | no |

| Request | Read | Write |
|---|---|---|
| `jdoe` | yes | yes |
| `user1` | no | yes |
| `user1` from `10.1.2.3` | yes | yes |
| `user2` | yes | yes |
| any user or `guest` from `10.1.2.3` | yes | no |
| any other user or `guest` | no | no |
| an administrator | yes | yes |

<!-- TODO(review): verify the rows "user1" (W only) and "user1 from 10.1.2.3" against a running instance. -->

### Tags

| Method | Path | Roles | Description |
|---|---|---|---|
| `GET` | `/resources/tag` | anonymous, `USER`, `ADMIN` | List of tags, sorted by name. Paging with `page` and `entries`; filter with `nameLike` |
| `POST` | `/resources/tag` | `ADMIN` | Creates a tag (XML body). Returns its id |
| `GET` | `/resources/tag/{id}` | `USER`, `ADMIN` | A tag |
| `PUT` | `/resources/tag/{id}` | `ADMIN` | Updates a tag (XML body) |
| `DELETE` | `/resources/tag/{id}` | `ADMIN` | Deletes a tag |
| `POST` | `/resources/tag/{id}/resource/{resourceId}` | `USER`, `ADMIN` | Adds the tag to a resource (requires the write permission on it) |
| `DELETE` | `/resources/tag/{id}/resource/{resourceId}` | `USER`, `ADMIN` | Removes the tag from a resource |

```xml
<Tag><name>tag1</name><color>#ff0000</color><description>a tag</description></Tag>
```

Tag names are unique (`409`).

### Search filters

`POST /resources/search/list`, `POST /extjs/search/list` and `DELETE /resources` take a search filter as XML body. A filter is a tree of conditions, combined with `AND` and `OR`:

```xml
<AND>
  <FIELD><field>NAME</field><operator>ILIKE</operator><value>%map%</value></FIELD>
  <CATEGORY><name>MAP</name><operator>EQUAL_TO</operator></CATEGORY>
  <OR>
    <ATTRIBUTE><name>featured</name><operator>EQUAL_TO</operator><type>STRING</type><value>true</value></ATTRIBUTE>
    <TAG><operator>IN</operator><names>"tag a",tagb</names></TAG>
  </OR>
</AND>
```

| Condition | Elements | Operators |
|---|---|---|
| `FIELD` | `field`: `ID`, `NAME`, `DESCRIPTION`, `METADATA`, `CREATION`, `LASTUPDATE`, `CREATOR`, `EDITOR`; `operator`; `value` | all |
| `ATTRIBUTE` | `name`, `type` (`STRING`, `NUMBER`, `DATE`), `operator`, `value` | all |
| `CATEGORY` | `name`, `operator` | `EQUAL_TO`, `LIKE` |
| `GROUP` | `operator`, `names` (groups with a rule on the resource) | `EQUAL_TO`, `LIKE`, `ILIKE`, `IN` |
| `TAG` | `operator`, `names` | `EQUAL_TO`, `LIKE`, `ILIKE`, `IN` |

The operators are `EQUAL_TO`, `GREATER_THAN`, `GREATER_THAN_OR_EQUAL_TO`, `LESS_THAN`, `LESS_THAN_OR_EQUAL_TO`, `LIKE`, `ILIKE` (case insensitive), `IS_NULL`, `IS_NOT_NULL` and `IN`. `LIKE` and `ILIKE` use `%` as wildcard.

With `IN`, `names` is a comma separated list, where names containing commas or spaces can be quoted; `<operator>` must come before `<names>`.

A condition can be negated with `NOT`, only as root element of the filter, giving the type of the condition:

```xml
<NOT>
  <filter xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:type="fieldFilter">
    <field>NAME</field><operator>LIKE</operator><value>test%</value>
  </filter>
</NOT>
```

Example:

```sh
curl -u "$USR" -X POST -H 'Content-Type: text/xml' -H 'Accept: application/json' -d @filter.xml \
  "$B/resources/search/list?page=0&entries=10&includeAttributes=true"
```

## Data

The data of a resource is a string (usually JSON): the configuration of the map, dashboard, story, ... It is identified by the id of the resource.

### /data

| Method | Path | Roles | Description |
|---|---|---|---|
| `GET` | `/data/{id}` | anonymous, `USER`, `ADMIN` | The data, as text |
| `GET` | `/data/{id}/raw` | anonymous, `USER`, `ADMIN` | The data as stored, or decoded with `?decode=base64` or `?decode=datauri` |
| `PUT` | `/data/{id}` | `USER`, `ADMIN` | Creates or replaces the data with the body of the request (any text) |
| `DELETE` | `/data/{id}` | `USER`, `ADMIN` | Deletes the data |

Reading requires the read permission on the resource, writing the write permission.

`/data/{id}/raw?decode=datauri` returns an image stored as [data URI](https://developer.mozilla.org/en-US/docs/Web/URI/Reference/Schemes/data) (for example a thumbnail) as binary content, with its content type. The resources of the categories listed in the `publicRawCategories` property (by default `THUMBNAIL`) can be read with this service without permission.

```sh
curl -u "$USR" -X PUT -H 'Content-Type: application/json' --data-binary @map.json "$B/data/10"
```

## Categories

### /categories

| Method | Path | Roles | Description |
|---|---|---|---|
| `GET` | `/categories` | anonymous, `USER`, `ADMIN` | List of categories, sorted by name. Paging with `page` and `entries` |
| `POST` | `/categories` | `ADMIN` | Creates a category (XML body). Returns its id |
| `GET` | `/categories/category/{id}` | anonymous, `USER`, `ADMIN` | A category |
| `DELETE` | `/categories/category/{id}` | `ADMIN` | Deletes a category |
| `GET` | `/categories/count/{nameLike}` | anonymous, `USER`, `ADMIN` | Number of categories whose name matches |

```sh
curl -u "$ADMIN" -X POST -H 'Content-Type: text/xml' -d '<Category><name>SLD</name></Category>' "$B/categories"
```

Categories cannot be renamed: `PUT /categories/category/{id}` always fails.

## Users and groups

Every user has a role (`ADMIN`, `USER` or `GUEST`) and belongs to groups. All users belong to the `everyone` group, which is managed by GeoStore: it cannot be created, deleted, assigned or removed, and it is hidden in most lists.

### /users

| Method | Path | Roles | Description |
|---|---|---|---|
| `GET` | `/users` | `ADMIN` | List of users, sorted by name. Paging with `page` and `entries` |
| `POST` | `/users` | `ADMIN` | Creates a user (XML or JSON body). Returns its id |
| `GET` | `/users/user/{id}` | `ADMIN` | A user. With `?includeattributes=true` also its attributes |
| `PUT` | `/users/user/{id}` | `USER`, `ADMIN` | Updates a user (XML or JSON body) |
| `DELETE` | `/users/user/{id}` | `ADMIN` | Deletes a user |
| `GET` | `/users/user/details` | `USER`, `ADMIN` | The authenticated user. With `?includeattributes=true` also its attributes |
| `GET` | `/users/search/{name}` | `ADMIN` | The user with the given name. With `?includeattributes=true` also its attributes |
| `GET` | `/users/search/list/{nameLike}` | `USER`, `ADMIN` | Users whose name matches (`*` for all). Paging with `page` and `entries` |
| `GET` | `/users/count/{nameLike}` | `ADMIN` | Number of users whose name matches |

Note that the parameter `includeattributes` is lower case.

A user is created with a document like this one. The groups must exist, and are identified by name:

```xml
<User>
  <name>jdoe</name>
  <newPassword>S3cret!</newPassword>
  <role>USER</role>
  <enabled>true</enabled>
  <groups><group><groupName>editors</groupName></group></groups>
  <attribute><name>email</name><value>jdoe@example.com</value></attribute>
</User>
```

```json
{"User": {"name": "jdoe", "newPassword": "S3cret!", "role": "USER", "groups": {"group": [{"groupName": "editors"}]}, "attribute": [{"name": "email", "value": "jdoe@example.com"}]}}
```

The password is never returned. The update (`PUT /users/user/{id}`) follows these rules:

- a user can update only its own password (`newPassword`), and nothing else;
- an administrator can update the password, `role`, `enabled` (which is `true` if missing), `groups` (replaced, if given) and the attributes (replaced, if given; the `UUID` attribute is kept);
- the name cannot be changed.

`DELETE /users/user/{id}?cascadeResourceDelete=MAP,DASHBOARD` also deletes the resources of the given categories that the user owns alone (no other user or group has a rule on them).

### Favorites

| Method | Path | Roles | Description |
|---|---|---|---|
| `POST` | `/users/user/favorite/{resourceId}` | `USER`, `ADMIN` | Adds a resource to the favorites of the authenticated user |
| `DELETE` | `/users/user/favorite/{resourceId}` | `USER`, `ADMIN` | Removes a resource from the favorites of the authenticated user |

The former paths `/users/user/{id}/favorite/{resourceId}` are deprecated: they act on the authenticated user, whatever the `id`.

Use `isFavorite` in the results of `POST /extjs/search/list`, or its `favoritesOnly=true` parameter, to read the favorites.

### /usergroups

| Method | Path | Roles | Description |
|---|---|---|---|
| `GET` | `/usergroups` | `ADMIN` | List of groups, sorted by name, see below |
| `POST` | `/usergroups` | `ADMIN` | Creates a group (XML or JSON body). Returns its id |
| `GET` | `/usergroups/group/{id}` | `ADMIN` | A group, with its users and attributes |
| `GET` | `/usergroups/group/name/{name}` | `ADMIN` | A group by name, with its users and attributes |
| `PUT` | `/usergroups/group/{id}` | `ADMIN` | Updates a group (XML or JSON body) |
| `DELETE` | `/usergroups/group/{id}` | `ADMIN` | Deletes a group |
| `POST` | `/usergroups/group/{userId}/{groupId}` | `ADMIN` | Adds a user to a group |
| `DELETE` | `/usergroups/group/{userId}/{groupId}` | `ADMIN` | Removes a user from a group |
| `PUT` | `/usergroups/update_security_rules/{groupId}/{canRead}/{canWrite}` | `ADMIN` | Grants the group read and/or write on the resources listed in the body |
| `GET` | `/usergroups/search/attribute/{name}/{value}` | `USER`, `ADMIN` | Groups having the attribute `name` with the given value |
| `GET` | `/usergroups/search/attribute/{name}?values=...&values=...` | `USER`, `ADMIN` | Groups having the attribute `name` with any of the given values |

`GET /usergroups` accepts:

- `page` and `entries`, for paging;
- `nameLike`, a filter on the name, with `%` as wildcard;
- `users` (default `true`): include the users of each group;
- `all` (default `false`): include the `everyone` group.

The list contains the total number of groups found (`Count`).

```xml
<UserGroup>
  <groupName>editors</groupName>
  <description>Editors</description>
  <attributes><name>organization</name><value>acme</value></attributes>
</UserGroup>
```

In the update (`PUT /usergroups/group/{id}`):

- `groupName` and `description` are changed only if not empty;
- the users (`restUsers`, identified by `id`) are replaced only if the list is not empty;
- the attributes are always replaced: send them all, or they are removed.

`update_security_rules` takes the list of resources by id, and returns it:

```sh
curl -u "$ADMIN" -X PUT -H 'Content-Type: text/xml' \
  -d '<ResourceList><Resource><id>10</id></Resource><Resource><id>11</id></Resource></ResourceList>' \
  "$B/usergroups/update_security_rules/7/true/false"
```

### /ipranges

IP ranges can be used in the [permissions](#permissions), to grant access to the requests coming from some addresses. They apply when no rule of the user or of its groups grants the access.

| Method | Path | Roles | Description |
|---|---|---|---|
| `GET` | `/ipranges` | `USER`, `ADMIN` | List of IP ranges |
| `POST` | `/ipranges` | `ADMIN` | Creates an IP range (XML body). Returns its id |
| `GET` | `/ipranges/{id}` | `USER`, `ADMIN` | An IP range |
| `PUT` | `/ipranges/{id}` | `ADMIN` | Replaces an IP range (XML body) |
| `DELETE` | `/ipranges/{id}` | `ADMIN` | Deletes an IP range, if no rule uses it |

```xml
<IPRange><cidr>10.0.0.0/8</cidr><description>intranet</description></IPRange>
```

Only IPv4 ranges are supported.

## Other services

### /misc

| Method | Path | Roles | Description |
|---|---|---|---|
| `GET` | `/misc/category/name/{category}/resource/name/{name}` | anonymous, `USER`, `ADMIN` | The resource with the given category and name, with attributes and data |
| `GET` | `/misc/category/name/{category}/resource/name/{name}/data` | anonymous, `USER`, `ADMIN` | The data of the resource with the given category and name |
| `GET` | `/misc/category/name/{category}/resources` | anonymous, `USER`, `ADMIN` | The resources of a category that the user can read |
| `GET` | `/misc/category/name/{category}/fullresources` | anonymous, `USER`, `ADMIN` | Like the previous one, with full resources; `?includeAttributes=true` adds attributes and data |
| `GET` | `/misc/reload/{service}` | `ADMIN` | Reloads the configuration of a GeoStore component |

The first two services return `404` if no resource is found, and `409` if more than one resource has that name.

### /session

| Method | Path | Roles | Description |
|---|---|---|---|
| `POST` | `/session/login` | `USER`, `ADMIN` | Creates a session for the authenticated user, see [Session tokens](#session-tokens) |
| `POST` | `/session/refreshToken` | anonymous, `USER`, `ADMIN` | Extends a session (JSON body with access and refresh token) |
| `DELETE` | `/session/logout` | anonymous, `USER`, `ADMIN` | Ends the session of the token in the `Authorization: Bearer` header |
| `GET` | `/session/user/{token}` | anonymous, `USER`, `ADMIN` | The user of a session (JSON), empty response if the token is unknown or expired |
| `GET` | `/session/username/{token}` | anonymous, `USER`, `ADMIN` | The name of the user of a session, as text |
| `DELETE` | `/session` | `ADMIN` | Ends all the sessions |

`/session/username/{token}` is used by GeoServer to authenticate MapStore users, see [GeoServer integration](integrations/geoserver.md#mapstoregeoserver-users-integration).

The services `POST /session/refresh/{token}/{refreshToken}` and `DELETE /session/{token}` are deprecated: use `/session/refreshToken` and `/session/logout`.

### /openid

These services implement the login with an OpenID Connect or OAuth2 identity provider. `{provider}` is the name of the provider in the configuration (for example `oidc`, `keycloak`, `google`), see [OpenID Connect](integrations/users/openId.md#integration-with-openid-connect).

| Method | Path | Description |
|---|---|---|
| `GET` | `/openid/{provider}/login` | Starts the login: redirects to the identity provider |
| `GET` | `/openid/{provider}/callback` | Redirect URI of the identity provider: completes the login and redirects to MapStore |
| `GET` | `/openid/{provider}/tokens?identifier=...` | Returns the tokens of the login, once, using the identifier received by MapStore in the `tokens_key` cookie |
| `GET` | `/openid/providers` | List of the configured providers |

The access token received can then be used as `Authorization: Bearer` token; refresh and logout use [/session](#session).

### /extjs

These services return resources, users and groups in the format used by the MapStore client, with the permissions of the user and the favorites.

| Method | Path | Roles | Description |
|---|---|---|---|
| `POST` | `/extjs/search/list` | anonymous, `USER`, `ADMIN` | Resources that match the [search filter](#search-filters) in the body, see below |
| `GET` | `/extjs/resource/{id}` | anonymous, `USER`, `ADMIN` | A resource, with `includeAttributes`, `includePermissions`, `includeTags` |
| `GET` | `/extjs/search/category/{category}` | anonymous, `USER`, `ADMIN` | Resources of a category |
| `GET` | `/extjs/search/category/{category}/{nameLike}` | anonymous, `USER`, `ADMIN` | Resources of a category whose name matches |
| `GET` | `/extjs/search/category/{category}/{nameLike}/{attributes}` | anonymous, `USER`, `ADMIN` | Like the previous one, adding the listed attributes (comma separated) to the results |
| `GET` | `/extjs/search/resource/{nameLike}` | anonymous, `USER`, `ADMIN` | Resources whose name matches (`start` and `limit` required) |
| `GET` | `/extjs/search/users/{nameLike}` | `ADMIN` | Users whose name matches (`*` for all) |
| `GET` | `/extjs/search/groups/{nameLike}` | `USER`, `ADMIN` | Groups whose name matches (`*` for all); `all=true` includes `everyone` |

All of them accept `start` and `limit` for paging. The `search/category` services accept `includeAttributes` and `includeData`.

`POST /extjs/search/list` is the search of the resources catalog of MapStore. It accepts:

- `start` and `limit`, for paging;
- `sortBy` and `sortOrder` (`asc` or `desc`, default `desc`);
- `includeAttributes`, `includeData`, `includeTags`;
- `favoritesOnly=true`, to return only the favorites of the user.

It returns the total number of resources found, and for each resource the flags `canEdit`, `canDelete`, `canCopy` and `isFavorite`:

```sh
curl -u "$USR" -X POST -H 'Content-Type: text/xml' -H 'Accept: application/json' \
  -d '<AND><CATEGORY><name>MAP</name><operator>EQUAL_TO</operator></CATEGORY></AND>' \
  "$B/extjs/search/list?start=0&limit=12&sortBy=name&sortOrder=asc&includeAttributes=true"
```

### /backup

For administrators only.

| Method | Path | Description |
|---|---|---|
| `GET` | `/backup/quick` | Exports all the categories and resources (with attributes and data, without permissions), up to 100 resources |
| `PUT` | `/backup/quick` | **Deletes all the categories and resources**, and recreates them from an export. Permissions are not restored |

### /diagnostics

For administrators only, to check and change at runtime the logging of the security components (loggers under `it.geosolutions.geostore.services.rest.security`). Changes are lost at restart.

| Method | Path | Description |
|---|---|---|
| `GET` | `/diagnostics` | Summary |
| `GET` | `/diagnostics/logging` | Level of each security logger |
| `PUT` | `/diagnostics/logging/{logger}/{level}` | Changes the level of a logger, for example `DEBUG` |

## Examples

### Users and groups

List the users:

```sh
curl -u "$ADMIN" "$B/users"
```

Create a group, then a user in that group:

```sh
curl -u "$ADMIN" -X POST -H 'Content-Type: text/xml' \
  -d '<UserGroup><groupName>editors</groupName><description>Editors</description></UserGroup>' \
  "$B/usergroups"
curl -u "$ADMIN" -X POST -H 'Content-Type: text/xml' \
  -d '<User><name>jdoe</name><newPassword>S3cret!</newPassword><role>USER</role><groups><group><groupName>editors</groupName></group></groups></User>' \
  "$B/users"
```

Add an existing user to a group, and read the group:

```sh
curl -u "$ADMIN" -X POST "$B/usergroups/group/<userId>/<groupId>"
curl -u "$ADMIN" "$B/usergroups/group/<groupId>"
```

Change the attributes of a user (as administrator; the list is replaced), and read them:

```sh
curl -u "$ADMIN" -X PUT -H 'Content-Type: text/xml' \
  -d '<User><attribute><name>email</name><value>jdoe@example.com</value></attribute></User>' \
  "$B/users/user/<userId>"
curl -u "$ADMIN" "$B/users/user/<userId>?includeattributes=true"
```

Change the own password:

```sh
curl -u "$USR" -X PUT -H 'Content-Type: text/xml' -d '<User><newPassword>N3wS3cret!</newPassword></User>' "$B/users/user/<userId>"
```

Delete a user and a group:

```sh
curl -u "$ADMIN" -X DELETE "$B/users/user/<userId>"
curl -u "$ADMIN" -X DELETE "$B/usergroups/group/<groupId>"
```

### Resources

Create a resource with attributes of each type (the `SLD` category must exist):

```sh
curl -u "$USR" -X POST -H 'Content-Type: text/xml' -d '<Resource>
  <name>resource</name><description>description</description><metadata>various metadata</metadata>
  <category><name>SLD</name></category>
  <Attributes>
    <attribute><name>attr1</name><type>DATE</type><value>2026-11-30T10:15:00.000+0100</value></attribute>
    <attribute><name>attr2</name><type>NUMBER</type><value>231424.0</value></attribute>
    <attribute><name>attr3</name><type>STRING</type><value>text</value></attribute>
  </Attributes>
  <store><data>some data</data></store>
</Resource>' "$B/resources"
```

Read it, with its data, and update its data:

```sh
curl -u "$USR" -H 'Accept: application/json' "$B/resources/resource/<resourceId>?full=true"
curl -u "$USR" -X PUT -H 'Content-Type: text/plain' -d 'new data' "$B/data/<resourceId>"
```

Search the resources by attribute and metadata:

```sh
curl -u "$USR" -X POST -H 'Content-Type: text/xml' -d '<AND>
  <ATTRIBUTE><name>attr3</name><operator>EQUAL_TO</operator><type>STRING</type><value>text</value></ATTRIBUTE>
  <FIELD><field>METADATA</field><operator>LIKE</operator><value>%metadata%</value></FIELD>
</AND>' "$B/resources/search/list?page=0&entries=10&includeAttributes=true&includeData=true"
```

Read the permissions of the resource, and share it with a group (read only), keeping the rule of the owner:

```sh
curl -u "$USR" "$B/resources/resource/<resourceId>/permissions"
curl -u "$USR" -X POST -H 'Content-Type: text/xml' -d '<SecurityRuleList>
  <SecurityRule><canRead>true</canRead><canWrite>true</canWrite><user><id><userId></id></user></SecurityRule>
  <SecurityRule><canRead>true</canRead><canWrite>false</canWrite><group><id><groupId></id></group></SecurityRule>
</SecurityRuleList>' "$B/resources/resource/<resourceId>/permissions"
```

Grant a group read access to many resources:

```sh
curl -u "$ADMIN" -X PUT -H 'Content-Type: text/xml' \
  -d '<ResourceList><Resource><id>3</id></Resource><Resource><id>4</id></Resource></ResourceList>' \
  "$B/usergroups/update_security_rules/<groupId>/true/false"
```

### Categories

```sh
curl -u "$ADMIN" -X POST -H 'Content-Type: text/xml' -d '<Category><name>SLD</name></Category>' "$B/categories"
curl -u "$ADMIN" -X DELETE "$B/categories/category/<categoryId>"
```
