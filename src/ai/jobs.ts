// Side jobs (Helper, Proofread, suggested updates, summaries, Cliché Filter rewrites): which
// model runs each, and a queue so they never compete with the story reply. Featherless plans
// cap how many requests can run at once, so jobs wait until the story reply has finished. Paying per
// token there is room for many at once, so there most jobs run alongside the story instead.
import { applySplit } from '../providers/thinkSplitter';
import { contextError, fitRequest, knownLimit, learnLimit } from './fit';
import { estimateTokens } from '../context/tokens';
import { CUT_SHORT, friendlyError, streamChat, type ProviderError, type WireMessage } from '../providers/openai';

const RETRY_WAITS = [5000, 10000, 20000, 30000];
/** A job you're waiting for keeps trying a busy plan this many more times, this far apart (about five minutes). */
const PATIENT_TRIES = 15;
const PATIENT_WAIT = 20000;
import { RECOMMENDED_FEATHERLESS } from '../providers/recommended';
import { creditsGone, isFeatherless, isPayg, priceOf, requestCost, tokenCost } from '../providers/billing';
import type { Chat, Job, ModelEntry, ProviderConfig, TokenPrice } from '../types';
import { addSpend, findModel, modelFor, providerFor, useStore } from '../store/store';

export const JOB_LABEL: Record<Job, string> = {
  helper: 'Helper',
  proofread: 'Proofread',
  updates: 'Suggested updates',
  summary: 'Auto-summary',
  filter: 'Cliché Filter rewrites',
  rewrite: 'Rewrite with feedback',
  retcon: 'Retcon',
};

const STRONG = 'deepseek-ai/DeepSeek-V4-Pro-0813';
const QUICK = 'deepseek-ai/DeepSeek-V4.1-Flash-1017';
const FEATHERLESS_DEFAULT: Partial<Record<Job, string>> = { helper: STRONG, proofread: STRONG, updates: QUICK, summary: QUICK, filter: QUICK, retcon: QUICK };
/** Jobs that plan or check consistency think; the rest answer directly. */
const THINKS: Record<Job, boolean> = { helper: true, proofread: true, updates: false, summary: false, filter: false, rewrite: false, retcon: false };

export interface JobModel {
  provider: ProviderConfig;
  modelId: string;
  thinking?: 'always' | 'optional';
  tools?: boolean;
  contextLength?: number;
  price?: TokenPrice;
}

/** Resolves the model for a job: the user's override, else a sensible default, else the story's model. */
export function jobModel(job: Job, chat?: Chat, o: { noOverride?: boolean; key?: string } = {}): JobModel | undefined {
  const s = useStore.getState();
  const storyModel = modelFor(chat, s);
  const storyProvider = providerFor(storyModel, s);
  const fromKey = (key?: string): JobModel | undefined => {
    if (!key) return undefined;
    // "rec:<id>": a recommended Featherless model, run on the story's Featherless connection.
    if (key.startsWith('rec:')) return storyProvider && isFeatherless(storyProvider) ? withCaps(storyProvider, key.slice(4), s.models) : undefined;
    const m = findModel(key, s.models);
    // A model removed from "Your models" falls back to the default instead of failing.
    return m ? fromEntry(m, providerFor(m, s)) : undefined;
  };
  const override = o.noOverride ? undefined : fromKey(o.key) ?? fromKey(s.settings.jobModels?.[job]);
  if (override) return override;
  // Rewrites use the story's own model, to keep its voice.
  const def = FEATHERLESS_DEFAULT[job];
  if (def && storyProvider && isFeatherless(storyProvider)) return withCaps(storyProvider, def, s.models);
  return storyModel && storyProvider ? fromEntry(storyModel, storyProvider) : undefined;
}

/** A short name for a job's model: its nickname, else the model id without the organisation. */
export function jobModelName(job: Job, chat?: Chat, o: { noOverride?: boolean; key?: string } = {}): string | undefined {
  const m = jobModel(job, chat, o);
  if (!m) return undefined;
  const s = useStore.getState();
  return s.models.find((x) => x.providerId === m.provider.id && x.modelId === m.modelId)?.nickname || RECOMMENDED_FEATHERLESS.find((r) => r.id === m.modelId)?.nickname || m.modelId.split('/').pop();
}

