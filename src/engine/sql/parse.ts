/** Splits a script at semicolons, ignoring those in strings, identifiers and comments. */
export function splitStatements(sql: string): string[] {
  const out: string[] = [];
  let start = 0;
  let i = 0;
  const flush = (end: number) => {
    const text = sql.slice(start, end).trim();
    if (stripComments(text).trim()) out.push(text);
  };
  while (i < sql.length) {
    const skipped = skipQuoted(sql, i);
    if (skipped > i) i = skipped;
    else {
      if (sql[i] === ';') {
        flush(i);
        start = i + 1;
      }
      i++;
    }
  }
  flush(sql.length);
  return out;
}

/** If a string, quoted name or comment starts at i, returns the index after it. Otherwise i. */
function skipQuoted(s: string, i: number): number {
  const c = s[i];
  if (c === "'" || c === '"') {
    let j = i + 1;
    while (j < s.length) {
      if (s[j] === c) {
        if (s[j + 1] !== c) return j + 1;
        j++;
      }
      j++;
    }
    return s.length;
  }
  if (c === '-' && s[i + 1] === '-') {
    const end = s.indexOf('\n', i);
    return end < 0 ? s.length : end;
  }
  if (c === '/' && s[i + 1] === '*') {
    const end = s.indexOf('*/', i + 2);
    return end < 0 ? s.length : end + 2;
  }
  if (c === '$') {
    const tag = /^\$[A-Za-z_]*\$/.exec(s.slice(i, i + 64))?.[0];
    if (tag) {
      const end = s.indexOf(tag, i + tag.length);
      return end < 0 ? s.length : end + tag.length;
    }
  }
  return i;
}

export function stripComments(sql: string): string {
  let out = '';
  let i = 0;
  while (i < sql.length) {
    const next = skipQuoted(sql, i);
    if (next > i) {
      if (sql.startsWith('--', i) || sql.startsWith('/*', i)) out += ' ';
      else out += sql.slice(i, next);
      i = next;
    } else out += sql[i++];
  }
  return out;
}

export type Statement =
  | { type: 'query'; sql: string; layer: LayerDirective | null }
  | { type: 'command'; sql: string }
  | { type: 'call'; method: string; args: CallArgs };
export interface LayerDirective {
  name: string;
  options: Record<string, unknown>;
}
export interface CallArgs {
  positional: string[];
  named: Record<string, unknown>;
}

/** Reads `-- @layer My layer color=#e6c477 color_by=pop`. */
export function layerDirective(sql: string): LayerDirective | null {
  const text = /^\s*--\s*@layer\s+(.+)$/m.exec(sql)?.[1];
  if (!text) return null;
  const options: Record<string, unknown> = {};
  const name = text.replace(/(\w+)=("[^"]*"|\S+)/g, (_, key: string, value: string) => {
    options[key] = literal(value.replace(/^"|"$/g, ''));
    return '';
  }).trim();
  return { name: name || 'Query result', options };
}

export function literal(text: string): unknown {
  const t = text.trim();
  if (/^'(?:[^']|'')*'$/.test(t)) return t.slice(1, -1).replaceAll("''", "'");
  if (/^-?\d+(\.\d+)?$/.test(t)) return Number(t);
  if (/^(true|false)$/i.test(t)) return t.toLowerCase() === 'true';
  if (/^null$/i.test(t)) return null;
  if (/^\[.*\]$/s.test(t)) return splitArgs(t.slice(1, -1)).map(literal);
  return t;
}

function splitArgs(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; ) {
    const next = skipQuoted(text, i);
    if (next > i) {
      i = next;
      continue;
    }
    const c = text[i]!;
    if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c)) depth--;
    else if (c === ',' && depth === 0) {
      out.push(text.slice(start, i).trim());
      start = i + 1;
    }
    i++;
  }
  const last = text.slice(start).trim();
  if (last) out.push(last);
  return out;
}

export function parseStatement(sql: string): Statement {
  const bare = stripComments(sql).trim();
  const call = /^CALL\s+geoai_map\.(\w+)\s*\(([\s\S]*)\)$/i.exec(bare);
  if (call) {
    const args: CallArgs = { positional: [], named: {} };
    for (const part of splitArgs(call[2]!)) {
      const named = /^(\w+)\s*(?:=>|:=|=)\s*([\s\S]+)$/.exec(part);
      if (named) args.named[named[1]!] = literal(named[2]!);
      else args.positional.push(part);
    }
    return { type: 'call', method: call[1]!, args };
  }
  if (/^(SELECT|WITH|FROM|VALUES|TABLE|\()\b/i.test(bare) || bare.startsWith('(')) {
    return { type: 'query', sql: bare, layer: layerDirective(sql) };
  }
  return { type: 'command', sql: bare };
}

export const quoteName = (name: string) => `"${name.replaceAll('"', '""')}"`;
export const quoteText = (text: string) => `'${text.replaceAll("'", "''")}'`;
