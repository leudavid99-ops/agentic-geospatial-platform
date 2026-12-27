import os

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from . import __version__, indices, models
from .rasters import RasterError, read_patch
from .schemas import DetectRequest, IndexRequest, SegmentRequest, TimeSeriesRequest

app = FastAPI(title="GeoAI Workbench backend", version=__version__)

# Only these pages may call the backend from a browser. Add your deployed address to ALLOWED_ORIGINS.
origins = [o.strip().rstrip("/") for o in os.getenv(
    "ALLOWED_ORIGINS", "http://localhost:5173,http://localhost:4173,http://localhost:8080",
).split(",") if o.strip()]
app.add_middleware(
    CORSMiddleware, allow_origins=origins, allow_methods=["GET", "POST"],
    allow_headers=["Content-Type"], allow_private_network=True,
)


@app.exception_handler(RasterError)
async def _bad_request(_: Request, error: RasterError):
    return JSONResponse({"detail": str(error)}, status_code=422)


@app.exception_handler(models.NotInstalled)
async def _not_installed(_: Request, error: models.NotInstalled):
    return JSONResponse({"detail": str(error)}, status_code=501)


@app.get("/health")
def health() -> dict:
    return {
        "status": "ok",
        "version": __version__,
        "capabilities": {
            "indices": True, "timeseries": True, "segment": True,
            "sam": models.has_sam(), "detect": models.has_detection(),
        },
    }


# The handlers are plain functions, so FastAPI runs them in threads and /health stays responsive.
@app.post("/indices")
def compute_index(r: IndexRequest) -> dict:
    other = r.red if r.index == "ndvi" else r.green
    if other is None:
        raise RasterError(f"{r.index} needs the {'red' if r.index == 'ndvi' else 'green'} band.")
    values, patch = indices.compute(r.index, r.bbox, str(r.nir), str(other), r.scale, r.offset, r.max_size)
    t = patch.transform
    rows, cols = values.shape
    return {
        "index": r.index,
        "stats": indices.summary(values),
        "values": [[None if v != v else round(v, 4) for v in row] for row in values.tolist()],
        "bounds": [t.c, t.f + t.e * rows, t.c + t.a * cols, t.f],
        "crs": patch.crs.to_string(),
    }


@app.post("/timeseries")
def compute_timeseries(r: TimeSeriesRequest) -> dict:
    if r.start > r.end:
        raise RasterError("start must be before end.")
    return {"index": r.index, "series": indices.timeseries(r.index, r.bbox, r.start, r.end, r.max_cloud, r.max_items)}


@app.post("/segment")
def segment(r: SegmentRequest) -> dict:
    return models.segment(read_patch(str(r.image), r.bbox, r.max_size), r.method, r.min_area_px)


@app.post("/detect")
def detect(r: DetectRequest) -> dict:
    if not models.has_detection():
        raise models.NotInstalled("Object detection is not installed. Rebuild the backend with INSTALL_ML=true.")
    patch = read_patch(str(r.image), r.bbox, r.max_size)
    return {"target": r.target, "features": models.detect(patch, r.target, r.confidence)}
