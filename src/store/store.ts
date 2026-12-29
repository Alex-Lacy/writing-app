import { roomFor } from '../lib/room';
import { create } from 'zustand';
import { normalizeChat, normalizeWriting, repo, uncovered } from '../db/db';
import { buildContext, textOf, writingBlocks, type BuildResult, type HistoryItem } from '../context/build';
import { backstopCut, lengthBlocks } from '../context/length';
import { scanText, CODEX_SHARE, codexBlocks, globalNotesBlocks, styleBlocks, tagsBlocks, summaryBlocks, triggeredEntries, canonBlocks, styleReminderBlocks } from '../context/codex';
import { attachBlocks, endAtPlayersTurn, roleplayBlocks, ROLEPLAY_ROOM, splitReply, tidyStatus, turnAfter } from '../context/roleplay';
import { outlineBlocks, parseOutline } from '../context/outline';
import { calibrate, currentCharsPerToken, estimateTokens, setCharsPerToken } from '../context/tokens';
import { streamChat, type ProviderError, type WireMessage } from '../providers/openai';
import { applySplit, soundsLikeThinking } from '../providers/thinkSplitter';
import { creditsGone, explainError, FEATHERLESS_MAX_REPLY, fetchPlan, fetchPrice, FLAT_CONTEXT, isFeatherless, isPayg, type Plan, priceOf, requestCost, tokenCost } from '../providers/billing';
import { forgetLimits } from '../ai/fit';
import { guessThinking } from '../providers/recommended';
import {
  type Attachment, type Job, activeSwipe, DEFAULT_SETTINGS, FEATHERLESS_PRESET, STORY_PROMPT,
  type AppSettings, type Chat, type CodexBook, type HelperThread, type Message, type Suggestion, type ModelEntry, type Preset, type ProviderConfig, type Swipe, type TokenPrice,
} from '../types';
import { uid } from '../lib/id';
import { holdBusyLock, isNetworkDrop, watchBackground, whenForegroundAndOnline } from '../lib/background';
import { jobRunning, makeRoomForStory, sleep, storyStarted } from '../ai/jobs';
import { STARTER_STYLES } from '../features/starters';

type Panel = 'none' | 'chat-settings';
export type LibraryTab = 'codex' | 'styles' | 'notes' | 'helpers';
export type PanelTab = 'setup' | 'roleplay' | 'codex' | 'helper' | 'filter' | 'suggestions';
export type SettingsTab = 'providers' | 'models' | 'presets' | 'general' | 'data';

interface State {
  ready: boolean;
  settings: AppSettings;
  providers: ProviderConfig[];
  models: ModelEntry[];
  presets: Preset[];
  chats: Chat[];
  /** All Codex books: stories' own and the Library's shared ones. */
  codex: CodexBook[];
  /** Suggestion cards and Helper conversations for the current chat. */
  suggestions: Suggestion[];
  helperThreads: HelperThread[];
  panelTab: PanelTab;
  /** Background jobs running or queued, shown as a quiet status line. */
  jobs: { id: string; label: string }[];
  currentChatId?: string;
  messages: Message[];
  streamingId?: string;
  error?: string;
  /** The last delete of messages or a version, for Undo (until the next one, or a story switch). */
  lastDeleted?: { chatId: string; label: string; messages: Message[]; /** A deleted version: put back into its message as it is now. */ version?: { messageId: string; index: number; swipe: Swipe } };
  sidebarOpen: boolean;
  panel: Panel;
  settingsOpen: boolean;
  settingsTab: SettingsTab;
  contextOpen: boolean;
  libraryOpen: boolean;
  /** The tab the Library opens on. */
  libraryTab?: LibraryTab;
  /** Full-screen reading: sidebars and panel hidden. */
  focus: boolean;
  /** Helper shown in the Helper tab. */
  helperId?: string;
  /** Trial: the Helper chat shown in a large window instead of the side panel. */
  helperPopped: boolean;
  lastContext?: BuildResult;
  /** Message (or highlighted part of one) the Rewrite box is open for. */
  rewriteTarget?: RewriteTarget;
  /** The Retcon window, open; `fromId` is the message it starts from. */
  retconOpen?: { fromId?: string };
  compileOpen: boolean;
  syncOpen: boolean;
  importOpen: boolean;
  /** Shown while a reply waits for a Helper or Proofread job to finish. */
  waiting?: string;
  /** The service refused the reply for now (another request holds the plan's allowance); it is asked again shortly. */
  busyWait?: string;
  /** A reply's connection dropped (usually the app went to the background); it picks up again once back. */
  resuming?: string;
  /** Text to put in the message box (a suggested action to edit before sending). */
  toCompose?: { chatId: string; text: string };
  /** Phones: the message box folded away for full-screen reading. */
  composerHidden: boolean;
  /** A Helper reply in progress (kept here so closing the panel doesn't lose it), or its error. */
  helperLive?: { chatId: string; helperId: string; text: string; error?: string; startedAt?: number; phase?: 'queued' | 'sent' | 'busy' | 'thinking' | 'writing' | 'looking'; reasoning?: number; thoughts?: string; doing?: string };
  /** The whole-story proofread (Export), shown wherever you are. */
  storyProof?: import('../features/proofread').StoryProof;
  /** A Helper replied while its tab wasn't showing. */
  helperDone?: { chatId: string; helperId: string };
}

/** `text` is the highlighted passage, found again if the message changed since (an auto fix). */
export interface RewriteTarget { messageId: string; from?: number; to?: number; text?: string }

let abort: AbortController | null = null;
let streamingChatId: string | undefined;
/** The story a reply is being written into right now, if any. */
export const writingInto = () => (get().streamingId ? streamingChatId : undefined);
/** How often a streaming reply is written to storage, so a killed app keeps most of it. */
export const SAVE_EVERY_MS = 2000;

export const useStore = create<State>()(() => ({
  ready: false,
  settings: DEFAULT_SETTINGS,
  providers: [],
  models: [],
  presets: [],
  chats: [],
  codex: [],
  suggestions: [],
  helperThreads: [],
  panelTab: (saved('ui:panelTab') as PanelTab) ?? 'setup',
  jobs: [],
  messages: [],
  sidebarOpen: false,
  // The side panel reopens after a reload on wide screens, where it doesn't cover the story.
  helperPopped: saved('ui:helperPop') === '1',
  panel: (typeof innerWidth !== 'undefined' && innerWidth > 860 && (saved('ui:panel') as Panel)) || 'none',
  settingsOpen: false,
  settingsTab: 'providers',
  contextOpen: false,
  libraryOpen: false,
  compileOpen: false,
  importOpen: false,
  syncOpen: typeof location !== 'undefined' && /pair=/.test(location.hash),
  focus: false,
  composerHidden: typeof localStorage !== 'undefined' && saved('ui:composerHidden') === '1',
}));

const get = useStore.getState;
const set = useStore.setState;

/** Small UI memory kept in localStorage (panel, tab, last Helper per story). */
export function saved(key: string): string | undefined {
  try { return localStorage.getItem(key) ?? undefined; } catch { return undefined; }
}
export function save(key: string, value: string) {
  try { localStorage.setItem(key, value); } catch { /* storage unavailable */ }
}

/** A narrow window, where the Story panel covers the story. */
export const isPhone = () => typeof matchMedia !== 'undefined' && matchMedia('(max-width: 860px)').matches;

export const currentChat = (s: State = get()) => s.chats.find((c) => c.id === s.currentChatId);

/**
 * The model saved under `key`. Keys hold a per-device provider id, so a story synced from another
 * device names a model this device doesn't have under that key: the same model id here is used
 * instead.
 */
export function findModel(key: string | undefined, models: ModelEntry[]): ModelEntry | undefined {
  if (!key) return undefined;
  const exact = models.find((m) => m.key === key);
  if (exact) return exact;
  const id = key.includes('::') ? key.slice(key.indexOf('::') + 2) : undefined;
  return id ? models.find((m) => m.modelId === id) : undefined;
}

