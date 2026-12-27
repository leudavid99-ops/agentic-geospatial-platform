import { globSync, readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { DE } from '../../src/i18n.de.ts';

test('every interface text has a German version with the same placeholders', () => {
  const missing: string[] = [];
  for (const file of globSync('src/**/*.{ts,tsx}')) {
    for (const [, key] of readFileSync(file, 'utf8').matchAll(/\bt\(\s*'((?:[^'\\]|\\.)*)'/g)) if (!(key! in DE)) missing.push(`${file}: ${key}`);
  }
  expect(missing).toEqual([]);
  const holes = (s: string) => [...s.matchAll(/\{\w+\}/g)].map((m) => m[0]).sort().join();
  for (const [en, de] of Object.entries(DE)) expect(holes(de), en).toBe(holes(en));
});
