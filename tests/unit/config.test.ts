import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { PYODIDE_VERSION } from '../../src/config.ts';

it('loads the Pyodide version the types come from', () => {
  const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { devDependencies: Record<string, string> };
  expect(pkg.devDependencies['pyodide']).toBe(PYODIDE_VERSION);
});
