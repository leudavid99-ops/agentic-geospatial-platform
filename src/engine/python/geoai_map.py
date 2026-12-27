"""geoai_map: the bridge between Python and the map.

Reads (get_bbox, get_drawn_geometry, load_layer) are instant, because the app copies the map state
into Python before every run. Functions marked "await" talk to another engine or to the network.
"""

import json as _json

import _geoai_host as _host

__all__ = [
    "Raster", "add_cog", "add_geojson", "add_raster", "backend", "backend_available", "get_bbox",
    "get_drawn_features", "get_drawn_geometry", "layers", "load_gdf", "load_layer", "read_cog",
    "remove_layer", "sql", "stac_search", "zoom_to",
]

_state = {"bbox": [-180, -90, 180, 90], "drawn": [], "layers": {}}
_CMAPS = ("viridis", "magma", "terrain", "vegetation", "water", "gray")


# ---------- conversions ----------

def _plain(value):
    """Turns numpy, pandas and datetime values into something JSON can hold."""
    if value is None or isinstance(value, (bool, int, str)):
        return value
    if isinstance(value, float):
        return value if value == value and abs(value) != float("inf") else None
    if isinstance(value, dict):
        return {str(k): _plain(v) for k, v in value.items()}
    if isinstance(value, (list, tuple, set)):
        return [_plain(v) for v in value]
    if hasattr(value, "isoformat"):
        text = value.isoformat()
        return None if text == "NaT" else text
    if hasattr(value, "tolist"):
        return _plain(value.tolist())
    if hasattr(value, "item"):
        return _plain(value.item())
    if type(value).__name__ in ("NAType", "NaTType"):
        return None
    return str(value)


def _geojson(data):
    if isinstance(data, str):
        data = _json.loads(data)
    # GeoDataFrame and GeoSeries: make sure the coordinates are lon/lat first.
    if hasattr(data, "to_crs") and hasattr(data, "crs"):
        if data.crs is not None and data.crs.to_epsg() != 4326:
            data = data.to_crs(4326)
        if hasattr(data, "geometry") and hasattr(data, "columns"):
            extra = [c for c in data.columns if c != data.geometry.name and data[c].dtype.name == "geometry"]
            data = data.drop(columns=extra)
        data = data.__geo_interface__
    elif hasattr(data, "__geo_interface__"):
        data = data.__geo_interface__
    elif isinstance(data, (list, tuple)):
        features = []
        for item in data:
            features.extend(_geojson(item)["features"])
        return {"type": "FeatureCollection", "features": features}
    if not isinstance(data, dict) or "type" not in data:
        raise TypeError(
            f"add_geojson cannot read a {type(data).__name__}. Pass GeoJSON, a GeoDataFrame, "
            "a shapely geometry or a list of these."
        )
    if data["type"] == "FeatureCollection":
        return data
    if data["type"] == "Feature":
        return {"type": "FeatureCollection", "features": [data]}
    return {
        "type": "FeatureCollection",
        "features": [{"type": "Feature", "properties": {}, "geometry": data}],
    }


def _bbox(value):
    if value is None:
        return None
    if hasattr(value, "bounds") and not isinstance(value, dict):
        value = value.bounds
    if isinstance(value, dict):
        points = []

        def walk(c):
            if c and isinstance(c[0], (int, float)):
                points.append(c)
            else:
                for item in c:
                    walk(item)

        walk((value.get("geometry") or value)["coordinates"])
        xs, ys = [p[0] for p in points], [p[1] for p in points]
        value = (min(xs), min(ys), max(xs), max(ys))
    box = [float(v) for v in value]
    if len(box) != 4:
        raise ValueError("A bounding box is [west, south, east, north].")
    return box


def _check_cmap(cmap):
    if cmap is not None and cmap not in _CMAPS:
        raise ValueError(f"Unknown cmap {cmap!r}. Choose one of {', '.join(_CMAPS)}.")


# ---------- reading the map ----------

def get_bbox():
    """The visible map area as [west, south, east, north] in degrees."""
    return list(_state["bbox"])


def get_drawn_geometry():
    """The last shape drawn on the map as a GeoJSON geometry, or None."""
    return _json.loads(_json.dumps(_state["drawn"][-1]["geometry"])) if _state["drawn"] else None


def get_drawn_features():
    """Every drawn shape as a GeoJSON FeatureCollection."""
    return {"type": "FeatureCollection", "features": _json.loads(_json.dumps(_state["drawn"]))}


