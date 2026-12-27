-- Area and buffer of the shape you drew.
-- 1. Pick the polygon tool on the map and draw a shape.
-- 2. Run this script. With nothing drawn, it uses a box in the middle of the map.

CREATE OR REPLACE TABLE study_area AS
WITH shape AS (
  SELECT COALESCE(
    geoai_map.get_drawn_geometry(),
    -- a box a quarter of the view wide, and at most 0.1 degrees
    ST_Buffer(ST_Centroid(geoai_map.get_bbox()),
              LEAST((ST_XMax(geoai_map.get_bbox()) - ST_XMin(geoai_map.get_bbox())) / 8, 0.05),
              1, 'CAP_SQUARE', 'JOIN_MITRE', 1.0)
  ) AS geom
)
SELECT
  geom,
  -- the UTM zone of the shape, so distances are in metres. It suits shapes up to a few hundred km wide.
  'EPSG:' || (CASE WHEN ST_Y(ST_Centroid(geom)) >= 0 THEN 32600 ELSE 32700 END
              + floor((ST_X(ST_Centroid(geom)) + 180) / 6)::INT + 1) AS utm
FROM shape;

-- @layer Buffer 500 m color=#e6c477
SELECT
  '500 m buffer' AS kind,
  round(ST_Area(ST_Buffer(ST_Transform(geom, 'EPSG:4326', utm, always_xy := true), 500)) / 1e6, 3) AS area_km2,
  ST_Transform(ST_Buffer(ST_Transform(geom, 'EPSG:4326', utm, always_xy := true), 500),
               utm, 'EPSG:4326', always_xy := true) AS geom
FROM study_area;

-- @layer Study area color=#e2679a zoom=true
SELECT
  utm,
  round(ST_Area(ST_Transform(geom, 'EPSG:4326', utm, always_xy := true)) / 1e6, 3) AS area_km2,
  round(ST_Perimeter(ST_Transform(geom, 'EPSG:4326', utm, always_xy := true)) / 1000, 3) AS perimeter_km,
  geom
FROM study_area;
