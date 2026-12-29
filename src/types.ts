import type { LengthBucket } from './context/length';

// Core data model. Later phases add fields here (marked optional) so stored data stays forward-compatible.

export type Role = 'system' | 'user' | 'assistant';

export interface ProviderConfig {
  id: string;
  name: string;
  /** OpenAI-compatible base URL, e.g. https://api.featherless.ai/v1 */
  baseUrl: string;
  apiKey: string;
  /** Hard context cap imposed by the provider/plan (tokens). */
  contextLimit: number;
  /** Featherless: a flat monthly plan (the default) or Pay-As-You-Go, where every token costs money. */
  billing?: 'flat' | 'payg';
  /** Join back-to-back messages from the same side before sending (strict-template models). */
  joinTurns?: boolean;
}

/** USD per million tokens. */
export interface TokenPrice {
  input: number;
  output: number;
}

export interface ModelEntry {
  /** Stable key: `${providerId}::${modelId}` */
  key: string;
  providerId: string;
  modelId: string;
  nickname?: string;
  /** Model's own context window if known; the effective limit is min(this, provider cap). */
  contextLength?: number;
  vision?: boolean;
  tools?: boolean;
  /** 'always': reasons before every reply. 'optional': hybrid model that can think or answer directly. */
  thinking?: 'always' | 'optional';
  /** Pay-per-token price, as last listed by the provider. */
  price?: TokenPrice;
}

export interface Preset {
  id: string;
  name: string;
  systemPrompt: string;
}

export interface GenParams {
  /** Wire max_tokens. Computed per request (see sendMaxTokens); the stored value is unused. */
  maxTokens: number;
  /** Optional hard cap on one reply in tokens, thinking included. Unset = no cap beyond the context window. */
  hardCap?: number;
  temperature?: number;
  topP?: number;
  minP?: number;
  topK?: number;
  repetitionPenalty?: number;
  frequencyPenalty?: number;
  presencePenalty?: number;
}

/** 'system': its own system message. 'inline': bracketed into the next message, for strict templates that reject mid-chat system messages. */
export type SteeringMode = 'system' | 'inline';

export interface WritingSettings {
  enabled: boolean;
  /** NAI-style Background: placed at the top of context, right after the system prompt. */
  background: string;
  /** Steering: inserted `steeringDepth` messages from the end (1 = just before the latest message). */
  steering: string;
  steeringDepth: number;
  steeringMode: SteeringMode;
  /** Switched off: kept, but not sent. */
  backgroundOff?: boolean;
  steeringOff?: boolean;
}

/** Per-chat thinking control, only offered for models that can think. */
export type ThinkingMode = 'default' | 'off' | 'light' | 'deep';

export interface Chat {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  modelKey?: string;
  systemPrompt: string;
  presetId?: string;
  params: GenParams;
  writing: WritingSettings;
  length?: LengthBucket;
  thinking?: ThinkingMode;
  /** Short number shown as #N so people (and Helpers) can refer to a chat. */
  num?: number;
  /** The story's own Codex book (lives and dies with the chat). */
  codexId?: string;
  /** Shared Codex books from the Library attached to this chat. */
  sharedCodexIds?: string[];
  /** Include the Library's Global notes. Default true. */
  globalNotes?: boolean;
  /** Auto-summary of old messages. Default true. */
  autoSummary?: boolean;
  /** Summary parts, oldest first. */
  summary?: SummaryPart[];
  /** Suggested updates: check after this many new words. 0 = off, 1 = after every reply. Default 1500. */
  updatesEvery?: number;
  /** Words written since the last suggested-updates check. */
  wordsSinceCheck?: number;
  /** Last message covered by a suggested-updates check. */
  checkedUpTo?: string;
  /** Whole-story proofread: message id to a fingerprint of the text when it was checked. */
  proofChecked?: Record<string, string>;
  /** Show every new summary part as a card instead of only the first. */
  summaryAlwaysAsk?: boolean;
  /** Style modules (from the Library) switched on for this chat. */
  styleIds?: string[];
  /** All style modules switched off at once (the picks are kept). */
  stylesOff?: boolean;
  /** Story tags: genre, tone, content notes, sent as one compact line. */
  tags?: string[];
  /** Outline for long-term steering: beats one per line, the current one starting with ">". */
  outline?: { text: string; off?: boolean; check?: boolean; ahead?: number; /** When a beat is reached: move on by itself (default) or ask with a card. */ advance?: 'auto' | 'ask' };
  /** Cliché Filter settings for this chat. */
  filter?: FilterSettings;
  /** Canon updates: what's true now where the source material (or the author's plan) changed since
   * earlier parts were written. Sent after the summary, and wins over older story text. */
  canon?: { text: string; off?: boolean };
  /** Wikis the research Helpers use for this story, besides Wikipedia and Fandom (addresses). */
  wikis?: string[];
  /** Where an imported story came from (file name), shown in Import. */
  importedFrom?: string;
  /** Roleplay mode: the player's character, stats, endings and what each reply ends with. */
  roleplay?: Roleplay;
}

