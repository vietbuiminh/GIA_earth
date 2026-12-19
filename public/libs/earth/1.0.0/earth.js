/**
 * earth - draws glacial isostatic adjustment (GIA) model output over an interactive globe.
 *
 * Copyright (c) 2014 Cameron Beccario
 * The MIT License - http://opensource.org/licenses/MIT
 *
 * https://github.com/cambecc/earth
 */
(function() {
    "use strict";

    var MAX_TASK_TIME = 100;                  // amount of time before a task yields control (millis)
    var MIN_SLEEP_TIME = 25;                  // amount of time a task waits before resuming (millis)
    var MIN_MOVE = 4;                         // slack before a drag operation beings (pixels)
    var MOVE_END_WAIT = 1000;                 // time to wait for a move operation to be considered done (millis)

    var SHORELINE_COLOR = [255, 208, 64, 255];  // color of the shoreline at the selected time, as rgba
    var SELECT_TIME_WAIT = 250;               // time to wait for the time slider to settle before loading data (millis)
    var MAX_DRAFT_SAMPLES = 60000;            // number of points to sample per frame while the globe is moving
    var MAX_DRAFT_RESOLUTION = 0.5;           // samples per pixel, along each axis, while the globe is moving

    var REMAINING = "▫▫▫▫▫▫▫▫▫▫▫▫▫▫▫▫▫▫▫▫▫▫";   // glyphs for remaining progress bar
    var COMPLETED = "▪▪▪▪▪▪▪▪▪▪▪▪▪▪▪▪▪▪▪▪▪▪";   // glyphs for completed progress bar

    var view = µ.view();
    var log = µ.log();

    /**
     * An object to display various types of messages to the user.
     */
    var report = function() {
        var s = d3.select("#status"), p = d3.select("#progress"), total = REMAINING.length;
        return {
            status: function(msg) {
                return s.classed("bad") ? s : s.text(msg);  // errors are sticky until reset
            },
            error: function(err) {
                var msg = err.status ? err.status + " " + err.message : err;
                switch (err.status) {
                    case -1: msg = "Server Down"; break;
                    case 404: msg = "No Data"; break;
                }
                log.error(err);
                return s.classed("bad", true).text(msg);
            },
            reset: function() {
                return s.classed("bad", false).text("");
            },
            progress: function(amount) {  // amount of progress to report in the range [0, 1]
                if (0 <= amount && amount < 1) {
                    var i = Math.ceil(amount * total);
                    var bar = COMPLETED.slice(0, i) + REMAINING.slice(0, total - i);
                    return p.classed("invisible", false).text(bar);
                }
                return p.classed("invisible", true).text("");  // progress complete
            }
        };
    }();

    function newAgent() {
        return µ.newAgent().on({"reject": report.error, "fail": report.error});
    }

    // Construct the page's main internal components:

    var configuration =
        µ.buildConfiguration(globes, products.layers);  // holds the page's current configuration settings
    var inputController = buildInputController();       // interprets drag/zoom operations
    var meshAgent = newAgent();      // map data for the earth
    var globeAgent = newAgent();     // the model of the globe
    var gridAgent = newAgent();      // the grid of GIA data
    var rendererAgent = newAgent();  // the globe SVG renderer
    var samplesAgent = newAgent();   // the geographic location of every pixel in the view

    /**
     * The input controller is an object that translates move operations (drag and/or zoom) into mutations of the
     * current globe's projection, and emits events so other page components can react to these move operations.
     *
     * D3's built-in Zoom behavior is used to bind to the document's drag/zoom events, and the input controller
     * interprets D3's events as move operations on the globe. This method is complicated due to the complex
     * event behavior that occurs during drag and zoom.
     *
     * D3 move operations usually occur as "zoomstart" -> ("zoom")* -> "zoomend" event chain. During "zoom" events
     * the scale and mouse may change, implying a zoom or drag operation accordingly. These operations are quite
     * noisy. What should otherwise be one smooth continuous zoom is usually comprised of several "zoomstart" ->
     * "zoom" -> "zoomend" event chains. A debouncer is used to eliminate the noise by waiting a short period of
     * time to ensure the user has finished the move operation.
     *
     * The "zoom" events may not occur; a simple click operation occurs as: "zoomstart" -> "zoomend". There is
     * additional logic for other corner cases, such as spurious drags which move the globe just a few pixels
     * (most likely unintentional), and the tendency for some touch devices to issue events out of order:
     * "zoom" -> "zoomstart" -> "zoomend".
     *
     * This object emits clean "moveStart" -> ("move")* -> "moveEnd" events for move operations, and "click" events
     * for normal clicks. Spurious moves emit no events.
     */
    function buildInputController() {
        var globe, op = null;

        /**
         * @returns {Object} an object to represent the state for one move operation.
         */
        function newOp(startMouse, startScale) {
            return {
                type: "click",  // initially assumed to be a click operation
                startMouse: startMouse,
                startScale: startScale,
                manipulator: globe.manipulator(startMouse, startScale)
            };
        }

        var zoom = d3.behavior.zoom()
            .on("zoomstart", function() {
                op = op || newOp(d3.mouse(this), zoom.scale());  // a new operation begins
            })
            .on("zoom", function() {
                var currentMouse = d3.mouse(this), currentScale = d3.event.scale;
                op = op || newOp(currentMouse, 1);  // Fix bug on some browsers where zoomstart fires out of order.
                if (op.type === "click" || op.type === "spurious") {
                    var distanceMoved = µ.distance(currentMouse, op.startMouse);
                    if (currentScale === op.startScale && distanceMoved < MIN_MOVE) {
                        // to reduce annoyance, ignore op if mouse has barely moved and no zoom is occurring
                        op.type = distanceMoved > 0 ? "click" : "spurious";
                        return;
                    }
                    dispatch.trigger("moveStart");
                    op.type = "drag";
                }
                if (currentScale != op.startScale) {
                    op.type = "zoom";  // whenever a scale change is detected, (stickily) switch to a zoom operation
                }

                // when zooming, ignore whatever the mouse is doing--really cleans up behavior on touch devices
                op.manipulator.move(op.type === "zoom" ? null : currentMouse, currentScale);
                dispatch.trigger("move");
            })
            .on("zoomend", function() {
                op.manipulator.end();
                if (op.type === "click") {
                    dispatch.trigger("click", op.startMouse, globe.projection.invert(op.startMouse) || []);
                }
                else if (op.type !== "spurious") {
                    signalEnd();
                }
                op = null;  // the drag/zoom/click operation is over
            });

        var signalEnd = _.debounce(function() {
            if (!op || op.type !== "drag" && op.type !== "zoom") {
                configuration.save({orientation: globe.orientation()}, {source: "moveEnd"});
                dispatch.trigger("moveEnd");
            }
        }, MOVE_END_WAIT);  // wait for a bit to decide if user has stopped moving the globe

        d3.select("#display").call(zoom);
        d3.select("#show-location").on("click", function() {
            if (navigator.geolocation) {
                report.status("Finding current position...");
                navigator.geolocation.getCurrentPosition(function(pos) {
                    report.status("");
                    var coord = [pos.coords.longitude, pos.coords.latitude], rotate = globe.locate(coord);
                    if (rotate) {
                        globe.projection.rotate(rotate);
                        configuration.save({orientation: globe.orientation()});  // triggers reorientation
                    }
                    dispatch.trigger("click", globe.projection(coord), coord);
                }, function(err) {
                    log.error(err);
                    report.error("Position unavailable");
                });
            }
        });

        function reorient() {
            var options = arguments[3] || {};
            if (!globe || options.source === "moveEnd") {
                // reorientation occurred because the user just finished a move operation, so globe is already
                // oriented correctly.
                return;
            }
            dispatch.trigger("moveStart");
            globe.orientation(configuration.get("orientation"), view);
            zoom.scale(globe.projection.scale());
            dispatch.trigger("moveEnd");
        }

        var dispatch = _.extend({
            globe: function(_) {
                if (_) {
                    globe = _;
                    zoom.scaleExtent(globe.scaleExtent());
                    reorient();
                }
                return _ ? this : globe;
            }
        }, Backbone.Events);
        return dispatch.listenTo(configuration, "change:orientation", reorient);
    }

    /**
     * @param resource the GeoJSON resource's URL
     * @returns {Object} a promise for GeoJSON topology features: {boundaryLo:, boundaryHi:}
     */
    function buildMesh(resource) {
        var cancel = this.cancel;
        report.status("Downloading...");
        return µ.loadJson(resource).then(function(topo) {
            if (cancel.requested) return null;
            log.time("building meshes");
            var o = topo.objects;
            var coastLo = topojson.feature(topo, µ.isMobile() ? o.coastline_tiny : o.coastline_110m);
            var coastHi = topojson.feature(topo, µ.isMobile() ? o.coastline_110m : o.coastline_50m);
            var lakesLo = topojson.feature(topo, µ.isMobile() ? o.lakes_tiny : o.lakes_110m);
            var lakesHi = topojson.feature(topo, µ.isMobile() ? o.lakes_110m : o.lakes_50m);
            log.timeEnd("building meshes");
            return {
                coastLo: coastLo,
                coastHi: coastHi,
                lakesLo: lakesLo,
                lakesHi: lakesHi
            };
        });
    }

    /**
     * @param {String} projectionName the desired projection's name.
     * @returns {Object} a promise for a globe object.
     */
    function buildGlobe(projectionName) {
        var builder = globes.get(projectionName);
        if (!builder) {
            return when.reject("Unknown projection: " + projectionName);
        }
        return when(builder(view));
    }

    var downloadsInProgress = 0;

    /**
     * @returns {Object} a promise for the grid of data described by the current configuration.
     */
    function buildGrid() {
        report.status("Downloading...");
        log.time("build grid");
        downloadsInProgress++;
        var attr = configuration.attributes;
        return products.load(attr.layer, attr.yearsAgo, attr.showIce).ensure(function() {
            downloadsInProgress--;
            log.timeEnd("build grid");
        });
    }

    // The time chosen by the user but not yet applied to the configuration, or null if there is none.
    var selectedYearsAgo = null;

    /**
     * Choose a time to show. The menu responds at once, but because each time slice is a large download, the data is
     * loaded only after the user has settled on a choice.
     */
    function selectTime(yearsAgo) {
        selectedYearsAgo = yearsAgo;
        showTime(yearsAgo);
        applySelectedTime();
    }

    var applySelectedTime = _.debounce(function() {
        var yearsAgo = selectedYearsAgo;
        selectedYearsAgo = null;
        configuration.save({yearsAgo: yearsAgo});
    }, SELECT_TIME_WAIT);

    /**
     * Sets up the time slider and the buttons next to it. Positions on the slider are negative years ago, so time runs
     * from the past on the left to the present on the right.
     *
     * @param {Array} catalog the available time slices, sorted youngest to oldest.
     */
    function initTimeControl(catalog) {
        var slider = d3.select("#time-slider");

        function step(direction, span) {
            var from = selectedYearsAgo !== null ? selectedYearsAgo : configuration.get("yearsAgo");
            selectTime(products.stepSlice(catalog, from, direction, span));
        }

        slider.property("disabled", false).attr("min", -_.last(catalog).yearsAgo).attr("max", -_.first(catalog).yearsAgo);
        slider.on("input", function() {
            selectTime(products.nearestSlice(catalog, -this.value).yearsAgo);
        });
        slider.on("keydown", function() {
            // Slices are not evenly spaced, so step through them rather than by a fixed number of years.
            var steps = {
                ArrowLeft: [+1], ArrowDown: [+1], ArrowRight: [-1], ArrowUp: [-1], PageDown: [+1, 1000], PageUp: [-1, 1000]
            };
            if (_.has(steps, d3.event.key)) {
                d3.event.preventDefault();
                step.apply(null, steps[d3.event.key]);
            }
        });
        d3.select("#nav-backward").on("click", function() { step(+1); });
        d3.select("#nav-forward").on("click", function() { step(-1); });
    }

    function buildRenderer(mesh, globe) {
        if (!mesh || !globe) return null;

        report.status("Rendering Globe...");
        log.time("rendering map");

        // UNDONE: better way to do the following?
        var dispatch = _.clone(Backbone.Events);
        if (rendererAgent._previous) {
            rendererAgent._previous.stopListening();
        }
        rendererAgent._previous = dispatch;

        // First clear map and foreground svg contents.
        µ.removeChildren(d3.select("#map").node());
        µ.removeChildren(d3.select("#foreground").node());
        // Create new map svg elements.
        globe.defineMap(d3.select("#map"), d3.select("#foreground"));

        var path = d3.geo.path().projection(globe.projection).pointRadius(7);
        var coastline = d3.select(".coastline");
        var lakes = d3.select(".lakes");
        d3.selectAll("path").attr("d", path);  // do an initial draw -- fixes issue with safari

        function drawLocationMark() {
            if (activeLocation) {
                var mark = d3.select(".location-mark");
                if (!mark.node()) {
                    mark = d3.select("#foreground").append("path").attr("class", "location-mark");
                }
                mark.datum({type: "Point", coordinates: activeLocation}).attr("d", path);
            }
        }

        function drawIceMargin() {
            var grid = gridAgent.value(), isVisible = !!grid && !!grid.iceMargin && configuration.get("overlay") !== "off";
            d3.select(".ice-margin").datum(isVisible ? grid.iceMargin : null).attr("d", path);
        }

        // Redraw the lines and the colors together so they stay aligned, at most once per animation frame. This
        // helps with slow devices that would get overwhelmed by too many redraw events.
        var pendingFrame = null;

        function drawFrame() {
            pendingFrame = null;
            d3.selectAll("path").attr("d", path);
            showSamples(draftSamples(globe));
        }

        function cancelFrame() {
            window.cancelAnimationFrame(pendingFrame);
            pendingFrame = null;
        }

        // Attach to map rendering events on input controller.
        dispatch.listenTo(
            inputController, {
                moveStart: function() {
                    coastline.datum(mesh.coastLo);
                    lakes.datum(mesh.lakesLo);
                    rendererAgent.trigger("start");
                },
                move: function() {
                    pendingFrame = pendingFrame || window.requestAnimationFrame(drawFrame);
                },
                moveEnd: function() {
                    cancelFrame();
                    coastline.datum(mesh.coastHi);
                    lakes.datum(mesh.lakesHi);
                    drawLocationMark();
                    drawIceMargin();
                    drawFrame();
                    rendererAgent.trigger("render");
                }
            });
        dispatch.listenTo(rendererAgent, "mark", drawLocationMark);
        dispatch.listenTo(gridAgent, "update", drawIceMargin);
        dispatch.listenTo(configuration, "change:overlay", drawIceMargin);

        // Finally, inject the globe model into the input controller. Do it on the next event turn to ensure
        // renderer is fully set up before events start flowing.
        when(true).then(function() {
            inputController.globe(globe);
        });

        log.timeEnd("rendering map");
        return "ready";
    }

    /**
     * Prepares to determine the geographic location of points on the screen. All colors drawn on the globe are
     * derived from these samples, so the projection need be evaluated only once no matter how many layers are
     * drawn, and need not be evaluated again when only the data changes.
     *
     * @param globe the globe to sample.
     * @param {Number} resolution samples per pixel along each axis: 1 samples every pixel, 0.5 every other pixel.
     * @returns {Object} {width:, height:, resolution:, coords:, y:, yMax:, sampleRow:} where coords is an array with
     *          layout [λ, φ, λ, φ, ...]. Points outside the globe are NaN.
     */
    function newSamples(globe, resolution) {
        var width = Math.ceil(view.width * resolution), height = Math.ceil(view.height * resolution);

        // Draw the outline of the globe on a detached canvas to learn which points are inside it.
        var canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        var g = canvas.getContext("2d", {willReadFrequently: true});
        g.scale(resolution, resolution);
        globe.defineMask(g);
        g.fillStyle = "rgba(0, 0, 0, 1)";
        g.fill();
        var mask = g.getImageData(0, 0, width, height).data;  // layout: [r, g, b, a, r, g, b, a, ...]

        var coords = new Float32Array(width * height * 2);
        for (var i = 0; i < coords.length; i++) {
            coords[i] = NaN;
        }

        var projection = globe.projection, bounds = globe.bounds(view), point = [];
        var xMin = Math.floor(bounds.x * resolution), xMax = Math.min(Math.ceil(bounds.xMax * resolution), width - 1);

        return {
            width: width,
            height: height,
            resolution: resolution,
            coords: coords,
            y: Math.floor(bounds.y * resolution),
            yMax: Math.min(Math.ceil(bounds.yMax * resolution), height - 1),
            sampleRow: function(y) {
                for (var x = xMin; x <= xMax; x++) {
                    var i = y * width + x;
                    if (mask[i * 4 + 3] > 0) {  // non-zero alpha means point is inside the globe
                        point[0] = (x + 0.5) / resolution - 0.5;
                        point[1] = (y + 0.5) / resolution - 0.5;
                        var coord = projection.invert(point);
                        if (coord) {
                            coords[i * 2] = coord[0];
                            coords[i * 2 + 1] = coord[1];
                        }
                    }
                }
            }
        };
    }

    /**
     * @returns {Object} coarse samples of the globe, produced quickly enough to keep up with a moving globe.
     */
    function draftSamples(globe) {
        var resolution = Math.sqrt(MAX_DRAFT_SAMPLES / (view.width * view.height));
        var samples = newSamples(globe, Math.min(resolution, MAX_DRAFT_RESOLUTION));
        for (var y = samples.y; y <= samples.yMax; y++) {
            samples.sampleRow(y);
        }
        return samples;
    }

    /**
     * @returns {Object} a promise for samples of the globe at every pixel.
     */
    function sampleGlobe(globe) {
        if (!globe) return null;

        log.time("sampling globe");
        var d = when.defer(), cancel = this.cancel;
        var samples = newSamples(globe, 1), y = samples.y;

        (function batchSample() {
            try {
                if (!cancel.requested) {
                    var start = Date.now();
                    while (y <= samples.yMax) {
                        samples.sampleRow(y++);
                        if ((Date.now() - start) > MAX_TASK_TIME) {
                            // Sampling is taking too long. Schedule the next batch for later and yield.
                            report.progress((y - samples.y) / (samples.yMax - samples.y + 1));
                            setTimeout(batchSample, MIN_SLEEP_TIME);
                            return;
                        }
                    }
                }
                d.resolve(samples);
            }
            catch (e) {
                d.reject(e);
            }
            report.progress(1);  // 100% complete
            log.timeEnd("sampling globe");
        })();

        return d.promise;
    }

    var currentSamples = null;  // samples of the globe as it currently appears on the screen

    function showSamples(samples) {
        currentSamples = samples;
        drawRelief();
        drawOverlay();
    }

    /**
     * Colors a canvas using the current samples.
     * @param {Object} canvas the canvas element to draw on.
     * @param {Function?} painter a function(λ, φ, data, i) that writes the color for (λ, φ) into the rgba array data at
     *        index i. If omitted, the canvas is just cleared.
     * @param {Function?} finish a function(data) to make changes after every sample has been painted.
     */
    function paint(canvas, painter, finish) {
        µ.clearCanvas(canvas);
        if (!currentSamples || !painter) return;

        var width = currentSamples.width, height = currentSamples.height, coords = currentSamples.coords;
        var g = canvas.getContext("2d");
        var image = g.createImageData(width, height), data = image.data;
        for (var i = 0, n = width * height; i < n; i++) {
            var λ = coords[i * 2];
            if (λ === λ) {  // not NaN, so point is inside the globe
                painter(λ, coords[i * 2 + 1], data, i * 4);
            }
        }
        if (finish) {
            finish(data);
        }

        if (currentSamples.resolution === 1) {
            g.putImageData(image, 0, 0);
        }
        else {
            // Stretch the coarse image to fit the view.
            var draft = document.createElement("canvas");
            draft.width = width;
            draft.height = height;
            draft.getContext("2d").putImageData(image, 0, 0);
            g.drawImage(draft, 0, 0, width / currentSamples.resolution, height / currentSamples.resolution);
        }
    }

    function drawRelief() {
        var isDetailed = currentSamples && currentSamples.resolution === 1;
        paint(d3.select("#relief").node(), relief.painter(isDetailed));
    }

    /**
     * @param grid the grid of data to draw.
     * @param {Float32Array} values receives the value at each sample, except where ice keeps out the sea.
     * @returns {Function} a painter for use with the paint method.
     */
    function overlayPainter(grid, values) {
        var interpolate = grid.interpolate, gradient = grid.scale.gradient, alpha = Math.floor(grid.opacity * 255);
        return function(λ, φ, data, i) {
            var value = interpolate(λ, φ);
            if (µ.isValue(value)) {
                var ice = grid.groundedIce ? grid.groundedIce(λ, φ) : 0;
                var color = ice > 0 ? grid.iceGradient(ice, alpha) : gradient(value, alpha);
                data[i    ] = color[0];
                data[i + 1] = color[1];
                data[i + 2] = color[2];
                data[i + 3] = color[3];
                values[i / 4] = ice > 0 ? NaN : value;  // the edge of the ice is not a shoreline
            }
        };
    }

    /**
     * Draws a line where the values change sign from one sample to the next.
     */
    function drawShoreline(values, data) {
        var width = currentSamples.width, height = currentSamples.height;

        function crosses(a, b) {
            return a <= 0 && b > 0 || a > 0 && b <= 0;  // always false when outside the globe, where values are NaN
        }

        function mark(i) {
            data[i * 4    ] = SHORELINE_COLOR[0];
            data[i * 4 + 1] = SHORELINE_COLOR[1];
            data[i * 4 + 2] = SHORELINE_COLOR[2];
            data[i * 4 + 3] = SHORELINE_COLOR[3];
        }

        for (var y = 0; y < height - 1; y++) {
            for (var x = 0; x < width - 1; x++) {
                var i = y * width + x;
                if (crosses(values[i], values[i + 1]) || crosses(values[i], values[i + width])) {
                    mark(i);
                }
            }
        }
    }

    /**
     * Draws the GIA data over the globe.
     */
    function drawOverlay() {
        var canvas = d3.select("#overlay").node(), grid = gridAgent.value();
        var isDetailed = !!currentSamples && currentSamples.resolution === 1;

        if (!grid || !currentSamples || configuration.get("overlay") === "off") {
            µ.clearCanvas(canvas);
        }
        else {
            var values = new Float32Array(currentSamples.width * currentSamples.height);
            for (var i = 0; i < values.length; i++) {
                values[i] = NaN;
            }
            // The shoreline would be too coarse while the globe is moving.
            var finish = grid.hasShoreline && isDetailed ? drawShoreline.bind(null, values) : null;
            paint(canvas, overlayPainter(grid, values), finish);
        }

        // Grid points are too numerous to draw while the globe is moving.
        if (grid && isDetailed && configuration.get("showGridPoints")) {
            drawGridPoints(canvas.getContext("2d"), grid, globeAgent.value());
        }
    }

    function drawGridPoints(ctx, grid, globe) {
        ctx.fillStyle = "rgba(255, 255, 255, 1)";
        // Use the clipping behavior of a projection stream to quickly draw visible points.
        var stream = globe.projection.stream({
            point: function(x, y) {
                ctx.fillRect(Math.round(x), Math.round(y), 1, 1);
            }
        });
        grid.forEachPoint(function(λ, φ, d) {
            if (µ.isValue(d)) {
                stream.point(λ, φ);
            }
        });
    }

    /**
     * Draws the color bar in the menu.
     */
    function drawScale(grid) {
        var colorBar = d3.select("#scale"), c = µ.clearCanvas(colorBar.node()), g = c.getContext("2d"), n = c.width - 1;
        var scale = grid.scale, bounds = scale.bounds;

        function valueAt(x) {
            return µ.spread(µ.clamp(Math.floor(x) / n, 0, 1), bounds[0], bounds[1]);
        }

        for (var i = 0; i <= n; i++) {
            var rgb = scale.gradient(valueAt(i), 1);
            g.fillStyle = "rgb(" + rgb[0] + "," + rgb[1] + "," + rgb[2] + ")";
            g.fillRect(i, 0, 1, c.height);
        }

        // Show the value of the color under the mouse, or under the finger on touch screens.
        function showValue() {
            var units = createUnitToggle("#location-value-units", grid).value();
            showScaleTip(µ.formatScalar(valueAt(d3.mouse(this)[0]), units) + " " + units.label, d3.event);
        }
        hideScaleTip();  // it may be showing a value of the previous scale
        colorBar
            .on("pointerdown", showValue)
            .on("pointermove", showValue)
            .on("pointerleave", hideScaleTip)
            .on("pointercancel", hideScaleTip);
    }

    /**
     * Display the text in a popup just above the position of the pointer event, without leaving the window.
     */
    function showScaleTip(text, event) {
        var tip = d3.select("#scale-tip").text(text).classed("invisible", false), node = tip.node();
        var gap = event.pointerType === "touch" ? 40 : 14;  // fingers cover more than mouse cursors do
        var x = µ.clamp(event.clientX - node.offsetWidth / 2, 0, window.innerWidth - node.offsetWidth);
        var y = Math.max(event.clientY - node.offsetHeight - gap, 0);
        tip.style("left", x + "px").style("top", y + "px");
    }

    function hideScaleTip() {
        d3.select("#scale-tip").classed("invisible", true);
    }

    function formatYearsAgo(yearsAgo) {
        return yearsAgo === 0 ? "Present day" : d3.format(",")(yearsAgo) + " years ago";
    }

    /**
     * Display the specified time in the menu. It is dimmed until the data for that time is on the globe.
     */
    function showTime(yearsAgo) {
        var grid = gridAgent.value(), text = formatYearsAgo(yearsAgo);
        var isDrawn = !!grid && grid.layer === configuration.get("layer") && grid.yearsAgo === yearsAgo;
        d3.select("#data-time").text(text).classed("pending", !isDrawn);
        d3.select("#time-slider").attr("aria-valuetext", text).property("value", -yearsAgo);
    }

    /**
     * Display the grid's details in the menu.
     */
    function showGridDetails(grid) {
        d3.select("#data-layer").text(grid.name);
        d3.select("#data-center").text(grid.source);
    }

    /**
     * Constructs a toggler for the specified grid's units, storing the toggle state on the element having
     * the specified id. For example, given a grid having units ["m", "cm"], the object returned by this
     * method sets the element's "data-index" attribute to 0 for m and 1 for cm. Calling value() returns the
     * currently active units object. Calling next() increments the index.
     */
    function createUnitToggle(id, grid) {
        var units = grid.units, size = units.length;
        var index = +(d3.select(id).attr("data-index") || 0) % size;
        return {
            value: function() {
                return units[index];
            },
            next: function() {
                d3.select(id).attr("data-index", index = ((index + 1) % size));
            }
        };
    }

    // Stores the [lon, lat] coordinates of the currently marked location, if any. This is used to update the
    // location details when the data changes.
    var activeLocation = null;

    /**
     * @returns {Boolean} true if the [x, y] point on the screen is inside the outline of the globe.
     */
    function isInsideGlobe(point) {
        if (!currentSamples || !point) return false;
        var x = Math.floor(point[0] * currentSamples.resolution), y = Math.floor(point[1] * currentSamples.resolution);
        return 0 <= x && x < currentSamples.width && 0 <= y && y < currentSamples.height &&
            _.isFinite(currentSamples.coords[(y * currentSamples.width + x) * 2]);
    }

    /**
     * Mark the location at the given [x, y] point and its corresponding [lon, lat] coordinates. The location may
     * not be valid, in which case nothing happens.
     */
    function selectLocation(point, coord) {
        if (isInsideGlobe(point) && coord && _.isFinite(coord[0]) && _.isFinite(coord[1])) {
            activeLocation = coord;
            rendererAgent.trigger("mark");
            showLocationDetails();
        }
    }

    /**
     * Display the data at the marked location. Allow toggling between the different types of supported units.
     */
    function showLocationDetails() {
        var grid = gridAgent.value(), coordText = "", valueText = "", unitsText = "", iceText = "";
        if (activeLocation) {
            coordText = µ.formatCoordinates(activeLocation[0], activeLocation[1]);
            var value = grid ? grid.interpolate(activeLocation[0], activeLocation[1]) : null;
            if (µ.isValue(value)) {
                var unitToggle = createUnitToggle("#location-value-units", grid), units = unitToggle.value();
                valueText = µ.formatScalar(value, units);
                unitsText = units.label;
                var ice = grid.groundedIce ? grid.groundedIce(activeLocation[0], activeLocation[1]) : 0;
                iceText = ice > 0 ? "under " + µ.formatScalar(ice, units) + " " + units.label + " of ice" : "";
                d3.select("#location-value-units").on("click", function() {
                    unitToggle.next();
                    showLocationDetails();
                });
            }
        }
        d3.select("#location-coord").text(coordText);
        d3.select("#location-close").classed("invisible", !activeLocation);
        d3.select("#location-value").text(valueText);
        d3.select("#location-value-units").text(unitsText);
        d3.select("#location-ice").text(iceText);
    }

    function clearLocation() {
        activeLocation = null;
        d3.select(".location-mark").remove();
        showLocationDetails();
    }

    /**
     * Registers a click event handler for the specified DOM element which modifies the configuration to have
     * the attributes represented by newAttr. An event listener is also registered for configuration change events,
     * so when a change occurs the button becomes highlighted (i.e., class ".highlighted" is assigned or removed) if
     * the configuration matches the attributes for this button. The set of attributes used for the matching is taken
     * from newAttr, unless a custom set of keys is provided.
     */
    function bindButtonToConfiguration(elementId, newAttr, keys) {
        keys = keys || _.keys(newAttr);
        d3.select(elementId).on("click", function() {
            if (d3.select(elementId).classed("disabled")) return;
            configuration.save(newAttr);
        });
        configuration.on("change", function(model) {
            var attr = model.attributes;
            d3.select(elementId).classed("highlighted", _.isEqual(_.pick(attr, keys), _.pick(newAttr, keys)));
        });
    }

    /**
     * Sizes the drawing surfaces to fill the browser's view.
     */
    function fillView() {
        view = µ.view();
        d3.selectAll(".fill-screen").attr("width", view.width).attr("height", view.height);
    }

    /**
     * Registers all event handlers to bind components and page elements together. There must be a cleaner
     * way to accomplish this...
     */
    function init() {
        report.status("Initializing...");

        fillView();
        // Adjust size of the scale canvas to fill the width of the menu to the right of the label.
        var label = d3.select("#scale-label").node();
        d3.select("#scale")
            .attr("width", (d3.select("#menu").node().offsetWidth - label.offsetWidth) * 0.97)
            .attr("height", label.offsetHeight / 2);

        d3.select("#show-menu").on("click", function() {
            if (µ.isEmbeddedInIFrame()) {
                window.open(window.location.href, "_blank");
            }
            else {
                d3.select("#menu").classed("invisible", !d3.select("#menu").classed("invisible"));
            }
        });

        if (µ.isFF()) {
            // Workaround FF performance issue of slow click behavior on map having thick coastlines.
            d3.select("#display").classed("firefox", true);
        }

        // Tweak document to distinguish CSS styling between touch and non-touch environments. Hacky hack.
        if ("ontouchstart" in document.documentElement) {
            d3.select(document).on("touchstart", function() {});  // this hack enables :active pseudoclass
        }
        else {
            d3.select(document.documentElement).classed("no-touch", true);  // to filter styles problematic for touch
        }

        // Bind configuration to URL bar changes.
        d3.select(window).on("hashchange", function() {
            log.debug("hashchange");
            configuration.fetch({trigger: "hashchange"});
        });

        configuration.on("change", report.reset);

        meshAgent.listenTo(configuration, "change:topology", function(context, attr) {
            meshAgent.submit(buildMesh, attr);
        });

        globeAgent.listenTo(configuration, "change:projection", function(source, attr) {
            globeAgent.submit(buildGlobe, attr);
        });

        gridAgent.listenTo(configuration, "change:layer change:yearsAgo change:showIce", function() {
            gridAgent.submit(buildGrid);
        });
        gridAgent.on("submit", function() {
            if (selectedYearsAgo === null) {
                showTime(configuration.get("yearsAgo"));
            }
        });
        gridAgent.on("update", function(grid) {
            report.status("");
            if (selectedYearsAgo === null) {  // otherwise, the user is already choosing another time
                showTime(grid.yearsAgo);
            }
            showGridDetails(grid);
            showLocationDetails();
            drawScale(grid);
            drawOverlay();
        });

        function startRendering() {
            rendererAgent.submit(buildRenderer, meshAgent.value(), globeAgent.value());
        }
        rendererAgent.listenTo(meshAgent, "update", startRendering);
        rendererAgent.listenTo(globeAgent, "update", startRendering);

        samplesAgent.listenTo(rendererAgent, "start", function() {
            samplesAgent.cancel();
        });
        samplesAgent.listenTo(rendererAgent, "render", function() {
            samplesAgent.submit(sampleGlobe, globeAgent.value());
        });
        samplesAgent.on("update", function(samples) {
            if (downloadsInProgress === 0) {
                report.status("");
            }
            showSamples(samples);
        });

        configuration.on("change:overlay change:showGridPoints", drawOverlay);

        // The globe remains usable without its relief, so don't bother the user if it cannot be loaded.
        relief.load(drawRelief).otherwise(log.error);

        // Add event handlers for showing and removing location details.
        inputController.on("click", selectLocation);
        d3.select("#location-close").on("click", clearLocation);

        products.giaCatalog.then(initTimeControl).otherwise(log.error);
        configuration.on("change:layer", function(context, layer) {
            d3.select("#display").classed("topo", layer === "topo");
            d3.selectAll(".topo-mode").classed("invisible", layer !== "topo");
        });

        d3.select("#option-show-grid").on("click", function() {
            configuration.save({showGridPoints: !configuration.get("showGridPoints")});
        });
        configuration.on("change:showGridPoints", function(x, showGridPoints) {
            d3.select("#option-show-grid").classed("highlighted", showGridPoints);
        });

        // Add handlers for all overlay buttons.
        products.layers.forEach(function(layer) {
            bindButtonToConfiguration("#overlay-" + layer, {layer: layer, overlay: "on"});
        });
        bindButtonToConfiguration("#overlay-off", {overlay: "off"});
        bindButtonToConfiguration("#ice-on", {showIce: true});
        bindButtonToConfiguration("#ice-off", {showIce: false});

        // Add handlers for all projection buttons.
        globes.keys().forEach(function(p) {
            bindButtonToConfiguration("#" + p, {projection: p, orientation: ""}, ["projection"]);
        });

        // When touch device changes between portrait and landscape, rebuild globe using the new view size.
        d3.select(window).on("orientationchange", function() {
            fillView();
            currentSamples = null;  // no longer match the size of the view
            globeAgent.submit(buildGlobe, configuration.get("projection"));
        });
    }

    function start() {
        // Everything is now set up, so load configuration from the hash fragment and kick off change events.
        configuration.fetch();
    }

    when(true).then(init).then(start).otherwise(report.error);

})();
