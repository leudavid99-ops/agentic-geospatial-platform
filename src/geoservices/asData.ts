import { fold } from '../agent/osmKinds.ts';
import { likelyField } from '../geo/statistics.ts';
import type { Area } from '../geo/tools.ts';
import { t } from '../i18n.ts';
import { patchVectorStyle } from '../store/layers.ts';
import type { TileLayer } from '../types.ts';
import { addServiceData, layerKey } from './add.ts';
import { loadCatalog, missingService, searchCatalog } from './catalog.ts';
import { liveLayer } from './ogcapi.ts';

/**
 * Replaces a map image with the data behind it, if the same publisher offers that under the same title.
 * A canton's dataset is loaded whole, so that the area can still be moved. Of a national one only the area is loaded.
 */
export async function loadImageAsData(image: TileLayer, area: Area, { signal, onProgress }: { signal: AbortSignal; onProgress: (count: number) => void }): Promise<{ name: string; note: string }> {
  const entry = (await loadCatalog()).find((e) => layerKey(e) === image.key);
  const none = () => new Error(t('No data was found for "{name}". It may only exist as an image.', { name: image.name }));
  if (!entry) throw none();
  let same = await liveLayer(entry.owner, entry.name, signal);
  if (!same) {
    const { hits } = await searchCatalog({ query: entry.title, owner: entry.owner, services: ['WFS'], limit: 20 });
    // A similar title is not enough, because the figures would then describe something else.
    same = hits.find((h) => h.name === entry.name) ?? hits.find((h) => fold(h.title) === fold(entry.title)) ?? null;
  }
  if (!same) {
    // Without an answer from the publisher, nobody knows whether there is data.
    const silent = missingService(entry.owner);
    throw silent ? new Error(silent) : none();
  }
  const { layer, note } = await addServiceData(same, { area: entry.owner.startsWith('KT_') ? null : area, signal, onProgress });
  // The image showed the values in colors, so the data does too.
  const field = likelyField(layer);
  if (layer.fields.some((f) => f.name === field && f.type === 'number')) patchVectorStyle(layer.id, { colorBy: field });
  return { name: layer.name, note };
}
