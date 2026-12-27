import { useEffect, useState } from 'react';
import { listModels, PROVIDERS } from '../ai/client.ts';
import { backendHealth, type BackendHealth } from '../engine/backend.ts';
import { useSettings } from '../store/settings.ts';
import { errorText, useWorkspace } from '../store/workspace.ts';
import { Dialog } from './ui.tsx';

export function SettingsDialog() {
  const settings = useSettings();
  const set = useSettings.setState;
  const provider = PROVIDERS.find((p) => p.id === settings.provider) ?? PROVIDERS.at(-1)!;
  const [models, setModels] = useState<string[]>([]);
  const [status, setStatus] = useState<{ text: string; ok: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [backend, setBackend] = useState<BackendHealth | null | 'checking'>('checking');

  const checkBackend = () => {
    setBackend('checking');
    void backendHealth().then(setBackend);
  };
  useEffect(checkBackend, []);

  const connect = async () => {
    setBusy(true);
    setStatus(null);
    try {
      const found = await listModels({ baseUrl: settings.baseUrl, apiKey: settings.apiKey });
      setModels(found);
      if (found.length && !found.includes(useSettings.getState().model)) set({ model: found[0]! });
      setStatus(found.length ? { ok: true, text: `Connected. ${found.length} model${found.length === 1 ? '' : 's'} available.` } : { ok: false, text: 'Connected, but the server lists no models. For Ollama, run "ollama pull" with a model name first.' });
    } catch (e) {
      setModels([]);
      setStatus({ ok: false, text: errorText(e) });
    }
    setBusy(false);
  };

  return (
    <Dialog title="AI and backend settings" onClose={() => useWorkspace.setState({ dialog: null })}>
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          void connect();
        }}
      >
        <label className="block">
          <span className="label">Copilot provider</span>
          <select
            className="field" value={provider.id}
            onChange={(e) => {
              const next = PROVIDERS.find((p) => p.id === e.target.value)!;
              set({ provider: next.id, baseUrl: next.baseUrl, apiKey: '', model: '' });
              setModels([]);
              setStatus(null);
            }}
          >
            {PROVIDERS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
          </select>
        </label>
        <label className="block">
          <span className="label">Server address</span>
          <input className="field" type="url" required placeholder="https://my-server.example/v1" value={settings.baseUrl} onChange={(e) => set({ baseUrl: e.target.value.trim() })} />
        </label>
        {(provider.needsKey || provider.id === 'custom') && (
          <label className="block">
            <span className="label">
              API key{provider.keyUrl && <> (<a className="text-shoal underline" href={provider.keyUrl} target="_blank" rel="noreferrer">get one</a>)</>}
            </span>
            <input className="field" type="password" autoComplete="off" required={provider.needsKey} value={settings.apiKey} onChange={(e) => set({ apiKey: e.target.value.trim() })} />
            <span className="mt-1 block text-xs text-soft">Kept in this browser and sent only to the address above. On a shared computer, remove it when you are done.</span>
          </label>
        )}
        <div className="flex items-end gap-2">
          <label className="min-w-0 flex-1">
            <span className="label">Model</span>
            {models.length ? (
              <select className="field" value={settings.model} onChange={(e) => set({ model: e.target.value })}>
                {models.map((m) => <option key={m}>{m}</option>)}
              </select>
            ) : (
              <input className="field" placeholder="Connect to list models, or type a name" value={settings.model} onChange={(e) => set({ model: e.target.value.trim() })} />
            )}
          </label>
          <button type="submit" className="btn btn-line" disabled={busy}>{busy ? 'Connecting' : 'Connect'}</button>
        </div>
        {status && <p role="status" className={status.ok ? 'text-good' : 'text-bad'}>{status.text}</p>}
      </form>
      <div className="mt-5 border-t border-line pt-4">
        <label className="label" htmlFor="backend-url">Local GeoAI backend (optional)</label>
        <div className="flex gap-2">
          <input id="backend-url" className="field" type="url" value={settings.backendUrl} onChange={(e) => set({ backendUrl: e.target.value.trim() })} />
          <button type="button" className="btn btn-line" onClick={checkBackend}>Check</button>
        </div>
        <p className="mt-1.5 text-xs text-soft">
          {backend === 'checking' ? 'Checking'
            : backend ? `Running. Available: ${Object.entries(backend.capabilities).filter(([, v]) => v).map(([k]) => k).join(', ')}.`
              : 'Not running. You only need it for heavy models such as SAM.'}
        </p>
      </div>
    </Dialog>
  );
}
