/// <reference lib="webworker" />
import initGdalJs from 'gdal3.js';
import { writeWithGdal, type Gdal, type GdalJob } from './gdal.ts';

export type ToGdal = { url: string; job: GdalJob };
export type FromGdal = { files: Awaited<ReturnType<typeof writeWithGdal>> } | { error: string };

// gdal3.js sets its own handler when it is loaded in a worker. This one takes its place.
self.onmessage = async ({ data }: MessageEvent<ToGdal>) => {
  const problems: string[] = [];
  try {
    const gdal = (await initGdalJs({ path: data.url, useWorker: false, errorHandler: (m: string) => problems.push(m) } as never)) as unknown as Gdal;
    const files = await writeWithGdal(gdal, data.job);
    self.postMessage({ files } satisfies FromGdal, { transfer: Object.values(files).map((f) => f.buffer) });
  } catch (e) {
    const detail = problems.find((p) => /^ERROR/.test(p));
    self.postMessage({ error: detail ?? (e instanceof Error ? e.message : String(e)) } satisfies FromGdal);
  }
};