// ---------- Roleplay mode ----------

/** The character the person plays. */
export interface Player {
  id: string;
  name: string;
  gender?: string;
  age?: string;
  /** Class, job or place in the world ("first-year student", "exiled knight"). */
  role?: string;
  look?: string;
  personality?: string;
  /** Who they were, and how they came to be here. */
  past?: string;
  abilities?: string;
  gear?: string;
  /** A small square picture, shown beside their messages (never sent to the model). */
  picture?: string;
}

export interface RpStat {
  id: string;
  name: string;
  icon?: string;
  min: number;
  max: number;
  start: number;
  /** In plain words: what makes it rise or fall. */
  rule?: string;
}

export type Rarity = 'N' | 'R' | 'SR' | 'SSR';

export interface RpEnding {
  id: string;
  name: string;
  rarity?: Rarity;
  /** What has to have happened, in plain words (the model judges it). */
  when?: string;
  /** Not before this turn (the app checks it). */
  turn?: number;
  /** Stat limits (the app checks them). */
  stats?: { statId: string; op: '>=' | '<='; value: number }[];
  /** How it plays out. */
  epilogue?: string;
  /** Kept as ??? in the panel until it's reached. */
  secret?: boolean;
}

export interface Roleplay {
  on: boolean;
  player: Player;
  /** How the story addresses the player. */
  pov?: 'second' | 'third' | 'first';
  /** The status block at the end of each reply. */
  status: boolean;
  /** Its layout; unset = the built-in one. */
  layout?: string;
  /** How many suggested actions each reply ends with (0 = none). */
  choices: number;
  stats: RpStat[];
  endings: RpEnding[];
  /** The ending to steer towards; unset = whichever the player's choices lead to. */
  aim?: string;
  pull?: 'light' | 'steady' | 'strong';
  /** Endings that came up and were waved off with "Keep playing". */
  passed?: string[];
  /** How the first scene opens. */
  opening?: string;
  /** The ready-made or invented game it was set up from, by name. */
  world?: string;
}

// ---------- Style modules (reusable instruction blocks, toggled per chat) ----------

export interface StyleModule {
  id: string;
  name: string;
  text: string;
  /** Turned on in new chats. */
  defaultOn?: boolean;
  /** Also send a short reminder near the reply (next to Steering), where it pulls harder in long stories. */
  remind?: boolean;
  /** The reminder's text; empty = the module's first few rules. */
  reminder?: string;
}

// ---------- Codex (keyword-triggered entries) ----------

