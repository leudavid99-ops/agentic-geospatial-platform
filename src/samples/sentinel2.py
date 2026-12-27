# Sentinel-2 over the current map view, from the free Element 84 Earth Search API.
# Move the map to a place you care about, then run.
import geoai_map
import numpy as np

items = await geoai_map.stac_search(
    collection="sentinel-2-l2a",
    max_cloud=20,
    limit=8,
)

if not items:
    print("No scene under 20% cloud in the last 90 days. Raise max_cloud or move the map.")
else:
    for item in items:
        p = item["properties"]
        print(f"{p['datetime'][:10]}  {p['eo:cloud_cover']:5.1f}% cloud  {item['id']}")

    geoai_map.add_geojson(items, name="Scene footprints", color="#e6c477", fill_opacity=0)

    # Show the least cloudy scene in true color.
    best = min(items, key=lambda i: i["properties"]["eo:cloud_cover"])
    date = best["properties"]["datetime"][:10]
    geoai_map.add_cog(best["assets"]["visual"]["href"], name=f"Sentinel-2 {date}", bands=[1, 2, 3])

    # Read red and near infrared for the view, and compute NDVI in numpy.
    scene = await geoai_map.read_cog(
        [best["assets"]["nir"]["href"], best["assets"]["red"]["href"]],
        bbox=geoai_map.get_bbox(),
        max_size=600,
    )
    nir, red = np.where(scene.data > 0, scene.data, np.nan)
    ndvi = (nir - red) / (nir + red)
    geoai_map.add_raster(scene.like(ndvi), name=f"NDVI {date}", cmap="vegetation", vmin=-0.1, vmax=0.9)
    print(f"Mean NDVI in view: {np.nanmean(ndvi):.2f}")
