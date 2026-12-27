import { useSettings } from '../store/settings.ts';

export interface Provider {
  id: string;
  label: string;
  baseUrl: string;
  needsKey: boolean;
  keyUrl?: string;
}
/** All of these speak the OpenAI chat completions format. */
export const PROVIDERS: Provider[] = [
  { id: 'ollama', label: 'Ollama, on this computer (free)', baseUrl: 'http://localhost:11434/v1', needsKey: false },
  { id: 'lmstudio', label: 'LM Studio, on this computer (free)', baseUrl: 'http://localhost:1234/v1', needsKey: false },
  { id: 'openrouter', label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', needsKey: true, keyUrl: 'https://openrouter.ai/keys' },
  { id: 'gemini', label: 'Google Gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', needsKey: true, keyUrl: 'https://aistudio.google.com/apikey' },
  { id: 'groq', label: 'Groq', baseUrl: 'https://api.groq.com/openai/v1', needsKey: true, keyUrl: 'https://console.groq.com/keys' },
  { id: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', needsKey: true, keyUrl: 'https://platform.openai.com/api-keys' },
  { id: 'anthropic', label: 'Anthropic', baseUrl: 'https://api.anthropic.com/v1', needsKey: true, keyUrl: 'https://console.anthropic.com/settings/keys' },
  { id: 'custom', label: 'Other OpenAI-compatible server', baseUrl: '', needsKey: false },
];

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}
export interface Endpoint {
  baseUrl: string;
  apiKey: string;
}

const isLocal = (url: string) => /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])/.test(url);

function headers({ baseUrl, apiKey }: Endpoint): Record<string, string> {
  const h: Record<string, string> = { 'Content-Type': 'application/json' };
  if (new URL(baseUrl).hostname === 'api.anthropic.com') {
    // Anthropic refuses browser requests unless the page opts in. The key is the user's own.
    h['anthropic-dangerous-direct-browser-access'] = 'true';
    h['anthropic-version'] = '2023-06-01';
    if (apiKey) h['x-api-key'] = apiKey;
  }
  if (apiKey) h['Authorization'] = `Bearer ${apiKey}`;
  return h;
}

async function request(e: Endpoint, path: string, init: RequestInit): Promise<Response> {
  if (!e.baseUrl) throw new Error('Set the server address in AI settings first.');
  const base = e.baseUrl.replace(/\/+$/, '');
  let r: Response;
  try {
    r = await fetch(`${base}${path}`, { ...init, headers: headers(e) });
  } catch (error) {
    if ((error as Error).name === 'AbortError') throw error;
    throw new Error(
      isLocal(base)
        ? `No answer from ${base}. Check that the model server is running and allows this page. For Ollama, start it with OLLAMA_ORIGINS=${location.origin}`
        : `Could not reach ${base}. Check the address and your connection.`,
    );
  }
  if (r.ok) return r;
  const text = await r.text();
  let detail = text.slice(0, 300);
  try {
    const body = JSON.parse(text) as { error?: { message?: string } | string };
    detail = (typeof body.error === 'string' ? body.error : body.error?.message) ?? detail;
  } catch { /* not JSON */ }
  if (r.status === 401 || r.status === 403) throw new Error(`The key was refused (HTTP ${r.status}): ${detail}`);
  if (r.status === 429) throw new Error(`Rate limit or quota reached: ${detail}`);
  throw new Error(`The AI server answered HTTP ${r.status}: ${detail}`);
}

export async function listModels(e: Endpoint): Promise<string[]> {
  const r = await request(e, '/models', { method: 'GET', signal: AbortSignal.timeout(15_000) });
  const body = (await r.json()) as { data?: { id: string }[] };
  return (body.data ?? []).map((m) => m.id.replace(/^models\//, '')).sort();
}

/** Streams a chat answer. Calls onText with the full text so far. */
export async function chat(messages: ChatMessage[], onText: (text: string) => void, signal: AbortSignal): Promise<string> {
  const { baseUrl, apiKey, model } = useSettings.getState();
  if (!model) throw new Error('Choose a model in AI settings first.');
  const r = await request({ baseUrl, apiKey }, '/chat/completions', {
    method: 'POST', signal, body: JSON.stringify({ model, messages, stream: true }),
  });
  let text = '';
  for await (const data of serverEvents(r.body!)) {
    if (data === '[DONE]') break;
    const chunk = JSON.parse(data) as { choices?: { delta?: { content?: string | null } }[]; error?: { message?: string } };
    if (chunk.error) throw new Error(chunk.error.message ?? 'The AI server stopped with an error.');
    const delta = chunk.choices?.[0]?.delta?.content;
    if (delta) onText((text += delta));
  }
  if (!text) throw new Error('The model returned an empty answer. Try again or choose another model.');
  return text;
}

export async function* serverEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      buffer += done ? `${decoder.decode()}\n` : decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop()!;
      for (const line of lines) if (line.startsWith('data:')) yield line.slice(5).trim();
      if (done) return;
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
}
