from typing import Annotated, Literal

from pydantic import AfterValidator, BaseModel, Field, HttpUrl


def _check_bbox(v: tuple[float, float, float, float]) -> tuple[float, float, float, float]:
    west, south, east, north = v
    if not (-180 <= west < east <= 180 and -90 <= south < north <= 90):
        raise ValueError("bbox must be [west, south, east, north] in degrees")
    return v


BBox = Annotated[tuple[float, float, float, float], AfterValidator(_check_bbox)]
Index = Literal["ndvi", "ndwi"]


class IndexRequest(BaseModel):
    """NDVI uses nir and red. NDWI uses green and nir."""

    index: Index = "ndvi"
    bbox: BBox
    nir: HttpUrl
    red: HttpUrl | None = None
    green: HttpUrl | None = None
    # reflectance = pixel * scale + offset
    scale: float = 1e-4
    offset: float = 0.0
    max_size: int = Field(512, ge=16, le=2048)


class TimeSeriesRequest(BaseModel):
    index: Index = "ndvi"
    bbox: BBox
    start: str = Field(pattern=r"^\d{4}-\d{2}-\d{2}$")
    end: str = Field(pattern=r"^\d{4}-\d{2}-\d{2}$")
    max_cloud: float = Field(30, ge=0, le=100)
    max_items: int = Field(24, ge=1, le=100)


class SegmentRequest(BaseModel):
    image: HttpUrl
    bbox: BBox
    # auto picks SAM when it is installed and classical segmentation otherwise
    method: Literal["auto", "sam", "classical"] = "auto"
    max_size: int = Field(1024, ge=64, le=2048)
    min_area_px: int = Field(40, ge=1)


class DetectRequest(BaseModel):
    image: HttpUrl
    bbox: BBox
    target: Literal["buildings", "cars", "ships"] = "buildings"
    confidence: float = Field(0.5, ge=0, le=1)
    max_size: int = Field(2048, ge=64, le=4096)