/** The story's model; one it names that isn't on this device falls back to the default. */
export function modelFor(chat: Chat | undefined, s: State = get()) {
  return findModel(chat?.modelKey, s.models) ?? findModel(s.settings.defaultModelKey, s.models);
}
export function providerFor(model: ModelEntry | undefined, s: State = get()) {
  return s.providers.find((p) => p.id === model?.providerId) ?? s.providers.find((p) => p.id === s.settings.activeProviderId);
}
export function contextLimitFor(chat: Chat | undefined, s: State = get()) {
  const m = modelFor(chat, s);
  const p = providerFor(m, s);
  const cap = p?.contextLimit ?? 8192;
  return m?.contextLength ? Math.min(cap, m.contextLength) : cap;
}
export const modelLabel = (m?: ModelEntry) => (m ? m.nickname || m.modelId.split('/').pop() || m.modelId : 'No model');

const sortChats = (c: Chat[]) => [...c].sort((a, b) => b.updatedAt - a.updatedAt);

// ---------- init & settings ----------

let initP: Promise<void> | null = null;
export function init(force = false) {
  if (!initP || force) initP = doInit();
  return initP;
}

async function doInit() {
  const [settings, providers, models, presets, rawChats, codex] = await Promise.all([
    repo.getSettings(), repo.all('providers'), repo.all('models'), repo.all('presets'), repo.all('chats'), repo.all('codex'),
  ]);
  // Older data used NovelAI-style field names; convert on load (saved back on the next change).
  let chats = rawChats.map(normalizeChat);
  if (settings?.defaultWriting) settings.defaultWriting = normalizeWriting(settings.defaultWriting);
  let provs = providers;
  if (provs.length === 0) {
    const fl: ProviderConfig = { ...FEATHERLESS_PRESET, id: uid(), apiKey: '' };
    await repo.put('providers', fl);
    provs = [fl];
  }
  const s: AppSettings = { ...DEFAULT_SETTINGS, ...settings };
  // v0.3: Steering goes inline by default. DeepSeek-style templates move every system
  // message to the top of the prompt, so a mid-chat system note lands far from the end.
  let allChats: Chat[] = chats;
  if (!s.migrations?.includes('an-inline')) {
    allChats = chats.map((c) => (c.writing.steeringMode === 'system' ? { ...c, writing: { ...c.writing, steeringMode: 'inline' as const } } : c));
    for (const c of allChats) await repo.put('chats', c);
    s.defaultWriting = { ...s.defaultWriting, steeringMode: 'inline' };
    s.migrations = [...(s.migrations ?? []), 'an-inline'];
    await repo.putSettings(s);
  }
  s.activeProviderId ??= provs[0].id;
  setCharsPerToken(s.charsPerToken);
  if (!s.styles) s.styles = STARTER_STYLES;
  // The old chatbot default becomes the story default (only if it was never changed).
  if (s.defaultSystemPrompt === 'You are a helpful assistant.') s.defaultSystemPrompt = STORY_PROMPT;
  // Chat numbers (#1, #2…), oldest first, for chats made before numbers existed.
  if (allChats.some((c) => !c.num)) {
    let n = s.nextChatNum ?? 1;
    for (const c of allChats.filter((c) => c.num).sort((a, b) => a.num! - b.num!)) n = Math.max(n, c.num! + 1);
    allChats = [...allChats].sort((a, b) => a.createdAt - b.createdAt).map((c) => (c.num ? c : { ...c, num: n++ }));
    for (const c of allChats) await repo.put('chats', c);
    s.nextChatNum = n;
    await repo.putSettings(s);
  }
  // A story's own Codex book goes with the story. Clean up any left behind (not Library books,
  // and not one changed in the last few minutes, which may be mid-sync ahead of its story).
  const ids = new Set(allChats.map((c) => c.id));
  const orphans = codex.filter((b) => b.chatId && !ids.has(b.chatId) && Date.now() - (b.updatedAt ?? 0) > 10 * 60_000);
  for (const b of orphans) await repo.del('codex', b.id);
  // Own books are named after their story; keep the name in step with the title.
  const books = codex.filter((b) => !orphans.includes(b)).map((b) => {
    const c = b.chatId ? allChats.find((x) => x.id === b.chatId && x.codexId === b.id) : undefined;
    return c && b.name !== `${c.title} (story)` ? { ...b, name: `${c.title} (story)` } : b;
  });
  set({ ready: true, settings: s, providers: provs, models, presets, codex: books, chats: sortChats(allChats), settingsOpen: get().ready ? get().settingsOpen : !provs.some((p) => p.apiKey) });
  // A reload (after a sync, an Undo or a restore) stays on the story that was open, if it's still there.
  const sorted = sortChats(allChats);
  const open = sorted.find((c) => c.id === get().currentChatId) ?? sorted[0];
  if (open) await selectChat(open.id, true);
  else set({ currentChatId: undefined, messages: [], suggestions: [], helperThreads: [] });
}

export async function saveSettings(patch: Partial<AppSettings>) {
  const settings = { ...get().settings, ...patch };
  set({ settings });
  await repo.putSettings(settings);
}

export async function upsertProvider(p: ProviderConfig) {
  const list = get().providers;
  // In place, so the card being typed in doesn't jump to the end.
  set({ providers: list.some((x) => x.id === p.id) ? list.map((x) => (x.id === p.id ? p : x)) : [...list, p] });
  await repo.put('providers', p);
}
/**
 * Switches how a Featherless account is billed. The context stays at what it was (a bigger one is
 * the person's choice, since it costs more per reply), but never above what the flat plan allows.
 */
export async function setBilling(providerId: string, billing: 'flat' | 'payg') {
  // Limits learned from the old plan's refusals no longer hold.
  forgetLimits();
  const p = get().providers.find((x) => x.id === providerId);
  if (!p) return;
  await upsertProvider({ ...p, billing, contextLimit: billing === 'flat' ? Math.min(p.contextLimit, FLAT_CONTEXT) : p.contextLimit });
  if (billing === 'payg') void refreshPrices(providerId);
}

/** Asks Featherless which billing the account is on, and switches the setting to match. */
export async function checkPlan(p: ProviderConfig): Promise<Plan & { switched: boolean }> {
  const plan = await fetchPlan(p);
  const switched = plan.billing !== (p.billing ?? 'flat');
  if (switched) await setBilling(p.id, plan.billing);
  return { ...plan, switched };
}

/** Saves current prices with your models (all of a provider's, or the ones in `known`). */
export async function savePrices(providerId: string, known: Map<string, TokenPrice>) {
  const changed = get().models.flatMap((m) => {
    const price = m.providerId === providerId ? known.get(m.modelId) : undefined;
    return price && (price.input !== m.price?.input || price.output !== m.price?.output) ? [{ ...m, price }] : [];
  });
  if (!changed.length) return;
  set({ models: get().models.map((m) => changed.find((c) => c.key === m.key) ?? m) });
  for (const m of changed) await repo.put('models', m);
}

/** Looks up the prices of your models, one at a time and at most 20, to stay under Featherless's request limit. */
export async function refreshPrices(providerId: string, only?: string) {
  const p = get().providers.find((x) => x.id === providerId);
  if (!p) return;
  const known = new Map<string, TokenPrice>();
  for (const m of get().models.filter((x) => x.providerId === providerId && (!only || x.modelId === only)).slice(0, 20)) {
    const price = await fetchPrice(p, m.modelId).catch(() => undefined);
    if (price) known.set(m.modelId, price);
  }
  await savePrices(providerId, known);
}

/** Adds to this device's running total of pay-per-token spending. */
export function addSpend(kind: 'replies' | 'jobs', usd: number | undefined) {
  if (!usd) return;
  const cur = get().settings.spend ?? { since: Date.now(), replies: 0, jobs: 0 };
  void saveSettings({ spend: { ...cur, [kind]: cur[kind] + usd } }).catch(() => {});
}

export async function deleteProvider(id: string) {
  set({ providers: get().providers.filter((x) => x.id !== id), models: get().models.filter((m) => m.providerId !== id) });
  await repo.del('providers', id);
  for (const m of (await repo.all('models')).filter((m) => m.providerId === id)) await repo.del('models', m.key);
}

