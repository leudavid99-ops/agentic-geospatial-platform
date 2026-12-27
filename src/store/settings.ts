import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { DEFAULT_BACKEND_URL } from '../config.ts';

export interface Settings {
  provider: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  backendUrl: string;
  language: 'en' | 'de';
}

/**
 * Kept in localStorage on purpose: Web Workers cannot read it, so a script running in Pyodide has
 * no way to reach the API key. IndexedDB would be readable from the worker.
 */
export const useSettings = create<Settings>()(
  persist(
    (): Settings => ({
      provider: 'ollama',
      baseUrl: 'http://localhost:11434/v1',
      apiKey: '',
      model: '',
      backendUrl: DEFAULT_BACKEND_URL,
      language: globalThis.navigator?.language?.toLowerCase().startsWith('de') ? 'de' : 'en',
    }),
    { name: 'geoai-settings' },
  ),
);
