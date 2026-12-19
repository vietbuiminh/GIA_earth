GIA_earth
=========

An interactive globe showing the output of glacial isostatic adjustment (GIA) models: relative sea level (RSL) over the
last 12,000 years, drawn over a relief map of the earth.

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

links
-----

The URL describes what is on the screen, so it can be bookmarked and shared:

    #10000/gia/orthographic=-85.00,55.00,400
     |     |   |            `- longitude, latitude and scale at the center of the view
     |     |   `- projection
     |     `- layer: gia or topo
     `- years ago

Add `/overlay=off` to show only the relief, or `/grid=on` to show the points of the model grid.