export async function upsertModel(m: ModelEntry) {
  set({ models: [...get().models.filter((x) => x.key !== m.key), m] });
  await repo.put('models', m);
  if (!get().settings.defaultModelKey) await saveSettings({ defaultModelKey: m.key });
}
export async function deleteModel(key: string) {
  set({ models: get().models.filter((x) => x.key !== key) });
  await repo.del('models', key);
}

export async function upsertPreset(p: Preset) {
  set({ presets: [...get().presets.filter((x) => x.id !== p.id), p] });
  await repo.put('presets', p);
}
export async function deletePreset(id: string) {
  set({ presets: get().presets.filter((x) => x.id !== id) });
  await repo.del('presets', id);
  void import('../sync/units').then((u) => u.noteGone(id));
}

// ---------- chats ----------

export async function newChat(): Promise<Chat> {
  // Leaving a story stops the reply being written into it, the same as picking another story.
  if (get().streamingId) stop();
  const s = get().settings;
  const cur = currentChat();
  const chat: Chat = {
    id: uid(),
    title: 'New story',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    modelKey: cur?.modelKey ?? s.defaultModelKey,
    systemPrompt: s.defaultSystemPrompt,
    params: { ...s.defaultParams },
    writing: { ...s.defaultWriting },
    num: await takeChatNum(),
    styleIds: (s.styles ?? []).filter((m) => m.defaultOn).map((m) => m.id),
    autoSummary: s.defaultAutoSummary ?? true,
    updatesEvery: s.defaultUpdatesEvery ?? DEFAULT_UPDATES_EVERY,
  };
  await repo.put('chats', chat);
  selecting = undefined; // a story still loading must not replace the new one
  set({ chats: sortChats([chat, ...get().chats]), currentChatId: chat.id, messages: [], suggestions: [], helperThreads: [], sidebarOpen: false, lastContext: undefined, lastDeleted: undefined });
  return chat;
}

export const DEFAULT_UPDATES_EVERY = 1500;

/** Runs after each finished reply (Cliché Filter, suggested updates, auto-summary). */
export type ReplyHook = (e: { chatId: string; message: Message; newText: string }) => void | Promise<void>;
export const replyHooks: ReplyHook[] = [];

async function takeChatNum() {
  const s = get().settings;
  const n = Math.max(s.nextChatNum ?? 1, ...get().chats.map((c) => (c.num ?? 0) + 1));
  await saveSettings({ nextChatNum: n + 1 });
  return n;
}

/** The newest selectChat call; an older one that finishes loading later must not replace it. */
let selecting: symbol | undefined;

export async function selectChat(id: string, reload = false) {
  // Tapping the chat you're already in just closes the sidebar; it must not stop a reply.
  if (id === get().currentChatId && !reload) {
    selecting = undefined; // going back to this story cancels another one that is still loading
    set({ sidebarOpen: false });
    return;
  }
  // Reloading the story a reply is being written into (a sync or restore just finished) leaves the reply running.
  const keepWriting = reload && !!get().streamingId && streamingChatId === id;
  if (get().streamingId && !keepWriting) stop();
  const mine = (selecting = Symbol('select'));
  const [loaded, suggestions, helperThreads] = await Promise.all([repo.messages(id), repo.byChat('suggestions', id), repo.byChat('helperThreads', id)]);
  // Another story was picked while this one loaded: the later pick wins.
  if (selecting !== mine) return;
  // Marked as summarised with no summary covering them (an old backup restored over newer text could
  // leave that): sent in full again, or the model would never see them.
  const chat = get().chats.find((c) => c.id === id);
  const lost = new Set(chat ? uncovered(chat, loaded) : []);
  const stored = lost.size ? loaded.map((m) => (lost.has(m) ? { ...m, condensed: undefined } : m)) : loaded;
  for (const m of stored) if (!loaded.includes(m)) void repo.put('messages', m).catch(() => {});
  // Storage is up to SAVE_EVERY_MS behind a reply still streaming: keep the copy on screen.
  const live = keepWriting ? get().messages.find((m) => m.id === get().streamingId) : undefined;
  const messages = live ? (stored.some((m) => m.id === live.id) ? stored.map((m) => (m.id === live.id ? live : m)) : [...stored, live]) : stored;
  set({ currentChatId: id, messages, suggestions, helperThreads, sidebarOpen: false, error: undefined, lastContext: keepWriting ? get().lastContext : undefined, lastDeleted: undefined });
}

export async function updateChat(patch: Partial<Chat>, id = get().currentChatId) {
  const chat = get().chats.find((c) => c.id === id);
  if (!chat) return;
  const next = { ...chat, ...patch, updatedAt: Date.now() };
  set({ chats: sortChats(get().chats.map((c) => (c.id === id ? next : c))) });
  await repo.put('chats', next);
  // Its own Codex book carries the story's name.
  const own = patch.title !== undefined && get().codex.find((b) => b.id === next.codexId && b.chatId === next.id);
  if (own) {
    const b = { ...own, name: `${next.title} (story)` };
    set({ codex: get().codex.map((x) => (x.id === b.id ? b : x)) });
    await repo.put('codex', b);
  }
}

/** Copies a story (its setup, own Codex and messages). With `upTo`, only up to that message: a branch. */
export async function duplicateChat(id: string, upTo?: string) {
  const src = get().chats.find((c) => c.id === id);
  if (!src) return;
  const chat: Chat = { ...structuredClone(src), id: uid(), num: await takeChatNum(), title: `${src.title} (${upTo ? 'branch' : 'copy'})`, createdAt: Date.now(), updatedAt: Date.now() };
  const own = get().codex.find((b) => b.id === src.codexId);
  if (own) {
    const copy: CodexBook = { ...structuredClone(own), id: uid(), chatId: chat.id, createdAt: Date.now(), updatedAt: Date.now() };
    await repo.put('codex', copy);
    set({ codex: [...get().codex, copy] });
    chat.codexId = copy.id;
  }
  const all = await repo.messages(id);
  const cut = upTo ? all.findIndex((m) => m.id === upTo) + 1 : all.length;
  const kept = all.slice(0, cut || all.length);
  const idMap = new Map(kept.map((m) => [m.id, uid()]));
  // A summary part cut in two by the branch is dropped, so its messages go back to full text.
  const parts = (chat.summary ?? []).filter((p) => p.messageIds.every((x) => idMap.has(x)));
  const covered = new Set(parts.flatMap((p) => p.messageIds));
  for (const m of kept) await repo.put('messages', { ...structuredClone(m), id: idMap.get(m.id)!, chatId: chat.id, condensed: m.condensed && covered.has(m.id) ? true : undefined });
  if (chat.summary) chat.summary = parts.map((p) => ({ ...p, id: uid(), messageIds: p.messageIds.map((x) => idMap.get(x)!) }));
  chat.checkedUpTo = chat.checkedUpTo && idMap.get(chat.checkedUpTo);
  await repo.put('chats', chat);
  set({ chats: sortChats([chat, ...get().chats]) });
  await selectChat(chat.id);
}

export async function deleteChat(id: string) {
  void import('../sync/units').then((u) => u.noteGone(id));
  // Its unsent drafts too.
  try {
    for (const k of Object.keys(localStorage)) if ((k.startsWith('draft:') || k.startsWith('lastHelper:')) && k.includes(id)) localStorage.removeItem(k);
  } catch {
    /* storage blocked */
  }
  // Drop it from state first: a reply still streaming checks this and skips its saves.
  const chats = get().chats.filter((c) => c.id !== id);
  set({ chats, codex: get().codex.filter((b) => b.chatId !== id) });
  if (streamingChatId === id) stop();
  await repo.deleteChat(id);
  if (get().currentChatId === id) {
    if (chats[0]) await selectChat(chats[0].id);
    else set({ currentChatId: undefined, messages: [], suggestions: [], helperThreads: [], lastContext: undefined, lastDeleted: undefined });
  }
}

