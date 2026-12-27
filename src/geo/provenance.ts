import { t } from '../i18n.ts';
import type { Language, Layer, Provenance, Source } from '../types.ts';

/** Where a layer comes from, and what was done to it. Every layer carries this from the moment it is made. */

/** Public bodies in the list of Swiss geoservices. Any other address is an outside service. */
export const isPublicBody = (owner: string) => /^(KT_|CITY_|Bund$|Geodienste$|FL_LI$)/.test(owner);

/** Packages that run trained or learning models. `geoai_map` is this app's own map module and does none of that. */
const AI_CODE = /\b(geoai|samgeo|segment_anything|sam2|torch|torchvision|tensorflow|keras|onnxruntime|transformers|ultralytics|sklearn|xgboost|lightgbm)\b/;

interface Run { language: Language; usesAi: boolean; byModel: boolean; from: Source[] }
let run: Run | null = null;
const sourceOf = (l: Layer): Source => ({ name: l.name, kind: l.provenance.kind });

/** Notes which layers a script reads and whether a model is involved, for the layers it will add. */
export function beginRun(language: Language, code: string, byModel: boolean, layers: Layer[]): void {
  const words = new Set(code.toLowerCase().match(/[\p{L}\p{N}_]+/gu));
  const from = layers.filter((l) => code.includes(l.name) || (language === 'sql' && words.has(l.table))).map(sourceOf);
  run = { language, usesAi: language === 'python' && AI_CODE.test(code), byModel, from };
}
export const endRun = () => void (run = null);
/** The local backend was asked to segment or detect. */
export function markAi(): void {
  if (run) run.usesAi = true;
}

export function derived(from: Source[], how: Partial<Provenance> = {}): Provenance {
  const inherited = from.some((s) => s.kind === 'ai');
  const ai = how.ai ?? (inherited ? 'input' : undefined);
  return { ...how, kind: ai ? 'ai' : 'processed', from, ...(ai ? { ai } : {}) };
}
export const derivedFrom = (layers: (Layer | undefined)[]) => derived(layers.filter((l) => !!l).map(sourceOf));
/** Some of a layer's objects, none of them changed. */
export const selectedFrom = (layer: Layer): Provenance => ({ ...layer.provenance, partial: true });

/** What is known about a layer when nobody says more. */
export function usualProvenance(origin: Layer['origin']): Provenance {
  switch (origin) {
    case 'osm': return { kind: 'open', publisher: 'OpenStreetMap' };
    case 'sample': return { kind: 'open', publisher: 'Natural Earth' };
    case 'stac': return { kind: 'open' };
    case 'service': return { kind: 'external' };
    case 'file': return { kind: 'own' };
    case 'tool': return derived([]);
    case 'sql':
    case 'python': return derived(run?.from ?? [], { code: origin, ...(run?.usesAi ? { ai: 'model' as const } : run?.byModel ? { ai: 'code' as const } : {}) });
  }
}

/** Short text for the badge. */
export function badgeOf(p: Provenance): string {
  switch (p.kind) {
    case 'official': return p.partial ? t('Official, unchanged, selection') : t('Official, unchanged');
    case 'open': return t('Open data');
    case 'external': return t('Outside service');
    case 'own': return t('Own data');
    case 'processed': return t('Processed, no AI');
    case 'ai': return t('Processed with AI');
  }
}

/** Full sentences about the origin. */
export function explain(p: Provenance): string[] {
  const out: string[] = [];
  const publisher = p.publisher ?? '';
  if (p.kind === 'official') out.push(t('Published by {publisher}. Shape and attributes are unchanged.', { publisher }));
  if (p.kind === 'open') {
    out.push(publisher === 'OpenStreetMap' ? t('From OpenStreetMap, which volunteers map. This is public but not official data. Outlines are slightly simplified.')
      : publisher ? t('Public data from {publisher}, shown unchanged.', { publisher }) : t('Public data, shown unchanged.'));
  }
  if (p.kind === 'external') out.push(publisher ? t('Loaded unchanged from {publisher}. The app cannot tell whether this is an official source.', { publisher }) : t('Loaded unchanged from the web. The app cannot tell whether this is an official source.'));
  if (p.kind === 'own') out.push(t('Added by you. The app does not know its origin.'));
  if (p.partial) out.push(t('Only some of the objects are loaded: those in the chosen area, up to the limit of the app.'));
  if (p.kind === 'processed' || p.kind === 'ai') {
    if (p.from?.length) out.push(t('Made from {names}.', { names: p.from.map((s) => `${s.name} (${badgeOf({ kind: s.kind })})`).join(', ') }));
    else if (publisher) out.push(t('Calculated from {publisher}.', { publisher }));
    if (p.ai === 'model') out.push(t('An AI or machine learning model took part in the processing.'));
    if (p.ai === 'code') out.push(t('The code for it was written by an AI model.'));
    if (p.ai === 'input') out.push(t('No new AI step, but the input was processed with AI.'));
    if (!p.ai) out.push(p.code ? t('Calculated with your own code. No AI model was found in it.') : t('Calculated with fixed rules, without an AI model.'));
  }
  return out;
}
