/**
 * products - defines the GIA data layers, including grid construction, interpolation, and color scales.
 *
 * Copyright (c) 2014 Cameron Beccario
 * The MIT License - http://opensource.org/licenses/MIT
 *
 * https://github.com/cambecc/earth
 */
var products = function() {
    "use strict";

    var GIA_PATH = "/data/gia";
    var TOPO_PATH = "/data/topo";

    // The time slices available for the GIA model, sorted youngest to oldest: [{yearsAgo: 0, file: "gia-0ya.json"}, ...]
    var giaCatalog = µ.loadJson([GIA_PATH, "catalog.json"].join("/")).then(buildCatalog);

    var METERS = [
        {label: "m",  conversion: function(x) { return x; },        precision: 1},
        {label: "cm", conversion: function(x) { return x * 100; },  precision: 0},
        {label: "mm", conversion: function(x) { return x * 1000; }, precision: 0}
    ];

    var LAYERS = {

        // Relative sea level: height of the sea surface above the solid earth, compared with the present day.
        // Positive values (red) mean local sea level stood higher than it does now.
        "gia": {
            name: "Relative Sea Level Change",
            units: METERS,
            scale: {
                bounds: [-500, 500],
                gradient: µ.segmentedColorScale([
                    [-500, [0, 0, 32]],
                    [-400, [0, 0, 64]],
                    [-100, [0, 0, 255]],
                    [-1, [255, 255, 255]],  // white where there is no change
                    [1, [255, 255, 255]],
                    [100, [255, 0, 0]],
                    [400, [139, 0, 0]],
                    [500, [64, 0, 0]]
                ])
            },
            locate: function(yearsAgo) {
                return giaCatalog.then(function(catalog) {
                    var slice = nearestSlice(catalog, yearsAgo);
                    return {yearsAgo: slice.yearsAgo, resource: [GIA_PATH, slice.file].join("/")};
                });
            }
        },

        // Present day elevation around the coastline. Has no data far from the coast.
        "topo": {
            name: "Topography",
            units: METERS,
            scale: {
                bounds: [-500, 10],
                gradient: µ.segmentedColorScale([
                    [-500, [0, 0, 32]],
                    [-400, [0, 0, 64]],
                    [-100, [0, 0, 255]],
                    [-3, [255, 255, 255]],
                    [0, [0, 64, 0]],
                    [10, [0, 0, 0]]
                ])
            },
            locate: function() {
                return {yearsAgo: 0, resource: [TOPO_PATH, "low-filtered-coast.json"].join("/")};
            }
        }
    };

    /**
     * @param {Array} files file names having the form "gia-250ya.json"
     * @returns {Array} the time slices held by those files, sorted youngest to oldest.
     */
    function buildCatalog(files) {
        return files.map(function(file) {
            var match = /^gia-(\d+)ya\.json$/.exec(file);
            return match ? {yearsAgo: +match[1], file: file} : null;
        }).filter(µ.isValue).sort(function(a, b) {
            return a.yearsAgo - b.yearsAgo;
        });
    }

    /**
     * @returns {Object} the time slice closest to the specified number of years ago.
     */
    function nearestSlice(catalog, yearsAgo) {
        return catalog.reduce(function(best, slice) {
            return Math.abs(slice.yearsAgo - yearsAgo) < Math.abs(best.yearsAgo - yearsAgo) ? slice : best;
        });
    }

    /**
     * @param {Array} catalog the available time slices, sorted youngest to oldest.
     * @param {Number} yearsAgo the time to move from.
     * @param {Number} direction +1 to move further into the past, -1 to move toward the present.
     * @param {Number?} span how many years to move. If omitted, moves to the adjacent slice.
     * @returns {Number} the resulting time slice, in years ago. Stays within the available range.
     */
    function stepSlice(catalog, yearsAgo, direction, span) {
        var current = nearestSlice(catalog, yearsAgo);
        if (span) {
            return nearestSlice(catalog, current.yearsAgo + direction * span).yearsAgo;
        }
        return catalog[µ.clamp(catalog.indexOf(current) + direction, 0, catalog.length - 1)].yearsAgo;
    }

    function bilinearInterpolate(x, y, g00, g10, g01, g11) {
        var rx = (1 - x);
        var ry = (1 - y);
        return g00 * rx * ry + g10 * x * ry + g01 * rx * y + g11 * x * y;
    }

    /**
     * Builds an interpolator for the specified record, which holds a regular lat/lon grid. Example:
     *
     *     {
     *       "header": {
     *         "centerName": "GI36 Ice History with VM2",
     *         "nx": 1024,
     *         "ny": 512,
     *         "lo1": 0.3515625,
     *         "la1": 89.73,
     *         "dx": 0.3516,
     *         "dy": 0.3512
     *       },
     *       "data": [-44.84, -44.83, -44.82, ...]
     *     }
     *
     * Longitude increases from lo1 and latitude decreases from la1. Missing values are null.
     */
    function buildGrid(record) {
        var header = record.header, data = record.data;
        var λ0 = header.lo1, φ0 = header.la1;  // the grid's origin (e.g., 0.0E, 90.0N)
        var Δλ = header.dx, Δφ = header.dy;    // distance between grid points (e.g., 2.5 deg lon, 2.5 deg lat)
        var ni = header.nx, nj = header.ny;    // number of grid points W-E and N-S (e.g., 144 x 73)

        var isContinuous = Math.abs(ni * Δλ - 360) < Δλ;
        if (isContinuous) {
            Δλ = 360 / ni;  // dx is rounded in the file, and the error adds up over a full circle
        }

        function interpolate(λ, φ) {
            var i = µ.floorMod(λ - λ0, 360) / Δλ;  // calculate longitude index in wrapped range [0, 360)
            var j = (φ0 - φ) / Δφ;                 // calculate latitude index in direction +90 to -90

            //         1      2           After converting λ and φ to fractional grid indexes i and j, we find the
            //        fi  i   ci          four points "G" that enclose point (i, j). These points are at the four
            //         | =1.4 |           corners specified by the floor and ceiling of i and j. For example, given
            //      ---G--|---G--- fj 8   i = 1.4 and j = 8.3, the four surrounding grid points are (1, 8), (2, 8),
            //    j ___|_ .   |           (1, 9) and (2, 9).
            //  =8.3   |      |
            //      ---G------G--- cj 9   Note that for wrapped grids, the column after the last is the first.
            //         |      |

            if (j <= -1 || j >= nj) return null;
            j = µ.clamp(j, 0, nj - 1);  // the outermost rows sit just short of the poles, so extend them to cover

            var fi = Math.floor(i), ci = fi + 1;
            var fj = Math.floor(j), cj = Math.min(fj + 1, nj - 1);
            if (ci >= ni) {
                if (!isContinuous) return null;
                fi = fi % ni;
                ci = ci % ni;
            }

            var g00 = data[fj * ni + fi], g10 = data[fj * ni + ci];
            var g01 = data[cj * ni + fi], g11 = data[cj * ni + ci];
            if (µ.isValue(g00) && µ.isValue(g10) && µ.isValue(g01) && µ.isValue(g11)) {
                return bilinearInterpolate(i - Math.floor(i), j - fj, g00, g10, g01, g11);
            }
            return null;
        }

        return {
            source: header.centerName,
            interpolate: interpolate,
            forEachPoint: function(cb) {
                for (var j = 0, p = 0; j < nj; j++) {
                    for (var i = 0; i < ni; i++, p++) {
                        cb(µ.floorMod(180 + λ0 + i * Δλ, 360) - 180, φ0 - j * Δφ, data[p]);
                    }
                }
            }
        };
    }

    /**
     * Downloads the data for a layer.
     * @param {String} layerName the layer's name, as found in the "layers" set.
     * @param {Number} yearsAgo the desired time. The closest available time slice is used.
     * @returns {Object} a promise for a grid: {layer:, name:, yearsAgo:, source:, units:, scale:, interpolate:, ...}
     */
    function load(layerName, yearsAgo) {
        var layer = LAYERS[layerName];
        return when(layer.locate(yearsAgo)).then(function(location) {
            return µ.loadJson(location.resource).then(function(records) {
                return _.extend(buildGrid(records[0]), {
                    layer: layerName,
                    name: layer.name,
                    units: layer.units,
                    scale: layer.scale,
                    yearsAgo: location.yearsAgo
                });
            });
        });
    }

    return {
        layers: d3.set(_.keys(LAYERS)),
        load: load,
        giaCatalog: giaCatalog,  // a promise for the available time slices
        nearestSlice: nearestSlice,
        stepSlice: stepSlice,
        // exposed for testing
        buildCatalog: buildCatalog,
        buildGrid: buildGrid
    };

}();
