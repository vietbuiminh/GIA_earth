/**
 * micro - a grab bag of somewhat useful utility functions and other stuff that requires unit testing
 *
 * Copyright (c) 2014 Cameron Beccario
 * The MIT License - http://opensource.org/licenses/MIT
 *
 * https://github.com/cambecc/earth
 */
var µ = function() {
    "use strict";

    var DEFAULT_YEARS_AGO = 12000;  // the time slice to show when the URL does not specify one
    var DEFAULT_LAYER = "gia";
    var DEFAULT_PROJECTION = "orthographic";
    var TOPOLOGY = isMobile() ? "/data/earth-topo-mobile.json?v2" : "/data/earth-topo.json?v2";

    /**
     * @returns {Boolean} true if the specified value is truthy.
     */
    function isTruthy(x) {
        return !!x;
    }

    /**
     * @returns {Boolean} true if the specified value is not null and not undefined.
     */
    function isValue(x) {
        return x !== null && x !== undefined;
    }

    /**
     * @returns {Object} the first argument if not null and not undefined, otherwise the second argument.
     */
    function coalesce(a, b) {
        return isValue(a) ? a : b;
    }

    /**
     * @returns {Number} returns remainder of floored division, i.e., floor(a / n). Useful for consistent modulo
     *          of negative numbers. See http://en.wikipedia.org/wiki/Modulo_operation.
     */
    function floorMod(a, n) {
        var f = a - n * Math.floor(a / n);
        // HACK: when a is extremely close to an n transition, f can be equal to n. This is bad because f must be
        //       within range [0, n). Check for this corner case. Example: a:=-1e-16, n:=10. What is the proper fix?
        return f === n ? 0 : f;
    }

    /**
     * @returns {Number} distance between two points having the form [x, y].
     */
    function distance(a, b) {
        var Δx = b[0] - a[0];
        var Δy = b[1] - a[1];
        return Math.sqrt(Δx * Δx + Δy * Δy);
    }

    /**
     * @returns {Number} the value x clamped to the range [low, high].
     */
    function clamp(x, low, high) {
        return Math.max(low, Math.min(x, high));
    }

    /**
     * @returns {number} the fraction of the bounds [low, high] covered by the value x, after clamping x to the
     *          bounds. For example, given bounds=[10, 20], this method returns 1 for x>=20, 0.5 for x=15 and 0
     *          for x<=10.
     */
    function proportion(x, low, high) {
        return (µ.clamp(x, low, high) - low) / (high - low);
    }

    /**
     * @returns {number} the value p within the range [0, 1], scaled to the range [low, high].
     */
    function spread(p, low, high) {
        return p * (high - low) + low;
    }

    /**
     * @returns {Boolean} true if agent is probably firefox. Don't really care if this is accurate.
     */
    function isFF() {
        return (/firefox/i).test(navigator.userAgent);
    }

    /**
     * @returns {Boolean} true if agent is probably a mobile device. Don't really care if this is accurate.
     */
    function isMobile() {
        return (/android|blackberry|iemobile|ipad|iphone|ipod|opera mini|webos/i).test(navigator.userAgent);
    }

    function isEmbeddedInIFrame() {
        return window != window.top;
    }

    /**
     * @returns {Object} an object to perform logging, if/when the browser supports it.
     */
    function log() {
        function format(o) { return o && o.stack ? o + "\n" + o.stack : o; }
        return {
            debug:   function(s) { if (console && console.log) console.log(format(s)); },
            info:    function(s) { if (console && console.info) console.info(format(s)); },
            error:   function(e) { if (console && console.error) console.error(format(e)); },
            time:    function(s) { if (console && console.time) console.time(format(s)); },
            timeEnd: function(s) { if (console && console.timeEnd) console.timeEnd(format(s)); }
        };
    }

    /**
     * @returns {width: (Number), height: (Number)} an object that describes the size of the browser's current view.
     */
    function view() {
        var w = window;
        var d = document && document.documentElement;
        var b = document && document.getElementsByTagName("body")[0];
        var x = w.innerWidth || d.clientWidth || b.clientWidth;
        var y = w.innerHeight || d.clientHeight || b.clientHeight;
        return {width: x, height: y};
    }

    /**
     * Removes all children of the specified DOM element.
     */
    function removeChildren(element) {
        while (element.firstChild) {
            element.removeChild(element.firstChild);
        }
    }

    /**
     * @returns {Object} clears and returns the specified Canvas element's 2d context.
     */
    function clearCanvas(canvas) {
        canvas.getContext("2d").clearRect(0, 0, canvas.width, canvas.height);
        return canvas;
    }

    function colorInterpolator(start, end) {
        var r = start[0], g = start[1], b = start[2];
        var Δr = end[0] - r, Δg = end[1] - g, Δb = end[2] - b;
        return function(i, a) {
            return [Math.floor(r + i * Δr), Math.floor(g + i * Δg), Math.floor(b + i * Δb), a];
        };
    }

    /**
     * Creates a color scale composed of the specified segments. Segments is an array of two-element arrays of the
     * form [value, color], where value is the point along the scale and color is the [r, g, b] color at that point.
     * For example, the following creates a scale that smoothly transitions from red to green to blue along the
     * points 0.5, 1.0, and 3.5:
     *
     *     [ [ 0.5, [255, 0, 0] ],
     *       [ 1.0, [0, 255, 0] ],
     *       [ 3.5, [0, 0, 255] ] ]
     *
     * @param segments array of color segments
     * @returns {Function} a function(point, alpha) that returns the color [r, g, b, alpha] for the given point.
     */
    function segmentedColorScale(segments) {
        var points = [], interpolators = [], ranges = [];
        for (var i = 0; i < segments.length - 1; i++) {
            points.push(segments[i+1][0]);
            interpolators.push(colorInterpolator(segments[i][1], segments[i+1][1]));
            ranges.push([segments[i][0], segments[i+1][0]]);
        }

        return function(point, alpha) {
            var i;
            for (i = 0; i < points.length - 1; i++) {
                if (point <= points[i]) {
                    break;
                }
            }
            var range = ranges[i];
            return interpolators[i](µ.proportion(point, range[0], range[1]), alpha);
        };
    }

    /**
     * Traces the lines along which a grid of values crosses zero, using the "marching squares" method.
     *
     * @param {Number} nx the number of columns in the grid.
     * @param {Number} ny the number of rows in the grid.
     * @param values array of nx * ny values, row by row. None may be missing.
     * @returns {Array} an array of lines. Each line is an array of [column, row] points, with fractional positions. The
     *          first and last points of a closed line are the same.
     */
    function contour(nx, ny, values) {
        // A line passes from edge to edge of the grid's cells. Edge 2p connects grid point p to the one on its right, and
        // edge 2p+1 connects it to the one below. The links hold, for each edge on a line, the edges before and after it.
        var links = {};

        function link(a, b) {
            (links[a] = links[a] || []).push(b);
            (links[b] = links[b] || []).push(a);
        }

        for (var j = 0; j < ny - 1; j++) {
            for (var i = 0; i < nx - 1; i++) {
                var p = j * nx + i;
                var tl = values[p] > 0, tr = values[p + 1] > 0, bl = values[p + nx] > 0, br = values[p + nx + 1] > 0;
                if (tl === tr && tl === bl && tl === br) continue;
                var top = 2 * p, left = 2 * p + 1, bottom = 2 * (p + nx), right = 2 * (p + 1) + 1;
                if (tl === br && tr === bl) {
                    // Two lines cross this cell. The value at its center decides which corners they cut off.
                    var center = values[p] + values[p + 1] + values[p + nx] + values[p + nx + 1] > 0;
                    link(top, center === tl ? right : left);
                    link(bottom, center === tl ? left : right);
                }
                else {
                    var crossed = [];
                    if (tl !== tr) crossed.push(top);
                    if (tr !== br) crossed.push(right);
                    if (bl !== br) crossed.push(bottom);
                    if (tl !== bl) crossed.push(left);
                    link(crossed[0], crossed[1]);
                }
            }
        }

        function pointOn(edge) {
            var isVertical = edge % 2 === 1, p = (edge - edge % 2) / 2;
            var i = p % nx, j = (p - i) / nx, a = values[p], b = values[isVertical ? p + nx : p + 1];
            var t = a / (a - b);  // how far along the edge the value is zero
            return isVertical ? [i, j + t] : [i + t, j];
        }

        function trace(edge) {
            var line = [pointOn(edge)], next;
            while ((next = links[edge].pop()) !== undefined) {
                links[next].splice(links[next].indexOf(edge), 1);
                line.push(pointOn(next));
                edge = next;
            }
            return line;
        }

        // Trace lines that end at the border of the grid first, starting from an end. Only closed lines remain after that.
        var lines = [], edges = Object.keys(links).map(Number);
        edges.forEach(function(edge) {
            if (links[edge].length === 1) lines.push(trace(edge));
        });
        edges.forEach(function(edge) {
            if (links[edge].length > 0) lines.push(trace(edge));
        });
        return lines;
    }

    /**
     * Returns a human readable string for the provided coordinates.
     */
    function formatCoordinates(λ, φ) {
        return Math.abs(φ).toFixed(2) + "° " + (φ >= 0 ? "N" : "S") + ", " +
            Math.abs(λ).toFixed(2) + "° " + (λ >= 0 ? "E" : "W");
    }

    /**
     * Returns a human readable string for the provided scalar in the given units.
     */
    function formatScalar(value, units) {
        return units.conversion(value).toFixed(units.precision).replace(/^-(?=0(\.0*)?$)/, "");  // no negative zero
    }

    /**
     * Returns a promise for a JSON resource (URL) fetched via XHR. If the load fails, the promise rejects with an
     * object describing the reason: {status: http-status-code, message: http-status-text, resource:}.
     */
    function loadJson(resource) {
        var d = when.defer();
        d3.json(resource, function(error, result) {
            return error ?
                !error.status ?
                    d.reject({status: -1, message: "Cannot load resource: " + resource, resource: resource}) :
                    d.reject({status: error.status, message: error.statusText, resource: resource}) :
                d.resolve(result);
        });
        return d.promise;
    }

    /**
     * Returns a new agent. An agent executes tasks and stores the result of the most recently completed task.
     *
     * A task is a value or promise, or a function that returns a value or promise. After submitting a task to
     * an agent using the submit() method, the task is evaluated and its result becomes the agent's value,
     * replacing the previous value. If a task is submitted to an agent while an earlier task is still in
     * progress, the earlier task is cancelled and its result ignored. Evaluation of a task may even be skipped
     * entirely if cancellation occurs early enough.
     *
     * Agents are Backbone.js Event emitters. When a submitted task is accepted for invocation by an agent, a
     * "submit" event is emitted. This event has the agent as its sole argument. When a task finishes and
     * the agent's value changes, an "update" event is emitted, providing (value, agent) as arguments. If a task
     * fails by either throwing an exception or rejecting a promise, a "reject" event having arguments (err, agent)
     * is emitted. If an event handler throws an error, an "error" event having arguments (err, agent) is emitted.
     *
     * The current task can be cancelled by invoking the agent.cancel() method, and the cancel status is available
     * as the Boolean agent.cancel.requested key. Within the task callback, the "this" context is set to the agent,
     * so a task can know to abort execution by checking the this.cancel.requested key. Similarly, a task can cancel
     * itself by invoking this.cancel().
     *
     * Example pseudocode:
     * <pre>
     *     var agent = newAgent();
     *     agent.on("update", function(value) {
     *         console.log("task completed: " + value);  // same as agent.value()
     *     });
     *
     *     function someLongAsynchronousProcess(x) {  // x === "abc"
     *         var d = when.defer();
     *         // some long process that eventually calls: d.resolve(result)
     *         return d.promise;
     *     }
     *
     *     agent.submit(someLongAsynchronousProcess, "abc");
     * </pre>
     *
     * @param [initial] initial value of the agent, if any
     * @returns {Object}
     */
    function newAgent(initial) {

        /**
         * @returns {Function} a cancel function for a task.
         */
        function cancelFactory() {
            return function cancel() {
                cancel.requested = true;
                return agent;
            };
        }

        /**
         * Invokes the specified task.
         * @param cancel the task's cancel function.
         * @param taskAndArguments the [task-function-or-value, arg0, arg1, ...] array.
         */
        function runTask(cancel, taskAndArguments) {

            function run(args) {
                return cancel.requested ? null : _.isFunction(task) ? task.apply(agent, args) : task;
            }

            function accept(result) {
                if (!cancel.requested) {
                    value = result;
                    agent.trigger("update", result, agent);
                }
            }

            function reject(err) {
                if (!cancel.requested) {  // ANNOYANCE: when cancelled, this task's error is silently suppressed
                    agent.trigger("reject", err, agent);
                }
            }

            function fail(err) {
                agent.trigger("fail", err, agent);
            }

            try {
                // When all arguments are resolved, invoke the task then either accept or reject the result.
                var task = taskAndArguments[0];
                when.all(_.rest(taskAndArguments)).then(run).then(accept, reject).done(undefined, fail);
                agent.trigger("submit", agent);
            } catch (err) {
                fail(err);
            }
        }

        var value = initial;
        var runTask_debounced = _.debounce(runTask, 0);  // ignore multiple simultaneous submissions--reduces noise
        var agent = {

            /**
             * @returns {Object} this agent's current value.
             */
            value: function() {
                return value;
            },

            /**
             * Cancels this agent's most recently submitted task.
             */
            cancel: cancelFactory(),

            /**
             * Submit a new task and arguments to invoke the task with. The task may return a promise for
             * asynchronous tasks, and all arguments may be either values or promises. The previously submitted
             * task, if any, is immediately cancelled.
             * @returns this agent.
             */
            submit: function(task, arg0, arg1, and_so_on) {
                // immediately cancel the previous task
                this.cancel();
                // schedule the new task and update the agent with its associated cancel function
                runTask_debounced(this.cancel = cancelFactory(), arguments);
                return this;
            }
        };

        return _.extend(agent, Backbone.Events);
    }

    /**
     * Parses a URL hash fragment:
     *
     * example: "10000/gia/orthographic=-85.00,55.00,400/grid=on"
     * output: {yearsAgo: 10000, layer: "gia", projection: "orthographic", orientation: "-85.00,55.00,400",
     *          overlay: "on", showIce: false, showGridPoints: true, topology: ...}
     *
     * grammar:
     *     hash   := segment [ "/" segment ... ]
     *     segment := years | layer | "overlay=off" | "ice=on" | projection [ "=" lon "," lat "," scale ] | "grid=on"
     *
     * Every segment is optional and unrecognized segments are ignored, so the result is always a complete
     * configuration. This also keeps older links such as "current/gia/surface/level/orthographic" working.
     *
     * @param hash the hash fragment.
     * @param projectionNames the set of allowed projections.
     * @param layerNames the set of allowed layers.
     * @returns {Object} the result of the parse.
     */
    function parse(hash, projectionNames, layerNames) {
        var option, result = {
            yearsAgo: DEFAULT_YEARS_AGO,      // years before present, as a non-negative integer
            layer: DEFAULT_LAYER,             // the data layer drawn over the globe
            overlay: "on",                    // "on", or "off" to show just the globe
            projection: DEFAULT_PROJECTION,
            orientation: "",                  // "lon,lat,scale", or "" for the projection's default
            topology: TOPOLOGY,
            showIce: false,                   // whether the topo layer includes ice sheets
            showGridPoints: false
        };
        coalesce(hash, "").split("/").forEach(function(segment, i) {
            if (i === 0 && /^\d+$/.test(segment)) {
                result.yearsAgo = +segment;
            }
            else if (layerNames.has(segment)) {
                result.layer = segment;
            }
            else if (segment === "overlay=off") {
                result.overlay = "off";
            }
            else if (segment === "ice=on") {
                result.showIce = true;
            }
            else if (segment === "grid=on") {
                result.showGridPoints = true;
            }
            else if ((option = /^(\w+)(=([\d\-.,]*))?$/.exec(segment)) && projectionNames.has(option[1])) {
                result.projection = option[1];
                result.orientation = coalesce(option[3], "");
            }
        });
        return result;
    }

    /**
     * A Backbone.js Model that persists its attributes as a human readable URL hash fragment. Loading from and
     * storing to the hash fragment is handled by the sync method.
     */
    var Configuration = Backbone.Model.extend({
        id: 0,
        _ignoreNextHashChangeEvent: false,
        _projectionNames: null,
        _layerNames: null,

        /**
         * @returns {String} this configuration converted to a hash fragment.
         */
        toHash: function() {
            var attr = this.attributes;
            var proj = [attr.projection, attr.orientation].filter(isTruthy).join("=");
            var overlay = attr.overlay === "off" ? "overlay=off" : "";
            var ice = attr.showIce ? "ice=on" : "";
            var grid = attr.showGridPoints ? "grid=on" : "";
            return [String(attr.yearsAgo), attr.layer, overlay, ice, proj, grid].filter(isTruthy).join("/");
        },

        /**
         * Synchronizes between the configuration model and the hash fragment in the URL bar. Invocations
         * caused by "hashchange" events must have the {trigger: "hashchange"} option specified.
         */
        sync: function(method, model, options) {
            switch (method) {
                case "read":
                    if (options.trigger === "hashchange" && model._ignoreNextHashChangeEvent) {
                        model._ignoreNextHashChangeEvent = false;
                        return;
                    }
                    model.set(parse(window.location.hash.substring(1), model._projectionNames, model._layerNames));
                    break;
                case "update":
                    var hash = model.toHash();
                    if (window.location.hash.substring(1) !== hash) {
                        // Ugh. Setting the hash fires a hashchange event during the next event loop turn. Ignore it.
                        model._ignoreNextHashChangeEvent = true;
                        window.location.hash = hash;
                    }
                    break;
            }
        }
    });

    /**
     * A Backbone.js Model to hold the page's configuration as a set of attributes: time, layer, projection,
     * orientation, etc. Changes to the configuration fire events which the page's components react to. For
     * example, configuration.save({projection: "orthographic"}) fires an event which causes the globe to be
     * re-rendered with an orthographic projection.
     *
     * All configuration attributes are persisted in a human readable form to the page's hash fragment (and
     * vice versa). This allows deep linking and back-button navigation.
     *
     * @returns {Configuration} Model to represent the hash fragment, using the specified sets of allowed names.
     */
    function buildConfiguration(projectionNames, layerNames) {
        var result = new Configuration();
        result._projectionNames = projectionNames;
        result._layerNames = layerNames;
        return result;
    }

    return {
        isTruthy: isTruthy,
        isValue: isValue,
        coalesce: coalesce,
        floorMod: floorMod,
        distance: distance,
        clamp: clamp,
        proportion: proportion,
        spread: spread,
        isFF: isFF,
        isMobile: isMobile,
        isEmbeddedInIFrame: isEmbeddedInIFrame,
        log: log,
        view: view,
        removeChildren: removeChildren,
        clearCanvas: clearCanvas,
        segmentedColorScale: segmentedColorScale,
        contour: contour,
        formatCoordinates: formatCoordinates,
        formatScalar: formatScalar,
        loadJson: loadJson,
        newAgent: newAgent,
        parse: parse,
        buildConfiguration: buildConfiguration
    };

}();