/** Models a Helper can be switched to: your models, plus the recommended Featherless ones when the story runs there. */
export function pickableModels(chat?: Chat): { key: string; name: string }[] {
  const s = useStore.getState();
  const mine = s.models.map((m) => ({ key: m.key, name: m.nickname || m.modelId.split('/').pop()! }));
  const p = providerFor(modelFor(chat, s), s);
  if (!p || !isFeatherless(p)) return mine;
  const have = new Set(s.models.filter((m) => m.providerId === p.id).map((m) => m.modelId));
  return [...mine, ...RECOMMENDED_FEATHERLESS.filter((r) => !have.has(r.id)).map((r) => ({ key: `rec:${r.id}`, name: r.nickname }))];
}

function fromEntry(m: ModelEntry, p?: ProviderConfig): JobModel | undefined {
  return p ? { provider: p, modelId: m.modelId, thinking: m.thinking, tools: m.tools, contextLength: m.contextLength, price: priceOf(m) } : undefined;
}
function withCaps(p: ProviderConfig, modelId: string, models?: ModelEntry[]): JobModel {
  const mine = models?.find((m) => m.providerId === p.id && m.modelId === modelId);
  const rec = RECOMMENDED_FEATHERLESS.find((r) => r.id === modelId);
  return { provider: p, modelId, thinking: mine?.thinking ?? rec?.thinking, tools: mine?.tools ?? rec?.tools, contextLength: mine?.contextLength ?? rec?.contextLength, price: mine?.price ?? rec?.price };
}

/** A model that thinks first writes about this much of it for a job, on top of the answer (it's asked to keep it short). */
const THINKING_TOKENS = 1000;

/**
 * Roughly what a run of requests costs when every token is paid for, from the model's list price.
 * `reply` is the room each answer gets; most use about a third of it. Undefined on a flat plan,
 * and when the model's price isn't known.
 */
export function jobsCost(job: Job, chat: Chat | undefined, requests: { prompt: number; reply: number }[]): number | undefined {
  const m = jobModel(job, chat);
  if (!m?.price || !isPayg(m.provider)) return undefined;
  const thinks = m.thinking === 'always' || (m.thinking === 'optional' && THINKS[job]) ? THINKING_TOKENS : 0;
  const cap = Math.min(...[m.provider.contextLimit, knownLimit(m.modelId, m.contextLength)].filter((x): x is number => !!x && x > 0), Infinity);
  return requests.reduce((sum, r) => sum + tokenCost(m.price!, Math.min(r.prompt, Math.max(0, cap - r.reply)), r.reply / 3 + thinks), 0);
}

/** " · about $1.20", to follow a button's words; nothing where there's no price to show. */
export const costLabel = (cost: number | undefined) => (cost ? ` · ${cost < 0.01 ? 'under a cent' : `about $${cost.toFixed(2)}`}` : '');

export function jobThinkingExtra(job: Job, m: JobModel, think = THINKS[job]): Record<string, unknown> {
  if (!m.thinking) return {};
  if (m.thinking === 'optional')
    return think ? { chat_template_kwargs: { enable_thinking: true, thinking: true }, reasoning_effort: 'low' } : { chat_template_kwargs: { enable_thinking: false, thinking: false } };
  return { reasoning_effort: 'low' };
}

// ---------- queue ----------

let chain: Promise<unknown> = Promise.resolve();
/** Paying per token: a queue per kind of job (two of a kind could work on the same text), side by side. */
const lanes = new Map<Job, Promise<unknown>>();
/**
 * Whether a job may run alongside the story reply and other kinds of job. A message rewrite may not:
 * it streams into the story itself, so a reply started meanwhile would read a half-written message.
 */
const runsAlongside = (job: Job, m?: JobModel) => job !== 'rewrite' && isPayg(m?.provider);
/** The job using the provider right now, if any. */
let running: { job: Job; abort: AbortController; watched?: boolean } | undefined;
/** A story reply is about to start; jobs hold back. */
let storyWaiting = false;

/** Jobs that can be stopped for the story and simply run again after a later reply. */
const BACKGROUND: Job[] = ['updates', 'summary', 'filter'];

