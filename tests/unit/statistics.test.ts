import type { Feature, FeatureCollection, Polygon } from 'geojson';
import { describe, expect, it } from 'vitest';
import { emptySelection, reportSteps, selectSteps } from '../../src/geo/perimeter.ts';
import { areaOf } from '../../src/geo/planar.ts';
import { transformer } from '../../src/geo/projection.ts';
import { bins, classRank, isCaption, kindOf, likelyField, usualWeight, weightFields, type NumberOptions } from '../../src/geo/statistics.ts';
import type { Area } from '../../src/geo/tools.ts';
import type { Field } from '../../src/types.ts';

const lv95 = transformer('EPSG:2056');
const at = (x: number, y: number) => lv95.inverse(2_611_000 + x, 1_267_000 + y);
const block = (x: number, w: number, properties: object): Feature<Polygon> => ({
  type: 'Feature', properties: { ...properties }, geometry: { type: 'Polygon', coordinates: [[at(x, 0), at(x + w, 0), at(x + w, 100), at(x, 100), at(x, 0)]] },
});
const perimeter = block(0, 400, {}) as Area;
const number = (name: string): Field => ({ name, type: 'number' }) as Field;
const text = (name: string): Field => ({ name, type: 'string' }) as Field;

// The fields of the real dataset, with made-up values.
const NAME = 'Karten der öffentlichen Statistik - Bevölkerung - Seniorenanteil';
const HIDDEN = 'Aus Datenschutzgründen nicht ausgewiesen';
const fields = [text('Block ID'), text('Block Beschriftung'), number('Seniorenanteil'), text('Seniorenanteil Beschriftung'), number('Ausländeranteil'), text('Ausländeranteil Beschriftung')];
const entry = (id: string, old: number, foreign: number) => ({
  'Block ID': id, 'Block Beschriftung': `Block ${id}`, Seniorenanteil: old, 'Seniorenanteil Beschriftung': String(old), 'Ausländeranteil': foreign, 'Ausländeranteil Beschriftung': foreign < 0 ? HIDDEN : String(foreign),
});
const blocks: FeatureCollection = { type: 'FeatureCollection', features: [
  block(0, 100, entry('1', 10, 30)), block(100, 100, entry('2', 20, -1)), block(200, 400, entry('3', 40, 50)), block(900, 100, entry('4', 90, 10)),
] };

function report(data: FeatureCollection, field: string, list: Field[], options: NumberOptions = {}) {
  const selection = emptySelection();
  for (const _ of selectSteps(data, perimeter, 'cut', selection)) { /* run to the end */ }
  const steps = reportSteps(selection, areaOf(perimeter), field, list, options);
  for (;;) {
    const s = steps.next();
    if (s.done) return s.value;
  }
}

