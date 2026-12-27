# Spatial join and clustering on two sample layers from Natural Earth.
# The first run downloads geopandas and scikit-learn into the browser, which takes a moment.
import geoai_map
import numpy as np
from sklearn.cluster import DBSCAN

cities = geoai_map.load_gdf("Cities")
countries = geoai_map.load_gdf("Countries")

# Spatial join: which country polygon does each city fall in?
joined = cities.sjoin(countries[["name", "continent", "geometry"]], predicate="within", rsuffix="country")
per_country = joined.groupby("name_country").agg(
    cities=("pop_max", "size"),
    population=("pop_max", "sum"),
).sort_values("population", ascending=False)

# Clustering: cities within 300 km of each other, measured along the globe.
radians = np.radians(np.column_stack([cities.geometry.y, cities.geometry.x]))
labels = DBSCAN(eps=300 / 6371, min_samples=8, metric="haversine").fit_predict(radians)
cities["cluster"] = np.where(labels < 0, "none", "cluster " + (labels + 1).astype(str).astype(object))

clustered = cities[labels >= 0]
hulls = clustered.dissolve("cluster", aggfunc={"pop_max": "sum", "name": "size"}).rename(columns={"name": "cities"})
hulls["geometry"] = hulls.convex_hull

geoai_map.add_geojson(hulls.reset_index(), name="Cluster areas", color_by="pop_max", cmap="viridis")
geoai_map.add_geojson(clustered, name="Clustered cities", color_by="cluster", radius=4)
geoai_map.zoom_to([-130, -45, 155, 65])

print(f"{len(joined)} of {len(cities)} cities matched a country.")
print(f"{labels.max() + 1} clusters, {np.sum(labels < 0)} cities on their own.")
per_country.head(12).reset_index()