/** Waits for the story reply to finish, or for the job to be stopped (the caller checks which). */
async function waitForStoryReply(signal?: AbortSignal) {
  while ((useStore.getState().streamingId || storyWaiting) && !signal?.aborted) await sleep(300, signal);
}

/** A pause that ends early when `signal` aborts. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((res) => {
    if (signal?.aborted) return res();
    const done = () => {
      clearTimeout(t);
      signal?.removeEventListener('abort', done);
      res();
    };
    const t = setTimeout(done, ms);
    signal?.addEventListener('abort', done);
  });
}

const stopped = (why = 'Stopped') => new DOMException(why, 'AbortError');

/**
 * Called before a story reply. Plans like Featherless's allow one large-model request at a time,
 * so a background job is stopped (it runs again after a later reply) and a Helper or Proofread
 * request is allowed to finish first.
 */
export async function makeRoomForStory(cancelled: () => boolean = () => false): Promise<void> {
  storyWaiting = true;
  if (running && BACKGROUND.includes(running.job) && !running.watched) running.abort.abort();
  while (running && !cancelled()) await new Promise((r) => setTimeout(r, 200));
}
/** The story reply has started (or failed to); jobs may queue behind it again. */
export function storyStarted() {
  storyWaiting = false;
}
/** Automatic work a reply cut short, by story: how many more replies it sits out. */
const sitsOut = new Map<string, number>();
const SIT_OUT = 3;
/**
 * Runs automatic work that follows a reply. If the next reply cuts it short it skips the few after
 * that: someone answering quickly would otherwise have it started and dropped after every reply,
 * and Featherless keeps a dropped request's slots taken for 10 to 20 seconds. What it had to read
 * is still there for the next try.
 */
export async function afterReply(what: 'updates' | 'summary', chatId: string, work: (mustFinish: boolean) => Promise<unknown>): Promise<void> {
  const key = `${what}:${chatId}`;
  const s = useStore.getState();
  const chat = s.chats.find((c) => c.id === chatId);
  if (chat?.roleplay?.on && !isPayg(providerFor(modelFor(chat, s), s))) return whenPlayPauses(key, work);
  const left = sitsOut.get(key) ?? 0;
  if (left > 0) return void sitsOut.set(key, left - 1);
  sitsOut.delete(key);
  try {
    await work(false);
  } catch (e) {
    if ((e as Error).name === 'AbortError') sitsOut.set(key, SIT_OUT);
    throw e;
  }
}
/** Roleplay: how long nobody has to have played before automatic work starts, and the replies it waits at most. */
export const PLAY_PAUSE_MS = 90_000;
const MOST_HELD = 8;
const held = new Map<string, { replies: number; timer?: ReturnType<typeof setTimeout> }>();
/**
 * In a game the next move often comes seconds after a reply, and would have to wait for the work
 * to clear. So it starts once play pauses; in a game that doesn't pause, every eighth reply, and
 * then the next move waits for it, so that notes and summaries don't fall behind for good.
 */
async function whenPlayPauses(key: string, work: (mustFinish: boolean) => Promise<unknown>): Promise<void> {
  const h = held.get(key) ?? { replies: 0 };
  clearTimeout(h.timer);
  if (++h.replies >= MOST_HELD) {
    held.delete(key);
    return void (await work(true));
  }
  h.timer = setTimeout(() => {
    if (useStore.getState().streamingId || storyWaiting) return; // the reply being written asks again
    work(false).then(() => { if (held.get(key) === h) held.delete(key); }, (e) => {
      if ((e as Error).name !== 'AbortError') console.warn('after-reply work failed', e);
    });
  }, PLAY_PAUSE_MS);
  held.set(key, h);
}
export const jobRunning = () => running?.job;