describe('statistics inside a perimeter', () => {
  it('averages rates by the size inside and never adds them up', () => {
    const n = report(blocks, 'Seniorenanteil', fields).numbers!;
    expect(n).toMatchObject({ kind: 'rate', weight: { by: 'size' }, count: 3, missing: 0, sum: null, min: 10, max: 40, percent: true });
    // 100 m of 10 %, 100 m of 20 %, and the 200 m of the large block that are inside.
    expect(n.mean).toBeCloseTo((10 + 20 + 2 * 40) / 4, 3);
    expect(n.all!.count).toBe(4);
    expect(n.all!.mean).toBeCloseTo((10 + 20 + 4 * 40 + 90) / 7, 3);
    expect(n.items.map((i) => i.label)).toEqual(['Block 3', 'Block 2', 'Block 1']);
    expect(report(blocks, 'Seniorenanteil', fields, { weight: { by: 'equal' } }).numbers!).toMatchObject({ median: 20, mean: expect.closeTo(70 / 3, 6) as number });
  });
  it('leaves out values withheld for privacy instead of counting them as -1', () => {
    const r = report(blocks, 'Ausländeranteil', fields);
    expect(r.numbers).toMatchObject({ count: 2, missing: 1, min: 30, max: 50 });
    expect(r.numbers!.mean).toBeCloseTo((30 + 2 * 50) / 3, 3);
    expect(r.groups.map((g) => g.value)).toEqual(['30', '50', '']);
  });
  it('keeps negative numbers that are real', () => {
    const cold: FeatureCollection = { type: 'FeatureCollection', features: [block(0, 100, { Temperatur: -1 }), block(100, 100, { Temperatur: -5 })] };
    expect(report(cold, 'Temperatur', [number('Temperatur')]).numbers).toMatchObject({ count: 2, min: -5, max: -1 });
  });
  it('adds up amounts with the part that is inside, and weights rates by residents if known', () => {
    const list = [number('Einwohner'), number('Seniorenanteil')];
    const data: FeatureCollection = { type: 'FeatureCollection', features: [block(0, 100, { Einwohner: 100, Seniorenanteil: 10 }), block(200, 400, { Einwohner: 200, Seniorenanteil: 40 })] };
    const n = report(data, 'Einwohner', list).numbers!;
    expect(n).toMatchObject({ kind: 'amount', estimated: true });
    expect(n.sum).toBeCloseTo(200, 1);
    const share = report(data, 'Seniorenanteil', list).numbers!;
    expect(share.weight).toEqual({ by: 'field', field: 'Einwohner' });
    expect(share.mean).toBeCloseTo(25, 3);
  });
  it('puts classes in order, with withheld ones last', () => {
    const c = (x: number, v: string) => block(x, 50, { Klasse: v });
    const data: FeatureCollection = { type: 'FeatureCollection', features: [c(0, '>= 9,0'), c(50, HIDDEN), c(100, '0,5 - 2,4'), c(150, '< 0,5')] };
    expect(report(data, 'Klasse', [text('Klasse')]).groups.map((g) => g.value)).toEqual(['< 0,5', '0,5 - 2,4', '>= 9,0', HIDDEN]);
  });
});

describe('fields', () => {
  it('tells rates from amounts', () => {
    expect(['Seniorenanteil', 'Median des Reineinkommens', 'Bevölkerungsdichte', 'Einwohner pro Hektar'].map(kindOf)).toEqual(Array(4).fill('rate'));
    expect(['Anzahl Beschäftigte', 'Einwohner', 'population'].map(kindOf)).toEqual(Array(3).fill('amount'));
  });
  it('weights by residents only when there is such a field', () => {
    expect(usualWeight('Seniorenanteil', 'rate', fields)).toEqual({ by: 'size' });
    expect(weightFields('Quote', [number('Quote'), number('Anzahl Beschäftigte'), number('Objekt ID')])).toEqual(['Anzahl Beschäftigte']);
  });
  it('starts with the field a dataset is about', () => {
    const layer = (name: string, list = fields, data = blocks) => ({ name, data, fields: list, style: { colorBy: null } });
    expect(likelyField(layer(`${NAME}, Basel-Stadt`))).toBe('Seniorenanteil');
    expect(likelyField({ ...layer(NAME), style: { colorBy: 'Ausländeranteil' } })).toBe('Ausländeranteil');
    expect(isCaption('Seniorenanteil Beschriftung', fields)).toBe(true);
    expect(isCaption('Block Beschriftung', fields)).toBe(false);
  });
});

describe('chart steps', () => {
  it('have round borders and hold every value', () => {
    const b = bins([0, 3.2, 12.5, 47, 100]);
    expect(b[0]!.from).toBe(0);
    expect(b.at(-1)!.to).toBe(100);
    expect(b.reduce((n, x) => n + x.count, 0)).toBe(5);
    expect(bins([7, 7])).toHaveLength(1);
    expect(bins([0.1, 0.2, 0.3]).reduce((n, x) => n + x.count, 0)).toBe(3);
    expect(bins([])).toEqual([]);
  });
  it('reads classes but not other text', () => {
    expect(classRank('40 000 - 59 999')).toBe(40_000);
    expect(classRank('< 40 000')!).toBeLessThan(40_000);
    expect(classRank('Wohnzone 2')).toBeNull();
  });
});