def layers():
    """Names of the vector layers that load_layer can read."""
    return [entry["name"] for entry in _state["layers"].values()]


def load_layer(name, as_gdf=False):
    """A map layer as a GeoJSON FeatureCollection, or as a GeoDataFrame with as_gdf=True."""
    for entry in _state["layers"].values():
        if name in (entry["id"], entry["name"], entry["table"]):
            data = _json.loads(entry["data"])
            break
    else:
        known = ", ".join(repr(n) for n in layers()) or "none yet"
        raise KeyError(f"There is no vector layer called {name!r}. Layers: {known}.")
    if not as_gdf:
        return data
    import geopandas

    if not data["features"]:
        return geopandas.GeoDataFrame(geometry=[], crs=4326)
    return geopandas.GeoDataFrame.from_features(data["features"], crs=4326)


def load_gdf(name):
    """A map layer as a GeoDataFrame in EPSG:4326."""
    return load_layer(name, as_gdf=True)


# ---------- writing to the map ----------

def add_geojson(data, name="Result", color=None, color_by=None, cmap=None, opacity=None,
                radius=None, line_width=None, fill_opacity=None, renderer=None, zoom=False):
    """Adds or replaces a vector layer.

    data: GeoJSON (dict or text), a GeoDataFrame, a shapely geometry, or a list of these.
    color_by: property that drives the colour. renderer: "standard", "heatmap" or "hexbin".
    """
    _check_cmap(cmap)
    if renderer not in (None, "standard", "heatmap", "hexbin"):
        raise ValueError('renderer must be "standard", "heatmap" or "hexbin".')
    style = {"color": color, "colorBy": color_by, "ramp": cmap, "radius": radius,
             "lineWidth": line_width, "fillOpacity": fill_opacity, "renderer": renderer}
    collection = _plain(_geojson(data))
    _host.post("add_geojson", _json.dumps({
        "data": collection, "name": str(name), "opacity": opacity, "zoom": bool(zoom),
        "style": {k: v for k, v in style.items() if v is not None},
    }))
    # The layer is usable right away in the same script.
    key = f"pending:{name}"
    for k in [k for k, v in _state["layers"].items() if v["name"] == name]:
        del _state["layers"][k]
    _state["layers"][key] = {"id": key, "name": str(name), "table": str(name), "data": _json.dumps(collection)}


def _raster_style(mode, bands, vmin, vmax, cmap, scale, offset, nodata):
    _check_cmap(cmap)
    if mode not in (None, "rgb", "single", "normalized-difference"):
        raise ValueError('mode must be "rgb", "single" or "normalized-difference".')
    if (vmin is None) != (vmax is None):
        raise ValueError("Give both vmin and vmax, or neither.")
    style = {"mode": mode, "ramp": cmap, "scale": scale, "offset": offset, "nodata": nodata,
             "range": None if vmin is None else [float(vmin), float(vmax)]}
    return {"bands": list(bands) if bands is not None else None,
            "style": {k: v for k, v in style.items() if v is not None}}


def add_cog(url, name="Image", bands=None, vmin=None, vmax=None, cmap=None, mode=None,
            scale=None, offset=None, nodata=None, opacity=None, zoom=False):
    """Adds a Cloud Optimized GeoTIFF by URL. Bands count from 1.

    Pass a list of URLs when each band is its own file: add_cog([red, green, blue]).
    mode="normalized-difference" shows (a - b) / (a + b) of two bands, for example NDVI.
    """
    urls = [url] if isinstance(url, str) else [str(u) for u in url]
    if bands is None and len(urls) > 1:
        bands = list(range(1, len(urls) + 1))
    _host.post("add_cog", _json.dumps({
        "urls": urls, "name": str(name), "opacity": opacity, "zoom": bool(zoom),
        **_raster_style(mode, bands, vmin, vmax, cmap, scale, offset, nodata),
    }))


class Raster:
    """Pixels with their position. `data` has the shape (bands, rows, columns)."""

    def __init__(self, data, bounds, crs="EPSG:4326"):
        import numpy as np

        data = np.asarray(data)
        self.data = data[None] if data.ndim == 2 else data
        self.bounds = tuple(float(b) for b in bounds)
        self.crs = str(crs)

    @property
    def transform(self):
        """GDAL-style (x origin, pixel width, 0, y origin, 0, -pixel height)."""
        xmin, ymin, xmax, ymax = self.bounds
        _, rows, cols = self.data.shape
        return (xmin, (xmax - xmin) / cols, 0.0, ymax, 0.0, -(ymax - ymin) / rows)

    def like(self, data):
        """New pixels on the same grid."""
        return Raster(data, self.bounds, self.crs)

    def __repr__(self):
        return f"Raster(shape={self.data.shape}, crs={self.crs!r})"