export interface RunJobOptions {
  job: Job;
  /** A specific model for this run (a "Your models" key or "rec:<id>"), over the job's own. */
  modelKey?: string;
  /** Whether a model that can think first should (default: per job). */
  think?: boolean;
  /** Builds the request for the model's window (limit in tokens, if known; scale corrects our
   * token estimate). Used instead of `messages` and `maxTokens`; an error stops the job. */
  fit?: (limit: number | undefined, scale: number) => { messages: WireMessage[]; maxTokens: number; error?: string; promptTokens?: number };
  /** Tokens set aside for thinking on top of the reply (default 4096). When the fitter reports the
   * prompt's size, a thinking model also gets whatever else is free in the window. */
  thinkRoom?: number;
  chat?: Chat;
  messages: WireMessage[];
  /** Shown in the status line while it runs. */
  label: string;
  /** Started by the person and followed on screen (catch-up): a story reply waits for it
   * instead of stopping it, even for a background job. */
  watched?: boolean;
  maxTokens?: number;
  temperature?: number;
  signal?: AbortSignal;
  extra?: Record<string, unknown>;
  /** Live text, for jobs shown as they stream (the Helper). */
  onText?: (text: string) => void;
  /** Where the job is, for a progress line: sent, then thinking (with reasoning so far), then writing. */
  onProgress?: (p: JobProgress) => void;
}

const tokensOf = (ms: WireMessage[]) => ms.reduce((n, x) => n + estimateTokens(typeof x.content === 'string' ? x.content : JSON.stringify(x.content)) + 4, 0);

export interface JobProgress {
  phase: 'sent' | 'busy' | 'thinking' | 'writing';
  /** Characters of reasoning so far. */
  reasoning: number;
  /** The reasoning so far, for showing it live. */
  thoughts?: string;
}

/** No reply starting within this long (the provider queues busy models), or a stream going silent, ends the job. */
const FIRST_BYTE_MS = 6 * 60_000;
const SILENT_MS = 2 * 60_000;

/** A ceiling on what a thinking job may ask for in all (thinking plus answer), whatever the window. */
const MAX_THINKING_OUT = 24000;

export interface JobResult {
  text: string;
  reasoning: string;
  /** Why the model stopped: 'length' means it hit the reply limit (perhaps while still thinking). */
  finish?: string;
}

/**
 * Why a plain-text result can't be used as it is: nothing came back, or it stops partway (the
 * reply limit, or a connection that closed early). Undefined when it's whole.
 */
export function incomplete(r: Pick<JobResult, 'text' | 'finish'>): 'empty' | 'cut off' | undefined {
  if (!r.text.trim()) return 'empty';
  return r.finish === 'length' || r.finish === CUT_SHORT ? 'cut off' : undefined;
}

/** A job that failed or was stopped carries what it had so far, so a caller can keep the thinking. */
export interface JobPartial {
  partial?: { text: string; reasoning: string };
}

const stoppers = new Map<string, AbortController>();
/** Stops a running side job (from the status line). What it wrote so far is dropped by its caller. */
export function stopJob(id: string) {
  stoppers.get(id)?.abort();
}

