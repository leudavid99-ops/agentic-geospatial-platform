import type * as Monaco from 'monaco-editor/editor';
import { allLayers, vectorLayers } from '../store/layers.ts';

const PY: [label: string, snippet: string, doc: string][] = [
  ['add_geojson', 'add_geojson(${1:data}, name="${2:Result}", color="${3:#3b82f6}")', 'Add or replace a vector layer. Takes GeoJSON, a GeoDataFrame or a shapely geometry.'],
  ['add_cog', 'add_cog("${1:https://}", name="${2:Image}", bands=[${3:1, 2, 3}])', 'Show a Cloud Optimized GeoTIFF from a URL.'],
  ['add_raster', 'add_raster(${1:array}, bounds=(${2:xmin, ymin, xmax, ymax}), name="${3:Raster}", cmap="viridis")', 'Show a numpy array or a Raster.'],
  ['get_bbox', 'get_bbox()', 'The visible area as [west, south, east, north].'],
  ['get_drawn_geometry', 'get_drawn_geometry()', 'The last drawn shape as GeoJSON, or None.'],
  ['get_drawn_features', 'get_drawn_features()', 'All drawn shapes as a FeatureCollection.'],
  ['load_layer', 'load_layer("${1:name}")', 'A layer as GeoJSON.'],
  ['load_gdf', 'load_gdf("${1:name}")', 'A layer as a GeoDataFrame.'],
  ['layers', 'layers()', 'Names of the vector layers.'],
  ['zoom_to', 'zoom_to("${1:name}")', 'Move the map to a layer or bounding box.'],
  ['remove_layer', 'remove_layer("${1:name}")', 'Remove a layer.'],
  ['sql', 'sql("""${1:SELECT * FROM layer}""", as_df=True)', 'await: run DuckDB SQL over the layers.'],
  ['read_cog', 'read_cog("${1:https://}", bbox=geoai_map.get_bbox(), max_size=512)', 'await: read pixels into a Raster.'],
  ['stac_search', 'stac_search(collection="sentinel-2-l2a", max_cloud=${1:20}, limit=${2:10})', 'await: search a free STAC catalog.'],
  ['backend_available', 'backend_available()', 'await: is the local backend running?'],
  ['backend', 'backend("${1:segment}", ${2:image=url, bbox=area})', 'await: call the local backend.'],
];
const SQL: [label: string, snippet: string, doc: string][] = [
  ['geoai_map.get_bbox', 'geoai_map.get_bbox()', 'The visible area as a polygon.'],
  ['geoai_map.get_drawn_geometry', 'geoai_map.get_drawn_geometry()', 'The last drawn shape, or NULL.'],
  ['geoai_map.drawn_features', 'geoai_map.drawn_features', 'Table of all drawn shapes: id, geom.'],
  ['geoai_map.load_layer', "geoai_map.load_layer('${1:layer}')", 'A layer as a table.'],
  ['CALL geoai_map.zoom_to', "CALL geoai_map.zoom_to('${1:Layer}');", 'Move the map to a layer.'],
  ['CALL geoai_map.add_cog', "CALL geoai_map.add_cog('${1:https://}', name => '${2:Image}', bands => [${3:1, 2, 3}]);", 'Show a Cloud Optimized GeoTIFF.'],
  ['CALL geoai_map.add_geojson', "CALL geoai_map.add_geojson((${1:SELECT * FROM layer}), name => '${2:Result}', color => '${3:#3b82f6}');", 'Add a query result as a layer.'],
  ['-- @layer', '-- @layer ${1:Name} color=${2:#e6c477}', 'Name and style the layer made by the next query.'],
];
const SPATIAL = `ST_Area ST_AsGeoJSON ST_AsText ST_Boundary ST_Buffer ST_Centroid ST_Contains ST_ContainsProperly
ST_ConvexHull ST_CoveredBy ST_Covers ST_Crosses ST_Difference ST_Disjoint ST_Distance ST_Distance_Sphere ST_DWithin
ST_Envelope ST_Envelope_Agg ST_Equals ST_Extent ST_FlipCoordinates ST_GeomFromGeoJSON ST_GeomFromText ST_GeomFromWKB
ST_GeometryType ST_Intersection ST_Intersects ST_IsValid ST_Length ST_MakeEnvelope ST_MakeLine ST_MakeValid ST_NPoints
ST_Overlaps ST_Perimeter ST_Point ST_PointOnSurface ST_ReducePrecision ST_Simplify ST_SimplifyPreserveTopology ST_Touches
ST_Transform ST_Union ST_Union_Agg ST_Within ST_X ST_XMax ST_XMin ST_Y ST_YMax ST_YMin`.split(/\s+/);
const KEYWORDS = `SELECT FROM WHERE GROUP BY ORDER BY LIMIT JOIN LEFT JOIN ON AS WITH HAVING UNION ALL DISTINCT CASE WHEN THEN ELSE
END CREATE OR REPLACE TABLE read_parquet read_csv count sum avg min max round EXCLUDE DESCRIBE SUMMARIZE`.split(/\s+/);
const PACKAGES = ['geoai_map', 'numpy as np', 'pandas as pd', 'geopandas as gpd', 'shapely', 'matplotlib.pyplot as plt', 'sklearn', 'scipy', 'pyproj', 'rasterio'];

