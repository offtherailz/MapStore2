#!/usr/bin/env bash
# Creates the PostGIS database whose tables seed-geoserver.sh publishes as E2E layers.
# Runs only once, when the postgres data volume is empty.
set -e

psql -v ON_ERROR_STOP=1 --username postgres <<-EOSQL
    CREATE DATABASE gisdata;
EOSQL

psql -v ON_ERROR_STOP=1 --username postgres --dbname gisdata <<-EOSQL
    CREATE EXTENSION IF NOT EXISTS postgis;

    CREATE TABLE e2e_points (
        id serial PRIMARY KEY,
        name varchar(64) NOT NULL,
        category varchar(32) NOT NULL,
        population integer NOT NULL,
        geom geometry(Point, 4326) NOT NULL
    );

    INSERT INTO e2e_points (name, category, population, geom) VALUES
        ('Roma',    'capital', 2748000, ST_SetSRID(ST_MakePoint(12.4964, 41.9028), 4326)),
        ('Milano',  'city',    1352000, ST_SetSRID(ST_MakePoint(9.1900, 45.4642), 4326)),
        ('Napoli',  'city',     913000, ST_SetSRID(ST_MakePoint(14.2681, 40.8518), 4326)),
        ('Firenze', 'city',     361000, ST_SetSRID(ST_MakePoint(11.2558, 43.7696), 4326)),
        ('Genova',  'city',     561000, ST_SetSRID(ST_MakePoint(8.9463, 44.4056), 4326));

    CREATE INDEX e2e_points_geom_idx ON e2e_points USING GIST (geom);

    -- Same schema as e2e_points, open to WFS-T: editing suites add and remove their own rows.
    CREATE TABLE e2e_edit (
        id serial PRIMARY KEY,
        name varchar(64),
        category varchar(32),
        population integer,
        geom geometry(Point, 4326)
    );
    INSERT INTO e2e_edit (name, category, population, geom) VALUES
        ('Torino', 'city', 848000, ST_SetSRID(ST_MakePoint(7.6869, 45.0703), 4326));

    -- Time enabled layer: one event a day, for the timeline and time filters.
    CREATE TABLE e2e_events (
        id serial PRIMARY KEY,
        name varchar(64) NOT NULL,
        event_time timestamp NOT NULL,
        geom geometry(Point, 4326) NOT NULL
    );
    INSERT INTO e2e_events (name, event_time, geom) VALUES
        ('Event 1', '2024-01-01T10:00:00', ST_SetSRID(ST_MakePoint(12.4964, 41.9028), 4326)),
        ('Event 2', '2024-01-02T10:00:00', ST_SetSRID(ST_MakePoint(9.1900, 45.4642), 4326)),
        ('Event 3', '2024-01-03T10:00:00', ST_SetSRID(ST_MakePoint(14.2681, 40.8518), 4326)),
        ('Event 4', '2024-01-04T10:00:00', ST_SetSRID(ST_MakePoint(11.2558, 43.7696), 4326)),
        ('Event 5', '2024-01-05T10:00:00', ST_SetSRID(ST_MakePoint(8.9463, 44.4056), 4326));

    -- Table without geometry, published as a non spatial WFS feature type. One value is NULL.
    CREATE TABLE e2e_stats (
        id serial PRIMARY KEY,
        region varchar(64) NOT NULL,
        visitors integer
    );
    INSERT INTO e2e_stats (region, visitors) VALUES
        ('Lazio', 1200), ('Lombardia', 1500), ('Campania', 900), ('Toscana', 1100), ('Liguria', NULL);

    -- Layer without features and with many columns.
    CREATE TABLE e2e_empty (
        id serial PRIMARY KEY,
        column_01 varchar(32),
        column_02 varchar(32),
        column_03 varchar(32),
        column_04 varchar(32),
        column_05 varchar(32),
        column_06 varchar(32),
        column_07 varchar(32),
        column_08 varchar(32),
        column_09 varchar(32),
        column_10 varchar(32),
        column_11 varchar(32),
        column_12 varchar(32),
        column_13 varchar(32),
        column_14 varchar(32),
        column_15 varchar(32),
        column_16 varchar(32),
        column_17 varchar(32),
        column_18 varchar(32),
        column_19 varchar(32),
        column_20 varchar(32),
        geom geometry(Point, 4326)
    );

    -- Features with a second geometry among their attributes.
    CREATE TABLE e2e_multigeom (
        id serial PRIMARY KEY,
        name varchar(64) NOT NULL,
        geom geometry(Point, 4326) NOT NULL,
        area geometry(Polygon, 4326)
    );
    INSERT INTO e2e_multigeom (name, geom, area) VALUES
        ('Roma area', ST_SetSRID(ST_MakePoint(12.4964, 41.9028), 4326),
            ST_SetSRID(ST_MakeEnvelope(12.4, 41.8, 12.6, 42.0), 4326));

    -- One column per kind of value the attribute table edits and filters in its own way,
    -- open to WFS-T. The notes of the first row are longer than any column is wide.
    CREATE TABLE e2e_types (
        id serial PRIMARY KEY,
        label varchar(64),
        amount integer,
        day date,
        hour time,
        moment timestamp,
        notes text,
        geom geometry(Point, 4326)
    );
    INSERT INTO e2e_types (label, amount, day, hour, moment, notes, geom) VALUES
        ('Type 1', 10, '2024-01-01', '08:00:00', '2024-01-01T08:00:00',
            'A long note that does not fit in the width of its column, so the attribute table has to cut it and show it whole in a tooltip',
            ST_SetSRID(ST_MakePoint(12.4964, 41.9028), 4326)),
        ('Type 2', 20, '2024-01-02', '10:00:00', '2024-01-02T10:00:00', 'Short', ST_SetSRID(ST_MakePoint(9.1900, 45.4642), 4326)),
        ('Type 3', 30, '2024-01-03', '12:00:00', '2024-01-03T12:00:00', 'Short', ST_SetSRID(ST_MakePoint(14.2681, 40.8518), 4326)),
        ('Type 4', 40, '2024-01-04', '14:00:00', '2024-01-04T14:00:00', 'Short', ST_SetSRID(ST_MakePoint(11.2558, 43.7696), 4326));

    -- Polygons to draw next to, open to WFS-T, and the ones of another layer to snap to.
    CREATE TABLE e2e_areas (
        id serial PRIMARY KEY,
        name varchar(64),
        geom geometry(Polygon, 4326)
    );
    INSERT INTO e2e_areas (name, geom) VALUES
        ('Area 1', ST_SetSRID(ST_MakeEnvelope(10.0, 42.0, 10.4, 42.4), 4326));
    CREATE TABLE e2e_buildings (
        id serial PRIMARY KEY,
        name varchar(64),
        geom geometry(Polygon, 4326)
    );
    INSERT INTO e2e_buildings (name, geom) VALUES
        ('Building 1', ST_SetSRID(ST_MakeEnvelope(10.8, 42.0, 11.2, 42.4), 4326));

    -- Its area is restricted to a range by seed-geoserver.sh, open to WFS-T.
    CREATE TABLE e2e_validation (
        id serial PRIMARY KEY,
        name varchar(64),
        area integer,
        geom geometry(Point, 4326)
    );
EOSQL
