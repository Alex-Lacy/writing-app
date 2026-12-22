import { afterEach, describe, expect, it, vi } from 'vitest';
import { creditsGone, explainError, fetchPlan, isPayg, money, priceLabel, requestCost } from './billing';
import { mapPrice, ProviderError } from './openai';

const flat = { id: 'p', name: 'Featherless', baseUrl: 'https://api.featherless.ai/v1', apiKey: 'k', contextLimit: 32768 };
const payg = { ...flat, billing: 'payg' as const };
const price = { input: 1.4, output: 4.4 };
const answer = (body: unknown, status = 200) => vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status })));
afterEach(() => vi.unstubAllGlobals());

describe('billing', () => {
  it('treats existing setups, and other services, as flat', () => {
    expect(isPayg(flat)).toBe(false);
    expect(isPayg(payg)).toBe(true);
    expect(isPayg({ ...payg, baseUrl: 'http://localhost/v1' })).toBe(false);
  });

  it('reads the plan the account is on', async () => {
    answer({ id: 'feather_pro_plus', name: 'Feather Chat (formerly Premium)', max_context_length: 32768, concurrency: 4, credits: null });
    expect(await fetchPlan(flat)).toEqual({ name: 'Feather Chat (formerly Premium)', billing: 'flat', credits: undefined });
    answer({ id: 'feather_request_pricing', name: 'Pay-As-You-Go', max_context_length: null, concurrency: 100, credits: '50.00' });
    expect(await fetchPlan(flat)).toEqual({ name: 'Pay-As-You-Go', billing: 'payg', credits: 50 });
  });

  it('reads prices given per million tokens or per token', () => {
    expect(mapPrice({ pricing: { prompt: '0.0000014', completion: '0.0000044', input: 1.4, output: 4.4 } })).toEqual(price);
    expect(mapPrice({ pricing: { prompt: '0.000001', completion: '0.000002' } })!.output).toBeCloseTo(2);
    expect(mapPrice({})).toBeUndefined();
  });

  it("uses the server's charge, else estimates when paying per token, and shows nothing on the flat plan", () => {
    expect(requestCost(payg, price, { prompt_tokens: 10000, completion_tokens: 1000, cost: '0.0123' })).toEqual({ cost: 0.0123 });
    const est = requestCost(payg, price, { prompt_tokens: 10000, completion_tokens: 1000 });
    expect(est.cost).toBeCloseTo(0.0184);
    expect(est.costEstimated).toBe(true);
    expect(requestCost(payg, price, { prompt_tokens: 10000, cost: null }).costEstimated).toBe(true);
    expect(requestCost(flat, price, { prompt_tokens: 10000, completion_tokens: 1000 })).toEqual({});
  });

  it('writes small amounts readably', () => {
    expect([0, 0.00001, 0.00084, 0.0314, 1.239].map(money)).toEqual(['$0.00', '<$0.0001', '$0.0008', '$0.031', '$1.24']);
    expect(priceLabel({ input: 0.225, output: 15 })).toBe('$0.23 in / $15.00 out');
  });

  it('recognises running out of credits, from the error or from the balance', async () => {
    expect(await explainError(new ProviderError('Payment required', 402), payg)).toMatch(/out of Featherless credits/);
    expect(await explainError(new ProviderError('Insufficient credits', 403), payg)).toMatch(/out of Featherless credits/);
    // A refusal the browser hides as a network error: the balance tells.
    answer({ id: 'feather_request_pricing', credits: '0.00' });
    expect(await creditsGone(new TypeError('Failed to fetch'), payg)).toBe(true);
    answer({ id: 'feather_request_pricing', credits: '12.00' });
    expect(await creditsGone(new TypeError('Failed to fetch'), payg)).toBe(false);
    // The flat plan has no credits to look up.
    expect(await creditsGone(new TypeError('Failed to fetch'), flat)).toBe(false);
    expect(await explainError(new ProviderError('This model is temporarily at capacity. Retry in a few seconds.', 429), payg)).toMatch(/too busy/);
  });
});
