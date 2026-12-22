import { NumberInput } from './NumberInput';
import { useEffect, useMemo, useState } from 'react';
import { downloadBackup, repo, type BackupData, type ImportPlan } from '../db/db';
import { uid } from '../lib/id';
import { friendlyError, listModelsPage, PAGE_SIZE, type RemoteModel } from '../providers/openai';
import { guessThinking, recommendedFor, type RecommendedModel } from '../providers/recommended';
import { FLAT_CONTEXT, isFeatherless, isPayg, money, PAYG_CONTEXTS, priceOf, tokenCost } from '../providers/billing';
import { ModelBadges } from './ModelBadges';
import type { AppSettings, Job, ModelEntry, Theme, TokenPrice } from '../types';
import { JOB_LABEL, jobModelName } from '../ai/jobs';

const listCache = new Map<string, RemoteModel[]>();
import {
  type SettingsTab, checkPlan, currentChat, modelFor, providerFor, refreshPrices, savePrices, setBilling, deleteModel, deletePreset, deleteProvider, init, letGo, modelLabel, saveSettings, ui, upsertModel, upsertPreset, upsertProvider, useStore,
} from '../store/store';
import type { ProviderConfig } from '../types';
import { Scrim } from './Scrim';

type Tab = SettingsTab;

export function SettingsModal() {
  const tab = useStore((s) => s.settingsTab);
  const setTab = ui.setSettingsTab;
  return (
    <Scrim close={() => ui.openSettings(false)}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <header className="modal-head">
          <h2>Settings</h2>
          <button className="icon" onClick={() => ui.openSettings(false)}>✕</button>
        </header>
        <div className="tabs">
          {(['providers', 'models', 'presets', 'general', 'data'] as Tab[]).map((t) => (
            <button key={t} className={tab === t ? 'tab active' : 'tab'} onClick={() => setTab(t)}>{t[0].toUpperCase() + t.slice(1)}</button>
          ))}
        </div>
        <div className="modal-body">
          {tab === 'providers' && <Providers onDone={() => setTab('models')} />}
          {tab === 'models' && <Models />}
          {tab === 'presets' && <Presets />}
          {tab === 'general' && <General />}
          {tab === 'data' && <Data />}
        </div>
      </div>
    </Scrim>
  );
}

function Providers({ onDone }: { onDone: () => void }) {
  const providers = useStore((s) => s.providers);
  const [status, setStatus] = useState<Record<string, string>>({});
  const update = (p: ProviderConfig, patch: Partial<ProviderConfig>) => upsertProvider({ ...p, ...patch });

  const test = async (p: ProviderConfig) => {
    setStatus((s) => ({ ...s, [p.id]: 'Testing…' }));
    try {
      const list = await listModelsPage(p, 1);
      // The account knows how it's billed. If that lookup fails, the connection itself is still fine.
      const plan = isFeatherless(p) ? await checkPlan(p).catch(() => undefined) : undefined;
      const planText = plan ? `. Your account is on ${plan.name}${plan.credits !== undefined ? ` with ${money(plan.credits)} of credit left` : ''}${plan.switched ? ', so Billing was switched to match' : ''}.` : '';
      setStatus((s) => ({ ...s, [p.id]: `✓ Connected, ${list.length >= PAGE_SIZE ? `${list.length.toLocaleString()}+` : list.length.toLocaleString()} models available${planText}` }));
    } catch (e) {
      setStatus((s) => ({ ...s, [p.id]: `✗ ${friendlyError(e, p.name)}` }));
    }
  };

  return (
    <div>
      {!providers.some((p) => p.apiKey) ? (
        <p className="welcome">
          <b>Welcome to Writing Studio.</b> To start, paste your API key below (for Featherless, it's on your
          featherless.ai account page), press <b>Test connection</b>, then <b>Pick models</b>.
        </p>
      ) : (
        <p className="muted small">Any OpenAI-compatible service works. Keys are stored only on this device.</p>
      )}
      {providers.map((p) => (
        <div key={p.id} className="card">
          <label className="field"><span>{p.name} API key</span><input type="password" autoComplete="off" value={p.apiKey} onChange={(e) => update(p, { apiKey: e.target.value.trim() })} placeholder="Paste your key here" /></label>
          {isFeatherless(p) && <Billing p={p} />}
          <details className="provider-more" open={!isFeatherless(p) || undefined}>
            <summary className="muted small">Service details: name, address, context limit</summary>
            <div className="grid2">
              <label className="field"><span>Name</span><input value={p.name} onChange={(e) => update(p, { name: e.target.value })} /></label>
              <label className="field" title="The most context this service allows, whatever the model supports"><span>Context limit (tokens)</span><NumberInput value={p.contextLimit} min={512} fallback={8192} onChange={(n) => update(p, { contextLimit: n })} /></label>
            </div>
            <label className="field"><span>Address (base URL)</span><input value={p.baseUrl} onChange={(e) => update(p, { baseUrl: e.target.value.trim() })} /></label>
            <label className="switch small" title="Some models (several Gemma and Mistral builds, often on local servers) reject a request where two messages in a row come from the same side, as in an imported story."><input type="checkbox" checked={!!p.joinTurns} onChange={(e) => update(p, { joinTurns: e.target.checked || undefined })} /> Join back-to-back messages from the same side (for models that need turns to alternate)</label>
          </details>
          <div className="row">
            <button onClick={() => test(p)}>Test connection</button>
            <button className="ghost" onClick={onDone}>Pick models →</button>
            <div className="spacer" />
            {providers.length > 1 && <button className="ghost danger" onClick={() => confirm(`Remove ${p.name}?`) && deleteProvider(p.id)}>Remove</button>}
          </div>
          {status[p.id] && <p className="small">{status[p.id]}</p>}
        </div>
      ))}
      <button className="ghost" onClick={() => upsertProvider({ id: uid(), name: 'New provider', baseUrl: 'https://', apiKey: '', contextLimit: 32768 })}>+ Add another service</button>
    </div>
  );
}