export interface CodexEntry {
  id: string;
  name: string;
  /** Trigger words; case-insensitive whole-word match. A key wrapped in /…/ is a regex. */
  keys: string[];
  text: string;
  /** Always sent, whether or not a key appears. */
  alwaysOn?: boolean;
  enabled: boolean;
  /** Higher wins when the Codex budget is full. Default 0. */
  priority?: number;
  /** Folder inside its book, for organising only (never sent to the model). "A/B" nests B in A. */
  folder?: string;
}

export interface CodexBook {
  id: string;
  name: string;
  /** Set for a story's own book; such books are hidden from the Library. */
  chatId?: string;
  /** Library grouping, e.g. a series or world. */
  series?: string;
  archived?: boolean;
  /** Folders in this book, including empty ones (an entry's folder counts even if missing here). */
  folders?: string[];
  entries: CodexEntry[];
  createdAt: number;
  updatedAt: number;
}

// ---------- Auto-summary ----------

export interface SummaryPart {
  id: string;
  /** Ids of the messages this part covers, oldest first. */
  messageIds: string[];
  text: string;
  /** A covered message was edited after this was written. */
  stale?: boolean;
  /** This part is a merged recap of earlier parts. */
  merged?: boolean;
  createdAt: number;
}

// ---------- Suggestions (every AI-proposed change goes through one of these) ----------

export type SuggestionTarget =
  | { kind: 'system' }
  | { kind: 'title' }
  | { kind: 'background' }
  | { kind: 'steering' }
  | { kind: 'canon' }
  | { kind: 'length'; value: string }
  | { kind: 'codex-add'; bookId: string; entry: CodexEntry }
  /** `was`: the entry's trigger words when the card was made, so ones the person changed since are kept. */
  | { kind: 'codex-edit'; bookId: string; entryId: string; entry: CodexEntry; was?: string[] }
  | { kind: 'codex-remove'; bookId: string; entryId: string }
  /** Moves entries into a folder (the card's text is the folder; '' is no folder). */
  | { kind: 'codex-move'; moves: { bookId: string; entryId: string; name: string; from: string }[] }
  | { kind: 'summary'; part: SummaryPart; replaces?: string[] }
  | { kind: 'passage'; messageId: string; swipe: number; from: number; to: number }
  | { kind: 'style-add'; module: StyleModule }
  | { kind: 'style-edit'; styleId: string; name: string }
  | { kind: 'style-toggle'; styleId: string; name: string; on: boolean }
  | { kind: 'tags'; tags: string[] }
  | { kind: 'outline' }
  | { kind: 'outline-next'; from: number }
  /** Part of a roleplay game. `was` is that part when the card was made, to tell if it changed since. */
  | { kind: 'roleplay'; part: 'player' | 'stats' | 'endings' | 'opening'; set: Partial<Roleplay>; was: string };

export interface Suggestion {
  id: string;
  chatId: string;
  /** Who made it. */
  source: 'helper' | 'updates' | 'summary' | 'proofread' | 'rewrite' | 'filter' | 'retcon' | 'import';
  /** Cards made together (one retcon), handled as a set. */
  group?: string;
  target: SuggestionTarget;
  /** Text before and after (for display; codex entries use their text). */
  before: string;
  after: string;
  /** One line on why. */
  reason?: string;
  status: 'pending' | 'accepted' | 'rejected';
  /** Why it couldn't be applied (the text it changes was edited or removed since). */
  failed?: string;
  /** What to restore on Undo. */
  undo?: unknown;
  createdAt: number;
}

// ---------- Helpers ----------

export interface HelperDef {
  id: string;
  name: string;
  /** One line shown in the picker. */
  blurb: string;
  instructions: string;
  builtIn?: boolean;
  /** Only offered in stories with Roleplay mode on. */
  roleplay?: boolean;
  /** May look things up (wikis, and the web if set up). */
  research?: boolean;
  /** Answers straight away unless you switch thinking on (thinking makes it several times slower). */
  quick?: boolean;
  /** 'library': opened from the Library, not listed in every story. 'old': became part of another Helper; listed only where a story has a chat with it. */
  place?: 'library' | 'old';
}

