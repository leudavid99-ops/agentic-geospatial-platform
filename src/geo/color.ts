/** "#abc", "abc" and "#AABBCC" to "#aabbcc", or null if it is not a hex code. */
export function parseHex(text: string): string | null {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(text.trim())?.[1]?.toLowerCase();
  return m ? `#${m.length === 3 ? [...m].map((c) => c + c).join('') : m}` : null;
}
/** "rgb(200, 30, 30)" to "#c81e1e", or null. */
export function parseRgb(text: string): string | null {
  const v = /^rgba?\(\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})\b[^)]*\)$/i.exec(text.trim())?.slice(1, 4).map(Number);
  return v && v.every((x) => x <= 255) ? `#${v.map((x) => x.toString(16).padStart(2, '0')).join('')}` : null;
}
/** Any CSS color as a hex code. Python code may use names such as "tomato". */
export function hexOf(color: string): string {
  const known = parseHex(color) ?? parseRgb(color);
  if (known || typeof document === 'undefined') return known ?? '#6fb7c9';
  const ctx = document.createElement('canvas').getContext('2d')!;
  ctx.fillStyle = '#6fb7c9';
  ctx.fillStyle = color;
  return parseHex(ctx.fillStyle) ?? parseRgb(ctx.fillStyle) ?? '#6fb7c9';
}
export const channels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
