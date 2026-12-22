import type { GenParams, ProviderConfig, TokenPrice } from '../types';
import { applySplit, ThinkSplitter, type SplitOut } from './thinkSplitter';

// Generic OpenAI-compatible client (Featherless, OpenRouter, local llama.cpp/Ollama, OpenAI itself...).
// Nothing in here is Featherless-specific beyond reading optional fields from /models.

export type ContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } };

export interface WireMessage {
  role: 'system' | 'user' | 'assistant';
  content: string | ContentPart[];
}

export interface RemoteModel {
  id: string;
  contextLength?: number;
  description?: string;
  vision?: boolean;
  tools?: boolean;
  /** Featherless: how many concurrency units one request uses (1 small, 2 medium, 4 large). */
  cost?: number;
  /** Pay-per-token price. */
  price?: TokenPrice;
}

/** The usage block that closes a reply. Featherless adds `cost` (USD) on pay-per-token. */
export interface WireUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  cached_tokens?: number;
  prompt_tokens_details?: { cached_tokens?: number };
  cost?: number | string | null;
}

export type StreamEvent =
  | { type: 'content'; text: string }
  /** `guess`: thinking was expected, but nothing in the stream has shown yet that this isn't the answer. */
  | { type: 'reasoning'; text: string; guess?: boolean }
  /** Text already sent as one kind was really the other: take it off the end of that field. */
  | { type: 'moved'; to: 'reasoning' | 'content'; text: string }
  /** `thought`: when thinking was expected, whether the model did think (left out when it can't be told). */
  | { type: 'done'; finishReason?: string; usage?: WireUsage; thought?: boolean };

/**
 * Our own finish reason for a stream that just stopped: the connection closed without the server
 * saying it had finished (no finish_reason and no closing [DONE] line), so the reply is cut short.
 */
export const CUT_SHORT = 'interrupted';

export class ProviderError extends Error {
  status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.status = status;
  }
}

function headers(p: ProviderConfig): HeadersInit {
  const h: Record<string, string> = { 'Content-Type': 'application/json' };
  if (p.apiKey) h.Authorization = `Bearer ${p.apiKey}`;
  return h;
}

const base = (p: ProviderConfig) => p.baseUrl.replace(/\/+$/, '');

async function errorFrom(res: Response): Promise<ProviderError> {
  let msg = `${res.status} ${res.statusText}`;
  try {
    const t = await res.text();
    try {
      const j = JSON.parse(t);
      msg = (typeof j.error === 'string' ? j.error : j.error?.message) ?? j.message ?? j.detail ?? t ?? msg;
      if (typeof msg !== 'string') msg = JSON.stringify(msg);
    } catch {
      if (t) msg = `${res.status}: ${t.slice(0, 500)}`;
    }
  } catch {
    /* ignore */
  }
  return new ProviderError(msg, res.status);
}

/** Per million tokens. Featherless gives that directly; OpenRouter only the price of one token. */
export function mapPrice(m: any): TokenPrice | undefined {
  const pick = (perMillion: unknown, perToken: unknown) => (typeof perMillion === 'number' ? perMillion : Number.parseFloat(String(perToken)) * 1e6);
  const input = pick(m?.pricing?.input, m?.pricing?.prompt);
  const output = pick(m?.pricing?.output, m?.pricing?.completion);
  return Number.isFinite(input) && Number.isFinite(output) ? { input, output } : undefined;
}

function mapModel(m: any): RemoteModel {
  return {
    id: String(m.id),
    contextLength: m.context_length ?? m.max_context_length ?? m.context_window ?? undefined,
    description: m.model_class ?? m.description ?? undefined,
    vision: m.features?.image_input ?? m.architecture?.input_modalities?.includes?.('image') ?? undefined,
    tools: m.features?.tool_use ?? (Array.isArray(m.supported_parameters) ? m.supported_parameters.includes('tools') : undefined),
    cost: typeof m.concurrency_cost === 'number' ? m.concurrency_cost : undefined,
    price: mapPrice(m),
  };
}

export async function getJson(p: ProviderConfig, path: string, signal?: AbortSignal): Promise<any> {
  const res = await fetch(`${base(p)}${path}`, { headers: headers(p), signal });
  if (!res.ok) throw await errorFrom(res);
  return res.json();
}

async function fetchModelPage(p: ProviderConfig, query: string, signal?: AbortSignal): Promise<any[]> {
  const j = await getJson(p, `/models${query}`, signal);
  return Array.isArray(j) ? j : (j.data ?? []);
}

