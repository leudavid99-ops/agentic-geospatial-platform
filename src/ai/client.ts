import { t } from '../i18n.ts';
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

export interface ToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}
export type ChatMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string; tool_calls?: ToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string };
export interface Tool {
  type: 'function';
  function: { name: string; description: string; parameters: object };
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

interface CallDelta { index?: number; id?: string; function?: { name?: string; arguments?: string | object }; [extra: string]: unknown }
interface Chunk { choices?: { delta?: { content?: string | null; tool_calls?: CallDelta[] } }[]; error?: { message?: string } }

/** Some local models write the tool call as text instead of using the tool channel. */
export function callFromText(text: string, names: string[]): ToolCall | null {
  const body = text.replace(/<\/?tool_call>/g, '').replace(/^\s*```(?:json)?|```\s*$/g, '').trim();
  if (!body.startsWith('{')) return null;
  try {
    const v = JSON.parse(body) as { name?: unknown; arguments?: unknown; parameters?: unknown };
    if (typeof v.name !== 'string' || !names.includes(v.name)) return null;
    return { id: `text_${crypto.randomUUID()}`, type: 'function', function: { name: v.name, arguments: JSON.stringify(v.arguments ?? v.parameters ?? {}) } };
  } catch {
    return null;
  }
}

/** Streams one answer. onText gets the full text so far. */
export async function chat(messages: ChatMessage[], o: {
  tools?: Tool[]; signal: AbortSignal; onText: (text: string) => void;
}): Promise<{ text: string; calls: ToolCall[] }> {
  const { baseUrl, apiKey, model } = useSettings.getState();
  if (!model) throw new Error(t('Choose a model in the AI settings first.'));
  let r: Response;
  try {
    r = await request({ baseUrl, apiKey }, '/chat/completions', {
      method: 'POST', signal: o.signal, body: JSON.stringify({ model, messages, stream: true, ...(o.tools?.length ? { tools: o.tools } : {}) }),
    });
  } catch (e) {
    if (e instanceof Error && /support.{0,20}tool|tool.{0,30}support|function calling/i.test(e.message)) {
      throw new Error(t('The model {model} cannot use tools, so it cannot work on the map. Choose another one in the AI settings, for example qwen3 in Ollama.', { model }), { cause: e });
    }
    throw e;
  }
  let text = '';
  const calls: ToolCall[] = [];
  for await (const data of serverEvents(r.body!)) {
    if (data === '[DONE]') break;
    const chunk = JSON.parse(data) as Chunk;
    if (chunk.error) throw new Error(chunk.error.message ?? t('The AI server stopped with an error.'));
    const delta = chunk.choices?.[0]?.delta;
    if (delta?.content) o.onText((text += delta.content));
    for (const { index, id, function: f, ...extra } of delta?.tool_calls ?? []) {
      // Servers number parallel calls. A few leave the number out and send each call whole.
      const at = index ?? (id && !calls.some((c) => c?.id === id) ? calls.length : Math.max(0, calls.length - 1));
      const call = (calls[at] ??= { ...extra, id: id ?? `call_${crypto.randomUUID()}`, type: 'function', function: { name: '', arguments: '' } });
      if (f?.name) call.function.name = f.name;
      if (f?.arguments) call.function.arguments += typeof f.arguments === 'string' ? f.arguments : JSON.stringify(f.arguments);
    }
  }
  const made = calls.filter(Boolean);
  if (!made.length && o.tools) {
    const call = callFromText(text, o.tools.map((x) => x.function.name));
    if (call) {
      o.onText('');
      return { text: '', calls: [call] };
    }
  }
  if (!text && !made.length) throw new Error(t('The model returned an empty answer. Try again or choose another model.'));
  return { text, calls: made };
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