export function registerCompletions(monaco: typeof Monaco): void {
  const Kind = monaco.languages.CompletionItemKind;
  const rule = monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet;

  monaco.languages.registerCompletionItemProvider('python', {
    triggerCharacters: ['.', '"', "'", ' '],
    provideCompletionItems(model, position) {
      const word = model.getWordUntilPosition(position);
      const range = new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn);
      const before = model.getLineContent(position.lineNumber).slice(0, word.startColumn - 1);
      if (/geoai_map\.$/.test(before)) {
        return { suggestions: PY.map(([label, insertText, documentation]) => ({ label, insertText, documentation, range, kind: Kind.Function, insertTextRules: rule })) };
      }
      if (/(load_layer|load_gdf|zoom_to|remove_layer)\(["']$/.test(before)) {
        const layers = /zoom_to|remove/.test(before) ? allLayers() : vectorLayers();
        return { suggestions: layers.map((l) => ({ label: l.name, insertText: l.name, range, kind: Kind.Value })) };
      }
      if (/^\s*(import|from)\s+$/.test(before)) {
        return { suggestions: PACKAGES.map((p) => ({ label: p, insertText: p, range, kind: Kind.Module })) };
      }
      return { suggestions: [{ label: 'geoai_map', insertText: 'geoai_map', range, kind: Kind.Module }] };
    },
  });

  monaco.languages.registerCompletionItemProvider('sql', {
    triggerCharacters: ['.', ' '],
    provideCompletionItems(model, position) {
      const line = model.getLineContent(position.lineNumber).slice(0, position.column - 1);
      const typed = /[\w.]*$/.exec(line)![0];
      const range = new monaco.Range(position.lineNumber, position.column - typed.length, position.lineNumber, position.column);
      return {
        suggestions: [
          ...SQL.map(([label, insertText, documentation]) => ({ label, insertText, documentation, range, kind: Kind.Function, insertTextRules: rule, sortText: `1${label}` })),
          ...vectorLayers().flatMap((l) => [
            { label: l.table, insertText: l.table, detail: `layer ${l.name}`, range, kind: Kind.Struct, sortText: `0${l.table}` },
            ...l.fields.map((f) => ({
              label: { label: f.name, description: l.table }, detail: f.type, range, kind: Kind.Field, sortText: `2${f.name}`,
              insertText: /^[a-z_][a-z0-9_]*$/i.test(f.name) ? f.name : `"${f.name}"`,
            })),
          ]),
          ...SPATIAL.map((f) => ({ label: f, insertText: `${f}($1)`, range, kind: Kind.Function, insertTextRules: rule, sortText: `3${f}` })),
          ...[...new Set(KEYWORDS)].map((k) => ({ label: k, insertText: k, range, kind: Kind.Keyword, sortText: `4${k}` })),
        ],
      };
    },
  });
}
