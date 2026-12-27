"""Reads windows of remote COGs and turns label arrays into GeoJSON."""

import ipaddress
import socket
from dataclasses import dataclass
from urllib.parse import urlsplit

import numpy as np
import rasterio
from affine import Affine
from rasterio.enums import Resampling
from rasterio.features import shapes
from rasterio.warp import transform_bounds, transform_geom
from rasterio.windows import Window, from_bounds

GDAL = {
    "GDAL_DISABLE_READDIR_ON_OPEN": "EMPTY_DIR",
    "CPL_VSIL_CURL_ALLOWED_EXTENSIONS": ".tif,.tiff,.TIF,.TIFF",
    "GDAL_HTTP_MAX_RETRY": "2",
    "GDAL_HTTP_TIMEOUT": "30",
}


class RasterError(ValueError):
    """A problem with the request that the user can fix."""


def check_url(url: str) -> str:
    """Refuses addresses inside the local network, since any web page could send us a URL."""
    parts = urlsplit(url)
    if parts.scheme != "https" or not parts.hostname:
        raise RasterError("The image must be an https:// URL.")
    try:
        found = {info[4][0] for info in socket.getaddrinfo(parts.hostname, 443, proto=socket.IPPROTO_TCP)}
    except socket.gaierror:
        # Behind a proxy, names may only resolve on the proxy. A literal private IP never gets here.
        return url
    if any(not ipaddress.ip_address(a.split("%")[0]).is_global for a in found):
        raise RasterError("The image address points inside a private network.")
    return url


@dataclass
class Patch:
    data: np.ndarray  # (bands, rows, cols)
    valid: np.ndarray  # (rows, cols)
    transform: Affine
    crs: rasterio.crs.CRS


def read_patch(url: str, bbox, max_size: int, bands=None, shape=None) -> Patch:
    try:
        with rasterio.Env(**GDAL), rasterio.open(check_url(url)) as src:
            if src.crs is None:
                raise RasterError("The image has no coordinate system.")
            left, bottom, right, top = transform_bounds("EPSG:4326", src.crs, *bbox, densify_pts=21)
            window = from_bounds(left, bottom, right, top, src.transform)
            try:
                window = window.intersection(Window(0, 0, src.width, src.height)).round_offsets().round_lengths()
            except rasterio.errors.WindowError:
                window = Window(0, 0, 0, 0)
            if window.width < 1 or window.height < 1:
                raise RasterError("The bounding box does not overlap the image.")
            if shape is None:
                shrink = max(1.0, max(window.width, window.height) / max_size)
                shape = (max(1, round(window.height / shrink)), max(1, round(window.width / shrink)))
            bands = bands or list(range(1, src.count + 1))
            data = src.read(bands, window=window, out_shape=(len(bands), *shape), resampling=Resampling.average)
            mask = src.read_masks(bands, window=window, out_shape=(len(bands), *shape), resampling=Resampling.nearest)
            transform = src.window_transform(window) * Affine.scale(window.width / shape[1], window.height / shape[0])
            return Patch(data, (mask > 0).all(axis=0), transform, src.crs)
    except rasterio.errors.RasterioIOError as error:
        raise RasterError(f"Could not read {url}: {error}") from error


def to_rgb8(patch: Patch) -> np.ndarray:
    """(rows, cols, 3) uint8, with a 2-98 % stretch unless the image is 8 bit already."""
    data = patch.data[:3] if patch.data.shape[0] >= 3 else np.repeat(patch.data[:1], 3, axis=0)
    if data.dtype != np.uint8:
        values = data[:, patch.valid]
        if values.size == 0:
            raise RasterError("The area has no valid pixels.")
        low, high = np.percentile(values, (2, 98))
        data = np.clip((data - low) / max(high - low, 1e-9) * 255, 0, 255).astype(np.uint8)
    return np.moveaxis(data, 0, -1)


def labels_to_geojson(labels: np.ndarray, patch: Patch, simplify_px: float = 0.7) -> dict:
    """One polygon feature per label. Label 0 is background."""
    from shapely.geometry import mapping, shape
    from shapely.ops import unary_union

    parts: dict[int, list] = {}
    for geometry, value in shapes(labels.astype("int32"), mask=labels > 0, transform=patch.transform):
        parts.setdefault(int(value), []).append(shape(geometry))
    pixel = abs(patch.transform.a)
    features = []
    for value, polygons in parts.items():
        merged = unary_union(polygons).simplify(pixel * simplify_px)
        if merged.is_empty:
            continue
        features.append({
            "type": "Feature",
            "properties": {"id": value, "pixels": int((labels == value).sum())},
            "geometry": transform_geom(patch.crs, "EPSG:4326", mapping(merged), precision=7),
        })
    return {"type": "FeatureCollection", "features": features}
