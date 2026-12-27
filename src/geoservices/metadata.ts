import { isPublicBody } from '../geo/provenance.ts';
import type { Metadata } from '../types.ts';
import { datasetPage, fullRecord, recordId } from './geocat.ts';
import type { ServiceLayer } from './types.ts';

const GEOCAT = 'https://www.geocat.ch/geonetwork/srv/ger/catalog.search#';
/** Pages that describe one dataset. Some publishers only link them in the description. */
const DESCRIPTION = /https?:\/\/(?:www\.geocat\.ch\/|geo\.jura\.ch\/geodonnees\/fiches\/|(?:www\.)?viageo\.ch\/|www\.ge\.ch\/publication|data\.geo\.admin\.ch\/browser\/)[^\s"<>)]+/;

/** The page about a dataset that its publisher links, or null. Files that only list the layers of a service do not count. */
export function publishedMetadata(given: string | null | undefined, abstract = '', serviceUrl = ''): Metadata | null {
  const url = given?.trim().replace(/^http:/, 'https:') ?? '';
  // The national catalogue has several addresses for one entry, some of them raw data.
  const record = recordId(url);
  if (record) return { url: datasetPage(record), kind: 'page', details: fullRecord(record) };
  if (url.includes('geocat.ch/')) return { url, kind: 'page' };
  const intercantonal = /\/\/(?:\w+\.)?geodienste\.ch\/db\/([a-z\d_]+?)_v?\d[\d_]*\//.exec(serviceUrl)?.[1];
  if (intercantonal) return { url: `https://www.geodienste.ch/services/${intercantonal}/info`, kind: 'page' };
  const linked = DESCRIPTION.exec(abstract)?.[0].replace(/[.,;]+$/, '').replace(/^http:/, 'https:');
  if (linked) return { url: linked, kind: 'page' };
  return /^https:\/\/[^/]+\/.+|\?/.test(url) && url.startsWith('https:') && !/capabilities/i.test(url) ? { url, kind: 'page' } : null;
}

/** Where to read about a layer. Without a link from the publisher, that is a search in the national catalogue. */
export function metadataOf(l: ServiceLayer): Metadata | null {
  if (l.metadata) return l.metadata;
  // Only Swiss publishers are in it, not an address the user typed.
  if (!isPublicBody(l.owner)) return null;
  return { url: `${GEOCAT}/search?any=${encodeURIComponent(l.title)}`, kind: 'search' };
}
