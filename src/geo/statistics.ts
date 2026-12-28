import type { Feature, FeatureCollection, Geometry } from 'geojson';
import { fold } from '../agent/osmKinds.ts';
import type { Field } from '../types.ts';
import { areaOf, lengthOf } from './planar.ts';

/** Statistics over the attributes of objects. No state, no interface text. */

/** A rate, such as a share or a median, can be averaged but never added up. An amount, such as a number of people, can. */
export type NumberKind = 'rate' | 'amount';
/** What counts more in an average: larger objects, nothing, or a field such as the number of residents. */
export type Weight = { by: 'size' } | { by: 'equal' } | { by: 'field'; field: string };

export interface Numbers {
  kind: NumberKind;
  weight: Weight;
  /** Objects with a value, and those without one or with one withheld. */
  count: number;
  missing: number;
  /** Only for amounts. Objects cut at the edge count with the part of their size that is inside. */
  sum: number | null;
  /** True when `sum` contains such parts, which makes it an estimate. */
  estimated: boolean;
  mean: number;
  median: number;
  min: number;
  max: number;
  /** The same average over all loaded objects, for comparison. */
  all: { mean: number; count: number } | null;
  percent: boolean;
  /** One entry per object with a value, largest first. */
  items: { value: number; label: string }[];
}

const RATE = /anteil|quote|prozent|%|dichte|ziffer|median|mittel|durchschnitt|hohe|temperatur|geschwindigkeit|jahr|index|geschoss|sesshaft|percent|share|\brate|ratio|density|average|mean|height|level|year|floors|speed|\bpro\b|\bper\b|_per_|_pro_/;
const AMOUNT = /anzahl|einwohner|bevolkerung|personen|beschaftigt|arbeitsstatten|vollzeit|haushalt|summe|total|menge|flache|lange|volumen|population|\bpop|count|number of|residents|inhabitants|households|jobs|area|length|volume/;
const PEOPLE = /einwohner|bevolkerung|personen|population|\bpop(_|$)|residents|inhabitants/;
const PERCENT = /anteil|quote|prozent|%|sesshaft|percent|share/;
const CODE = /(^|[\s_.-])(id|oid|fid|gid|objid|objectid|nr|nummer|number|code|key|uuid|egid|egrid|bfsnr|identifikator)$/;
const LABEL = /name|bezeich|beschriftung|label|titel|title/;
const CATEGORY = /typ|zone|nutzung|kategorie|klasse|\bart\b|bezeichnung|beschriftung|kind|category|class/;
const WITHHELD = /datenschutz|nicht ausgewiesen|keine (angaben?|daten)|k\. ?a\.|unbekannt|withheld|suppressed|confidential|not available|no data|unknown/i;

export const kindOf = (field: string): NumberKind => {
  const name = fold(field);
  return !RATE.test(name) && AMOUNT.test(name) ? 'amount' : 'rate';
};
const isCode = (field: string) => CODE.test(fold(field));

type Data = FeatureCollection<Geometry | null>;
const empty = (v: unknown) => v === null || v === undefined || v === '';
/** Text for a value nobody should count, such as "not published for privacy". */
export const isWithheld = (v: unknown) => typeof v === 'string' && WITHHELD.test(v);

/**
 * Fields that spell out another one, such as "Seniorenanteil Beschriftung" for "Seniorenanteil".
 * Publishers put the reason for a missing number there, and a code such as -1 in the number itself.
 */
const captionOf = (field: string, fields: Field[]) => fields.find((f) => f.type === 'string' && f.name.length > field.length && f.name.startsWith(field) && /^[\s_.-]/.test(f.name.slice(field.length)))?.name;
export const isCaption = (field: string, fields: Field[]) => fields.some((f) => f.type === 'number' && captionOf(f.name, fields) === field);

/** Reads a number from an object, or null when there is none to count. */
export function numberReader(field: string, fields: Field[]): (f: Feature) => number | null {
  const caption = captionOf(field, fields);
  const neverNegative = PERCENT.test(fold(field)) || kindOf(field) === 'amount';
  return (f) => {
    const v = f.properties?.[field] as unknown;
    if (typeof v !== 'number' || !Number.isFinite(v)) return null;
    if (caption && isWithheld(f.properties?.[caption])) return null;
    return (v < 0 && neverNegative) || v === -9999 || v === -99999 ? null : v;
  };
}

