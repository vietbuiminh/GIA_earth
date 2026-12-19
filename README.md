GIA_earth
=========

An interactive globe showing the output of glacial isostatic adjustment (GIA) models: relative sea level (RSL) over the
last 12,000 years, drawn over a relief map of the earth, and the shorelines that result from it.

<p align=center><img src="public/image.png" style="max-width:500px; width:100%;" alt="image" /></p>

GIA_earth is based on [earth](https://github.com/cambecc/earth) by Cameron Beccario, a visualization of global weather
conditions available at https://earth.nullschool.net. The weather and ocean layers, the particle animation, and the
Japanese translation of the original have been removed.

building and launching
----------------------

After installing node.js and npm, clone the repository and install dependencies:

    git clone https://github.com/vietbuiminh/GIA_earth
    cd GIA_earth
    npm install

Next, launch the development web server:

    node dev-server.js 8080

Finally, point your browser to:

    http://localhost:8080

The server only serves the static files in `public`, and regenerates the catalog of GIA data on startup.

code
----

Everything is in `public/libs/earth/1.0.0`:

* `earth.js` - the main entry point. Connects the menu, the globe and the data.
* `products.js` - the data layers: their files, units, color scales and interpolation.
* `globes.js` - the map projections.
* `relief.js` - the relief image underneath the data.
* `micro.js` - utilities, and the configuration stored in the URL.

Unit tests run in the browser: `/test/micro-test.html` and `/test/products-test.html`.

data
----

Each time slice is a file `public/data/gia/gia-{years}ya.json`, where `{years}` is the number of years before present.
To add one, put it in that directory and restart the server to update `catalog.json`. The format is a JSON version of
GRIB, holding one record:

    [{
      "header": {
        "centerName": "GI36 Ice History with VM2",  // shown in the menu as the source
        "nx": 1024, "ny": 512,                      // number of points west to east, and north to south
        "lo1": 0.3515625, "la1": 89.73,             // location of the first point
        "dx": 0.3516, "dy": 0.3512                  // degrees between points
      },
      "data": [-44.84, -44.83, ...]                 // relative sea level in meters, row by row from the north
    }]

The Topo layer combines a time slice with today's topography to show the land and shoreline of that time:

    elevation then = elevation today - relative sea level

It is a subtraction because positive RSL means the sea stood higher against the land than it does today.

The Ice option adds the ice sheets of that time in white, with a pink dashed line along their edge. Only ice thick enough to
rest on the ground is included, using the same densities as the sea level calculation (920 and 1000 kg/m³). Without it,
ground below sea level is shown as water even where it was covered by ice.

Ice thickness is in `public/data/ice/ice-{years}ya.json`, one for each GIA time slice. It currently comes from the
[GI-31](https://doi.org/10.1594/PANGAEA.907321) ice history, whereas the sea level was calculated with GI36, so the two may
differ at the edge of the ice. To use another ice history, run `python3 build-ice.py path/to/file.nc NAME` and change the
name in the menu in `public/index.html`.

Today's topography, `public/data/topo/gebco-2025-sub-ice.json`, is the GEBCO 2025 Grid (sub-ice) averaged to 0.125
degrees. To rebuild it, download the GEBCO GeoTIFF files, install GDAL, and run `node build-topo.js`.

> GEBCO Compilation Group (2025) GEBCO 2025 Grid (doi:10.5285/37c52e96-24ea-67ce-e063-7086abc05f29)

links
-----

The URL describes what is on the screen, so it can be bookmarked and shared:

    #10000/gia/orthographic=-85.00,55.00,400
     |     |   |            `- longitude, latitude and scale at the center of the view
     |     |   `- projection
     |     `- layer: gia or topo
     `- years ago

Use `topo` instead of `gia` for the Topo layer, and add `/ice=on` to include its ice sheets. Add `/overlay=off` to show
only the relief, or `/grid=on` to show the points of the model grid.
