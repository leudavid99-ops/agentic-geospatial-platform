import numpy as np
import pytest
import rasterio
from fastapi.testclient import TestClient
from rasterio.transform import from_origin

from app import indices, main, models, rasters

BBOX = [8.45, 47.30, 8.50, 47.33]


@pytest.fixture
def client(monkeypatch, tmp_path):
    """Serves small local files in place of https URLs."""
    def write(name, data):
        with rasterio.open(tmp_path / name, "w", driver="GTiff", count=data.shape[0], height=200, width=300,
                           dtype=data.dtype, crs="EPSG:32632", transform=from_origin(455000, 5245000, 20, 20), nodata=0) as f:
            f.write(data)

    write("nir.tif", np.full((1, 200, 300), 6000, "uint16"))
    write("red.tif", np.full((1, 200, 300), 2000, "uint16"))
    rgb = np.full((3, 200, 300), 60, "uint8")
    rgb[:, 60:140, 100:200] = 220
    write("rgb.tif", rgb)
    monkeypatch.setattr(rasters, "check_url", lambda url: str(tmp_path / url.rsplit("/", 1)[-1]))
    return TestClient(main.app)


def test_health(client):
    body = client.get("/health").json()
    assert body["status"] == "ok" and body["capabilities"]["segment"]


def test_ndvi(client):
    r = client.post("/indices", json={"bbox": BBOX, "nir": "https://x.org/nir.tif", "red": "https://x.org/red.tif"})
    assert r.status_code == 200, r.text
    assert r.json()["stats"]["mean"] == 0.5
    r = client.post("/indices", json={"index": "ndwi", "bbox": BBOX, "nir": "https://x.org/nir.tif"})
    assert r.status_code == 422 and "green" in r.json()["detail"]


def test_segment_finds_the_bright_box(client):
    r = client.post("/segment", json={"image": "https://x.org/rgb.tif", "bbox": [8.40, 47.32, 8.49, 47.37], "method": "classical"})
    assert r.status_code == 200, r.text
    features = r.json()["features"]["features"]
    assert r.json()["method"] == "classical" and len(features) == 2
    lon = [p[0] for f in features for p in f["geometry"]["coordinates"][0]]
    assert 8.3 < min(lon) < max(lon) < 8.6


def test_errors_are_readable(client):
    r = client.post("/segment", json={"image": "https://x.org/rgb.tif", "bbox": [0, 0, 1, 1]})
    assert r.status_code == 422 and "does not overlap" in r.json()["detail"]
    assert client.post("/segment", json={"image": "https://x.org/rgb.tif", "bbox": [9, 0, 1, 1]}).status_code == 422


def test_missing_models(client, monkeypatch):
    monkeypatch.setattr(models, "has_sam", lambda: False)
    monkeypatch.setattr(models, "has_detection", lambda: False)
    assert client.post("/segment", json={"image": "https://x.org/rgb.tif", "bbox": BBOX, "method": "sam"}).status_code == 501
    assert client.post("/detect", json={"image": "https://x.org/rgb.tif", "bbox": BBOX}).status_code == 501


def test_cors(client):
    def allowed(origin):
        return client.get("/health", headers={"Origin": origin}).headers.get("access-control-allow-origin")
    assert allowed("http://localhost:5173") == "http://localhost:5173"
    assert allowed("https://evil.example") is None


@pytest.mark.parametrize("url", ["http://example.com/a.tif", "https://127.0.0.1/a.tif", "https://169.254.169.254/a.tif", "file:///etc/passwd"])
def test_private_addresses_are_refused(url):
    with pytest.raises(rasters.RasterError):
        rasters.check_url(url)


def test_summary_needs_pixels():
    with pytest.raises(rasters.RasterError):
        indices.summary(np.full((2, 2), np.nan))
