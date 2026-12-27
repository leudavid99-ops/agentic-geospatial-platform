import { OSM_KINDS } from './agent/osmKinds.ts';
import { DE } from './i18n.de.ts';
import { useSettings } from './store/settings.ts';

const german: Record<string, string> = { ...Object.fromEntries(OSM_KINDS.map((k) => [k.en, k.de])), ...DE };
export const getLanguage = () => useSettings.getState().language;

/** The interface text in the chosen language. The English text is the key. */
export function t(text: string, values?: Record<string, string | number>): string {
  const found = (getLanguage() === 'de' && german[text]) || text;
  return values ? found.replace(/\{(\w+)\}/g, (whole, key: string) => (key in values ? String(values[key]) : whole)) : found;
}
