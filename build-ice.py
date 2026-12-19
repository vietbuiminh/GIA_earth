"""
build-ice - builds the ice sheets shown by the Topo layer from an ice history.

    python3 build-ice.py path/to/GI-31.nc GI-31

The ice history is a NetCDF-4 file having the variables ice_thickness (meters), longitude, latitude and time (thousands of
years ago), with the dimensions of ice_thickness in any order. One file is written for each time slice of the GIA model
listed in public/data/gia/catalog.json, so the ice history must include those times. Requires numpy and h5py.

GI-31 is available at https://doi.org/10.1594/PANGAEA.907321
"""

import json
import os
import re
import sys

import h5py
import numpy as np

source, name = sys.argv[1:3]
target = "public/data/ice"

with h5py.File(source, "r") as f:
    lon, lat, time = (f[v][:].ravel() for v in ("longitude", "latitude", "time"))
    thickness = f["ice_thickness"][:]

sizes = (len(time), len(lat), len(lon))
if len(set(sizes)) != 3:
    sys.exit("Cannot tell the dimensions of ice_thickness apart: %s" % (sizes,))
thickness = thickness.transpose([thickness.shape.index(n) for n in sizes])

# Arrange the grid so it starts in the northwest, at the smallest longitude.
thickness = thickness[:, np.argsort(-lat)][:, :, np.argsort(lon)]
lat, lon = -np.sort(-lat), np.sort(lon)

# GI-31 has no ice at any time along its last line of longitude, which leaves a gap through Antarctica. Fill any such line
# with the average of its neighbors.
ice_free = ~(thickness > 0).any(axis=(0, 1))
for x in np.flatnonzero(ice_free):
    west, east = x - 1, (x + 1) % len(lon)
    if not ice_free[west] and not ice_free[east]:
        print("No ice at longitude %.2f, using the average of its neighbors" % lon[x])
        thickness[:, :, x] = (thickness[:, :, west] + thickness[:, :, east]) / 2

os.makedirs(target, exist_ok=True)
with open("public/data/gia/catalog.json") as f:
    years = sorted(int(re.match(r"gia-(\d+)ya\.json", file).group(1)) for file in json.load(f))

size = 0
for years_ago in years:
    i = int(np.argmin(np.abs(time * 1000 - years_ago)))
    if abs(time[i] * 1000 - years_ago) > 1:
        sys.exit("%s has no ice for %d years ago" % (name, years_ago))
    record = {
        "header": {
            "centerName": name,
            "parameterNumberName": "ice_thickness",
            "parameterUnit": "meters",
            "nx": len(lon), "ny": len(lat),
            "lo1": float(lon[0]), "la1": float(lat[0]),
            "dx": 360 / len(lon), "dy": float((lat[0] - lat[-1]) / (len(lat) - 1)),
            "timeValue": float(time[i])
        },
        "data": np.rint(np.nan_to_num(thickness[i]).clip(min=0)).astype(int).ravel().tolist()
    }
    path = os.path.join(target, "ice-%dya.json" % years_ago)
    with open(path, "w") as f:
        json.dump([record], f, separators=(",", ":"))
    size += os.path.getsize(path)

print("Wrote %d files to %s, %.1f MB" % (len(years), target, size / 1e6))
