import numpy as np

from .rasters import RasterError, read_patch


def compute(index: str, bbox, nir: str, other: str, scale: float, offset: float, max_size: int):
    """NDVI = (nir - red) / (nir + red). NDWI = (green - nir) / (green + nir)."""
    first = read_patch(nir, bbox, max_size, bands=[1])
    second = read_patch(other, bbox, max_size, bands=[1], shape=first.data.shape[1:])
    n = first.data[0] * scale + offset
    o = second.data[0] * scale + offset
    a, b = (n, o) if index == "ndvi" else (o, n)
    valid = first.valid & second.valid & (a + b > 0)
    values = np.full(a.shape, np.nan)
    np.divide(a - b, a + b, out=values, where=valid)
    return values, first


def summary(values: np.ndarray) -> dict:
    good = values[np.isfinite(values)]
    if good.size == 0:
        raise RasterError("The area has no valid pixels.")
    p10, median, p90 = np.percentile(good, (10, 50, 90))
    return {
        "mean": round(float(good.mean()), 4), "median": round(float(median), 4),
        "p10": round(float(p10), 4), "p90": round(float(p90), 4),
        "valid_fraction": round(good.size / values.size, 4),
    }


def timeseries(index: str, bbox, start: str, end: str, max_cloud: float, max_items: int) -> list[dict]:
    """Index statistics per date from Sentinel-2 on Earth Search, without cloudy pixels."""
    from pystac_client import Client

    catalog = Client.open("https://earth-search.aws.element84.com/v1")
    search = catalog.search(
        collections=["sentinel-2-l2a"], bbox=bbox, datetime=f"{start}/{end}",
        query={"eo:cloud_cover": {"lte": max_cloud}}, max_items=max_items,
        sortby=[{"field": "properties.datetime", "direction": "asc"}],
    )
    rows = []
    for item in search.items():
        p = item.properties
        baseline = float(p.get("s2:processing_baseline") or 0)
        offset = -0.1 if baseline >= 4 and not p.get("earthsearch:boa_offset_applied") else 0.0
        other = "red" if index == "ndvi" else "green"
        try:
            values, patch = compute(index, bbox, item.assets["nir"].href, item.assets[other].href, 1e-4, offset, 256)
            scl = read_patch_classes(item.assets["scl"].href, bbox, patch.data.shape[1:])
            # Scene classes: 3 shadow, 8 and 9 cloud, 10 cirrus.
            values[np.isin(scl, (0, 1, 3, 8, 9, 10))] = np.nan
            rows.append({"date": item.datetime.date().isoformat(), "scene": item.id, **summary(values)})
        except RasterError:
            continue  # this scene misses the area, or clouds cover all of it
    return rows


def read_patch_classes(url: str, bbox, shape) -> np.ndarray:
    """Class codes must not be averaged, so take the nearest pixel from a full-size read."""
    patch = read_patch(url, bbox, max_size=4096, bands=[1])
    rows = (np.arange(shape[0]) + 0.5) * patch.data.shape[1] / shape[0]
    cols = (np.arange(shape[1]) + 0.5) * patch.data.shape[2] / shape[1]
    return patch.data[0][rows.astype(int)][:, cols.astype(int)]
