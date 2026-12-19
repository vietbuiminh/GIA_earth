/*
 * build-topo - builds the topography used by the Topo layer from the GEBCO 2025 Grid (sub-ice topography).
 *
 *     node build-topo.js [directory holding the gebco_2025_sub_ice_*.tif files]
 *
 * Download the GeoTIFF files from https://www.gebco.net. Requires GDAL's gdal_translate to be on the path.
 *
 * Each cell of the result is the average elevation of the 30 x 30 GEBCO cells it covers. The full range of elevations
 * is needed, not just the area around today's coastline, because the land near the former ice sheets has since risen by
 * hundreds of meters.
 */

"use strict";

const {execFileSync} = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const TILES_X = 4, TILES_Y = 2;  // GEBCO is distributed as 90 x 90 degree tiles
const TILE_SIZE = 720;           // cells along each side of a tile in the result
const CELL = 90 / TILE_SIZE;     // degrees

const source = process.argv[2] || "public/data/gebco_2025_sub_ice_topo_geotiff";
const target = "public/data/topo/gebco-2025-sub-ice.json";

/**
 * Drops digits that make no difference, to reduce the size of the download. Elevations close to sea level need more than
 * whole meters, or they would show up as steps in the shoreline. Those beyond the range of relative sea level (about
 * -300 to 700 m) can never be at the shoreline.
 */
function round(value) {
    const distance = Math.abs(value), precision = distance < 20 ? 0.1 : distance < 800 ? 1 : 10;
    return +(Math.round(value / precision) * precision).toFixed(1) + 0;  // + 0 avoids negative zero
}

const nx = TILES_X * TILE_SIZE, ny = TILES_Y * TILE_SIZE;
const data = new Array(nx * ny);
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "topo-"));

for (let ty = 0; ty < TILES_Y; ty++) {
    for (let tx = 0; tx < TILES_X; tx++) {
        const north = 90 - ty * 90, west = -180 + tx * 90, deg = n => n.toFixed(1);
        const name = `gebco_2025_sub_ice_n${deg(north)}_s${deg(north - 90)}_w${deg(west)}_e${deg(west + 90)}`;
        const raw = path.join(temp, name + ".bin");
        console.log(name);
        execFileSync("gdal_translate", ["-q", "-ot", "Float32", "-of", "ENVI", "-r", "average",
            "-outsize", TILE_SIZE, TILE_SIZE, path.join(source, name + ".tif"), raw], {stdio: "inherit"});
        const bytes = fs.readFileSync(raw);
        for (let y = 0; y < TILE_SIZE; y++) {
            for (let x = 0; x < TILE_SIZE; x++) {
                const value = bytes.readFloatLE((y * TILE_SIZE + x) * 4);
                data[(ty * TILE_SIZE + y) * nx + tx * TILE_SIZE + x] = round(value);
            }
        }
    }
}
fs.rmSync(temp, {recursive: true});

const header = {
    centerName: "GEBCO 2025",
    parameterNumberName: "elevation",
    parameterUnit: "meters",
    nx: nx, ny: ny,
    lo1: -180 + CELL / 2, la1: 90 - CELL / 2,
    dx: CELL, dy: CELL
};
fs.writeFileSync(target, JSON.stringify([{header: header, data: data}]));
console.log(`Wrote ${target}: ${nx} x ${ny}, ${(fs.statSync(target).size / 1e6).toFixed(1)} MB`);
