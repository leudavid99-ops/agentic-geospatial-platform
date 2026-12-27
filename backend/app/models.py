"""Segmentation and detection. Heavy imports happen on first use, so the server starts fast."""

import importlib.util
import tempfile
import threading
from functools import lru_cache
from pathlib import Path

import numpy as np
import rasterio

from .rasters import Patch, RasterError, labels_to_geojson, to_rgb8

# One model at a time: two would compete for the same memory.
_lock = threading.Lock()


class NotInstalled(RuntimeError):
    pass


def _has(*modules: str) -> bool:
    return all(importlib.util.find_spec(m) for m in modules)


def has_sam() -> bool:
    return _has("samgeo", "torch")


def has_detection() -> bool:
    return _has("geoai", "torch")


@lru_cache(maxsize=1)
def _sam():
    from samgeo import SamGeo

    # vit_b is the smallest SAM, about 375 MB, and the only one that is bearable on a CPU.
    return SamGeo(model_type="vit_b", automatic=True, sam_kwargs={"points_per_side": 24})


def _segment_sam(rgb: np.ndarray, min_area: int) -> np.ndarray:
    with _lock:
        masks = _sam().mask_generator.generate(rgb)
    labels = np.zeros(rgb.shape[:2], dtype="int32")
    # Large first, so that small objects stay visible on top.
    kept = [m for m in sorted(masks, key=lambda m: m["area"], reverse=True) if m["area"] >= min_area]
    for i, mask in enumerate(kept, 1):
        labels[mask["segmentation"]] = i
    return labels


def _segment_classical(rgb: np.ndarray, min_area: int) -> np.ndarray:
    from scipy.ndimage import median_filter
    from skimage.segmentation import felzenszwalb

    # A median filter removes noise but keeps edges sharp. The usual blur leaves slivers along them.
    smooth = median_filter(rgb, size=(3, 3, 1))
    return felzenszwalb(smooth, scale=150, sigma=0, min_size=min_area).astype("int32") + 1


def segment(patch: Patch, method: str, min_area: int) -> dict:
    if method == "sam" and not has_sam():
        raise NotInstalled("SAM is not installed. Rebuild the backend with INSTALL_ML=true.")
    use_sam = has_sam() if method == "auto" else method == "sam"
    if not patch.valid.any():
        raise RasterError("The area has no valid pixels.")
    rgb = to_rgb8(patch)
    labels = (_segment_sam if use_sam else _segment_classical)(rgb, min_area)
    labels[~patch.valid] = 0
    return {"method": "sam" if use_sam else "classical", "features": labels_to_geojson(labels, patch)}


@lru_cache(maxsize=1)
def _detector(target: str):
    from geoai.extract import BuildingFootprintExtractor, CarDetector, ShipDetector

    return {"buildings": BuildingFootprintExtractor, "cars": CarDetector, "ships": ShipDetector}[target]()


def detect(patch: Patch, target: str, confidence: float) -> dict:
    """Mask R-CNN from geoai-py. Trained on aerial images of 1 m per pixel or finer."""
    if not has_detection():
        raise NotInstalled("Object detection is not installed. Rebuild the backend with INSTALL_ML=true.")
    rgb = np.moveaxis(to_rgb8(patch), -1, 0)
    with tempfile.TemporaryDirectory() as tmp:
        path = str(Path(tmp) / "image.tif")
        with rasterio.open(
            path, "w", driver="GTiff", count=3, height=rgb.shape[1], width=rgb.shape[2],
            dtype="uint8", crs=patch.crs, transform=patch.transform,
        ) as dst:
            dst.write(rgb)
        with _lock:
            found = _detector(target).process_raster(
                path, filter_edges=False, confidence_threshold=confidence
            )
    if found is None or len(found) == 0:
        return {"type": "FeatureCollection", "features": []}
    return found.to_crs(4326).__geo_interface__