/** Runs one job after the story reply and any earlier jobs have finished (or alongside them, paying per token). */
export function runJob(o: RunJobOptions): Promise<JobResult> {
  // Listed (and stoppable) from the moment it's asked for, while it waits its turn too.
  const id = Math.random().toString(36).slice(2);
  const abort = new AbortController();
  if (o.signal?.aborted) abort.abort();
  else o.signal?.addEventListener('abort', () => abort.abort());
  stoppers.set(id, abort);
  useStore.setState({ jobs: [...useStore.getState().jobs, { id, label: o.label }] });
  const unlist = () => {
    stoppers.delete(id);
    if (useStore.getState().jobs.some((j) => j.id === id)) useStore.setState({ jobs: useStore.getState().jobs.filter((j) => j.id !== id) });
  };
  // Stopped while still waiting its turn: it ends at once (and leaves the status line), not when
  // the reply or job ahead of it finishes.
  let begun = false;
  const alongside = runsAlongside(o.job, jobModel(o.job, o.chat, { key: o.modelKey }));
  const stoppedEarly = new Promise<never>((_, rej) => {
    const early = () => {
      if (begun) return;
      unlist();
      rej(stopped('Stopped before it started'));
    };
    if (abort.signal.aborted) early();
    else abort.signal.addEventListener('abort', early);
  });
  stoppedEarly.catch(() => undefined);
  const run = async (): Promise<JobResult> => {
    try {
      if (!abort.signal.aborted && !alongside) await waitForStoryReply(abort.signal);
      if (abort.signal.aborted) throw stopped('Stopped before it started');
      begun = true;
      const m = jobModel(o.job, o.chat, { key: o.modelKey });
      if (!m) throw new Error('Pick a model first (Settings, then Models).');
      if (!alongside) running = { job: o.job, abort, watched: o.watched };
      return await stream(m);
    } finally {
      if (!alongside) running = undefined;
      unlist();
    }
  };
  const stream = async (m: JobModel): Promise<JobResult> => {
    {
      let text = '';
      let reasoning = '';
      const think = o.think ?? THINKS[o.job];
      let attempt = 0;
      // Fit prompt + reply room into the model's window; a "context too long" answer teaches us
      // the real limit (and how far off our token estimate was) for one more try.
      let scale = 1;
      let fitTries = 0;
      let lastSent: WireMessage[] = [];
      const extra = () => ({ ...jobThinkingExtra(o.job, m, think), ...o.extra });
      const thinkRoom = () => (m.thinking && (m.thinking === 'always' || think) ? (o.thinkRoom ?? 4096) : 0);
      let stalled = '';
      let billed = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const watch = (ms: number, why: string) => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          stalled = why;
          abort.abort();
        }, ms);
      };
      for (;;) {
        if (abort.signal.aborted) throw Object.assign(stopped(), { partial: { text, reasoning } });
        const step = new AbortController();
        const cut = () => step.abort();
        abort.signal.addEventListener('abort', cut);
        try {
          o.onProgress?.({ phase: 'sent', reasoning: reasoning.length });
          watch(FIRST_BYTE_MS, `${m.provider.name} didn't start the reply within ${FIRST_BYTE_MS / 60_000} minutes (the model may be busy). Try again in a moment.`);
          // The model's window (listed or learned), never past the Context limit set for the service;
          // unknown: that limit, else a common plan size, so a Helper doesn't send everything it could.
          const known = knownLimit(m.modelId, m.contextLength);
          const cap = m.provider.contextLimit > 0 ? m.provider.contextLimit : undefined;
          const limit = known && cap ? Math.min(known, cap) : known ?? cap;
          const window = limit ?? 32768;
          const built = o.fit?.(window - thinkRoom(), scale);
          if (built?.error) throw new Error(built.error);
          // Thinking can run long and shares max_tokens with the answer, so a thinking model may use
          // everything the prompt leaves free, not just the reply room plus the thinking allowance.
          const spare = built?.promptTokens && thinkRoom() ? Math.min(MAX_THINKING_OUT, window - built.promptTokens - 600) : 0;
          const fit = built ? { messages: built.messages, maxOut: Math.max(built.maxTokens + thinkRoom(), spare) } : fitRequest(o.messages, (o.maxTokens ?? 2048) + thinkRoom(), limit, scale);
          lastSent = fit.messages;
          if (!built && fit.maxOut < Math.min(1024, (o.maxTokens ?? 2048) + thinkRoom())) throw new Error(`This is too long for ${m.modelId.split('/').pop()}'s ${window.toLocaleString()}-token window on your plan, even without the earlier conversation. Pick a model with a bigger window, or shorten the story's setup or Codex.`);
          let finish: string | undefined;
          billed = false;
          for await (const ev of streamChat(m.provider, m.modelId, fit.messages, { maxTokens: fit.maxOut, temperature: o.temperature ?? 0.5 }, step.signal, extra(), !!thinkRoom())) {
            watch(SILENT_MS, `The reply stopped arriving for ${SILENT_MS / 60_000} minutes, so it was ended. Try again.`);
            if (ev.type === 'moved') {
              ({ content: text, reasoning } = applySplit({ content: text, reasoning }, { content: '', reasoning: '', moved: ev }));
              o.onText?.(text);
            } else if (ev.type === 'content') {
              text += ev.text;
              o.onText?.(text);
              o.onProgress?.({ phase: 'writing', reasoning: reasoning.length });
            } else if (ev.type === 'reasoning') {
              reasoning += ev.text;
              o.onProgress?.({ phase: 'thinking', reasoning: reasoning.length, thoughts: reasoning });
            } else if (ev.type === 'done') {
              finish = ev.finishReason;
              const { cost } = requestCost(m.provider, m.price, ev.usage);
              billed = cost !== undefined;
              addSpend('jobs', cost);
            }
          }
          clearTimeout(timer);
          return { text: text.trim(), reasoning, finish };
        } catch (e) {
          clearTimeout(timer);
          // Stopped partway: the tokens so far were still used.
          if (!billed && (text || reasoning) && m.price && isPayg(m.provider)) addSpend('jobs', tokenCost(m.price, tokensOf(lastSent), estimateTokens(text + reasoning)));
          const keep = <E>(err: E): E => Object.assign(err as object, { partial: { text, reasoning } }) as E;
          if (stalled) throw keep(new Error(stalled));
          const ce = !text && !abort.signal.aborted ? contextError((e as Error).message ?? '') : undefined;
          if (ce && fitTries++ < 2) {
            learnLimit(m.modelId, ce.limit);
            const est = tokensOf(lastSent);
            scale = ce.prompt && est ? Math.max(scale, ce.prompt / est) * 1.03 : scale * 1.15;
            continue;
          }
          // Busy (another request is using the plan's allowance) or a dropped connection: wait and retry.
          const busy = (e as ProviderError).status === 429 || e instanceof TypeError;
          // Out of credits: waiting won't help, so say so at once.
          if (!abort.signal.aborted && (await creditsGone(e, m.provider))) throw keep(new Error(friendlyError({ status: 402 }, m.provider.name)));
          // Background jobs run again after a later reply; one you asked for waits its turn.
          const patient = (e as ProviderError).status === 429 && (o.watched || !BACKGROUND.includes(o.job));
          if (!busy || text || attempt >= RETRY_WAITS.length + (patient ? PATIENT_TRIES : 0) || abort.signal.aborted) throw keep(e);
          // The next try thinks afresh: what this one thought was counted above, and isn't shown twice.
          reasoning = '';
          if (!alongside) running = undefined;
          o.onProgress?.({ phase: 'busy', reasoning: reasoning.length });
          await sleep(RETRY_WAITS[attempt++] ?? PATIENT_WAIT, abort.signal);
          if (!alongside) await waitForStoryReply(abort.signal);
          // Stopped while it waited to try again: don't send the request after all.
          if (abort.signal.aborted) throw keep(stopped());
          if (!alongside) running = { job: o.job, abort, watched: o.watched };
        } finally {
          abort.signal.removeEventListener('abort', cut);
        }
      }
    }
  };
  const ran = (alongside ? lanes.get(o.job) ?? Promise.resolve() : chain).then(run, run);
  const after = ran.catch(() => undefined);
  if (alongside) lanes.set(o.job, after);
  else chain = after;
  return Promise.race([ran, stoppedEarly]);
}