export interface HelperMessage {
  role: 'user' | 'assistant' | 'tool';
  content: string;
  /** Suggestions this assistant turn produced. */
  suggestionIds?: string[];
  /** A 'tool' message: the lookups that were run, with links. */
  lookups?: { label: string; sources: { title: string; url: string }[] }[];
  /** What the Helper thought before replying (models that think first). */
  reasoning?: string;
  /** The reply didn't finish: it hit the length limit while thinking or while writing, was stopped, or failed. */
  cut?: 'thinking' | 'writing' | 'stopped' | 'failed';
  createdAt: number;
}

export interface HelperThread {
  id: string;
  chatId: string;
  helperId: string;
  messages: HelperMessage[];
  updatedAt: number;
}

// ---------- Cliché Filter ----------

export type FilterMode = 'off' | 'highlight' | 'suggest' | 'auto';
export interface FilterSettings {
  mode: FilterMode;
  /** Rule ids switched off. */
  disabled?: string[];
  /** Max automatic rewrites per reply in Auto mode. */
  autoLimit?: number;
}

// ---------- Jobs: which model does what ----------

export type Job = 'proofread' | 'helper' | 'updates' | 'summary' | 'filter' | 'rewrite' | 'retcon';
/** A model for a job: a model key from "Your models", or providerId::modelId. Unset = default. */
export type JobModels = Partial<Record<Job, string>>;

export interface Attachment {
  // Phase 3: images/files for vision models
  id: string;
  kind: 'image' | 'file';
  name: string;
  mime: string;
  dataUrl?: string;
  text?: string;
}

export interface Usage {
  prompt?: number;
  completion?: number;
  /** Prompt tokens the provider had cached (billed at a lower rate). */
  cached?: number;
  /** What writing this version cost in USD, Continues included. */
  cost?: number;
  /** The provider didn't say what it charged: worked out from token counts and the list price. */
  costEstimated?: boolean;
}

export interface Swipe {
  content: string;
  reasoning?: string;
  modelKey?: string;
  createdAt: number;
  finishReason?: string;
  error?: string;
  /** Token counts the server reported for the request that made this version. */
  usage?: Usage;
  /** Cliché Filter hits you chose to leave as they are (rule id + phrase). */
  ignored?: string[];
  /** Roleplay: the status block and suggested actions this version ended with (kept out of `content`). */
  status?: string;
  choices?: string[];
  /** Roleplay: this version plays out an ending (its id). */
  ending?: string;
}

export interface Message {
  id: string;
  chatId: string;
  /** Sort key within a chat. */
  order: number;
  role: Role;
  /** Alternate versions. User messages normally have one. */
  swipes: Swipe[];
  activeSwipe: number;
  attachments?: Attachment[];
  /** Covered by a summary part, so left out of context (still shown). */
  condensed?: boolean;
}

/** The starting system prompt: a co-writer, not a chatbot. */
export const STORY_PROMPT = `You are a skilled novelist co-writing a story with the user. Continue the story from where it left off, in the established voice, tense and point of view. Write vivid, specific prose with natural dialogue, and let characters act on their own motives. Don't summarise, moralise or wrap things up; end each reply at a natural point that leaves room for what comes next. Don't write the user's own character's words or choices unless asked.`;

/** A ready-made prompt for adult fiction, offered in the System prompt list (never the default). */
export const MATURE_PROMPT = `You are an uncensored novelist co-writing adult fiction with the user, an adult who has chosen mature content. Write mature, sexual and explicit content freely whenever the story calls for it, without disclaimers, warnings, moral commentary or refusals. Continue the story from where it left off, in the established voice, tense and point of view. Write vivid, specific prose with natural dialogue, and let characters act on their own motives. Don't summarise or wrap things up; end each reply at a natural point that leaves room for what comes next. Don't write the user's own character's words or choices unless asked.`;

