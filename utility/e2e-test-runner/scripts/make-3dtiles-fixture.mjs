#!/usr/bin/env node
/**
 * Writes the 3D Tiles fixture of the geoserver profile: a tileset of one tile near Pisa,
 * with two boxes standing on the ellipsoid, a building of 100 m and, 150 m east of it, a
 * shed of 10 m. Each box is a feature with the attributes read by identify and by the
 * filters of the style editor.
 *
 * The tileset comes in two versions of the same boxes:
 * - `tileset.json` (`building.b3dm`), without normals: Cesium draws it with no lighting, so
 *   its colours do not depend on the light of the scene;
 * - `tileset-lit.json` (`building-lit.b3dm`), with normals, for the light of the scene.
 *
 * `tileset-points.json` (`points.pnts`) is a point cloud at the same place: 36 red points on
 * a grid of 6 by 6, 40 m apart and 50 m above the ellipsoid, and 36 blue points 10 m above
 * them and 8 m to the east.
 *
 * Usage: node scripts/make-3dtiles-fixture.mjs [output folder]
 * Default output: profiles/geoserver/www/e2e_3dtiles
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const output = process.argv[2] ?? path.join(here, '..', 'profiles', 'geoserver', 'www', 'e2e_3dtiles');

const LONGITUDE = 10.4;
const LATITUDE = 43.72;
/** Boxes of the tile: `east` is the distance in metres of the centre from the origin, `side` the side of the square base. */
const BOXES = [
    { name: 'E2E building', category: 'residential', east: 0, side: 100, height: 100 },
    { name: 'E2E shed', category: 'commercial', east: 150, side: 40, height: 10 }
];
const ATTRIBUTES = Object.fromEntries(['name', 'height', 'category'].map((key) => [key, BOXES.map((box) => box[key])]));
/** Extent of the boxes in the local frame: east, north, up. */
const MIN = [Math.min(...BOXES.map(({ east, side }) => east - side / 2)), -Math.max(...BOXES.map(({ side }) => side / 2)), 0];
const MAX = [Math.max(...BOXES.map(({ east, side }) => east + side / 2)), Math.max(...BOXES.map(({ side }) => side / 2)), Math.max(...BOXES.map(({ height }) => height))];

/**
 * Faces of a box in glTF axes, where Y is the height and -Z the north: the normal and the
 * four corners, as signs of the half sides, counter-clockwise seen from outside.
 */
const FACES = [
    { normal: [0, 1, 0], corners: [[-1, 1, 1], [1, 1, 1], [1, 1, -1], [-1, 1, -1]] },
    { normal: [0, -1, 0], corners: [[-1, -1, -1], [1, -1, -1], [1, -1, 1], [-1, -1, 1]] },
    { normal: [0, 0, 1], corners: [[-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]] },
    { normal: [0, 0, -1], corners: [[1, -1, -1], [-1, -1, -1], [-1, 1, -1], [1, 1, -1]] },
    { normal: [1, 0, 0], corners: [[1, -1, 1], [1, -1, -1], [1, 1, -1], [1, 1, 1]] },
    { normal: [-1, 0, 0], corners: [[-1, -1, -1], [-1, -1, 1], [-1, 1, 1], [-1, 1, -1]] }
];

const pad = (buffer, filler, boundary) => Buffer.concat([buffer, Buffer.alloc((boundary - buffer.length % boundary) % boundary, filler)]);

/**
 * Binary glTF of the boxes, each with its base on the ground and its batch id on every
 * vertex.
 *
 * @param {boolean} lit adds the normals of the faces, which make Cesium light the boxes
 */
