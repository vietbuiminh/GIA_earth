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
    var ICE_PATH = "/data/ice";
    var TOPO_RESOURCE = "/data/topo/gebco-2025-sub-ice.json";

    var ICE_DENSITY = 920, WATER_DENSITY = 1000;  // kg/m³, the values used to calculate relative sea level

    var MIN_ICE_THICKNESS = 10;   // meters, anything less is treated as no ice
    var MARGIN_RESOLUTION = 0.25;  // degrees between the points used to trace the edge of the ice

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
            opacity: 0.4,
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
            load: loadSlice
        },

        // Elevation relative to the sea level of the time, so the shoreline is where it crosses zero.
        "topo": {
            name: "Topography adjusted for RSL",
            units: METERS,
            opacity: 0.75,
            hasShoreline: true,
            iceGradient: µ.segmentedColorScale([
                [0, [186, 208, 226]],
                [1000, [222, 234, 244]],
                [3000, [255, 255, 255]]
            ]),
            scale: {
                bounds: [-500, 500],
                gradient: µ.segmentedColorScale([
                    [-500, [6, 16, 56]],
                    [-200, [16, 48, 122]],
                    [-50, [52, 112, 190]],
                    [0, [172, 212, 238]],
                    [0, [64, 112, 56]],  // abrupt change from water to land
                    [100, [124, 146, 80]],
                    [500, [150, 120, 78]]
                ])
            },
            load: function(yearsAgo, showIce) {
                return when.join(
                    fetchTopography(TOPO_RESOURCE),
                    loadSlice(yearsAgo),
                    showIce ? loadIce(yearsAgo) : null
                ).then(function(grids) {
                    return adjustTopography(grids[0], grids[1], grids[2]);
                });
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
     * Calculates the topography of the past. Relative sea level is how much higher the sea surface stood against the
     * land than it does today, so the elevation of the land above the sea of the time is today's elevation minus RSL.
     *
     * @param topography the grid of present day elevations.
     * @param slice the grid of relative sea level at the desired time.
     * @param {Object?} ice the grid of ice thickness at the desired time, if ice should be included.
     * @returns {Object} a grid of elevations relative to the sea level of that time. If ice is included, the grid has the
     *          function groundedIce(λ, φ) which returns the thickness of the ice resting on the ground, and iceMargin which
     *          is the edge of that ice as GeoJSON. Ice that is too thin to reach the bottom would float, and counts as water.
     */
    function adjustTopography(topography, slice, ice) {

        function interpolate(λ, φ) {
            var elevation = topography.interpolate(λ, φ), rsl = slice.interpolate(λ, φ);
            return µ.isValue(elevation) && µ.isValue(rsl) ? elevation - rsl : null;
        }

        /**
         * @returns {Number} a positive number where there is grounded ice, changing smoothly to negative across its edge.
         */
        function iceBalance(λ, φ) {
            var isWeighedDown = ice.interpolate(λ, φ) * ICE_DENSITY / WATER_DENSITY + interpolate(λ, φ);  // in meters
            return Math.min(ice.extent(λ, φ) - 0.5, isWeighedDown / 100);
        }

        return {
            groundedIce: !ice ? null : function(λ, φ) {
                return iceBalance(λ, φ) > 0 ? ice.interpolate(λ, φ) : 0;
            },
            iceMargin: !ice ? null : traceMargin(iceBalance),
            source: topography.source + " + " + slice.source,
            yearsAgo: slice.yearsAgo,
            interpolate: interpolate,
            forEachPoint: slice.forEachPoint  // show the points of the GIA model
        };
    }

    /**
     * @param {Function} f a function(λ, φ) that returns a number.
     * @returns {Object} the lines along which the function crosses zero, as GeoJSON.
     */
    function traceMargin(f) {
        var nx = 360 / MARGIN_RESOLUTION + 1, ny = 180 / MARGIN_RESOLUTION, values = new Float32Array(nx * ny);

        function coordinates(point) {
            return [-180 + point[0] * MARGIN_RESOLUTION, 90 - (point[1] + 0.5) * MARGIN_RESOLUTION];
        }

        for (var j = 0, p = 0; j < ny; j++) {
            for (var i = 0; i < nx; i++, p++) {
                var coord = coordinates([i, j]);
                values[p] = f(coord[0], coord[1]);
            }
        }
        return {
            type: "MultiLineString",
            coordinates: µ.contour(nx, ny, values).map(function(line) { return line.map(coordinates); })
        };
    }

    /**
     * @param {Function} load a function(key) that returns a promise.
     * @returns {Function} a function that behaves like load, but remembers the result for the most recent key.
     */
    function rememberLast(load) {
        var lastKey, last = null;
        return function(key) {
            if (!last || key !== lastKey) {
                lastKey = key;
                var current = load(key);
                last = current;
                current.otherwise(function() {
                    last = last === current ? null : last;  // allow another attempt
                });
            }
            return last;
        };
    }

    // Remember what was loaded last, so switching between layers does not download it again.
    var fetchSlice = rememberLast(fetchGrid), fetchTopography = rememberLast(fetchGrid), fetchIce = rememberLast(fetchIceGrid);

    function fetchGrid(resource) {
        return µ.loadJson(resource).then(function(records) {
            return buildGrid(records[0]);
        });
    }

    /**
     * @returns {Object} a promise for a grid of ice thickness, with the additional function extent(λ, φ) that returns 1
     *          where there is ice and 0 where there is none. It is 0.5 halfway between grid points with and without ice,
     *          which is where the edge of the ice is. Thickness alone cannot tell, because interpolation spreads a thin
     *          layer of ice all the way to the next grid point.
     */
    function fetchIceGrid(resource) {
        return µ.loadJson(resource).then(function(records) {
            var record = records[0], extent = buildGrid({
                header: record.header,
                data: record.data.map(function(thickness) { return thickness >= MIN_ICE_THICKNESS ? 1 : 0; })
            });
            return _.extend(buildGrid(record), {extent: extent.interpolate});
        });
    }

    /**
     * @returns {Object} a promise for the grid of relative sea level at the time closest to the one specified.
     */
    function loadSlice(yearsAgo) {
        return giaCatalog.then(function(catalog) {
            var slice = nearestSlice(catalog, yearsAgo);
            return fetchSlice([GIA_PATH, slice.file].join("/")).then(function(grid) {
                return _.extend({yearsAgo: slice.yearsAgo}, grid);
            });
        });
    }

    /**
     * @returns {Object} a promise for the grid of ice thickness at the time of the closest GIA time slice.
     */
    function loadIce(yearsAgo) {
        return giaCatalog.then(function(catalog) {
            return fetchIce([ICE_PATH, "ice-" + nearestSlice(catalog, yearsAgo).yearsAgo + "ya.json"].join("/"));
        });
    }

    /**
     * Loads the data for a layer.
     * @param {String} layerName the layer's name, as found in the "layers" set.
     * @param {Number} yearsAgo the desired time. The closest available time slice is used.
     * @param {Boolean?} showIce true to include ice sheets, for layers that support it.
     * @returns {Object} a promise for a grid: {layer:, name:, yearsAgo:, source:, units:, scale:, interpolate:, ...}
     */
    function load(layerName, yearsAgo, showIce) {
        var layer = LAYERS[layerName];
        return layer.load(yearsAgo, showIce).then(function(grid) {
            return _.extend({layer: layerName}, _.omit(layer, "load"), grid);
        });
    }

    return {
        layers: d3.set(_.keys(LAYERS)),
        load: load,
        giaCatalog: giaCatalog,  // a promise for the available time slices
        nearestSlice: nearestSlice,
        stepSlice: stepSlice,
        // exposed for testing
        adjustTopography: adjustTopography,
        buildCatalog: buildCatalog,
        buildGrid: buildGrid
    };

}();