/** Pulls the first JSON value out of a model reply (fenced or bare). */
export function parseJson<T>(text: string): T | undefined {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1];
  const candidates = [fenced, text];
  for (const c of candidates) {
    if (!c) continue;
    const start = c.search(/[[{]/);
    if (start < 0) continue;
    const open = c[start];
    const close = open === '{' ? '}' : ']';
    const end = c.lastIndexOf(close);
    if (end <= start) continue;
    try {
      return JSON.parse(c.slice(start, end + 1)) as T;
    } catch {
      /* try the next */
    }
  }
  // Words around the JSON got in the way ("See [1] below: {…}", or a remark after it that has a
  // bracket of its own): take the largest value that starts at a bracket and closes properly.
  let best: { value: T; size: number } | undefined;
  for (const c of candidates) {
    if (!c) continue;
    for (let i = c.search(/[[{]/); i >= 0 && i < c.length; ) {
      const end = balancedEnd(c, i);
      if (end > i) {
        try {
          const value = JSON.parse(c.slice(i, end + 1)) as T;
          if (!best || end - i > best.size) best = { value, size: end - i };
          i = end + 1;
        } catch {
          i++;
        }
      } else i++;
      const next = c.slice(i).search(/[[{]/);
      i = next < 0 ? -1 : i + next;
    }
    if (best) return best.value;
  }
  return undefined;
}

/** Index of the bracket that closes the one at `start` (strings skipped), or -1. */
function balancedEnd(s: string, start: number): number {
  let depth = 0;
  let inString = false;
  for (let i = start; i < s.length; i++) {
    const ch = s[i];
    if (inString) {
      if (ch === '\\') i++;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === '{' || ch === '[') depth++;
    else if ((ch === '}' || ch === ']') && --depth === 0) return i;
  }
  return -1;
}