def add_raster(data, bounds=None, crs="EPSG:4326", name="Raster", bands=None, vmin=None, vmax=None,
               cmap=None, mode=None, opacity=None, zoom=False):
    """Shows a numpy array or a Raster. NaN pixels are transparent.

    bounds is (xmin, ymin, xmax, ymax) in `crs`. A Raster already has both.
    """
    import numpy as np

    if not isinstance(data, Raster):
        if bounds is None:
            raise ValueError("add_raster needs bounds=(xmin, ymin, xmax, ymax) for a plain array.")
        data = Raster(data, bounds, crs)
    pixels = np.ascontiguousarray(data.data, dtype=np.float32)
    count, rows, cols = pixels.shape
    _host.post_array("add_raster", _json.dumps({
        "name": str(name), "opacity": opacity, "zoom": bool(zoom), "width": cols, "height": rows,
        "count": count, "bounds": data.bounds, "crs": data.crs,
        **_raster_style(mode, bands, vmin, vmax, cmap, None, None, None),
    }), pixels.reshape(-1))


def zoom_to(target):
    """Moves the map to a layer name or to [west, south, east, north]."""
    payload = {"layer": target} if isinstance(target, str) else {"bbox": _bbox(target)}
    _host.post("zoom_to", _json.dumps(payload))


def remove_layer(name):
    """Removes a layer from the map."""
    _host.post("remove_layer", _json.dumps({"name": name}))
    for k in [k for k, v in _state["layers"].items() if v["name"] == name]:
        del _state["layers"][k]


# ---------- await: other engines and the network ----------

async def _call(method, **payload):
    return _json.loads(await _host.call(method, _json.dumps(_plain(payload))))


async def sql(query, as_df=False):
    """await: runs DuckDB Spatial SQL over the map layers and returns rows as dicts."""
    result = await _call("sql", query=query)
    rows = [dict(zip(result["columns"], row)) for row in result["rows"]]
    if not as_df:
        return rows
    import pandas

    return pandas.DataFrame(rows, columns=result["columns"])


async def read_cog(url, bands=None, bbox=None, max_size=512):
    """await: reads pixels of a COG into a Raster. Missing pixels are NaN.

    bbox limits the area and is in degrees. max_size limits the longer side, and overviews are used
    to stay under it.
    """
    urls = [url] if isinstance(url, str) else [str(u) for u in url]
    meta = _json.loads(await _host.call("read_cog", _json.dumps({
        "urls": urls, "bands": list(bands) if bands else None, "bbox": _bbox(bbox), "maxSize": int(max_size),
    })))
    import numpy as np

    pixels = np.asarray(_host.take_array(meta["key"]).to_py(), dtype=np.float32).copy()
    pixels = pixels.reshape(meta["count"], meta["height"], meta["width"])
    if meta["nodata"] is not None:
        pixels[pixels == meta["nodata"]] = np.nan
    return Raster(pixels, meta["bounds"], meta["crs"])


async def stac_search(collection="sentinel-2-l2a", bbox=None, start=None, end=None, max_cloud=20,
                      limit=10, catalog="earth-search"):
    """await: searches a free STAC catalog and returns its items, newest first.

    catalog is "earth-search" (Element 84) or "planetary-computer" (Microsoft).
    Dates are "YYYY-MM-DD". The default is the last 90 days over the current map view.
    """
    from datetime import date, timedelta

    end = str(end or date.today())
    start = str(start or date.fromisoformat(end) - timedelta(days=90))
    return await _call("stac_search", catalog=catalog, collection=collection,
                       bbox=_bbox(bbox) or get_bbox(), start=start, end=end, maxCloud=max_cloud, limit=limit)


async def backend_available():
    """await: True when the optional local GeoAI backend answers."""
    return bool(await _call("backend_health"))


async def backend(path, **payload):
    """await: calls the local backend, for example backend("segment", image=url, bbox=area).

    bbox may be [west, south, east, north] or any geometry.
    """
    if payload.get("bbox") is not None:
        payload["bbox"] = _bbox(payload["bbox"])
    return await _call("backend", path=path, payload=payload)
