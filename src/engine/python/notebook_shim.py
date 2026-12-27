"""Stand-in for geoai_map outside the workbench, so exported scripts run in Jupyter."""
import json, re, sys, types


def _install(state_text):
    state = json.loads(state_text)
    m = types.ModuleType("geoai_map")
    shown = []

    def _gdf(data):
        import geopandas as gpd
        from shapely.geometry import shape
        if isinstance(data, str):
            data = json.loads(data)
        if hasattr(data, "to_crs"):
            frame = data if hasattr(data, "columns") else gpd.GeoDataFrame(geometry=data)
            return frame if frame.crs is None else frame.to_crs(4326)
        if isinstance(data, (list, tuple)):
            import pandas as pd
            return pd.concat([_gdf(d) for d in data], ignore_index=True)
        if hasattr(data, "__geo_interface__"):
            data = data.__geo_interface__
        if data["type"] == "FeatureCollection":
            return gpd.GeoDataFrame.from_features(data["features"], crs=4326)
        if data["type"] == "Feature":
            return gpd.GeoDataFrame.from_features([data], crs=4326)
        return gpd.GeoDataFrame(geometry=[shape(data)], crs=4326)

    def add_geojson(data, name="Result", color=None, **_):
        frame = _gdf(data)
        shown.append((name, frame, color or "#6fb7c9"))
        state["layers"][name] = {"table": name, "data": json.loads(frame.to_json())}

    def load_layer(name, as_gdf=False):
        for key, entry in state["layers"].items():
            if name in (key, entry["table"]):
                return _gdf(entry["data"]) if as_gdf else entry["data"]
        raise KeyError(f"There is no layer called {name!r} in this notebook.")

    async def sql(query, as_df=False):
        import duckdb
        con = duckdb.connect()
        con.sql("INSTALL spatial; LOAD spatial; CREATE SCHEMA geoai_map")
        con.sql("CREATE MACRO geoai_map.load_layer(layer) AS TABLE FROM query_table(layer)")
        con.sql(f"CREATE MACRO geoai_map.get_bbox() AS ST_MakeEnvelope({','.join(map(str, state['bbox']))})")
        quote = lambda t: "'" + t.replace("'", "''") + "'"
        drawn = [f"ST_GeomFromGeoJSON({quote(json.dumps(f['geometry']))})" for f in state["drawn"]]
        con.sql(f"CREATE MACRO geoai_map.get_drawn_geometry() AS {drawn[-1] if drawn else 'NULL::GEOMETRY'}")
        con.sql("CREATE TABLE geoai_map.drawn_features (id INTEGER, geom GEOMETRY)")
        for i, g in enumerate(drawn, 1):
            con.sql(f"INSERT INTO geoai_map.drawn_features VALUES ({i}, {g})")
        for name, entry in state["layers"].items():
            frame = _gdf(entry["data"])
            frame = frame.assign(geom=frame.geometry.to_wkb()).drop(columns=frame.geometry.name)
            con.register("_frame", frame)
            con.sql(f'CREATE TABLE "{entry["table"]}" AS SELECT * REPLACE (ST_GeomFromWKB(geom) AS geom) FROM _frame')
            con.unregister("_frame")
        # CALL geoai_map.* only moves the live map, so it is skipped here.
        query = re.sub(r"(?is)\bCALL\s+geoai_map\.[^;]*;?", "", query)
        out = con.sql(query)
        frame = out.df() if out is not None else None
        return frame if as_df or frame is None else frame.to_dict("records")

    async def stac_search(collection="sentinel-2-l2a", bbox=None, start=None, end=None, max_cloud=20,
                          limit=10, catalog="earth-search"):
        from datetime import date, timedelta
        from pystac_client import Client
        urls = {"earth-search": "https://earth-search.aws.element84.com/v1",
                "planetary-computer": "https://planetarycomputer.microsoft.com/api/stac/v1"}
        end = str(end or date.today())
        start = str(start or date.fromisoformat(end) - timedelta(days=90))
        found = Client.open(urls[catalog]).search(
            collections=[collection], bbox=bbox or state["bbox"], datetime=f"{start}/{end}",
            query={"eo:cloud_cover": {"lte": max_cloud}}, max_items=limit)
        return [item.to_dict() for item in found.items()]

    async def backend_available():
        return False

    def add_cog(url, name="Image", **_):
        print(f"{name}: {url}")

    def show():
        import folium
        w, s, e, n = state["bbox"]
        view = folium.Map(location=[(s + n) / 2, (w + e) / 2], zoom_start=9)
        for name, frame, color in shown:
            folium.GeoJson(frame, name=name, style_function=lambda _f, c=color: {"color": c, "weight": 1.5}).add_to(view)
        folium.LayerControl().add_to(view)
        return view

    def _live_only(*_args, **_kwargs):
        raise NotImplementedError("This geoai_map function only works inside GeoAI Workbench.")

    m.get_bbox = lambda: list(state["bbox"])
    m.get_drawn_geometry = lambda: state["drawn"][-1]["geometry"] if state["drawn"] else None
    m.get_drawn_features = lambda: {"type": "FeatureCollection", "features": state["drawn"]}
    m.layers = lambda: list(state["layers"])
    m.load_gdf = lambda name: load_layer(name, as_gdf=True)
    m.zoom_to = m.remove_layer = lambda *_a, **_k: None
    m.read_cog = m.add_raster = m.backend = m.Raster = _live_only
    for f in (add_geojson, add_cog, load_layer, sql, stac_search, backend_available, show):
        setattr(m, f.__name__, f)
    sys.modules["geoai_map"] = m