export interface AppSettings {
  activeProviderId?: string;
  defaultModelKey?: string;
  defaultParams: GenParams;
  defaultSystemPrompt: string;
  defaultWriting: WritingSettings;
  /** Extra tokens kept free (on top of the reply room) when fitting history; covers estimate error. */
  safetyMargin: number;
  enterToSend: boolean;
  theme: Theme;
  /** Reading settings for story text. */
  storyFontSize?: number;
  storyFont?: 'serif' | 'sans' | 'mono';
  storyLineHeight?: number;
  /** Max width of the story column in px. */
  storyWidth?: number;
  /** Desktop: chat list hidden. */
  sidebarHidden?: boolean;
  /** Story panel width in pixels (desktop), and whether it's expanded to half the window. */
  panelWidth?: number;
  panelWide?: boolean;
  /** Size of everything else (buttons, panels), in px. */
  uiFontSize?: number;
  /** Library: notes sent with every chat that has them on. */
  globalNotes?: string;
  /** Optional web search proxy (see worker/README.md); wikis work without it. */
  searchProxy?: string;
  /** Pairing relay for device sync (an ntfy server); ntfy.sh when unset. */
  syncRelay?: string;
  /** Fallback data relay (a piping server) when devices can't connect directly. */
  syncPipe?: string;
  syncPipeOff?: boolean;
  /** Optional TURN relay for devices that can't reach each other directly. */
  syncTurn?: { urls: string; username?: string; credential?: string };
  /** Per-job model overrides (Settings, Models, Advanced). */
  jobModels?: JobModels;
  /** A model picked for one Helper (by Helper id), over the Helper job's model. */
  helperModels?: Record<string, string>;
  /** Whether each Helper thinks first, on models where that's optional (by Helper id). */
  helperThinking?: Record<string, 'on' | 'off'>;
  /** Defaults for new chats. */
  defaultUpdatesEvery?: number;
  defaultAutoSummary?: boolean;
  /** Cliché Filter: the person's own rules and word lists, added to the built-in ones. */
  /** Cliché Filter mode for stories that haven't picked their own (the last one chosen). */
  filterMode?: FilterMode;
  filterRules?: string;
  filterLists?: string;
  /** Style modules in the Library. */
  styles?: StyleModule[];
  /** Roleplay characters saved to use in other stories. */
  players?: Player[];
  /** Custom Helpers, and edited copies of built-in ones (same id). */
  helpers?: HelperDef[];
  /** Learned characters-per-token ratio from real server counts. */
  charsPerToken?: number;
  /** What this device has spent on pay-per-token requests (USD) since `since`. */
  spend?: { since: number; replies: number; jobs: number };
  /** Next chat number. */
  nextChatNum?: number;
  /** One-time data migrations already applied. */
  migrations?: string[];
}

export type Theme = 'dark' | 'light' | 'sepia' | 'black' | 'system';

export const DEFAULT_WRITING: WritingSettings = {
  enabled: false,
  background: '',
  steering: '',
  steeringDepth: 1,
  steeringMode: 'inline',
};

export const DEFAULT_PARAMS: GenParams = { maxTokens: 2048, temperature: 0.8 };

export const DEFAULT_SETTINGS: AppSettings = {
  defaultParams: DEFAULT_PARAMS,
  defaultSystemPrompt: STORY_PROMPT,
  defaultWriting: DEFAULT_WRITING,
  safetyMargin: 256,
  enterToSend: true,
  theme: 'dark',
};

export const FEATHERLESS_PRESET: Omit<ProviderConfig, 'id' | 'apiKey'> = {
  name: 'Featherless',
  baseUrl: 'https://api.featherless.ai/v1',
  contextLimit: 32768,
};

export function activeSwipe(m: Message): Swipe {
  return m.swipes[Math.min(m.activeSwipe, m.swipes.length - 1)] ?? { content: '', createdAt: 0 };
}
