import { describe, expect, it } from 'vitest';
import { layerDirective, parseStatement, splitStatements } from '../../src/engine/sql/parse.ts';

describe('splitStatements', () => {
  it('ignores semicolons in strings, names, comments and dollar quotes', () => {
    expect(splitStatements(`SELECT 'a;''b' AS "x;y"; -- c;d\nSELECT 2 /* ; */; SELECT $$;$$`)).toHaveLength(3);
  });
  it('drops empty and comment-only parts', () => {
    expect(splitStatements(';;\n-- nothing\n;SELECT 1;')).toEqual(['SELECT 1']);
  });
});

describe('parseStatement', () => {
  it('sorts statements by kind', () => {
    expect(parseStatement('-- hi\nWITH a AS (SELECT 1) FROM a').type).toBe('query');
    expect(parseStatement('CREATE TABLE a AS SELECT 1').type).toBe('command');
    expect(parseStatement('(SELECT 1) UNION (SELECT 2)').type).toBe('query');
  });
  it('reads CALL arguments', () => {
    const s = parseStatement(`CALL geoai_map.add_cog('https://x/a,b.tif', name => 'It''s', bands => [4, 3, 2], zoom := true)`);
    expect(s).toEqual({
      type: 'call', method: 'add_cog',
      args: { positional: [`'https://x/a,b.tif'`], named: { name: "It's", bands: [4, 3, 2], zoom: true } },
    });
  });
  it('does not take a comparison inside a query for a named argument', () => {
    const s = parseStatement('CALL geoai_map.add_geojson((SELECT * FROM a WHERE b = 1, c), name => x)');
    expect(s.type === 'call' && s.args.positional).toEqual(['(SELECT * FROM a WHERE b = 1, c)']);
  });
});

it('reads layer directives', () => {
  expect(layerDirective('-- @layer Big cities color=#ff0000 radius=8\nSELECT 1')).toEqual({ name: 'Big cities', options: { color: '#ff0000', radius: 8 } });
  expect(layerDirective('SELECT 1')).toBeNull();
});