// ---------- messages ----------

async function putMessage(m: Message) {
  set({ messages: get().messages.map((x) => (x.id === m.id ? m : x)) });
  await repo.put('messages', m);
}

async function appendMessage(role: Message['role'], content: string, attachments?: Attachment[]): Promise<Message> {
  const list = get().messages;
  const m: Message = {
    id: uid(),
    chatId: get().currentChatId!,
    order: (list.at(-1)?.order ?? 0) + 1,
    role,
    swipes: [{ content, createdAt: Date.now() }],
    activeSwipe: 0,
    ...(attachments?.length ? { attachments } : {}),
  };
  // Deleted messages can't be put back around a newer one (they would land out of order).
  set({ messages: [...list, m], lastDeleted: undefined });
  await repo.put('messages', m);
  return m;
}

function historyItems(msgs: Message[], vision: boolean, blocks: Map<string, string> = new Map()): HistoryItem[] {
  // Images go to the model only from the newest message that has any (each one costs ~1-3K tokens
  // on every request); older ones become a short note.
  const lastImg = msgs.findLast((m) => m.attachments?.some((a) => a.kind === 'image'));
  return msgs
    .filter((m) => !m.condensed)
    .map((m) => ({ id: m.id, role: m.role, content: withAttachments(activeSwipe(m).content + (blocks.get(m.id) ?? ''), m.attachments, vision && m === lastImg) }))
    .filter((h) => h.content !== '');
}

/** Text files go in as text; images as image parts for models that can see, otherwise a short note. */
export function withAttachments(text: string, atts: Attachment[] | undefined, vision: boolean): HistoryItem['content'] {
  if (!atts?.length) return text;
  const files = atts.filter((a) => a.kind === 'file' && a.text).map((a) => `[Attached file: ${a.name}]\n${a.text}\n[End of ${a.name}]`);
  const images = atts.filter((a) => a.kind === 'image' && a.dataUrl);
  const notes = vision ? [] : images.map((a) => `[Image attached earlier: ${a.name}, not sent with this request]`);
  const body = [...files, ...notes, text].filter(Boolean).join('\n\n');
  if (!vision || !images.length) return body;
  return [...(body ? [{ type: 'text' as const, text: body }] : []), ...images.map((a) => ({ type: 'image_url' as const, image_url: { url: a.dataUrl! } }))];
}

/** Builds the exact request for the history before `uptoIndex` (exclusive). Used by generation and the context viewer. */
let lastPreview: { key: unknown[]; result: BuildResult } | undefined;
/** buildFor for display (top bar, dropped marks, context view): shared, and only rebuilt when an input changed. */
export function previewFor(chat: Chat, msgs: Message[]): BuildResult {
  const s = get();
  const key = [chat, msgs, s.settings, s.codex, s.models, s.providers];
  if (lastPreview && lastPreview.key.every((k, i) => k === key[i])) return lastPreview.result;
  lastPreview = { key, result: buildFor(chat, msgs) };
  return lastPreview.result;
}

export function buildFor(chat: Chat, msgs: Message[], opts: { continueLast?: boolean; /** The last reply is being continued (in either way). */ continuing?: boolean; /** Roleplay: play out this ending. */ ending?: string } = {}): BuildResult {
  const s = get();
  const history = historyItems(msgs, !!modelFor(chat, s)?.vision, attachBlocks(chat.roleplay, msgs, opts.continuing));
  const limit = contextLimitFor(chat, s);
  // Recent story, plus what the reply is asked to write about next.
  const ol = chat.outline && !chat.outline.off ? parseOutline(chat.outline.text) : undefined;
  const recent = scanText(history.slice(-12).map((h) => textOf(h.content)), [chat.writing.steering, ol?.beats[ol.current]]);
  const { hits, dropped } = triggeredEntries(codexBooksFor(chat, s), recent, Math.floor(limit * CODEX_SHARE));
  const ctx = buildContext({
    systemPrompt: chat.systemPrompt,
    blocks: [
      ...globalNotesBlocks(s.settings.globalNotes, chat.globalNotes),
      ...writingBlocks(chat.writing),
      ...(chat.stylesOff ? [] : styleBlocks(s.settings.styles, chat.styleIds)),
      ...(chat.stylesOff ? [] : styleReminderBlocks(s.settings.styles, chat.styleIds, chat.writing)),
      ...tagsBlocks(chat.tags),
      ...outlineBlocks(chat),
      ...codexBlocks(hits, isPayg(providerFor(modelFor(chat, s), s))),
      ...summaryBlocks(chat.summary),
      ...canonBlocks(chat.canon),
      ...lengthBlocks(chat.length),
      ...roleplayBlocks(chat.roleplay, msgs, { ...opts, length: chat.length }),
    ],
    history,
    contextLimit: limit,
    maxTokens: replyReserve(chat, s),
    safetyMargin: s.settings.safetyMargin,
    continueLast: opts.continueLast,
  });
  if (dropped.length) ctx.codexDropped = dropped.map((d) => d.entry.name);
  return ctx;
}

/** The chat's own Codex book plus any shared books attached to it. */
export function codexBooksFor(chat: Chat, s: State = get()): CodexBook[] {
  const ids = [chat.codexId, ...(chat.sharedCodexIds ?? [])];
  return s.codex.filter((b) => ids.includes(b.id));
}

/**
 * Request fields for the chat's thinking setting. Hybrid models are switched with chat-template
 * flags (Qwen/GLM read enable_thinking, DeepSeek/Kimi read thinking; templates ignore the other),
 * and effort goes in reasoning_effort. Models that always think can't be switched off.
 */
export function thinkingExtra(chat: Chat, model: ModelEntry | undefined): Record<string, unknown> {
  const mode = chat.thinking ?? 'default';
  if (!model?.thinking || mode === 'default') return {};
  if (mode === 'off') return model.thinking === 'optional' ? { chat_template_kwargs: { enable_thinking: false, thinking: false } } : { reasoning_effort: 'low' };
  return {
    ...(model.thinking === 'optional' ? { chat_template_kwargs: { enable_thinking: true, thinking: true } } : {}),
    reasoning_effort: mode === 'deep' ? 'high' : 'low',
  };
}

/** Whether this model thought first the last time it was left on "Model default" ('1' or '0'), if it has been seen. */
const thinksKey = (modelId: string) => `thinks:${modelId}`;
const noteThinks = (modelId: string, thought: boolean) => save(thinksKey(modelId), thought ? '1' : '0');

/**
 * Whether the reply will start with reasoning. Qwen and GLM hybrids think unless told not to (the
 * small Qwen 3.5 models only when asked); other hybrids only when asked. On "Model default" what
 * the model did last time counts for more than its name.
 */
export function expectsThinking(chat: Chat, m: ModelEntry | undefined): boolean {
  const kind = m && (m.thinking ?? guessThinking(m.modelId));
  if (!m || !kind) return false;
  const mode = chat.thinking ?? 'default';
  if (kind === 'always') return true;
  if (mode === 'off') return false;
  if (mode !== 'default') return true;
  const seen = saved(thinksKey(m.modelId));
  return seen ? seen === '1' : /qwen|qwq|glm/i.test(m.modelId) && !/qwen3\.5-(?:0\.8|2|4|9)b/i.test(m.modelId);
}

/** Thinking models spend thousands of tokens reasoning before they write, so keep more room for them. */
/**
 * Room kept free for the reply when older messages are trimmed. Sized from the Length setting,
 * plus extra when the model thinks (reasoning counts against the same limit).
 */
const LENGTH_ROOM: Record<string, number> = { any: 2048, short: 600, medium: 1000, long: 1600, scene: 2400, chapter: 7000, story: 12000 };
export const THINKING_ROOM = 4096;
export function replyReserve(chat: Chat, s: State = get()) {
  const m = modelFor(chat, s);
  const thinks = thinksFor(chat, m);
  const room = (LENGTH_ROOM[chat.length ?? 'any'] ?? 2048) + (thinks ? THINKING_ROOM : 0) + (chat.roleplay?.on ? ROLEPLAY_ROOM : 0);
  return chat.params.hardCap ? Math.min(room, chat.params.hardCap) : room;
}

