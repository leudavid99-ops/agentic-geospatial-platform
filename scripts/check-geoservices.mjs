/**
 * Asks every ready-made background map for its capabilities, the way a browser would, and says whether the app can use it.
 * Some cantons refuse addresses outside Switzerland or in data centers, so run it on your own computer: npm run check:geoservices
 */
import { BACKGROUNDS } from '../src/geoservices/backgrounds.ts';

const services = Map.groupBy(BACKGROUNDS, (b) => b.url);
const results = await Promise.all([...services].map(async ([address, maps]) => {
  const url = new URL(address);
  if (!/\.xml$/.test(url.pathname)) {
    url.searchParams.set('SERVICE', maps[0].service);
    url.searchParams.set('REQUEST', 'GetCapabilities');
  }
  let result;
  try {
    const r = await fetch(url, { headers: { Origin: 'http://localhost:5173' }, signal: AbortSignal.timeout(30_000) });
    const text = await r.text();
    const allowed = ['*', 'http://localhost:5173'].includes(r.headers.get('access-control-allow-origin') ?? '');
    const missing = maps.filter((m) => !text.includes(m.name)).map((m) => m.name);
    result = !r.ok ? `error ${r.status}` : !/Capabilities/.test(text) ? 'refuses this connection' : !allowed ? 'blocks browsers (no CORS header)' : missing.length ? `layer not found: ${missing.join(', ')}` : 'ok';
  } catch (e) {
    result = `no answer (${e.cause?.code ?? e.name})`;
  }
  return { publisher: maps[0].owner.replace('KT_', ''), maps: maps.map((m) => m.title).join(', '), host: url.host, result };
}));
console.table(results.sort((a, b) => a.publisher.localeCompare(b.publisher)));