/** Featherless: flat plan or pay per token, and what follows from it. */
function Billing({ p }: { p: ProviderConfig }) {
  const model = useStore((s) => modelFor(currentChat(s), s));
  const onThis = useStore((s) => providerFor(model, s)?.id === p.id);
  const spend = useStore((s) => s.settings.spend);
  const payg = isPayg(p);
  const price = onThis ? priceOf(model) : undefined;
  const size = Math.min(p.contextLimit, model?.contextLength ?? Infinity);
  const sizes = [...new Set([...PAYG_CONTEXTS, p.contextLimit])].sort((a, b) => a - b);
  const k = (n: number) => `${Math.round(n / 1024)}K`;
  return (
    <>
      <div className="grid2">
        <label className="field"><span>Billing</span>
          <select value={payg ? 'payg' : 'flat'} onChange={(e) => void setBilling(p.id, e.target.value as 'flat' | 'payg')}>
            <option value="flat">Chat plan (flat monthly price)</option>
            <option value="payg">Pay-As-You-Go (pay per token)</option>
          </select>
        </label>
        {payg && (
          <label className="field"><span>Context size</span>
            <select value={p.contextLimit} onChange={(e) => upsertProvider({ ...p, contextLimit: Number(e.target.value) })}>
              {sizes.map((n) => <option key={n} value={n}>{k(n)} tokens (about {(Math.round((n * 0.75) / 1000) * 1000).toLocaleString()} words)</option>)}
            </select>
          </label>
        )}
      </div>
      {payg ? (
        <p className="muted small">
          A bigger context lets the model read more of your story, but everything it reads is paid for on every reply.
          {price && model && <> With {modelLabel(model)}, sending a full {k(size)} costs up to {money(tokenCost(price, size, 0))} a reply{size < p.contextLimit ? ` (${k(size)} is the most this model takes)` : ''}.</>}
          {' '}The Helper, summaries and other side jobs cost tokens too, and run alongside your story instead of waiting.
        </p>
      ) : (
        <p className="muted small">Up to {k(FLAT_CONTEXT)} of context, one large model at a time. Testing the connection also checks which billing your account is on.</p>
      )}
      {spend && (payg || spend.replies + spend.jobs > 0) && (
        <p className="small">
          Spent on this device since {new Date(spend.since).toLocaleDateString()}: <b>{money(spend.replies + spend.jobs)}</b>{' '}
          <span className="muted">(replies {money(spend.replies)}, side jobs {money(spend.jobs)})</span>{' '}
          <button className="small ghost" onClick={() => saveSettings({ spend: { since: Date.now(), replies: 0, jobs: 0 } })}>Reset</button>
        </p>
      )}
    </>
  );
}

