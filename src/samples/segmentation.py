# AI segmentation on the optional local backend.
# Start it with:  docker compose --profile backend up
import geoai_map

if not await geoai_map.backend_available():
    print("The local GeoAI backend is offline, so there is nothing to segment with.")
    print("Everything else in the workbench runs in your browser and does not need it.")
    print()
    print("To start it:  docker compose --profile backend up")
    print("Then run this script again.")
else:
    items = await geoai_map.stac_search(max_cloud=10, limit=1)
    if not items:
        print("No clear Sentinel-2 scene here in the last 90 days. Move the map and try again.")
    else:
        # Segment the drawn shape, or a small box in the middle of the view.
        drawn = geoai_map.get_drawn_geometry()
        w, s, e, n = geoai_map.get_bbox()
        x, y = (w + e) / 2, (s + n) / 2
        area = drawn or [x - 0.03, y - 0.02, x + 0.03, y + 0.02]

        url = items[0]["assets"]["visual"]["href"]
        geoai_map.add_cog(url, name="Sentinel-2 scene")
        result = await geoai_map.backend("segment", image=url, bbox=area, method="auto", min_area_px=150)

        geoai_map.add_geojson(result["features"], name="Segments", color="#e6c477", fill_opacity=0.15, zoom=True)
        print(f"{len(result['features']['features'])} segments, method: {result['method']}")
