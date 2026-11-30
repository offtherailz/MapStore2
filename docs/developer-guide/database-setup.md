# Database Setup

MapStore can use 3 types of database:

- [H2](https://www.h2database.com/html/main.html)
- [PostgreSQL](https://www.postgresql.org/)
- [Oracle](https://www.oracle.com/database)

MapStore uses an H2 in-memory DB as the default DBMS to persist the data. This configuration is useful for development and test purposes, or to evaluate the project but it is obviously NOT RECOMMENDED for production usage; moreover the H2 DB cannot be used for the [integration with GeoServer](integrations/geoserver.md#mapstoregeoserver-users-integration).

In the following guide you will learn how to configure MapStore to use an external database.

!!! note
    Database recommendations are reported in the [Requirements page](requirements.md#database).

## Externalize properties files

MapStore has a file called `geostore-datasource-ovr.properties`. This file is on the repository in the folder `backend/web/src/main/resources`, in the final `mapstore.war` package it will be copied into `WEB-INF/classes` path. It contains the set-up for the database connection. Anyway if you edit the file in `WEB-INF/classes` this file will be overridden on the next re-deploy. To preserve your configuration on every deploy you can use an environment variable, `geostore-ovr`, to configure the path to an override file in a different, external directory. In this file the user can re-define the default configuration and so set-up the database configuration.

!!! tip
    For production deployments, consider using the [externalized configuration](externalized-configuration.md) (`-Ddatadir.location=`) instead. It provides a single data directory that centralizes all MapStore configuration files (database, proxy, JSON configs, etc.) and persists across updates. The `geostore-datasource-ovr.properties` file can simply be placed inside that directory.

For instance using tomcat on linux you will have to do something like this to add the environment variable to the JAVA_OPTS
> where to add your JAVA_OPTS depends on your operating system. For instance the file could be `/etc/default/tomcat10`, or similar, in linux debian

```properties
# here the path to the ovr file
GEOSTORE_OVR_FILE=file:///var/lib/tomcat/conf/geostore-ovr.properties

# add the env. variable 'geostore-ovr' to JAVA_OPTS
JAVA_OPTS="-Dgeostore-ovr=$GEOSTORE_OVR_FILE [other opts]"
```

So your file `/var/lib/tomcat/conf/geostore-ovr.properties` will contain the overrides to the database set-up.

## Database creation Mode

By default MapStore automatically populates the database on it's own. If you want to disable this functionality (e.g. if you don't want to allow the database user to have permission to create tables) then you have to set-up the following property in the ovr file to 'validate'

```properties
geostoreEntityManagerFactory.jpaPropertyMap[hibernate.hbm2ddl.auto]=validate
```

> Options are:
>
> - `validate`: validate the schema, makes no changes to the database.
> - `update`: update the schema.
> - `create`: creates the schema, destroying previous data.
> - `create-drop`: drop the schema when the SessionFactory is closed explicitly, typically when the > application is stopped.

In this case it is necessary to manually create the required tables using the [SQL scripts](#sql-scripts) for the needed DBMS.

The `update` mode is the recommended approach for most installations: it automatically applies schema changes on startup whenever a new GeoStore version introduces new tables or columns, avoiding the need to run migration scripts manually. It is particularly useful when following the standard MapStore upgrade path.

!!! warning
    The `update` mode should always be validated in a staging or QA environment **before** applying it to production. It does not roll back failed changes, and some structural migrations (e.g. primary key restructuring) cannot be handled automatically and will still require manual SQL scripts — check the [migration guide](mapstore-migration-guide.md) for version-specific notes. A database backup before every upgrade is strongly recommended regardless of the mode used.

If you need strict control over schema changes (e.g. the database user has no DDL permissions), use `validate` mode and apply SQL migration scripts manually as described in the [migration guide](mapstore-migration-guide.md).

## SQL scripts

The SQL scripts of the MapStore database are in the [`backend/geostore/doc/sql`](https://github.com/geosolutions-it/MapStore2/tree/master/backend/geostore/doc/sql) folder of the repository:

| Script | Purpose |
|---|---|
| `001_setup_db.sql` | PostgreSQL: creates the `geostore` user and schema (and the `geostore_test` ones, used only by GeoStore's tests) |
| `002_create_schema_postgres.sql` | PostgreSQL: creates the tables, indexes and sequence in the `geostore` schema |
| `002_create_schema_oracle.sql` | Oracle: creates the tables, indexes and sequence |
| `migration/<dbms>/<dbms>-migration-from-v<A>-to-v<B>.sql` | Updates an existing database from one GeoStore version to the next, for `h2`, `oracle` and `postgresql` |

The `002_create_schema_*` scripts are needed only when the schema is not created by MapStore itself (`validate` mode, see [Database creation Mode](#database-creation-mode)).

The migration scripts are named after GeoStore versions, not MapStore ones: the [migration guide](mapstore-migration-guide.md) tells which script to apply when upgrading MapStore from one version to another. When you skip several versions, apply all the scripts in between, in order, and always back up the database first.

!!! note
    `001_setup_db.sql` also grants access to the PostGIS tables `public.spatial_ref_sys` and `public.geometry_columns`. PostGIS is not required by MapStore: if it is not installed those `GRANT` statements fail, and you can skip them (see the excerpt in [Database Creation and Setup](#database-creation-and-setup)).

## Initial content of the database

When MapStore starts on an empty database it fills it with the initial content. This is done by the `geostoreInitializer` bean, configured in `WEB-INF/classes/applicationContext.xml`, which reads XML files:

| Content | Property | Default file | Loaded when |
|---|---|---|---|
| Categories | `geostoreInitializer.categoryListInitFile` | `classpath:sample_categories.xml` | the database has no categories |
| Groups | `geostoreInitializer.userGroupListInitFile` | `classpath:sample_groups.xml` | the database has no groups |
| Users | `geostoreInitializer.userListInitFile` | none | the database has no users |

The categories are the types of resources MapStore can store: `MAP`, `THUMBNAIL`, `DETAILS`, `DASHBOARD`, `GEOSTORY`, `CONTEXT`, `TEMPLATE`, `USERSESSION`, `PERMALINK`. The reserved group `everyone` and the reserved user `guest` are always created. The `admin` account is created from the `INITIAL_ADMIN_PASSWORD` environment variable, at every start-up if it is missing: see [Initial Administrator Password](initial-admin-password.md#initial-administrator-password).

!!! note
    The default `sample_groups.xml` also creates a group named `testGroup1`. You can delete it from the [group manager](../user-guide/managing-groups.md) if you don't need it. <!-- TODO(review): drop this note if the file is changed or removed -->

To use your own files, set the properties in an override file, e.g. `geostore-datasource-ovr.properties` in the [data directory](externalized-configuration.md#database-connection):

```properties
geostoreInitializer.categoryListInitFile=file:///etc/mapstore/datadir/init/categories.xml
geostoreInitializer.userGroupListInitFile=file:///etc/mapstore/datadir/init/groups.xml
geostoreInitializer.userListInitFile=file:///etc/mapstore/datadir/init/users.xml
```

The value is either `classpath:<file>.xml`, for a file in `WEB-INF/classes`, or `file://` followed by an absolute path.

!!! warning
    A custom categories file replaces the default one: it must list all the categories above, or the corresponding MapStore functionalities (maps, dashboards, stories, contexts, ...) will not work.

The files are read only on an empty database: on an existing one, new categories must be added with SQL or with the [REST API](geostore-rest-api.md#categories), as described in the [migration guide](mapstore-migration-guide.md) when a new version introduces one.

### Format of the files

Categories:

```xml
<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<CategoryList>
    <Category>
        <name>MAP</name>
    </Category>
    <Category>
        <name>DASHBOARD</name>
    </Category>
</CategoryList>
```

Groups:

```xml
<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<UserGroupList>
    <UserGroup>
        <groupName>editors</groupName>
        <description>Users who can edit the shared maps</description>
    </UserGroup>
</UserGroupList>
```

Users: see [Initializing users from a file](initial-admin-password.md#initializing-users-from-a-file).

## H2

If you download or build mapStore.war, it's default configuration will be this one:

```properties
geostoreDataSource.url=jdbc:h2:./webapps/mapstore/geostore
geostoreEntityManagerFactory.jpaPropertyMap[hibernate.hbm2ddl.auto]=update
```

This configuration creates a file called `geostore` in the webapp folder. You can change the `geostoreDataSource.url` to set the path to the database you want to use. Make you sure that the user of the project that executes Tomcat has write permissions on the folder where you want to create the database.

## PostgreSQL

All the following configurations will use `geostore` as password of the user `geostore`. Of course you can change it according to your needings.

### Database Creation and Setup

To use postgreSQL DBMS as MapStore you have to create the "geostore" DB.

- Log in as user postgres
- Create the geostore DB:

```bash
createdb geostore
```

Create users and schemas:

```bash
psql geostore < 001_setup_db.sql
```

Here below the required part of the file `001_setup_db.sql`, available [here](https://github.com/geosolutions-it/MapStore2/blob/master/backend/geostore/doc/sql/001_setup_db.sql) (creation of test user and schema for `geostore_test` in the original file is not strictly required for MapStore)

> Write the password you prefer instead of 'geostore'

```sql
-- CREATE SCHEMA geostore (set the password you prefer)
CREATE user geostore LOGIN PASSWORD 'geostore' NOSUPERUSER INHERIT NOCREATEDB NOCREATEROLE;

CREATE SCHEMA geostore;

GRANT USAGE ON SCHEMA geostore TO geostore ;
GRANT ALL ON SCHEMA geostore TO geostore ;

alter user geostore set search_path to geostore , public;
```

If you need to create the database schema manually (validate mode), you have also [this script](https://github.com/geosolutions-it/MapStore2/blob/master/backend/geostore/doc/sql/002_create_schema_postgres.sql).

At the end, **make you sure that the user** `geostore` **has access to the database** from the address of MapStore application. You can give permission by editing [pg_hba.conf](https://www.postgresql.org/docs/9.1/auth-pg-hba-conf.html)

### Connection to the Database

To configure MapStore to connect it to the new created database you have to edit your override file like below (change the connection parameters accordingly):

```properties
# Setup driver and dialect for PostgreSQL database
geostoreDataSource.driverClassName=org.postgresql.Driver
geostoreVendorAdapter.databasePlatform=org.hibernate.dialect.PostgreSQLDialect

# Connection parameters
geostoreDataSource.url=jdbc:postgresql://localhost:5432/geostore
geostoreDataSource.username=geostore
geostoreDataSource.password=geostore
geostoreEntityManagerFactory.jpaPropertyMap[hibernate.default_schema]=geostore

# Automatic create-update database mode
geostoreEntityManagerFactory.jpaPropertyMap[hibernate.hbm2ddl.auto]=update

# Other options
geostoreVendorAdapter.generateDdl=true
geostoreVendorAdapter.showSql=false
```

### Migrate an existing H2 database to PostgreSQL

If you used an H2 database during development, and you want to deploy the application in production, migrating the database to PostgreSQL is not that easy.

For this reason we have created a specific tool for this task, called **H2ToPgSQLExport** that is part of the GeoStore CLI.

More information on the migration tool is available in the [GeoStore CLI documentation page](https://github.com/geosolutions-it/geostore/tree/master/src/cli).

## Oracle

### Database Creation and Setup

Create a database geostore, a schema called GEOSTORE and a user `geostore` that has write access to them.

Use [this SQL script](https://github.com/geosolutions-it/MapStore2/blob/master/backend/geostore/doc/sql/002_create_schema_oracle.sql) to create the DB schema.

### JDBC driver

`mapstore.war` includes the JDBC drivers of H2 and PostgreSQL only. To use Oracle, download the Oracle JDBC driver matching your Java version (e.g. `ojdbc11.jar`, also available on Maven Central as `com.oracle.database.jdbc:ojdbc11`) and copy it to `WEB-INF/lib` of the MapStore web application or to Tomcat's `lib` folder.

!!! note
    A driver copied in `WEB-INF/lib` is removed when `mapstore.war` is redeployed. Tomcat's `lib` folder keeps it across updates.

<!-- TODO(review): minimum Oracle version supported by Hibernate 7 and the ojdbc artifact to recommend; not tested against an Oracle database. -->

### Connection to the Database

To configure MapStore to connect to the new created database you have to edit your override file like reported below:

```properties
# Setup driver and dialect for Oracle Database
geostoreDataSource.driverClassName=oracle.jdbc.OracleDriver
geostoreVendorAdapter.databasePlatform=org.hibernate.dialect.OracleDialect

# Connection parameters
geostoreDataSource.url=jdbc:oracle:thin:@localhost:1521/ORCL
geostoreEntityManagerFactory.jpaPropertyMap[hibernate.default_schema]=GEOSTORE
geostoreDataSource.username=geostore
geostoreDataSource.password=geostore

# Automatic create-update database mode
geostoreEntityManagerFactory.jpaPropertyMap[hibernate.hbm2ddl.auto]=

# Other options
geostoreVendorAdapter.generateDdl=true
geostoreVendorAdapter.showSql=false
```

## Connection through JNDI

Instead of letting MapStore create its own connection pool, you can use a JNDI `DataSource` provided by the servlet container. The example below uses Tomcat and PostgreSQL.

### Container resource

Copy the JDBC driver (e.g. `postgresql-<version>.jar`) to Tomcat's `lib` folder: the pool is created by the container, so the driver bundled in `mapstore.war` (`WEB-INF/lib`) is not visible to it.

Define the resource in Tomcat's `conf/context.xml` (or in the context file of the application, e.g. `conf/Catalina/localhost/mapstore.xml`):

```xml
<Resource
   name="jdbc/geostore" auth="Container" type="javax.sql.DataSource"
   driverClassName="org.postgresql.Driver"
   url="jdbc:postgresql://localhost:5432/geostore"
   username="geostore"
   password="geostore"
   maxTotal="15"
   maxIdle="10"
   minIdle="0"
   maxWaitMillis="1000"
   validationQuery="select 1"
   testWhileIdle="true"
   timeBetweenEvictionRunsMillis="300000"
   minEvictableIdleTimeMillis="600000"
   numTestsPerEvictionRun="15"
/>
```

<!-- TODO(review): check the attribute names against the JNDI DataSource how-to of the Tomcat version shipped with MapStore (11). -->

### Replace the MapStore data source

The data source of MapStore is the Spring bean `geostoreDataSource`, defined in `backend/geostore/src/core/persistence/src/main/resources/applicationContext-geostoreDatasource.xml`. To replace it with the JNDI resource:

<!-- TODO(review): steps 1-4 not tested on a running Tomcat. -->

1. Create the file `WEB-INF/classes/applicationContext-jndi.xml` with this content:

    ```xml
    <beans xmlns="http://www.springframework.org/schema/beans"
           xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
           xsi:schemaLocation="http://www.springframework.org/schema/beans http://www.springframework.org/schema/beans/spring-beans.xsd">
        <bean id="geostoreDataSource" class="org.springframework.jndi.JndiObjectFactoryBean">
            <property name="jndiName" value="java:comp/env/jdbc/geostore"/>
        </bean>
    </beans>
    ```

2. Add it as the **last** entry of `contextConfigLocation` in `WEB-INF/web.xml`, so that it overrides the default definition:

    ```xml
    <param-value>
        classpath*:applicationContext.xml
        classpath*:applicationContext-print.xml
        classpath:applicationContext-jndi.xml
    </param-value>
    ```

3. Remove every `geostoreDataSource.*` property (`url`, `driverClassName`, `username`, `password`, ...) from the override files: the JNDI bean does not have them. <!-- TODO(review): check whether a leftover property stops MapStore at start-up or is ignored. --> This includes the `geostoreDataSource.url` line of `WEB-INF/classes/geostore-datasource-ovr.properties` shipped in `mapstore.war`, and the `geostore-datasource-ovr.properties` of the [data directory](externalized-configuration.md#database-connection), if any.

4. Keep the Hibernate settings in the override file of the data directory, e.g. for PostgreSQL:

    ```properties
    geostoreVendorAdapter.databasePlatform=org.hibernate.dialect.PostgreSQLDialect
    geostoreEntityManagerFactory.jpaPropertyMap[hibernate.default_schema]=geostore
    geostoreEntityManagerFactory.jpaPropertyMap[hibernate.hbm2ddl.auto]=update
    ```

    Without `geostoreVendorAdapter.databasePlatform` the default dialect (`H2Dialect`) is used.

!!! warning
    Steps 1–3 change files inside the web application, which are replaced when `mapstore.war` is redeployed. Keep a copy of them, or apply the changes to your [MapStore project](project-creation-script.md) so that they are part of your build.

!!! note
    The same JNDI resource can be used by GeoServer when you [integrate GeoServer with the MapStore users database](integrations/geoserver.md#mapstoregeoserver-users-integration).

## Database schema

The tables of the MapStore database (schema `geostore` in PostgreSQL), as created by the [SQL scripts](#sql-scripts):

| Table | Content |
|---|---|
| `gs_category` | Categories of resources (`MAP`, `DASHBOARD`, ...) |
| `gs_resource` | Resources: name, description, category, creation/update dates, creator, editor, `advertised` flag |
| `gs_stored_data` | Data (configuration) of each resource, referenced by `gs_resource.stored_data_id` |
| `gs_attribute` | Attributes of the resources (text, number or date) |
| `gs_security` | Permissions (`canRead`, `canWrite`) of a user or group on a resource |
| `gs_ip_range`, `gs_security_ip_range` | IP ranges and the permissions they apply to |
| `gs_tag`, `gs_resource_tags` | Tags and their assignment to resources |
| `gs_user` | Users: name, encoded password, role, `enabled` flag |
| `gs_user_attribute` | Attributes of the users |
| `gs_usergroup` | Groups |
| `gs_user_group_attribute` | Attributes of the groups |
| `gs_usergroup_members` | Members of the groups |
| `gs_user_favorites` | Favorite resources of each user |

Identifiers are generated with the sequence `hibernate_sequence`.