export const PAGE_SIZE = 1000;

/**
 * Lists one page of models. Featherless paginates /models (50 by default), so we ask for big
 * pages; providers that ignore the params just return everything. Fetch one page at a time so
 * we never burst requests (Featherless rate-limits, and a 429 arrives without CORS headers,
 * which the browser reports as a bare network error).
 */
export async function listModelsPage(p: ProviderConfig, page: number, signal?: AbortSignal): Promise<RemoteModel[]> {
  const rows = await fetchModelPage(p, `?per_page=${PAGE_SIZE}&page=${page}`, signal).catch(async (e) => {
    // Some servers reject unknown query params; fall back to the plain endpoint on page 1.
    if (page === 1 && e instanceof ProviderError) return fetchModelPage(p, '', signal);
    throw e;
  });
  return rows.map(mapModel);
}

/** An error that says the prepaid credits have run out. */
export const outOfCredits = (e: unknown) =>
  (e as ProviderError)?.status === 402 || /insufficient[ _](credit|fund|balance|quota)|(out of|not enough|no (remaining |usable )?|add (more )?)\s?credits|credit balance/i.test((e as Error)?.message ?? '');

/** Turns fetch's opaque network errors into something actionable. */
export function friendlyError(e: unknown, providerName = 'the provider'): string {
  const msg = (e as Error)?.message || String(e);
  if (e instanceof TypeError || /NetworkError|Failed to fetch|Load failed/i.test(msg))
    return `Couldn't reach ${providerName}. Most often this is a temporary rate limit (wait a minute and try again); otherwise check your internet connection and the base URL.`;
  if (outOfCredits(e)) return `You're out of ${providerName} credits, so it isn't taking requests. Add credits on your ${providerName} account page, then try again. Your story is safe.`;
  if (/at capacity/i.test(msg)) return `This model is too busy at ${providerName} right now. Wait a few seconds and try again, or pick another model.`;
  if (/concurrency/i.test(msg)) return `${providerName} is still busy with another request: your plan allows only so many at once, and large models use the whole allowance. Wait for the other reply (maybe in another tab or app) to finish, then try again.`;
  if ((e as ProviderError)?.status === 429) return `${providerName} is rate-limiting requests. Wait a minute and try again.`;
  if (/image|vision|multimodal|image_url/i.test(msg) && (e as ProviderError)?.status !== undefined && (e as ProviderError).status! < 500)
    return `This model can't take images (${msg.slice(0, 120)}). Pick a model marked Vision, or delete the image from your message.`;
  if (/alternat|roles? must|conversation roles/i.test(msg) && (e as ProviderError)?.status !== undefined && (e as ProviderError).status! < 500)
    return `This model needs your messages and its messages to take turns (${msg.slice(0, 120)}). Turn on "Join back-to-back messages from the same side" under Settings, Providers, Service details.`;
  if ((e as ProviderError)?.status === 401) return `${providerName} rejected the API key (401). Check the key in Settings → Providers.`;
  return msg;
}

/**
 * Back-to-back messages from the same side joined into one, for models whose chat template wants
 * strict turns (an imported story is a long run of the model's own messages).
 */
export function joinTurns(messages: WireMessage[]): WireMessage[] {
  const out: WireMessage[] = [];
  for (const m of messages) {
    const last = out.at(-1);
    if (last && m.role !== 'system' && last.role === m.role && typeof last.content === 'string' && typeof m.content === 'string') out[out.length - 1] = { ...last, content: `${last.content}\n\n${m.content}` };
    else out.push(m);
  }
  return out;
}

export function buildBody(model: string, messages: WireMessage[], params: GenParams, stream: boolean) {
  const body: Record<string, unknown> = { model, messages, stream, max_tokens: params.maxTokens };
  const opt: [keyof GenParams, string][] = [
    ['temperature', 'temperature'],
    ['topP', 'top_p'],
    ['minP', 'min_p'],
    ['topK', 'top_k'],
    ['repetitionPenalty', 'repetition_penalty'],
    ['frequencyPenalty', 'frequency_penalty'],
    ['presencePenalty', 'presence_penalty'],
  ];
  for (const [k, wire] of opt) {
    const v = params[k];
    if (v !== undefined && v !== null && !Number.isNaN(v)) body[wire] = v;
  }
  if (stream) body.stream_options = { include_usage: true };
  return body;
}