function boxesGlb(lit) {
    const positions = [];
    const normals = [];
    const ids = [];
    const triangles = [];
    BOXES.forEach(({ east, side, height }, id) => {
        for (const { normal, corners } of FACES) {
            const first = ids.length;
            for (const [x, y, z] of corners) {
                positions.push(east + x * side / 2, (y + 1) * height / 2, z * side / 2);
                normals.push(...normal);
                ids.push(id);
            }
            triangles.push(first, first + 1, first + 2, first, first + 2, first + 3);
        }
    });
    const arrays = [new Float32Array(positions), new Float32Array(ids), new Uint16Array(triangles), ...(lit ? [new Float32Array(normals)] : [])];
    const parts = arrays.map((array) => Buffer.from(array.buffer));
    const bin = Buffer.concat(parts);
    const offsets = parts.map((part, index) => parts.slice(0, index).reduce((sum, { length }) => sum + length, 0));
    const json = Buffer.from(JSON.stringify({
        asset: { version: '2.0' },
        scene: 0,
        scenes: [{ nodes: [0] }],
        nodes: [{ mesh: 0 }],
        meshes: [{ primitives: [{ attributes: { POSITION: 0, _BATCHID: 1, ...(lit && { NORMAL: 3 }) }, indices: 2, material: 0 }] }],
        materials: [{ pbrMetallicRoughness: { baseColorFactor: [0.8, 0.8, 0.8, 1], metallicFactor: 0, roughnessFactor: 1 }, doubleSided: true }],
        accessors: [
            { bufferView: 0, componentType: 5126, count: ids.length, type: 'VEC3', min: [MIN[0], MIN[2], -MAX[1]], max: [MAX[0], MAX[2], -MIN[1]] },
            { bufferView: 1, componentType: 5126, count: ids.length, type: 'SCALAR' },
            { bufferView: 2, componentType: 5123, count: triangles.length, type: 'SCALAR' },
            ...(lit ? [{ bufferView: 3, componentType: 5126, count: ids.length, type: 'VEC3' }] : [])
        ],
        bufferViews: parts.map((part, index) => ({ buffer: 0, byteOffset: offsets[index], byteLength: part.length, target: index === 2 ? 34963 : 34962 })),
        buffers: [{ byteLength: bin.length }]
    }));
    const chunk = (data, type) => {
        const head = Buffer.alloc(8);
        head.writeUInt32LE(data.length, 0);
        head.writeUInt32LE(type, 4);
        return Buffer.concat([head, data]);
    };
    const body = Buffer.concat([chunk(pad(json, 0x20, 4), 0x4E4F534A), chunk(pad(bin, 0, 4), 0x004E4942)]);
    const header = Buffer.alloc(12);
    header.writeUInt32LE(0x46546C67, 0);
    header.writeUInt32LE(2, 4);
    header.writeUInt32LE(12 + body.length, 8);
    return Buffer.concat([header, body]);
}

/** Batched 3D model: the boxes and the table of the attributes of their features. */
function b3dm(lit) {
    const HEADER = 28;
    const featureTable = pad(Buffer.from(JSON.stringify({ BATCH_LENGTH: BOXES.length })), 0x20, 8);
    const batchJson = Buffer.from(JSON.stringify(ATTRIBUTES));
    const batchTable = Buffer.concat([batchJson, Buffer.alloc((8 - (HEADER + featureTable.length + batchJson.length) % 8) % 8, 0x20)]);
    const glb = pad(boxesGlb(lit), 0, 8);
    const header = Buffer.alloc(HEADER);
    header.write('b3dm', 0);
    header.writeUInt32LE(1, 4);
    header.writeUInt32LE(HEADER + featureTable.length + batchTable.length + glb.length, 8);
    header.writeUInt32LE(featureTable.length, 12);
    header.writeUInt32LE(0, 16);
    header.writeUInt32LE(batchTable.length, 20);
    header.writeUInt32LE(0, 24);
    return Buffer.concat([header, featureTable, batchTable, glb]);
}

/**
 * Point cloud: two grids of `GRID` by `GRID` points, `SPACING` metres apart, centred on the
 * origin. The points of the upper grid are `SHIFT` metres east of the ones of the lower grid,
 * so that from above each one covers part of a lower point when they are drawn wide.
 */
const CLOUD = {
    GRID: 6,
    SPACING: 40,
    SHIFT: 8,
    LEVELS: [{ height: 50, rgb: [255, 0, 0] }, { height: 60, rgb: [0, 0, 255] }]
};
const CLOUD_HALF_SIDE = (CLOUD.GRID - 1) * CLOUD.SPACING / 2;

