/**
 * relief - the shaded relief image drawn on the globe underneath the data overlay.
 *
 * The images are equirectangular, spanning 180°W-180°E and 90°N-90°S. They are loaded once and shared by all
 * projections. A small image is shown until the detailed one arrives. From then on, the detailed image is used when
 * the globe is at rest, and a reduced copy of it while the globe is moving.
 */
var relief = function() {
    "use strict";

    var OPACITY = 0.7;             // relief opacity over the plain globe, in the range [0, 1]
    var MAX_MOBILE_WIDTH = 4096;   // mobile browsers cannot decode the detailed image at its full size
    var REDUCED_WIDTH = 1600;      // width of the copy used while the globe is moving

    var reduced = null, detailed = null;  // textures, when loaded: {width:, height:, data:}

    /**
     * @returns {Object} the pixels of the specified image, scaled down if necessary to fit maxWidth.
     */
    function buildTexture(img, maxWidth) {
        var width = Math.min(img.width, maxWidth), height = Math.round(img.height * width / img.width);
        var canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        var g = canvas.getContext("2d");
        g.drawImage(img, 0, 0, width, height);
        return {width: width, height: height, data: g.getImageData(0, 0, width, height).data};
    }

    function loadImage(resource) {
        var d = when.defer(), img = new window.Image();
        img.onload = function() {
            d.resolve(img);
        };
        img.onerror = function() {
            d.reject("Cannot load image: " + resource);
        };
        img.src = resource;
        return d.promise;
    }

    /**
     * Loads the relief images, smallest first.
     * @param {Function} onLoad invoked each time an image becomes available.
     * @returns {Object} a promise that rejects if an image cannot be loaded.
     */
    function load(onLoad) {
        return loadImage("/relief-low.jpg").then(function(img) {
            reduced = buildTexture(img, Infinity);
            onLoad();
            return loadImage("/relief.jpg");
        }).then(function(img) {
            reduced = buildTexture(img, REDUCED_WIDTH);
            detailed = buildTexture(img, µ.isMobile() ? MAX_MOBILE_WIDTH : Infinity);
            onLoad();
        });
    }

    /**
     * @param {Boolean} isDetailed true to use the detailed image, if it is available.
     * @returns {Function} a function(λ, φ, data, i) that writes the relief color at (λ, φ) into the rgba array data
     *          at index i, or null if no image has loaded yet.
     */
    function painter(isDetailed) {
        var texture = isDetailed && detailed || reduced;
        if (!texture) return null;

        var pixels = texture.data, width = texture.width;
        var xMax = texture.width - 1, yMax = texture.height - 1;
        var alpha = Math.round(OPACITY * 255);

        return function(λ, φ, data, i) {
            var x = Math.round(µ.floorMod(λ + 180, 360) / 360 * xMax);
            var y = Math.round(µ.clamp((90 - φ) / 180, 0, 1) * yMax);
            var j = (y * width + x) * 4;
            data[i    ] = pixels[j    ];
            data[i + 1] = pixels[j + 1];
            data[i + 2] = pixels[j + 2];
            data[i + 3] = alpha;
        };
    }

    return {
        load: load,
        painter: painter
    };

}();
