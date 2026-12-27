"""Rebuilds the small files used by the browser tests: python tests/fixtures/make.py"""
import pathlib, tempfile, zipfile

import geopandas as gpd
import numpy as np
import rasterio
from rasterio.transform import from_origin
from shapely.geometry import Point, box

here = pathlib.Path(__file__).parent
points = gpd.GeoDataFrame(
    {"name": ["Zürich", "Bern", "Basel"], "pop": [447000, 137000, 178000]},
    geometry=[Point(8.5417, 47.3769), Point(7.4474, 46.948), Point(7.5886, 47.5596)], crs=4326)
flat = points.drop(columns="geometry").assign(latitude=points.geometry.y, longitude=points.geometry.x)
flat.to_csv(here / "cities.csv", index=False)
points.to_wkt().rename(columns={"geometry": "wkt"}).to_csv(here / "cities_wkt.csv", index=False)
points.to_crs(2056).to_parquet(here / "cities_lv95.parquet")
boxes = gpd.GeoDataFrame({"zone": ["a", "b"]}, geometry=[box(8.4, 47.3, 8.6, 47.45), box(8.55, 47.35, 8.7, 47.5)], crs=4326)
boxes.to_file(here / "zones.geojson", driver="GeoJSON")
with tempfile.TemporaryDirectory() as tmp:
    boxes.to_crs(2056).to_file(f"{tmp}/zones_shp.shp")
    with zipfile.ZipFile(here / "zones_shp.zip", "w", zipfile.ZIP_DEFLATED) as z:
        for f in sorted(pathlib.Path(tmp).iterdir()):
            z.write(f, f.name)
# 3 bands in UTM 32N; band 1 rises from west to east, band 2 is constant, band 3 has a nodata corner.
rows, cols = np.mgrid[0:300, 0:400]
data = np.stack([cols * 10 + 1, np.full_like(cols, 500), rows + 1]).astype("uint16")
data[:, :50, :50] = 0
with rasterio.open(here / "ramp.tif", "w", driver="COG", width=400, height=300, count=3, dtype="uint16", nodata=0,
                   crs="EPSG:32632", transform=from_origin(455000, 5255000, 50, 50), compress="deflate", blocksize=128) as f:
    f.write(data)