/** max_tokens actually sent: with auto on, everything left in the context window after the prompt. */
export function sendMaxTokens(chat: Chat, ctx: BuildResult, s: State = get()) {
  const reserve = replyReserve(chat, s);
  const most = isFeatherless(providerFor(modelFor(chat, s), s)) ? FEATHERLESS_MAX_REPLY : Infinity;
  const room = Math.min(most, Math.max(reserve, Math.floor(contextLimitFor(chat, s) - s.settings.safetyMargin - ctx.tokens.total)));
  return chat.params.hardCap ? Math.min(room, chat.params.hardCap) : room;
}

/** True from Send until the reply starts streaming, so a double tap can't start two. */
let starting = false;

/**
 * Whether a reply can be asked for with the story's model. If not, says why (and opens Settings
 * when it's a missing key) and returns false. Checked before the text leaves the box, so a story
 * with no usable model doesn't take the text in with no reply; it stays to send after picking one.
 */
export function readyToWrite(chat = currentChat()): boolean {
  const model = modelFor(chat);
  const provider = providerFor(model);
  if (!model || !provider) {
    set({ error: 'Pick a model first (Settings, then Models).' });
    return false;
  }
  if (!provider.apiKey && /featherless|openai|openrouter/i.test(provider.baseUrl)) {
    set({ error: `Add your API key for ${provider.name} in Settings.`, settingsOpen: true });
    return false;
  }
  return true;
}

export async function send(text: string, attachments?: Attachment[]) {
  if (get().streamingId || starting) return;
  if (!readyToWrite()) return;
  starting = true;
  try {
    await sendNow(text, attachments);
  } finally {
    starting = false;
  }
}

async function sendNow(text: string, attachments?: Attachment[]) {
  let chat = currentChat();
  if (!chat) chat = await newChat();
  if (text.trim() || attachments?.length) {
    await appendMessage('user', text, attachments);
    if ((chat.title === 'New story' || chat.title === 'New chat') && text.trim()) await updateChat({ title: text.trim().replace(/\s+/g, ' ').slice(0, 60) });
  }
  await generate(undefined, { fromSend: true });
}

/**
 * Generates a reply. With `targetId` (an assistant message) a new swipe is added to it using
 * the history before it; otherwise a new assistant message is appended.
 */
const JOB_NAMES: Record<Job, string> = { helper: 'Helper', proofread: 'proofread', updates: 'notes update', summary: 'summary', filter: 'cliché check', rewrite: 'rewrite', retcon: 'retcon' };
let waitCancelled = false;
/** Gives up on a reply that is waiting for a side job; the side job carries on. */
export function cancelWait() {
  waitCancelled = true;
}

interface GenOpts {
  continueId?: string;
  fromSend?: boolean;
  /** Pick up a reply whose connection dropped: continue its active version, or start it again if it has no text yet. */
  resumeId?: string;
  /** Automatic pick-ups so far for this reply, to stop a loop on a connection that keeps failing. */
  resumes?: number;
  /** Roleplay: write this ending instead of the next turn. */
  ending?: string;
  /** Where the text this reply added starts, across pick-ups (for after-reply jobs). */
  hookOffset?: number;
}

/** Pauses before asking again when the service is busy: 30 seconds in all. */
const BUSY_WAITS = [4000, 6000, 8000, 12000];
/** Automatic pick-ups allowed for one reply before it waits for a tap on Continue. */
const MAX_RESUMES = 5;
/** Paying per token, each pick-up sends the whole story again: one by itself, then the person decides. */
export const MAX_RESUMES_PAYG = 1;
/** A reply waiting to pick up again once the app is back in front; any new reply cancels it. */
let pendingResume: symbol | undefined;

export async function generate(targetId?: string, opts: GenOpts = {}) {
  pendingResume = undefined;
  if (get().resuming) set({ resuming: undefined });
  try {
    await generateNow(targetId, opts);
  } catch (e) {
    storyStarted(); // never leave side jobs queued behind a reply that failed to start
    set({ error: (e as Error).message });
  }
}