/** Streams a chat completion. Yields content and reasoning deltas, then a final 'done'. */
export async function* streamChat(
  p: ProviderConfig,
  model: string,
  messages: WireMessage[],
  params: GenParams,
  signal?: AbortSignal,
  extra?: Record<string, unknown>,
  /** The model is expected to think: text before a closing think tag is reasoning even with no opening tag. */
  expectThinking = false,
): AsyncGenerator<StreamEvent> {
  const res = await fetch(`${base(p)}/chat/completions`, {
    method: 'POST',
    headers: headers(p),
    body: JSON.stringify({ ...buildBody(model, p.joinTurns ? joinTurns(messages) : messages, params, true), ...extra }),
    signal,
  });
  if (!res.ok) throw await errorFrom(res);
  if (!res.body) throw new ProviderError('No response body');

  // Some providers ignore stream:true for some models and return plain JSON.
  const ctype = res.headers.get('content-type') ?? '';
  if (ctype.includes('application/json')) {
    const j = await res.json();
    const msg = j.choices?.[0]?.message ?? {};
    const field = msg.reasoning_content ?? msg.reasoning ?? '';
    const split = new ThinkSplitter(expectThinking && !field);
    let acc = { content: '', reasoning: field };
    for (const out of [split.push(msg.content ?? ''), split.flush()]) acc = applySplit(acc, out);
    if (acc.reasoning) yield { type: 'reasoning', text: acc.reasoning };
    yield { type: 'content', text: acc.content };
    yield { type: 'done', finishReason: j.choices?.[0]?.finish_reason, usage: j.usage };
    return;
  }

  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  const split = new ThinkSplitter(expectThinking);
  const emit = function* (out: SplitOut): Generator<StreamEvent> {
    if (out.moved) yield { type: 'moved', ...out.moved };
    if (out.reasoning) {
      thought ||= !split.guessing && !!out.reasoning.trim();
      yield { type: 'reasoning', text: out.reasoning, ...(split.guessing ? { guess: true } : {}) };
    }
    if (out.content) yield { type: 'content', text: out.content };
  };
  let thought = false;
  let buf = '';
  let finishReason: string | undefined;
  let usage: any;

  const handle = function* (data: string): Generator<StreamEvent> {
    let j: any;
    try {
      j = JSON.parse(data);
    } catch {
      return;
    }
    if (j.error) throw new ProviderError(typeof j.error === 'string' ? j.error : (j.error.message ?? JSON.stringify(j.error)));
    if (j.usage) usage = j.usage;
    const ch = j.choices?.[0];
    if (!ch) return;
    if (ch.finish_reason) finishReason = ch.finish_reason;
    const d = ch.delta ?? ch.message ?? {};
    const r = d.reasoning_content ?? d.reasoning;
    if (r) {
      yield* emit(split.reasoningElsewhere());
      thought = true;
      yield { type: 'reasoning', text: r };
    }
    const c = d.content ?? ch.text;
    if (c) yield* emit(split.push(c));
  };

  let sawEnd = false;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += value;
      let nl: number;
      while ((nl = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, nl).replace(/\r$/, '');
        buf = buf.slice(nl + 1);
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (data === '[DONE]') {
          sawEnd = true;
          continue;
        }
        yield* handle(data);
      }
    }
    if (buf.startsWith('data:')) {
      const data = buf.slice(5).trim();
      if (data === '[DONE]') sawEnd = true;
      else if (data) yield* handle(data);
    }
  } finally {
    // Stopped or failed partway (or the caller stopped reading): let go of the connection.
    void reader.cancel().catch(() => {});
  }
  yield* emit(split.flush());
  // The connection closed with no word from the server that the reply was finished.
  if (!finishReason && !sawEnd) finishReason = CUT_SHORT;
  thought ||= split.closed;
  const ended = finishReason !== CUT_SHORT && finishReason !== 'length';
  yield { type: 'done', finishReason, usage, ...(expectThinking && (thought || ended) ? { thought } : {}) };
}

/** Non-streaming helper for tool-style calls (titles now; condense/compile/Slop Slayer rewrites in Phase 2). */
export async function complete(
  p: ProviderConfig,
  model: string,
  messages: WireMessage[],
  params: GenParams,
  signal?: AbortSignal,
): Promise<string> {
  let out = '';
  for await (const ev of streamChat(p, model, messages, params, signal)) if (ev.type === 'content') out += ev.text;
  return out.trim();
}