const sizes = new WeakMap<Feature, number>();
/** Ground covered by a polygon, length of a line, 1 for a point. */
function sizeOf(f: Feature): number {
  let v = sizes.get(f);
  if (v === undefined) sizes.set(f, (v = areaOf(f) || lengthOf(f) || 1));
  return v;
}

export function weightFields(field: string, fields: Field[]): string[] {
  return fields.filter((f) => f.type === 'number' && f.name !== field && !isCode(f.name) && kindOf(f.name) === 'amount').map((f) => f.name);
}
export function usualWeight(field: string, kind: NumberKind, fields: Field[]): Weight {
  if (kind === 'amount') return { by: 'equal' };
  const people = weightFields(field, fields).find((f) => PEOPLE.test(fold(f)));
  return people ? { by: 'field', field: people } : { by: 'size' };
}

function weigher(weight: Weight, fields: Field[]): (f: Feature, part: number) => number {
  if (weight.by === 'equal') return () => 1;
  if (weight.by === 'size') return (f) => sizeOf(f);
  const read = numberReader(weight.field, fields);
  return (f, part) => (read(f) ?? 0) * part;
}
function average(pairs: { value: number; weight: number }[]): { mean: number; median: number } {
  let total = 0;
  for (const p of pairs) total += p.weight;
  const usable = total > 0 ? pairs : pairs.map((p) => ({ ...p, weight: 1 }));
  if (!(total > 0)) total = pairs.length;
  const sorted = usable.toSorted((a, b) => a.value - b.value);
  let mean = 0;
  for (const p of sorted) mean += (p.value * p.weight) / total;
  let seen = 0;
  for (const [i, p] of sorted.entries()) {
    seen += p.weight;
    if (Math.abs(seen - total / 2) < total * 1e-9) return { mean, median: (p.value + (sorted.slice(i + 1).find((q) => q.weight > 0) ?? p).value) / 2 };
    if (seen > total / 2) return { mean, median: p.value };
  }
  return { mean, median: sorted.at(-1)!.value };
}

export interface NumberOptions { kind?: NumberKind; weight?: Weight }

/** `parts` says how much of each object lies inside, from 0 to 1. Yields between objects. */
export function* numberSteps(inside: Feature[], parts: number[], all: Data, field: string, fields: Field[], options: NumberOptions = {}): Generator<void, Numbers | null> {
  const kind = options.kind ?? kindOf(field);
  const weight = options.weight ?? usualWeight(field, kind, fields);
  const read = numberReader(field, fields);
  const weigh = weigher(weight, fields);
  const label = labelReader(inside, fields);
  const found: { value: number; weight: number; label: string }[] = [];
  let sum = 0;
  let estimated = false;
  for (const [i, f] of inside.entries()) {
    yield;
    const value = read(f);
    if (value === null) continue;
    const part = parts[i]!;
    found.push({ value, weight: weigh(f, part), label: label(f, i) });
    sum += value * part;
    if (part < 1) estimated = true;
  }
  if (!found.length) return null;
  const rest: { value: number; weight: number }[] = [];
  if (all.features.length > inside.length) {
    for (const f of all.features) {
      yield;
      const value = f.geometry ? read(f as Feature) : null;
      if (value !== null) rest.push({ value, weight: weigh(f as Feature, 1) });
    }
  }
  const items = found.map(({ value, label }) => ({ value, label })).sort((a, b) => b.value - a.value);
  return {
    kind, weight, count: found.length, missing: inside.length - found.length,
    sum: kind === 'amount' ? sum : null, estimated: kind === 'amount' && estimated,
    ...average(found), min: items.at(-1)!.value, max: items[0]!.value,
    all: rest.length ? { mean: average(rest).mean, count: rest.length } : null,
    percent: PERCENT.test(fold(field)) && items[0]!.value > 1 && items[0]!.value <= 100, items,
  };
}

