import { GDAL_URL } from '../../config.ts';
import { t } from '../../i18n.ts';
import type { VectorLayer } from '../../types.ts';
import { exportLayer, type Exported, type ExportFormat, type Writer } from './formats.ts';
import type { Crs } from './table.ts';
import type { FromGdal, ToGdal } from './worker.ts';

let worker: Worker | null = null;
let queue: Promise<unknown> = Promise.resolve();

function call(job: ToGdal['job'], signal?: AbortSignal): ReturnType<Writer> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    worker ??= new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    const w = worker;
    // A worker that failed may be in any state, so the next export starts a new one.
    const stop = (e: unknown) => {
      w.terminate();
      if (worker === w) worker = null;
      reject(e);
    };
    const abort = () => stop(signal!.reason);
    signal?.addEventListener('abort', abort, { once: true });
    w.onmessage = ({ data }: MessageEvent<FromGdal>) => {
      signal?.removeEventListener('abort', abort);
      if ('files' in data) resolve(data.files);
      else stop(new Error(t('The file could not be written: {reason}', { reason: data.error })));
    };
    w.onerror = (e) => {
      signal?.removeEventListener('abort', abort);
      stop(new Error(t('The part that writes GIS files could not be loaded from {url}. {reason}', { url: GDAL_URL, reason: e.message ?? '' })));
    };
    w.postMessage({ url: GDAL_URL, job } satisfies ToGdal);
  });
}

/** One export after the other, because GDAL keeps its files in one place. */
export function exportInBrowser(layer: VectorLayer, format: ExportFormat, crs: Crs, signal?: AbortSignal): Promise<Exported> {
  const next = queue.then(() => exportLayer(layer, format, crs, (job) => call(job, signal)));
  queue = next.catch(() => {});
  return next;
}