function Models() {
  const providers = useStore((s) => s.providers);
  const models = useStore((s) => s.models);
  const defaultKey = useStore((s) => s.settings.defaultModelKey);
  const [pid, setPid] = useState(providers[0]?.id ?? '');
  const [remote, setRemote] = useState<RemoteModel[] | null>(null);
  const [q, setQ] = useState('');
  const [manual, setManual] = useState('');
  const [busy, setBusy] = useState('');
  const provider = providers.find((p) => p.id === pid);
  const payg = isPayg(provider);
  const recommended = provider ? recommendedFor(provider.baseUrl) : [];

  const addRec = (r: RecommendedModel) =>
    provider && upsertModel({ key: `${provider.id}::${r.id}`, providerId: provider.id, modelId: r.id, nickname: r.nickname, contextLength: r.contextLength, vision: r.vision, tools: r.tools, thinking: r.thinking, price: r.price });

  // Loads every page one at a time, ~1.5s apart, to stay under Featherless's limit of
  // 30 requests per 45s. Results are cached for the session so reopening Settings is free.
  const fetchList = async () => {
    if (!provider) return;
    const cached = listCache.get(provider.id);
    if (cached) return setRemote(cached);
    let all: RemoteModel[] = [];
    try {
      for (let page = 1; page <= 25; page++) {
        setBusy(page === 1 ? 'Loading…' : `Loading… ${all.length.toLocaleString()} so far`);
        const batch = await listModelsPage(provider, page);
        const seen = new Set(all.map((m) => m.id));
        const fresh = batch.filter((m) => !seen.has(m.id));
        all = [...all, ...fresh];
        setRemote([...all].sort((a, b) => a.id.localeCompare(b.id)));
        if (batch.length < PAGE_SIZE || fresh.length === 0) break;
        await new Promise((r) => setTimeout(r, 1500));
      }
      all.sort((a, b) => a.id.localeCompare(b.id));
      listCache.set(provider.id, all);
      void savePrices(provider.id, new Map(all.flatMap((m) => (m.price ? [[m.id, m.price] as const] : []))));
      setBusy('');
    } catch (e) {
      setBusy(`✗ ${friendlyError(e, provider.name)}${all.length ? ` (kept ${all.length.toLocaleString()} loaded so far)` : ''}`);
    }
  };
  const filtered = useMemo(() => {
    if (!remote) return [];
    const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
    return remote.filter((m) => terms.every((t) => m.id.toLowerCase().includes(t))).slice(0, 200);
  }, [remote, q]);
  const add = (modelId: string, contextLength?: number, vision?: boolean, tools?: boolean, price?: TokenPrice) => {
    if (!provider) return;
    void upsertModel({ key: `${provider.id}::${modelId}`, providerId: provider.id, modelId, contextLength, vision, tools, thinking: guessThinking(modelId), price });
    if (payg && !price) void refreshPrices(provider.id, modelId);
  };

  return (
    <div>
      <h3>Your models</h3>
      {models.length === 0 && <p className="muted small">None yet. Add some recommended ones below, or fetch the full list.</p>}
      {models.map((m) => (
        <div key={m.key} className="model-row">
          <input className="nick" value={m.nickname ?? ''} placeholder={modelLabel({ ...m, nickname: undefined })} onChange={(e) => upsertModel({ ...m, nickname: e.target.value || undefined })} title="Nickname" />
          <span className="muted small model-id" title={m.modelId}>{m.modelId} · {providers.find((p) => p.id === m.providerId)?.name} <ModelBadges m={{ ...m, price: priceOf(m) }} showCtx={false} payg={isPayg(providers.find((p) => p.id === m.providerId))} /></span>
          <input className="ctx" type="number" value={m.contextLength ?? ''} placeholder="context" title="Model context length in tokens (optional)" onChange={(e) => upsertModel({ ...m, contextLength: e.target.value ? Number(e.target.value) : undefined })} />
          <select className="think-sel" value={m.thinking ?? ''} title="Does this model think before replying? Turns on the Thinking control in chat." onChange={(e) => upsertModel({ ...m, thinking: (e.target.value || undefined) as ModelEntry['thinking'] })}>
            <option value="">No thinking</option>
            <option value="optional">Thinking optional</option>
            <option value="always">Always thinks</option>
          </select>
          <label className="small" title="Default model for new stories"><input type="radio" checked={defaultKey === m.key} onChange={() => saveSettings({ defaultModelKey: m.key })} /> default</label>
          <button className="icon" onClick={() => deleteModel(m.key)} title="Remove">✕</button>
        </div>
      ))}

      {recommended.length > 0 && provider && (
        <>
          <h3>Recommended for {provider.name}</h3>
          <p className="muted small">Hand-picked from Featherless's ~10,000 models using current writing and roleplay benchmarks. One click adds the model with a nickname. {payg ? 'Prices are US dollars per million tokens, sent and written.' : "Heavy models write best but use more of your plan's concurrency and need a plan that includes them."}</p>
          {[...new Set(recommended.map((r) => r.group))].map((g) => (
            <div key={g} className="rec-group">
              <div className="rec-head">
                <b className="small">{g}</b>
                <button className="ghost small" onClick={() => recommended.filter((r) => r.group === g).forEach((r) => !models.some((x) => x.key === `${pid}::${r.id}`) && addRec(r))}>Add all</button>
              </div>
              {recommended.filter((r) => r.group === g).map((r) => {
                const added = models.some((x) => x.key === `${pid}::${r.id}`);
                return (
                  <div key={r.id} className="remote-row">
                    <div className="rec-main">
                      <div><b>{r.nickname}</b> <ModelBadges m={r} payg={payg} /></div>
                      <div className="muted small">{r.note}</div>
                      <div className="muted tiny" title={r.id}>{r.id}</div>
                    </div>
                    <button className="small" disabled={added} onClick={() => addRec(r)}>{added ? 'Added' : 'Add'}</button>
                  </div>
                );
              })}
            </div>
          ))}
        </>
      )}

      <h3>Add from provider</h3>
      <div className="row">
        <select value={pid} onChange={(e) => { setPid(e.target.value); setRemote(null); }}>
          {providers.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <button onClick={fetchList} disabled={busy.startsWith('Loading')}>Fetch model list</button>
        <span className="small">{busy}</span>
      </div>
      {remote && (
        <>
          <input placeholder={`Search ${remote.length.toLocaleString()} models (e.g. "llama 70b", "mistral nemo")`} value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
          <div className="remote-list">
            {filtered.map((m) => {
              const added = models.some((x) => x.key === `${pid}::${m.id}`);
              return (
                <div key={m.id} className="remote-row">
                  <span title={m.id}>{m.id}</span>
                  <ModelBadges m={m} payg={payg} />
                  <button className="small" disabled={added} onClick={() => add(m.id, m.contextLength, m.vision, m.tools, m.price)}>{added ? 'Added' : 'Add'}</button>
                </div>
              );
            })}
            {filtered.length === 200 && <p className="muted small">Showing first 200, refine the search.</p>}
          </div>
        </>
      )}
      <div className="row">
        <input placeholder="…or type a model id exactly" value={manual} onChange={(e) => setManual(e.target.value)} />
        <button disabled={!manual.trim()} onClick={() => { add(manual.trim()); setManual(''); }}>Add</button>
      </div>
      <JobModelsSection />
      <WebSearchSection />
    </div>
  );
}

/** Optional general web search for research Helpers. Wikis work without it. */
function WebSearchSection() {
  const proxy = useStore((x) => x.settings.searchProxy ?? '');
  const [status, setStatus] = useState('');
  const test = async () => {
    setStatus('Testing…');
    try {
      const r = await fetch(`${proxy.replace(/\/$/, '')}/?q=${encodeURIComponent('fan fiction')}`);
      const j = (await r.json()) as unknown[];
      setStatus(Array.isArray(j) ? `Works: ${j.length} results.` : 'It answered, but not with search results.');
    } catch (e) {
      setStatus(`Couldn't reach it: ${(e as Error).message}`);
    }
  };
  return (
    <details>
      <summary>Advanced: web search for the Research Helper</summary>
      <p className="muted small">
        The Research Helper already reads Wikipedia, Fandom and most other wikis with no setup. For general web search, and for the few wikis that don't let web pages read them, a browser
        app needs a small relay, because search sites don't let web pages call them directly. You can run your own for
        free on Cloudflare in about five minutes: see <a href="https://github.com/Alex-Lacy/writing-app/blob/main/worker/README.md" target="_blank" rel="noreferrer">the guide</a>. Searches then go from your relay to DuckDuckGo; nothing else is stored anywhere.
      </p>
      <div className="row">
        <input placeholder="https://your-search.your-name.workers.dev" value={proxy} onChange={(e) => void saveSettings({ searchProxy: e.target.value.trim() || undefined })} />
        <button disabled={!proxy} onClick={() => void test()}>Test</button>
      </div>
      {status && <p className="small">{status}</p>}
    </details>
  );
}

function Presets() {
  const presets = useStore((s) => s.presets);
  return (
    <div>
      <p className="muted small">Saved system prompts. Pick one per story in the Story panel, Setup, System prompt.</p>
      {presets.map((p) => (
        <div key={p.id} className="card">
          <div className="row">
            <input value={p.name} onChange={(e) => upsertPreset({ ...p, name: e.target.value })} />
            <button className="icon" onClick={() => confirm(`Delete preset "${p.name}"?`) && deletePreset(p.id)}>✕</button>
          </div>
          <textarea rows={4} value={p.systemPrompt} onChange={(e) => upsertPreset({ ...p, systemPrompt: e.target.value })} />
        </div>
      ))}
      <button className="ghost" onClick={() => upsertPreset({ id: uid(), name: 'New preset', systemPrompt: '' })}>+ Add preset</button>
    </div>
  );
}

function General() {
  const s = useStore((x) => x.settings);
  return (
    <div>
      <label className="field"><span>System prompt for new stories</span>
        <textarea rows={4} value={s.defaultSystemPrompt} onChange={(e) => saveSettings({ defaultSystemPrompt: e.target.value })} />
      </label>
      <label className="switch"><input type="checkbox" checked={s.enterToSend} onChange={(e) => saveSettings({ enterToSend: e.target.checked })} /> Enter sends (Shift+Enter for newline; always off on touch screens)</label>
      <label className="field num"><span>Context safety margin (tokens)</span>
        <input type="number" value={s.safetyMargin} onChange={(e) => saveSettings({ safetyMargin: Math.max(0, Number(e.target.value) || 0) })} />
      </label>
      <h3>Appearance</h3>
      <div className="grid2">
        <label className="field"><span>Theme</span>
          <select value={s.theme} onChange={(e) => saveSettings({ theme: e.target.value as Theme })}>
            <option value="system">Match my device</option><option value="dark">Dark</option><option value="black">Black (OLED)</option><option value="light">Light</option><option value="sepia">Sepia</option>
          </select>
        </label>
        <label className="field"><span>Story font</span>
          <select value={s.storyFont ?? 'serif'} onChange={(e) => saveSettings({ storyFont: e.target.value as AppSettings['storyFont'] })}>
            <option value="serif">Book (serif)</option><option value="sans">Clean (sans-serif)</option><option value="mono">Typewriter (monospace)</option>
          </select>
        </label>
        <label className="field"><span>Story text size: {s.storyFontSize ?? 17}px</span>
          <input type="range" min={13} max={28} value={s.storyFontSize ?? 17} onChange={(e) => saveSettings({ storyFontSize: Number(e.target.value) })} />
        </label>
        <label className="field"><span>Line spacing: {(s.storyLineHeight ?? 1.65).toFixed(2)}</span>
          <input type="range" min={1.2} max={2.2} step={0.05} value={s.storyLineHeight ?? 1.65} onChange={(e) => saveSettings({ storyLineHeight: Number(e.target.value) })} />
        </label>
        <label className="field"><span>Story column width: {s.storyWidth ?? 820}px</span>
          <input type="range" min={520} max={1400} step={20} value={s.storyWidth ?? 820} onChange={(e) => saveSettings({ storyWidth: Number(e.target.value) })} />
        </label>
        <label className="field"><span>Interface text size: {s.uiFontSize ?? 15}px</span>
          <input type="range" min={12} max={20} value={s.uiFontSize ?? 15} onChange={(e) => saveSettings({ uiFontSize: Number(e.target.value) })} />
        </label>
      </div>
      <p className="msg-body" style={{ border: '1px solid var(--line)', borderRadius: 8, padding: '8px 12px' }}>
        Rain hammered the tin roofs as Mara stepped onto the pier. “You’re the detective,” he said.
      </p>
    </div>
  );
}

/** Advanced: a different model for each side job. Most people never need this. */
function JobModelsSection() {
  const s = useStore((x) => x.settings);
  const models = useStore((x) => x.models);
  const jm = s.jobModels ?? {};
  const set = (job: Job, key: string) => saveSettings({ jobModels: { ...jm, [job]: key || undefined } });
  const chat = useStore((x) => currentChat(x));
  const defaults = Object.fromEntries((Object.keys(JOB_LABEL) as Job[]).map((j) => [j, jobModelName(j, chat, { noOverride: true })]));
  return (
    <details>
      <summary>Advanced: models for side jobs</summary>
      <p className="muted small">
        Side jobs are the Helper, Proofread, suggested updates, summaries and Cliché fixes. On Featherless they use
        a strong model for the Helper and Proofread and a fast one for the rest; with other providers they use your
        story model. Rewrites always use the story model unless you pick one here. Each Helper can also pick its own model, in the Helper panel.
      </p>
      <div className="grid2">
        {(Object.keys(JOB_LABEL) as Job[]).map((job) => (
          <label key={job} className="field small"><span>{JOB_LABEL[job]}</span>
            <select value={jm[job] ?? ''} onChange={(e) => set(job, e.target.value)}>
              <option value="">{defaults[job] ? `Default (${defaults[job]})` : 'Default'}</option>
              {models.map((m) => <option key={m.key} value={m.key}>{m.nickname || m.modelId}</option>)}
            </select>
          </label>
        ))}
      </div>
    </details>
  );
}

/** Whether the browser has promised not to clear our data when space runs low (Safari clears unused sites' data). */
function StorageStatus() {
  const [st, setSt] = useState<{ persisted: boolean; used?: number } | null>(null);
  useEffect(() => {
    void (async () => {
      if (!navigator.storage?.persisted) return;
      const est = await navigator.storage.estimate?.();
      setSt({ persisted: await navigator.storage.persisted(), used: est?.usage });
    })();
  }, []);
  if (!st) return null;
  const mb = st.used !== undefined ? ` Using about ${Math.max(1, Math.round(st.used / 1e6))} MB.` : '';
  return st.persisted
    ? <p className="muted small">✓ Storage is protected: the browser won't clear it to free space.{mb}</p>
    : (
      <p className="small">
        The browser may clear this data if the device runs low on space or the app goes unused for a long time
        (Safari does this after a few weeks). Installing the app usually protects it.{mb}{' '}
        <button className="small ghost" onClick={async () => setSt({ ...st, persisted: !!(await navigator.storage.persist?.()) })}>Ask to keep it</button>
      </p>
    );
}

/** "3 December 2026, 14:05" */
const when = (at: number) => new Date(at).toLocaleString(undefined, { dateStyle: 'long', timeStyle: 'short' });
const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

function Data() {
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  /** A backup that was picked, waiting for a yes. */
  const [asking, setAsking] = useState<{ data: BackupData; plan: ImportPlan }>();
  const [undoAt, setUndoAt] = useState<number>();
  useEffect(() => void repo.lastImportAt().then(setUndoAt), []);
  const exportAll = async () => {
    try {
      await downloadBackup();
    } catch (e) {
      setMsg(`✗ Couldn't make the backup: ${(e as Error).message}`);
    }
  };
  /** Runs something that changes stories in storage, then shows them as they are now. */
  const change = async (work: () => Promise<string>) => {
    setBusy(true);
    try {
      // A reply being written would be saved over what comes back.
      await letGo();
      const done = await work();
      await init(true);
      setUndoAt(await repo.lastImportAt());
      setMsg(`✓ ${done}`);
    } catch (e) {
      setMsg(`✗ ${(e as Error).message}`);
    } finally {
      setBusy(false);
      setAsking(undefined);
    }
  };
  const pick = async (f: File) => {
    setMsg('');
    setAsking(undefined);
    try {
      const j = JSON.parse(await f.text().catch(() => '')) as unknown;
      const { isStoryFile, importStoryFile } = await import('../sync/storyFile');
      if (isStoryFile(j)) await change(async () => `Imported “${await importStoryFile(j, (t) => confirm(`You already have “${t}”. Replace it with the file's version? (Cancel adds the file's version as a copy.)`))}”.`);
      else setAsking({ data: j as BackupData, plan: await repo.planImport(j as BackupData) });
    } catch (e) {
      setMsg(`✗ ${e instanceof SyntaxError ? "This file isn't a Writing Studio backup or story." : (e as Error).message}`);
    }
  };
  const undo = () => {
    if (confirm('Put everything the import changed back as it was before it? Anything written in those stories since the import goes too.')) void change(async () => ((await repo.undoImport()) ? 'Undone: what the import changed is back as it was.' : 'There was nothing to undo.'));
  };
  return (
    <div>
      <p className="muted small">Everything is stored on this device, in this browser. Nothing is sent anywhere except the requests to your AI provider. Export a backup now and then. To move stories between your phone and computer, use ⇄ Sync devices in the sidebar; to send one story, use Export → Story file. API keys are never included.</p>
      <StorageStatus />
      <div className="row">
        <button onClick={exportAll}>Export backup</button>
        <label className="button ghost" title="A full backup, or a single story file (.story.json)">Import backup or story<input type="file" accept="application/json" hidden disabled={busy} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void pick(f); }} /></label>
      </div>
      {asking && <ConfirmImport plan={asking.plan} busy={busy} onCancel={() => setAsking(undefined)} onGo={() => void change(async () => `Restored ${count((await repo.importAll(asking.data)).chats, 'story', 'stories')}.`)} />}
      {msg && <p className="small">{msg}</p>}
      {undoAt && !asking && <p className="small">Last import: {when(undoAt)}. <button className="small ghost" disabled={busy} onClick={undo}>Undo it</button></p>}
    </div>
  );
}

