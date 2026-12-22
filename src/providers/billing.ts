// Flat plan or pay per token. Featherless bills an account one way or the other; what differs for
// the app is the context cap, how many requests may run at once, and that every token costs money.
import type { ModelEntry, ProviderConfig, TokenPrice, Usage } from '../types';
import { friendlyError, getJson, mapPrice, outOfCredits, type ProviderError, type WireUsage } from './openai';
import { RECOMMENDED_FEATHERLESS } from './recommended';

export const isFeatherless = (p?: { baseUrl: string }) => !!p && /featherless\.ai/i.test(p.baseUrl);
/** Billed per token, so costs are shown and side jobs needn't queue. Anything else counts as a flat plan. */
export const isPayg = (p?: ProviderConfig) => !!p && p.billing === 'payg' && isFeatherless(p);

/** The flat plan's context cap, in tokens. */
export const FLAT_CONTEXT = 32768;
/** Context sizes offered on pay-per-token (Featherless allows up to 256K, and each model has its own limit). */
export const PAYG_CONTEXTS = [16384, 32768, 65536, 131072, 262144];
/** The most Featherless accepts as max_tokens for one reply, whatever the context; more is refused with a 400. */
export const FEATHERLESS_MAX_REPLY = 32768;

export interface Plan {
  name: string;
  billing: 'flat' | 'payg';
  /** Credit left, in USD (pay-per-token only). */
  credits?: number;
}

/** What the account behind this key is on. */
export async function fetchPlan(p: ProviderConfig, signal?: AbortSignal): Promise<Plan> {
  const j = await getJson(p, '/plan', signal);
  const payg = (j.credits !== null && j.credits !== undefined) || /request_pricing/i.test(String(j.id));
  const credits = Number.parseFloat(j.credits);
  return { name: String(j.name ?? j.id ?? 'Unknown plan'), billing: payg ? 'payg' : 'flat', credits: Number.isFinite(credits) ? credits : undefined };
}

export async function fetchPrice(p: ProviderConfig, modelId: string): Promise<TokenPrice | undefined> {
  return mapPrice(await getJson(p, `/models/${modelId}`));
}

/** A model's price: the one saved with it, else the one on the recommended list. */
export const priceOf = (m?: Pick<ModelEntry, 'modelId' | 'price'>): TokenPrice | undefined => m && (m.price ?? RECOMMENDED_FEATHERLESS.find((r) => r.id === m.modelId)?.price);

export const tokenCost = (price: TokenPrice, prompt: number, completion: number) => (prompt * price.input + completion * price.output) / 1e6;

/**
 * The cost of one request: what the server says it charged, else (when paying per token) worked out
 * from the list price, which is an upper bound because repeated text can be cheaper.
 */
export function requestCost(p: ProviderConfig, price: TokenPrice | undefined, u: WireUsage | undefined): Pick<Usage, 'cost' | 'costEstimated'> {
  const said = u?.cost === undefined || u.cost === null ? Number.NaN : Number(u.cost);
  if (Number.isFinite(said)) return { cost: said };
  if (!isPayg(p) || !price || !u?.prompt_tokens) return {};
  return { cost: tokenCost(price, u.prompt_tokens, u.completion_tokens ?? 0), costEstimated: true };
}

/** "$1.24", "$0.031", "$0.0008": small amounts keep enough digits to mean something. */
export function money(n: number): string {
  if (n > 0 && n < 0.0001) return '<$0.0001';
  return `$${n.toFixed(n === 0 || n >= 1 ? 2 : n >= 0.01 ? 3 : 4)}`;
}
const rate = (n: number) => `$${n < 0.1 ? Number(n.toFixed(3)) : n.toFixed(2)}`;
export const priceLabel = (p: TokenPrice) => `${rate(p.input)} in / ${rate(p.output)} out`;

/**
 * Whether a request failed because the credits ran out. Featherless documents that requests are
 * blocked but not with which error, and refusals can reach the browser as a bare network error, so
 * when the error itself doesn't say, the account's balance is looked up.
 */
export async function creditsGone(e: unknown, p: ProviderConfig): Promise<boolean> {
  if (outOfCredits(e)) return true;
  if (!isPayg(p) || !(e instanceof TypeError || [402, 403, 429].includes((e as ProviderError)?.status ?? 0))) return false;
  try {
    const { credits } = await fetchPlan(p, AbortSignal.timeout(8000));
    return credits !== undefined && credits <= 0;
  } catch {
    return false;
  }
}

export const explainError = async (e: unknown, p: ProviderConfig) => ((await creditsGone(e, p)) ? friendlyError({ status: 402 }, p.name) : friendlyError(e, p.name));