/** Point cloud tile: the positions of the points in the local frame (east, north, up) and their colours. */
function pnts() {
    const HEADER = 28;
    const positions = [];
    const colours = [];
    CLOUD.LEVELS.forEach(({ height, rgb }, level) => {
        for (let row = 0; row < CLOUD.GRID; row++) {
            for (let column = 0; column < CLOUD.GRID; column++) {
                positions.push(column * CLOUD.SPACING - CLOUD_HALF_SIDE + level * CLOUD.SHIFT, row * CLOUD.SPACING - CLOUD_HALF_SIDE, height);
                colours.push(...rgb);
            }
        }
    });
    const count = positions.length / 3;
    const json = Buffer.from(JSON.stringify({ POINTS_LENGTH: count, POSITION: { byteOffset: 0 }, RGB: { byteOffset: count * 12 } }));
    const featureJson = Buffer.concat([json, Buffer.alloc((8 - (HEADER + json.length) % 8) % 8, 0x20)]);
    const featureBinary = pad(Buffer.concat([Buffer.from(new Float32Array(positions).buffer), Buffer.from(new Uint8Array(colours))]), 0, 8);
    const header = Buffer.alloc(HEADER);
    header.write('pnts', 0);
    header.writeUInt32LE(1, 4);
    header.writeUInt32LE(HEADER + featureJson.length + featureBinary.length, 8);
    header.writeUInt32LE(featureJson.length, 12);
    header.writeUInt32LE(featureBinary.length, 16);
    header.writeUInt32LE(0, 20);
    header.writeUInt32LE(0, 24);
    return Buffer.concat([header, featureJson, featureBinary]);
}

/** Matrix placing a local east-north-up frame on the WGS84 ellipsoid, column by column. */
function eastNorthUp(longitude, latitude) {
    const lambda = longitude * Math.PI / 180;
    const phi = latitude * Math.PI / 180;
    const a = 6378137;
    const e2 = 0.00669437999014;
    const n = a / Math.sqrt(1 - e2 * Math.sin(phi) ** 2);
    const position = [n * Math.cos(phi) * Math.cos(lambda), n * Math.cos(phi) * Math.sin(lambda), n * (1 - e2) * Math.sin(phi)];
    const east = [-Math.sin(lambda), Math.cos(lambda), 0];
    const north = [-Math.sin(phi) * Math.cos(lambda), -Math.sin(phi) * Math.sin(lambda), Math.cos(phi)];
    const up = [Math.cos(phi) * Math.cos(lambda), Math.cos(phi) * Math.sin(lambda), Math.sin(phi)];
    return [...east, 0, ...north, 0, ...up, 0, ...position, 1];
}

const centre = MIN.map((min, axis) => (min + MAX[axis]) / 2);
const [halfEast, halfNorth, halfUp] = MIN.map((min, axis) => (MAX[axis] - min) / 2);
const tileset = (content) => ({
    asset: { version: '1.0' },
    // The attributes the style editor offers for its filters; the ones without a range are read as texts.
    properties: {
        height: { minimum: Math.min(...ATTRIBUTES.height), maximum: Math.max(...ATTRIBUTES.height) },
        name: {},
        category: {}
    },
    geometricError: 200,
    root: {
        transform: eastNorthUp(LONGITUDE, LATITUDE),
        boundingVolume: { box: [...centre, halfEast, 0, 0, 0, halfNorth, 0, 0, 0, halfUp] },
        geometricError: 0,
        refine: 'ADD',
        content: { uri: content }
    }
});

mkdirSync(output, { recursive: true });
for (const [name, content, lit] of [['tileset.json', 'building.b3dm', false], ['tileset-lit.json', 'building-lit.b3dm', true]]) {
    writeFileSync(path.join(output, name), JSON.stringify(tileset(content), null, 2) + '\n');
    writeFileSync(path.join(output, content), b3dm(lit));
}
writeFileSync(path.join(output, 'tileset-points.json'), JSON.stringify({
    asset: { version: '1.0' },
    geometricError: 200,
    root: {
        transform: eastNorthUp(LONGITUDE, LATITUDE),
        boundingVolume: { box: [CLOUD.SHIFT / 2, 0, 55, CLOUD_HALF_SIDE + CLOUD.SHIFT / 2, 0, 0, 0, CLOUD_HALF_SIDE, 0, 0, 0, 5] },
        // Under attenuation Cesium draws each point as wide as the error of its tile: the distance between the points.
        geometricError: CLOUD.SPACING,
        refine: 'ADD',
        content: { uri: 'points.pnts' }
    }
}, null, 2) + '\n');
writeFileSync(path.join(output, 'points.pnts'), pnts());
