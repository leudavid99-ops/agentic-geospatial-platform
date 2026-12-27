import { markAi } from '../geo/provenance.ts';
import { useSettings } from '../store/settings.ts';

export const BACKEND_OFFLINE =
  'The local GeoAI backend is not running. Start it with "docker compose --profile backend up", then try again.';

const base = () => useSettings.getState().backendUrl.replace(/\/+$/, '');

export interface BackendHealth {
  status: string;
  version: string;
  capabilities: Record<string, boolean>;
}
export async function backendHealth(): Promise<BackendHealth | null> {
  try {
    const r = await fetch(`${base()}/health`, { signal: AbortSignal.timeout(3000) });
    return r.ok ? ((await r.json()) as BackendHealth) : null;
  } catch {
    return null;
  }
}
export const backendAvailable = async () => (await backendHealth()) !== null;

export async function callBackend(path: string, payload: unknown): Promise<unknown> {
  if (/^\/*(segment|detect)\b/.test(path)) markAi();
  let r: Response;
  try {
    r = await fetch(`${base()}/${path.replace(/^\/+/, '')}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  } catch {
    throw new Error(BACKEND_OFFLINE);
  }
  if (!r.ok) {
    const body = (await r.json().catch(() => null)) as { detail?: unknown } | null;
    const detail = typeof body?.detail === 'string' ? body.detail : JSON.stringify(body?.detail ?? r.statusText);
    throw new Error(`The backend answered HTTP ${r.status}: ${detail}`);
  }
  return r.json();
}