async function generateNow(targetId?: string, opts: GenOpts = {}) {
  const chat = currentChat();
  if (!chat || get().streamingId || get().waiting || (starting && !opts.fromSend)) return;
  if (!readyToWrite(chat)) return;
  const model = modelFor(chat)!;
  const provider = providerFor(model)!;

  // Let a running side job finish (or stop a background one) so the plan's allowance is free.
  const busy = jobRunning();
  if (busy) set({ waiting: `Waiting for the ${JOB_NAMES[busy]} to finish…` });
  waitCancelled = false;
  try {
    await makeRoomForStory(() => waitCancelled);
  } finally {
    set({ waiting: undefined });
  }
  if (get().streamingId || waitCancelled) return storyStarted();
  // While waiting, the person may have switched story or deleted the message this was for.
  const all = get().messages;
  if (get().currentChatId !== chat.id || (targetId && !all.some((m) => m.id === targetId)) || (opts.continueId && !all.some((m) => m.id === opts.continueId)) || (opts.resumeId && !all.some((m) => m.id === opts.resumeId))) return storyStarted();

  let target: Message;
  let history: Message[];
  const resume = opts.resumeId ? all.find((m) => m.id === opts.resumeId) : undefined;
  const resumeFresh = !!resume && !activeSwipe(resume).content.trim();
  const cont = opts.continueId ? all.find((m) => m.id === opts.continueId) : resume && !resumeFresh ? resume : undefined;
  if (resume && resumeFresh) {
    // Dropped before any text arrived: write the same version again from the start.
    const idx = all.indexOf(resume);
    history = all.slice(0, idx);
    // The thinking that arrived before the cut stays on screen until new thinking replaces it.
    // What the dropped tries cost stays too: the message shows the sum of them all.
    const spent = (u: Swipe['usage']) => (u?.cost === undefined ? {} : { usage: { cost: u.cost, costEstimated: u.costEstimated } });
    target = { ...resume, swipes: resume.swipes.map((s, i) => (i === resume.activeSwipe ? { content: '', createdAt: s.createdAt, modelKey: model.key, reasoning: s.reasoning, ending: s.ending, ...spent(s.usage) } : s)) };
    await putMessage(target);
  } else if (cont) {
    // Continue: send everything up to and including this reply, and append to its active version.
    target = cont;
    history = all.slice(0, all.indexOf(cont) + 1);
  } else if (targetId) {
    const idx = all.findIndex((m) => m.id === targetId);
    target = all[idx];
    history = all.slice(0, idx);
    // Another version of an ending is still that ending.
    target = { ...target, swipes: [...target.swipes, { content: '', createdAt: Date.now(), modelKey: model.key, ending: activeSwipe(target).ending }], activeSwipe: target.swipes.length };
    await putMessage(target);
  } else {
    history = all;
    target = await appendMessage('assistant', '');
    target = { ...target, swipes: [{ content: '', createdAt: Date.now(), modelKey: model.key, ending: opts.ending }] };
  }

  // Thinking models can't pick up a half-written reply (the server would put a fresh think
  // block in front of it), so for them Continue asks in words instead. Otherwise the reply
  // being continued must be the very last message.
  const contByAsking = !!cont && thinksFor(chat, model);
  const ctx = buildFor(chat, history, { continueLast: !!cont && !contByAsking, continuing: !!cont, ending: activeSwipe(target).ending });
  if (contByAsking) {
    const last = ctx.messages.at(-1);
    if (last?.role === 'user' && typeof last.content === 'string') last.content += '\n\n' + CONTINUE_ASK;
    else if (last?.role === 'user' && Array.isArray(last.content)) last.content = [...last.content, { type: 'text' as const, text: CONTINUE_ASK }];
    else ctx.messages.push({ role: 'user', content: CONTINUE_ASK });
    const la = ctx.annotated.at(-1);
    const part = { source: 'other' as const, label: 'Continue request', text: CONTINUE_ASK, tokens: Math.ceil(CONTINUE_ASK.length / 3.3) };
    if (la?.role === 'user') la.parts.push(part);
    else ctx.annotated.push({ role: 'user', parts: [part] });
  }
  const params = { ...chat.params, maxTokens: sendMaxTokens(chat, ctx) };
  set({ lastContext: ctx, streamingId: target.id, error: undefined });
  storyStarted();
  streamingChatId = chat.id;
  const chatExists = () => get().chats.some((c) => c.id === chat.id);
  let lastSave = performance.now();
  const save = async () => {
    lastSave = performance.now();
    if (chatExists()) await repo.put('messages', target);
  };
  abort = new AbortController();
  const myAbort = abort;
  // Phones: keep going in the background as long as the browser allows, and notice when a
  // connection the OS cut while the app was away is left hanging.
  const releaseLock = holdBusyLock();
  let dropped = false;
  const bg = watchBackground(() => {
    dropped = true;
    myAbort.abort();
  });

  const si = target.activeSwipe;
  let swipe: Swipe = cont ? { ...target.swipes[si], finishReason: undefined, error: undefined } : target.swipes[si];
  let startOffset = swipe.content.length; // the backstop only counts words written now
  let hookOffset = opts.hookOffset ?? (resumeFresh ? 0 : startOffset);
  /** This version's text as it was last put on screen. */
  let shown = swipe.content;
  /**
   * The message as it is on screen now. A card accepted, a cliché fixed or an edit made while the
   * reply was being written changed it there: that is taken over, and what the model wrote since
   * goes on after it, instead of the reply putting the old wording back.
   */
  const keepEdits = (): Message => {
    const now = get().messages.find((x) => x.id === target.id);
    const live = now?.swipes[si];
    if (!now || !live) return target;
    if (live.ignored !== swipe.ignored) swipe = { ...swipe, ignored: live.ignored };
    if (live.content === shown) return now;
    const written = swipe.content;
    const grew = live.content.length - shown.length;
    let same = 0;
    while (same < shown.length && shown[same] === live.content[same]) same++;
    if (same < startOffset) startOffset = Math.max(0, startOffset + grew);
    if (same < hookOffset) hookOffset = Math.max(0, hookOffset + grew);
    // Usually the text only grew; it can also have got shorter (cut at the length limit).
    const content = written.startsWith(shown) ? live.content + written.slice(shown.length) : live.content.slice(0, Math.max(0, live.content.length - (shown.length - written.length)));
    swipe = { ...swipe, content };
    return now;
  };
  let lastPaint = 0;
  let trailing: ReturnType<typeof setTimeout> | undefined;
  const paint = (force = false) => {
    const now = performance.now();
    if (!force && now - lastPaint < 50) {
      // Paint the latest text a moment later even if nothing else arrives (a stalled stream).
      trailing ??= setTimeout(() => { trailing = undefined; if (get().streamingId === target.id) paint(true); }, 60);
      return;
    }
    clearTimeout(trailing);
    trailing = undefined;
    lastPaint = now;
    const base = keepEdits();
    shown = swipe.content;
    const t = { ...base, swipes: base.swipes.map((s, i) => (i === si ? swipe : s)) };
    target = t;
    set({ messages: get().messages.map((x) => (x.id === t.id ? t : x)) });
    if (now - lastSave >= SAVE_EVERY_MS) void save().catch(() => {});
  };

  const thinkExtra = thinkingExtra(chat, model);
  let softStopped = false;
  /** What this version had cost before (a Continue adds to it), and whether the server has reported this request. */
  const before = swipe.usage;
  const startThoughts = resumeFresh ? 0 : (swipe.reasoning ?? '').length;
  let reported = false;
  const charge = (c: ReturnType<typeof requestCost>) => {
    if (c.cost === undefined) return;
    swipe = { ...swipe, usage: { ...swipe.usage, cost: (before?.cost ?? 0) + c.cost, costEstimated: c.costEstimated || before?.costEstimated || undefined } };
    addSpend('replies', c.cost);
  };
  const run = async (extra?: Record<string, unknown>): Promise<void> => {
    const withThinking = { ...thinkExtra, ...extra };
    try {
      try {
        await runOnce(withThinking);
      } catch (e) {
        // A server that doesn't know the thinking fields: retry plain once.
        const err = e as ProviderError;
        if (Object.keys(thinkExtra).length && err.status === 400 && /chat_template_kwargs|reasoning_effort|enable_thinking|thinking|extra/i.test(err.message) && !swipe.content && !swipe.reasoning) {
          await runOnce(extra);
          set({ error: `${provider.name} ignored the thinking setting for this model.` });
        } else throw e;
      }
    } catch (e) {
      // Our token count is an estimate. If the server says the request is too long, retry once
      // with only the reserved reply room.
      const err = e as ProviderError;
      if (err.status === 400 && /max_tokens|max_completion_tokens|context length|maximum context|too long/i.test(err.message) && params.maxTokens > replyReserve(chat) && !swipe.content && !swipe.reasoning) {
        params.maxTokens = replyReserve(chat);
        await runOnce(withThinking);
      } else throw e;
    }
  };
  let staleReasoning = resumeFresh && !!swipe.reasoning;
  /** The reasoning so far is only assumed to be that (see StreamEvent). */
  let guessing = false;
  /**
   * The reply ended early while its text was only assumed to be thinking. A model that answers
   * straight away would be left with a blank message and its story folded away under Reasoning, so
   * unless it is known to think, or the text reads like thinking, it counts as the story.
   */
  const settleGuess = () => {
    const text = (swipe.reasoning ?? '').slice(startThoughts);
    if (!guessing || swipe.content.trim() || !text.trim()) return;
    const kind = model.thinking ?? guessThinking(model.modelId);
    if (kind === 'always' || (chat.thinking ?? 'default') !== 'default' || saved(thinksKey(model.modelId)) === '1' || soundsLikeThinking(text)) return;
    swipe = { ...swipe, content: text.trimStart(), reasoning: (swipe.reasoning ?? '').slice(0, startThoughts) || undefined };
  };
  // Refused because the plan's allowance is still taken (Featherless frees a stopped request's
  // slots only after 10 to 20 seconds): wait and ask again before calling it a failure.
  const runOnce = async (extra?: Record<string, unknown>) => {
    for (let i = 0; ; i++) {
      try {
        return await sendOnce(extra);
      } catch (e) {
        if ((e as ProviderError).status !== 429 || i >= BUSY_WAITS.length || myAbort.signal.aborted || (await creditsGone(e, provider))) throw e;
        set({ busyWait: `Waiting for ${provider.name}…` });
        await sleep(BUSY_WAITS[i], myAbort.signal);
        set({ busyWait: undefined });
        if (myAbort.signal.aborted) throw new DOMException('Stopped', 'AbortError');
      }
    }
  };
  const sendOnce = async (extra?: Record<string, unknown>) => {
    for await (const ev of streamChat(provider, model.modelId, ctx.messages as WireMessage[], params, abort!.signal, extra, !cont && expectsThinking(chat, model))) {
      bg.bump();
      if (staleReasoning && (ev.type === 'reasoning' || ev.type === 'moved')) {
        staleReasoning = false;
        swipe = { ...swipe, reasoning: '' };
      }
      if (ev.type !== 'done') guessing = ev.type === 'reasoning' && !!ev.guess;
      if (ev.type === 'moved') {
        const r = applySplit({ content: swipe.content, reasoning: swipe.reasoning ?? '' }, { content: '', reasoning: '', moved: ev });
        swipe = { ...swipe, ...r };
      } else if (ev.type === 'content') {
        let text = ev.text;
        // Servers drop the leading space of a continuation ("boots" + "splashing").
        if (cont && swipe.content.length === startOffset && startOffset > 0) {
          text = text.replace(/^\s+/, (ws) => (/\s$/.test(swipe.content) ? '' : ws));
          if (/[\w.,;:!?"”'’)\]*]$/.test(swipe.content) && /^[A-Za-z0-9"“'‘(*]/.test(text) && !/\s$/.test(swipe.content)) text = ' ' + text;
        }
        if (!text) continue;
        swipe = { ...swipe, content: swipe.content + text };
        // Roleplay: once the status block has begun, the story part is done and the rest must come through.
        const cut = chat.roleplay?.on && splitReply(swipe.content).found ? -1 : backstopCut(swipe.content, chat.length, startOffset);
        if (cut >= 0) {
          swipe = { ...swipe, content: swipe.content.slice(0, cut).trimEnd() };
          softStopped = true;
          paint(true);
          abort!.abort();
          return;
        }
      } else if (ev.type === 'reasoning') swipe = { ...swipe, reasoning: (swipe.reasoning ?? '') + ev.text };
      else {
        swipe = { ...swipe, finishReason: ev.finishReason };
        if (ev.thought !== undefined && (chat.thinking ?? 'default') === 'default') noteThinks(model.modelId, ev.thought);
        if (ev.usage?.prompt_tokens) {
          reported = true;
          swipe.usage = {
            prompt: ev.usage.prompt_tokens, completion: ev.usage.completion_tokens,
            cached: ev.usage.cached_tokens ?? ev.usage.prompt_tokens_details?.cached_tokens,
            cost: before?.cost, costEstimated: before?.costEstimated,
          };
          charge(requestCost(provider, priceOf(model), ev.usage));
          // Pictures count as tokens in ways text length can't predict: only text-only requests teach the estimate.
          if (!ctx.messages.some((m) => Array.isArray(m.content) && m.content.some((c) => c.type === 'image_url'))) calibrate(JSON.stringify(ctx.messages).length, ev.usage.prompt_tokens);
        }
      }
      paint();
    }
  };

  try {
    if (cont && !contByAsking) {
      // vLLM-style servers (Featherless) continue a trailing assistant message with these flags.
      // Servers that reject them get a plain request, which still adds on to the reply.
      try {
        await run({ continue_final_message: true, add_generation_prompt: false });
      } catch (e) {
        if ((e as ProviderError).status === 400) await run();
        else throw e;
      }
    } else await run();
  } catch (e) {
    const aborted = (e as Error).name === 'AbortError';
    settleGuess();
    // A connection lost once the reply had started, or while the app was in the background, is
    // an interruption, not a rate limit (which fails at the start, with the app in front).
    const away = bg.wasHidden();
    if ((dropped || (isNetworkDrop(e) && (away || swipe.content.length > startOffset || !!swipe.reasoning))) && !softStopped) {
      // Keep what arrived and pick up from there once the app is back.
      dropped = true;
      swipe = { ...swipe, finishReason: away ? 'interrupted-bg' : 'interrupted', error: undefined };
    } else if (!aborted) {
      const msg = await explainError(e, provider);
      swipe = { ...swipe, error: msg };
      set({ error: msg });
    } else swipe = { ...swipe, finishReason: softStopped ? 'length-soft' : 'stopped' };
  } finally {
    bg.stop();
    releaseLock();
    // Stopped or cut off before the server gave its count: the tokens so far were still used.
    const price = priceOf(model);
    const got = estimateTokens(swipe.content.slice(startOffset) + (swipe.reasoning ?? '').slice(startThoughts));
    if (!reported && !staleReasoning && got && price && isPayg(provider)) charge({ cost: tokenCost(price, ctx.tokens.total, got), costEstimated: true });
    if (softStopped) swipe = { ...swipe, finishReason: 'length-soft', error: undefined };
    paint(true);
    // Roleplay: the status block and suggested actions move out of the story text. A reply that
    // may still be picked up where it stopped keeps them in it, so it can go on mid-block.
    if (chat.roleplay?.on && !dropped && !swipe.error && swipe.finishReason !== 'length') {
      const r = splitReply(swipe.content, chat.roleplay.layout);
      // Going on past the old status makes it out of date, even when no new one came.
      const went = !!cont && swipe.content.length > startOffset;
      if (r.found || went) {
        swipe = { ...swipe, content: r.found ? (r.status ? endAtPlayersTurn(r.prose, chat.roleplay) : r.prose) : swipe.content, status: r.status && tidyStatus(r.status, turnAfter(history.filter((m) => m.id !== target.id)), chat.roleplay), choices: r.choices };
        paint(true);
      }
    }
    abort = null;
    streamingChatId = undefined;
    set({ streamingId: undefined });
    await save();
    await updateChat({}, chat.id);
    if (Math.abs((get().settings.charsPerToken ?? 0) - currentCharsPerToken()) > 0.02) await saveSettings({ charsPerToken: currentCharsPerToken() });
    const willResume = dropped && (opts.resumes ?? 0) < (isPayg(provider) ? MAX_RESUMES_PAYG : MAX_RESUMES) && chatExists();
    if (willResume) scheduleResume(target.id, chat.id, { resumes: (opts.resumes ?? 0) + 1, hookOffset, away: swipe.finishReason === 'interrupted-bg' });
    else if (!dropped && !swipe.error && swipe.content && chatExists()) for (const h of replyHooks) void Promise.resolve(h({ chatId: chat.id, message: target, newText: swipe.content.slice(hookOffset) })).catch((e) => console.warn('after-reply hook failed', e));
  }
}

/** Picks a dropped reply up again as soon as the app is in front and online. */
function scheduleResume(messageId: string, chatId: string, o: { resumes: number; hookOffset: number; away: boolean }) {
  const token = (pendingResume = Symbol('resume'));
  set({ resuming: o.away ? 'Interrupted when the app went to the background. Picking up where it left off…' : 'The connection dropped. Picking up where it left off…' });
  void (async () => {
    await whenForegroundAndOnline();
    // A short pause (longer after each try): just after coming back, the network may not be usable yet.
    await new Promise((r) => setTimeout(r, 600 * 2 ** (o.resumes - 1)));
    if (pendingResume !== token) return;
    if (get().currentChatId !== chatId || !get().messages.some((m) => m.id === messageId)) {
      pendingResume = undefined;
      set({ resuming: undefined });
      return;
    }
    await generate(undefined, { resumeId: messageId, resumes: o.resumes, hookOffset: o.hookOffset });
  })();
}

/** Cancels a pending pick-up of a dropped reply; the reply keeps a Continue button instead. */
export function cancelResume() {
  pendingResume = undefined;
  set({ resuming: undefined });
}

const CONTINUE_ASK = '[Continue your last reply exactly where it stopped, mid-sentence if needed. Output only the new text: do not repeat anything already written and do not comment.]';

/** Whether this model will think on this chat's settings. */
export function thinksFor(chat: Chat, m?: ModelEntry): boolean {
  return !!m?.thinking && !(m.thinking === 'optional' && chat.thinking === 'off');
}

/** Picks up a reply whose connection dropped (starts it again if no text had arrived). */
export async function resumeReply(id: string) {
  return generate(undefined, { resumeId: id });
}

/** Continues a reply that stopped at the token limit. */
export async function continueReply(id: string) {
  return generate(undefined, { continueId: id });
}

export function stop() {
  abort?.abort();
}

/** Another tab is taking over: ends the reply being written and waits until everything is saved. */
export async function letGo() {
  cancelResume();
  cancelWait();
  stop();
  while (get().streamingId) await new Promise((r) => setTimeout(r, 50));
  // Reads wait for the saves asked for before them, so once this answers they have landed.
  await repo.get('messages', '');
}

export async function regenerate(id: string) {
  const all = get().messages;
  const idx = all.findIndex((m) => m.id === id);
  const m = all[idx];
  if (!m) return;
  if (m.role === 'assistant') return generate(m.id);
  const next = all[idx + 1];
  if (next?.role === 'assistant') return generate(next.id);
  // User message with nothing after it (or followed by another user message): generate after it.
  if (idx === all.length - 1) return generate();
}

export async function swipe(id: string, dir: -1 | 1) {
  const all = get().messages;
  const m = all.find((x) => x.id === id);
  if (!m || get().streamingId) return;
  const nextIdx = m.activeSwipe + dir;
  if (nextIdx < 0) return;
  if (nextIdx >= m.swipes.length) {
    if (m.role === 'assistant') await generate(m.id);
    return;
  }
  await putMessage({ ...m, activeSwipe: nextIdx });
  await markSummaryStale(m.chatId, id);
}

/** Puts back what the last delete took (messages, or a message's deleted version). */
export async function undoDelete() {
  const d = get().lastDeleted;
  // Not while a reply is being written into that message: its versions would shift under the reply.
  if (!d || (d.version && get().streamingId === d.version.messageId)) return;
  set({ lastDeleted: undefined });
  if (d.version) {
    // Back into the message as it is now, so an edit or a new version made since is kept.
    const v = d.version;
    const m = get().messages.find((x) => x.id === v.messageId) ?? (await repo.get('messages', v.messageId));
    if (!m) return;
    const at = Math.min(v.index, m.swipes.length);
    const next = { ...m, swipes: [...m.swipes.slice(0, at), v.swipe, ...m.swipes.slice(at)], activeSwipe: at };
    set({ messages: get().messages.map((x) => (x.id === next.id ? next : x)) });
    await repo.put('messages', next);
    await markSummaryStale(next.chatId, next.id);
    return;
  }
  for (const m of d.messages) await repo.put('messages', m);
  if (get().currentChatId === d.chatId)
    set({ messages: [...get().messages.filter((x) => !d.messages.some((y) => y.id === x.id)), ...d.messages].sort((a, b) => a.order - b.order) });
}

export async function deleteSwipe(id: string) {
  const m = get().messages.find((x) => x.id === id);
  if (!m) return;
  if (m.swipes.length <= 1) return deleteMessage(id);
  set({ lastDeleted: { chatId: m.chatId, label: 'Version deleted.', messages: [], version: { messageId: m.id, index: m.activeSwipe, swipe: activeSwipe(m) } } });
  const swipes = m.swipes.filter((_, i) => i !== m.activeSwipe);
  await putMessage({ ...m, swipes, activeSwipe: Math.min(m.activeSwipe, swipes.length - 1) });
  await markSummaryStale(m.chatId, id);
}

/** Leaves these Cliché Filter hits in this version of the message unmarked. */
export async function ignoreCliches(id: string, keys: string[]) {
  const m = get().messages.find((x) => x.id === id);
  if (!m) return;
  await putMessage({ ...m, swipes: m.swipes.map((s, i) => (i === m.activeSwipe ? { ...s, ignored: [...new Set([...(s.ignored ?? []), ...keys])] } : s)) });
}

export async function editMessage(id: string, content: string) {
  const m = get().messages.find((x) => x.id === id);
  if (!m) return;
  await putMessage({ ...m, swipes: m.swipes.map((s, i) => (i === m.activeSwipe ? { ...s, content, error: undefined } : s)) });
  await markSummaryStale(m.chatId, id);
}

/** A message's shown text changed: a summary part covering it is now out of date. */
export async function markSummaryStale(chatId: string, messageId: string) {
  const chat = get().chats.find((c) => c.id === chatId);
  if (chat?.summary?.some((p) => p.messageIds.includes(messageId) && !p.stale))
    await updateChat({ summary: chat.summary.map((p) => (p.messageIds.includes(messageId) ? { ...p, stale: true } : p)) }, chatId);
}

export async function deleteMessage(id: string) {
  const m = get().messages.find((x) => x.id === id);
  if (m) set({ lastDeleted: { chatId: m.chatId, label: 'Message deleted.', messages: [m] } });
  set({ messages: get().messages.filter((x) => x.id !== id) });
  await repo.del('messages', id);
}

/** Deletes this message and everything after it. */
export async function deleteFrom(id: string) {
  const all = get().messages;
  const idx = all.findIndex((m) => m.id === id);
  if (idx < 0) return;
  const gone = all.slice(idx);
  set({ messages: all.slice(0, idx), lastDeleted: { chatId: gone[0].chatId, label: `${gone.length} message${gone.length === 1 ? '' : 's'} deleted.`, messages: gone } });
  for (const m of gone) await repo.del('messages', m.id);
}

export async function insertMessage(role: Message['role'], content: string, attachments?: Attachment[]) {
  if (!currentChat()) await newChat();
  await appendMessage(role, content, attachments);
}

/** How the window is shared between the story list, the story and the Story panel. */
export const room = (s: State = get(), width = window.innerWidth) =>
  roomFor({ width, panelOpen: s.panel !== 'none' && !s.focus && !!currentChat(s), panelWidth: s.settings.panelWidth, panelWide: s.settings.panelWide, sidebarHidden: s.settings.sidebarHidden });

export const ui = {
  toggleSidebar: (open?: boolean) => {
    // Phones, and windows too narrow for the list beside the panel: a drawer. Otherwise show or hide the column.
    if (matchMedia('(max-width: 860px)').matches || room().folded) set({ sidebarOpen: open ?? !get().sidebarOpen });
    else void saveSettings({ sidebarHidden: open === undefined ? !get().settings.sidebarHidden : !open });
  },
  setFocus: (on: boolean) => {
    set({ focus: on, sidebarOpen: false });
    // Phones: full-screen reading folds the message box away too (the ✎ button brings it back).
    if (typeof matchMedia !== 'undefined' && matchMedia('(max-width: 860px)').matches) ui.setComposerHidden(on);
  },
  /** Folds the message box away (phones), or brings it back. */
  setComposerHidden: (hidden: boolean) => { save('ui:composerHidden', hidden ? '1' : '0'); set({ composerHidden: hidden }); },
  setPanel: (panel: Panel) => { const next = get().panel === panel ? 'none' : panel; save('ui:panel', next); set({ panel: next }); },
  /** The ▤ button: opens the Story panel on the tab used last (a game with none yet opens Roleplay), or closes it. */
  toggleStoryPanel: () => {
    if (get().panel === 'none' && !saved('ui:panelTab') && currentChat()?.roleplay?.on) return ui.openPanel('roleplay');
    ui.setPanel('chat-settings');
  },
  /** Opens the Story panel on a tab. */
  openPanel: (tab: PanelTab) => { save('ui:panel', 'chat-settings'); save('ui:panelTab', tab); set({ panel: 'chat-settings', panelTab: tab, ...(tab === 'helper' ? { helperDone: undefined } : {}) }); },
  setPanelTab: (tab: PanelTab) => { save('ui:panelTab', tab); set({ panelTab: tab }); },
  openHelper: (helperId: string) => {
    const id = get().currentChatId;
    if (id) save(`lastHelper:${id}`, helperId);
    if (get().helperPopped) return set({ helperId, helperDone: undefined });
    save('ui:panel', 'chat-settings'); save('ui:panelTab', 'helper');
    set({ panel: 'chat-settings', panelTab: 'helper', helperId, helperDone: undefined });
  },
  /** Moves the Helper chat between the side panel and its own large window. Nothing is lost either way. */
  popHelper: (popped: boolean) => {
    save('ui:helperPop', popped ? '1' : '');
    if (popped) return set({ helperPopped: true, helperDone: undefined });
    save('ui:panel', 'chat-settings'); save('ui:panelTab', 'helper');
    set({ helperPopped: false, panel: 'chat-settings', panelTab: 'helper' });
  },
  openSettings: (open: boolean, tab: SettingsTab = 'providers') => set({ settingsOpen: open, settingsTab: tab }),
  setSettingsTab: (tab: SettingsTab) => set({ settingsTab: tab }),
  openContext: (open: boolean) => set({ contextOpen: open }),
  openLibrary: (open: boolean, tab?: LibraryTab) => set({ libraryOpen: open, libraryTab: tab, sidebarOpen: false }),
  clearError: () => set({ error: undefined }),
  openRewrite: (t?: RewriteTarget) => set({ rewriteTarget: t }),
  openRetcon: (o?: { fromId?: string }) => set({ retconOpen: o }),
  openCompile: (open: boolean) => set({ compileOpen: open }),
  openSync: (open: boolean) => set({ syncOpen: open }),
  openImport: (open: boolean) => set({ importOpen: open, sidebarOpen: false }),
};