/** What restoring a backup will do, before it does it. */
function ConfirmImport({ plan, busy, onGo, onCancel }: { plan: ImportPlan; busy: boolean; onGo: () => void; onCancel: () => void }) {
  const detail = (b: ImportPlan['back'][number]) => [b.newer && `${count(b.newer, 'message')} written since will go`, b.changed && `${b.changed} changed since`].filter(Boolean).join(', ') || 'setup or older messages differ';
  const newer = plan.back.some((b) => b.newer || b.changed);
  return (
    <div className="card" role="alertdialog" aria-label="Restore this backup?">
      <b>Restore this backup{plan.exportedAt ? ` from ${when(plan.exportedAt)}` : ''}?</b>
      <ul className="small">
        {plan.added > 0 && <li>{count(plan.added, 'story', 'stories')} will be added.</li>}
        {plan.back.length > 0 && (
          <li>
            {count(plan.back.length, 'story', 'stories')} here will go back to how {plan.back.length === 1 ? 'it was' : 'they were'} in the backup:
            <ul>
              {plan.back.slice(0, 8).map((b, i) => <li key={i}>“{b.title}”: {detail(b)}</li>)}
              {plan.back.length > 8 && <li>and {plan.back.length - 8} more</li>}
            </ul>
          </li>
        )}
        {plan.same > 0 && <li>{count(plan.same, 'story is', 'stories are')} already the same.</li>}
        <li>Your other stories stay as they are. Library items and writing defaults in the backup replace the ones here.</li>
      </ul>
      <p className="muted small">A copy of what this replaces is kept, so you can undo it here afterwards.{newer ? ' To keep the newer text as well, cancel and use Export → Story file on that story first.' : ''}</p>
      <div className="row">
        <button className="primary" disabled={busy} onClick={onGo}>{busy ? 'Restoring…' : 'Restore'}</button>
        <button className="ghost" disabled={busy} onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}