/** A field that names each object, such as the number of a block. */
function labelReader(features: Feature[], fields: Field[]): (f: Feature, i: number) => string {
  const own = fields.filter((f) => f.type === 'string' && !isCaption(f.name, fields) && new Set(features.map((x) => x.properties?.[f.name] as unknown)).size === features.length)
    .sort((a, b) => Number(LABEL.test(fold(b.name))) - Number(LABEL.test(fold(a.name))))[0]?.name;
  return (f, i) => (own ? String(f.properties?.[own] ?? i + 1) : `${i + 1}`);
}

export interface Bin { from: number; to: number; count: number }
/** Splits a range into about eight steps with round borders. The last one includes its upper border. */
export function bins(values: number[]): Bin[] {
  if (!values.length) return [];
  const [min, max] = values.reduce(([a, b], v) => [Math.min(a, v), Math.max(b, v)], [Infinity, -Infinity]);
  const rough = (max - min) / 8 || Math.abs(max) / 10 || 1;
  const power = 10 ** Math.floor(Math.log10(rough));
  let step = [1, 2, 5, 10].map((m) => m * power).find((s) => s >= rough * 0.999)!;
  if (values.every(Number.isInteger)) step = Math.max(1, step);
  const start = Math.floor(min / step + 1e-9);
  const n = Math.max(1, Math.ceil(max / step - 1e-9) - start);
  const clean = (v: number) => Number((v * step).toPrecision(12));
  const out = Array.from({ length: n }, (_, i): Bin => ({ from: clean(start + i), to: clean(start + i + 1), count: 0 }));
  for (const v of values) out[Math.min(n - 1, Math.floor(v / step + 1e-9) - start)]!.count++;
  return out;
}

/** The position of classes such as "< 0,5", "2,5 - 4,9" and ">= 100 000", or null if a text is not one. */
export function classRank(text: string): number | null {
  const m = /^\s*(<=?|≤|unter|bis|>=?|≥|über|ab)?\s*(-?\d[\d\s'’.,]*)(\s*(?:-|–|bis)\s*\d[\d\s'’.,]*)?\s*(?:%|\p{L}{0,4})?\s*$/iu.exec(text);
  if (!m || (!m[1] && !m[3])) return null;
  const v = Number(m[2]!.replace(/[\s'’]/g, '').replace(/,(?=\d)/, '.'));
  if (!Number.isFinite(v)) return null;
  const edge = Math.max(1e-9, Math.abs(v) * 1e-9);
  return /^(<|≤|unter|bis)/i.test(m[1] ?? '') ? v - edge : m[1] ? v + edge : v;
}

const guesses = new WeakMap<Data, string>();
/** The field a person most likely wants to see first, or '' if none stands out. */
export function likelyField(layer: { name: string; data: Data; fields: Field[]; style: { colorBy: string | null } }): string {
  if (layer.style.colorBy) return layer.style.colorBy;
  let found = guesses.get(layer.data);
  if (found === undefined) guesses.set(layer.data, (found = guess(layer)));
  return found;
}
function guess({ name, data, fields }: { name: string; data: Data; fields: Field[] }): string {
  const usable = fields.filter((f) => !isCode(f.name) && !isCaption(f.name, fields) && (f.type === 'number' || f.type === 'string'));
  const distinct = (field: string) => new Set(data.features.map((f) => f.properties?.[field] as unknown).filter((v) => !empty(v))).size;
  // "Karten der öffentlichen Statistik - Bevölkerung - Seniorenanteil, Basel-Stadt" is about the field "Seniorenanteil".
  const topic = fold(name.replace(/,[^,]*$/, '').split(/\s+-\s+/).at(-1)!).trim();
  const order = (f: Field) => (fold(f.name) === topic ? 0 : f.type === 'number' ? 1 : LABEL.test(fold(f.name)) ? 2 : 3);
  const named = usable.filter((f) => topic.length > 3 && fold(f.name).includes(topic)).sort((a, b) => order(a) - order(b) || a.name.length - b.name.length)[0];
  if (named) return named.name;
  const several = (f: Field) => ((n) => n > 1 && n <= 40)(distinct(f.name));
  return usable.find((f) => f.type === 'string' && CATEGORY.test(fold(f.name)) && several(f))?.name
    ?? usable.find((f) => f.type === 'number' && distinct(f.name) > 1)?.name ?? '';
}
