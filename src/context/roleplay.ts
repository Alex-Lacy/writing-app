// Roleplay mode: the story as a game. Each reply ends with a status block and suggested actions,
// asked for at the very end of the context and split off the story text when the reply arrives
// (Swipe.status and Swipe.choices), so exports, Proofread, summaries and word counts only see story.
// The state of the game is read back from the messages themselves: swiping to another version,
// deleting, branching or syncing always leaves the right turn, stats and endings.
import { activeSwipe, type Message, type Player, type Roleplay, type RpEnding, type RpStat } from '../types';
import { uid } from '../lib/id';
import type { ContextBlock } from './build';

/** Extra room kept free for the two blocks (tokens). */
export const ROLEPLAY_ROOM = 700;

/** {turn} and {stats} are filled in by the app; the other {slots} tell the model what goes there. */
export const DEFAULT_LAYOUT = `[⌛{turn}][{🟢 or 🟡 or 🔴}][ {era and date} ｜ {weekday} ｜ {time} ｜ {place} ｜ {weather emoji} ]
—
[{player's name}]: {gender} ｜ {age} ｜ {class or role} ｜ {rank or year}
[{name of their best item or skill}]: {what kind of thing it is}
[Effect] {what it does}
[Arms]: {what's in hand, or none}
—
{stats}
—
[Relations]:
▸{name} · {who they are to the player} · 〈{bond} · {what they feel right now} · {emoji}〉
(one line for each character who matters in this scene, at most 5)
—
[Goals]: {what the player is working towards now; what's next}`;

export const newRoleplay = (): Roleplay => ({ on: true, player: { id: uid(), name: '' }, status: true, choices: 3, stats: [], endings: [] });

// ---------- Reading replies ----------

export interface SplitReply {
  /** A status or actions block has begun. */
  found: boolean;
  prose: string;
  status?: string;
  choices?: string[];
}

// A block starts at a fence named INFO or CHOICES (any case), at one of those words alone on a line in
// capitals (models drop the fence), or at the status line's own ⌛ mark.
const FENCED = /^[ \t]*`{3,}[ \t]*(info|status|choices|actions)\b[^\n]*$/im;
const BARE = /^[ \t]*(?:\*\*|#{1,6}[ \t]*|\[)?(INFO|STATUS|CHOICES|ACTIONS)(?:\*\*|\])?:?(?:\*\*)?[ \t]*$/m;
const MARK = /^[ \t]*(?:`{3,}[ \t]*\n)?[ \t]*\[⌛/m;

function nextStart(text: string): { at: number; body: number; kind: 'status' | 'choices' } | undefined {
  const mark = MARK.exec(text);
  // The status line itself belongs to the block, so the body starts at its bracket.
  const found = [
    ...[FENCED.exec(text), BARE.exec(text)].flatMap((m) => (m ? [{ at: m.index, body: m.index + m[0].length, kind: /info|status/i.test(m[1]) ? 'status' as const : 'choices' as const }] : [])),
    ...(mark ? [{ at: mark.index, body: mark.index + mark[0].length - 2, kind: 'status' as const }] : []),
  ];
  return found.sort((a, b) => a.at - b.at)[0];
}

// This turn's instructions, copied into the story: the paragraph that starts them, and lines of it that turn up alone.
const LEAKED = /^[ \t]*\[Roleplay(?:, turn \d+\.|[ \t]*$)[^\n]*(?:\n(?![ \t]*$)[^\n]+)*/gm;
const LEAKED_LINE = /^[ \t]*(?:Stats before this turn:|Every spoken line belongs to someone other than|Begin with how the world or someone else|Keep the story part between|In the INFO block, move the clock on|Address the player's character as "you"\.|Write the story part first\.|Then finish the reply with|Replace every \{?slot|\(If what an ending asks for).*$/gm;

const LABELS = ['Arms', 'Effect', 'Stats', 'Relations', 'Goals', 'Ending'];
const labelOf = (line: string) => /^\s*\[([^\]\n⌛]{1,60})\]/.exec(line)?.[1].trim();

/**
 * Takes status lines that came without their block off the end of the story. Only a run that has
 * one of the layout's own labels in it goes: a story can end on a "[System]: Quest accepted".
 */
function dropLooseStatus(prose: string, layout: string): string {
  const known = new Set([...LABELS, ...layout.split('\n').map((l) => labelOf(l) ?? '')].filter((l) => l && !/[{}]/.test(l)).map((l) => l.toLowerCase()));
  const isKnown = (l: string) => known.has(labelOf(l)?.toLowerCase() ?? '');
  const lines = prose.split('\n');
  let from = lines.length;
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i].trim();
    if (isKnown(l)) from = i;
    else if (l && !labelOf(l) && !/^(?:[▸▹►]|[—–]+$)/.test(l)) break;
  }
  if (from === lines.length) return prose;
  // The lines right above it (a name, an item, a divider) belong to it too.
  while (from > 0 && (labelOf(lines[from - 1]) || /^\s*[—–]+\s*$/.test(lines[from - 1]))) from--;
  return lines.slice(0, from).join('\n').trimEnd();
}

/** Takes the status block and the suggested actions out of a reply (finished, or still arriving). */
export function splitReply(text: string, layout = DEFAULT_LAYOUT): SplitReply {
  let rest = text;
  let prose = '';
  let status: string | undefined;
  let choices: string[] | undefined;
  let found = false;
  for (let s = nextStart(rest); s; s = nextStart(rest)) {
    found = true;
    prose += rest.slice(0, s.at);
    const after = rest.slice(s.body);
    // Up to the closing fence; without one, up to the next block or the end.
    const close = /^[ \t]*`{3,}[ \t]*$/m.exec(after);
    const next = nextStart(after.slice(1));
    let end = after.length;
    let skip = after.length;
    if (close && (!next || close.index <= next.at + 1)) {
      end = close.index;
      skip = close.index + close[0].length;
    } else if (next) end = skip = next.at + 1;
    const body = after.slice(0, end).trim();
    if (s.kind === 'status') {
      // A second whole status (after a copied layout, say) replaces the first; loose parts add to it.
      if (body) status = [/^\s*\[⌛/.test(body) ? undefined : status, body.replace(/[{}]/g, '')].filter(Boolean).join('\n'); // smaller models keep the braces
    } else choices = [...(choices ?? []), ...parseChoices(body)];
    rest = after.slice(skip);
  }
  prose = (prose + rest).replace(/\n{3,}/g, '\n\n').trim();
  // The model broke off a new line of speech to write the blocks.
  if (found) prose = prose.replace(/\n+[ \t]*["“”*]+[ \t]*$/, '');
  // Models sometimes close the story with a fence of its own before the blocks.
  if (found && (prose.match(/^[ \t]*`{3,}/gm)?.length ?? 0) % 2) prose = prose.replace(/\n?^[ \t]*`{3,}[ \t]*$(?![\s\S]*^[ \t]*`{3,})/m, '').trim();
  const own = dropLooseStatus(prose.replace(LEAKED, '').replace(LEAKED_LINE, ''), layout);
  if (own !== prose) {
    found = true;
    prose = own.replace(/\n{3,}/g, '\n\n').trim();
  }
  return found ? { found, prose, status, choices: choices?.length ? choices : undefined } : { found, prose: text };
}

/** What to show of a reply still being written: a fence that has only just begun is held back. */
export const hideOpenFence = (text: string) => text.replace(/(^|\n)[ \t]*`{1,3}[ \t]*[a-z]*$/i, '$1');

/** A suggested action without "I decide to", and without the reasons and hopes a long one trails off in. */
function briefly(c: string): string {
  const s = c.replace(/^I (?:decide|choose|try|attempt) to (\w)/, 'I $1');
  if (s.split(/\s+/).length <= 15) return s;
  const cut = s.replace(/,? (?:not |still |but |and |clearly )?(?:hoping|wondering|wanting|trying|knowing|considering|showing|giving away|preparing|in the hope|in hopes|to see if|so that)\b[^"“”]*$/, '');
  return cut.split(/\s+/).length >= 4 && cut !== s ? `${cut.replace(/[,;.]$/, '')}.` : s;
}

export function parseChoices(body: string): string[] {
  const out: string[] = [];
  for (const raw of body.split('\n')) {
    const l = raw.trim();
    if (!l || /^`{3,}/.test(l)) continue;
    const item = /^(?:\d+[.):]|[-•▸*](?=\s)|[A-F][.):])\s*(.+)$/.exec(l);
    if (item) out.push(item[1].trim());
    else if (out.length) out[out.length - 1] += ` ${l}`; // wrapped onto the next line
    else out.push(l);
  }
  return out.map((c) => briefly(c.replace(/^\*\*(.+)\*\*$/, '$1').trim())).filter((c) => c && !CHOICE_KINDS.includes(c.replace(/[{}]/g, '').trim())).slice(0, 6);
}

/** A reply as shown and used: its own fields, plus any block still inside its text. */
export function viewReply(sw: { content: string; status?: string; choices?: string[] }): { prose: string; status?: string; choices?: string[] } {
  const r = splitReply(sw.content);
  return r.found ? { prose: r.prose, status: r.status ?? sw.status, choices: r.choices ?? sw.choices } : { prose: sw.content, status: sw.status, choices: sw.choices };
}

const norm = (s: string) => s.toLowerCase().replace(/[{}]/g, '').replace(/\s+/g, ' ').trim();
/**
 * A status without the layout's own words where the model copied a slot instead of filling it in
 * ("era and date ｜ weekday"): left in, they are shown as if real and copied again next turn.
 */
export function withoutSlots(status: string, layout = DEFAULT_LAYOUT): string {
  const slots = new Set([...layout.matchAll(/\{([^{}\n]+)\}/g)].map((m) => norm(m[1])));
  const copied = (s: string) => slots.has(norm(s));
  const fixed = layout.split('\n').map((l) => l.trim()).filter((l) => /^\(.*\)$/.test(l));
  return status.split('\n').flatMap((line) => {
    if (fixed.includes(line.trim())) return [];
    if (/^\s*[▸▹►]/.test(line)) return line.replace(/^\s*[▸▹►]/, '').split(/[·〈〉]/).some(copied) ? [] : [line];
    const m = /^(\s*\[⌛[^\]]*\](?:\[[^\]]*\])*\[)([^\]]*)(\].*)?$/.exec(line) ?? /^(\s*\[[^\]]+\]\s*:?\s*)(.*)()$/.exec(line);
    if (!m) return [line];
    const parts = m[2].split('｜');
    const kept = parts.filter((p) => !copied(p));
    const head = m[1].replace(/\[([^\][]*)\](?=\[)/g, (all, x: string) => (copied(x) ? '[🟡]' : all));
    if (kept.length === parts.length) return [head + m[2] + (m[3] ?? '')];
    return kept.length || m[1].includes('⌛') ? [`${head}${kept.join('｜')}${m[3] ?? ''}`] : [];
  }).join('\n');
}

/** Whether a status says when and where the scene is (its first line came filled in). */
export const statusUsable = (status: string | undefined) => !!status?.trim() && !/^\s*\[⌛[^\n]*\[\s*\]\s*$/m.test(status);

/**
 * "[Best item or skill]: college mathematics" becomes "[College mathematics]", as the label is meant
 * to be the item's name. With nothing to name, the line goes, and an empty [Effect] with it.
 */
function nameItem(status: string): string {
  const lines = status.split('\n');
  const at = lines.findIndex((l) => labelOf(l)?.toLowerCase() === ITEM_LABEL.toLowerCase());
  if (at < 0) return status;
  const value = lines[at].replace(/^[^\]]*\]\s*:?\s*/, '').trim();
  const nothing = (s: string) => /^(?:none|unknown|nothing|n\/a|no (?:effect|items?|skills?|gear)|-|—)?(?: yet)?[\s｜.]*$/i.test(s);
  if (nothing(value)) {
    const effect = lines[at + 1]?.match(/^\s*\[Effect\]\s*:?\s*(.*)$/i);
    lines.splice(at, effect && nothing(effect[1].trim()) ? 2 : 1);
    return lines.join('\n');
  }
  const m = /^(.{2,40}?)\s*(?:[:;,.(｜–—]\s*(.*))?$/.exec(value);
  if (m) {
    const rest = m[2] && !m[2].includes('(') ? m[2].replace(/\)\s*$/, '') : m[2];
    m[1] = m[1].replace(/^(?:an?|the)\s+(?=.{2})/i, '');
    lines[at] = `[${m[1][0].toUpperCase()}${m[1].slice(1)}]:${rest ? ` ${rest}` : ''}`;
  }
  return lines.join('\n');
}

/** What the last status called the player's item (the label above [Effect]), to keep the name from turn to turn. */
export function itemIn(msgs: Message[]): string | undefined {
  const status = msgs.findLast((m) => m.role === 'assistant' && viewReply(activeSwipe(m)).status);
  const lines = status ? viewReply(activeSwipe(status)).status!.split('\n') : [];
  const at = lines.findIndex((l) => /^\s*\[Effect\]/i.test(l));
  const label = at > 1 ? labelOf(lines[at - 1]) : undefined;
  return label && label.toLowerCase() !== ITEM_LABEL.toLowerCase() && !/[{}]/.test(label) ? label : undefined;
}

const SAYS = 'say|ask|reply|answer|add|whisper|murmur|mutter|demand|shout|call out|admit|explain|insist|declare|announce|respond|offer|tell|said|asked|replied|answered|added|whispered|murmured|muttered|demanded|shouted|called out|admitted|explained|insisted|declared|announced|responded|offered|told|began';
/**
 * Leaves off closing paragraphs in which the narrator has the player's character speak ("Who's
 * there?" you ask): that is the player's turn. Only in a "you" story, where it can be told for sure.
 */
export function endAtPlayersTurn(prose: string, rp: Roleplay): string {
  if ((rp.pov ?? 'second') !== 'second') return prose;
  const paras = prose.split(/\n{2,}/);
  const speaks = new RegExp(`["”]\\s*you (?:\\w+ly )?(?:${SAYS})\\b|^you (?:\\w+ly )?(?:${SAYS})\\b[^"“]*["“]`, 'i');
  let end = paras.length;
  while (end > 1 && speaks.test(paras[end - 1])) end--;
  const kept = paras.slice(0, end).join('\n\n');
  return end < paras.length && kept.split(/\s+/).length >= 40 ? kept : prose;
}

const MONTH_DAYS: Record<string, number> = { jan: 31, feb: 29, mar: 31, apr: 30, may: 31, jun: 30, jul: 31, aug: 31, sep: 30, oct: 31, nov: 30, dec: 31 };
const MONTH = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
/** "33 September" becomes the month's last day: the next turns copy whatever date they are given. */
const realDate = (status: string) => {
  const day = (d: string, month: string) => (Number(d) > MONTH_DAYS[month.slice(0, 3).toLowerCase()] ? String(MONTH_DAYS[month.slice(0, 3).toLowerCase()]) : d);
  return status.replace(/^.*⌛.*$/m, (line) => line
    .replace(new RegExp(`\\b(\\d{2})( ${MONTH}\\b)`, 'gi'), (_, d: string, m: string) => day(d, m.trim()) + m)
    .replace(new RegExp(`\\b(${MONTH} )(\\d{2})\\b(?!:)`, 'gi'), (_, m: string, d: string) => m + day(d, m)));
};
/** A bracket opened at the end of a line and never closed. */
const noLooseBracket = (status: string) => status.replace(/[ \t]*[（(][ \t]*$/gm, '');

/** A status as it's kept: the app's turn count, a real date, no copied slots, the item under its own name. */
export const tidyStatus = (status: string, turn: number, rp: Roleplay) => nameItem(noLooseBracket(realDate(withoutSlots(withTurn(status, turn), rp.layout))));

/** The app keeps the turn count; the model's own is replaced. */
export const withTurn = (status: string, turn: number) => status.replace(/⌛\s*\{?\d*\}?/, `⌛${turn}`);

// ---------- The state of the game ----------

const isTurn = (m: Message) => m.role === 'assistant' && !!activeSwipe(m).content.trim() && !activeSwipe(m).ending;
/** Turns played in these messages. */
export const turnsIn = (msgs: Message[]) => msgs.filter(isTurn).length;
/** The number of the turn that comes after these messages. */
export const turnAfter = (msgs: Message[]) => turnsIn(msgs) + 1;

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const clampStat = (s: RpStat, n: number) => Math.max(s.min, Math.min(s.max, n));

/** The value a status block gives a stat ("HP 80/100", "HP: 90 → 80"), if it has one. */
export function statIn(status: string, stat: RpStat): number | undefined {
  const name = stat.name.trim();
  if (!name) return undefined;
  const has = new RegExp(`(^|[^\\p{L}\\p{N}])${esc(name)}(?![\\p{L}])`, 'iu');
  // The [Stats] line first, so "Magic: fire" elsewhere isn't read as one.
  // Reasons in brackets can mention other stats.
  const lines = status.replace(/\([^()\n]*\)/g, '').split('\n');
  for (const line of [...lines.filter((l) => /^\s*\[?\s*stats/i.test(l)), ...lines])
    for (const part of line.split(/[｜|│·•;,]/)) {
      const m = has.exec(part);
      if (!m) continue;
      const rest = part.slice(m.index + m[0].length);
      const nums = /(?:→|->|=>)\s*(-?\d+)/.exec(rest) ?? /^[^\d\n]{0,12}?(-?\d+)/.exec(rest);
      if (nums) return clampStat(stat, Number(nums[1]));
    }
  return undefined;
}

/** Why a stat changed, if the status gives a reason in brackets after it ("Mana 35/100 (cast a light)"). */
export function statReason(status: string, stat: RpStat): string | undefined {
  const line = status.split('\n').find((l) => /^\s*\[?\s*stats/i.test(l));
  const part = line?.split('｜').find((x) => new RegExp(`(^|[^\\p{L}\\p{N}])${esc(stat.name.trim())}(?![\\p{L}])`, 'iu').test(x.replace(/\(.*$/, '')));
  const why = part && /\(([^()]{3,120})\)/.exec(part)?.[1].trim();
  return why && !/^(no change|unchanged|same|none)\b/i.test(why) ? why : undefined;
}

/** Each stat's value after these messages (its starting value until a status mentions it). */
export function statValues(rp: Roleplay, msgs: Message[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (let i = msgs.length - 1; i >= 0 && Object.keys(out).length < rp.stats.length; i--) {
    if (msgs[i].role !== 'assistant') continue;
    const status = viewReply(activeSwipe(msgs[i])).status;
    if (status) for (const s of rp.stats) if (!(s.id in out)) {
      const v = statIn(status, s);
      if (v !== undefined) out[s.id] = v;
    }
  }
  for (const s of rp.stats) out[s.id] ??= clampStat(s, s.start);
  return out;
}

const plain = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const ENDING_LINE = /^[ \t]*\[?\s*ending\s*\]?\s*:?[ \t]*(.+)$/im;
/** Whether the status says this ending's moment has come. */
export function marksEnding(status: string | undefined, e: RpEnding): boolean {
  const m = status && ENDING_LINE.exec(status);
  return !!m && !!plain(e.name) && plain(m[1]).includes(plain(e.name));
}
export const withoutEnding = (status: string) => status.split('\n').filter((l) => !/^[ \t]*\[\s*ending\s*\]/i.test(l)).join('\n');

/** Ids of the endings played out in these messages, in any version. */
export const endingsPlayed = (msgs: Message[]) => new Set(msgs.flatMap((m) => m.swipes.flatMap((s) => (s.ending && s.content.trim() ? [s.ending] : []))));

/** Endings whose conditions are all met after the last reply, and that haven't been played or waved off. */
export function endingsReady(rp: Roleplay | undefined, msgs: Message[]): RpEnding[] {
  const last = msgs.at(-1);
  if (!rp?.on || !rp.endings.length || last?.role !== 'assistant' || activeSwipe(last).ending) return [];
  // What has happened stays so: a mark on an earlier turn still counts.
  const statuses = msgs.flatMap((m) => (m.role === 'assistant' ? viewReply(activeSwipe(m)).status ?? [] : []));
  const values = statValues(rp, msgs);
  const turn = turnsIn(msgs);
  const played = endingsPlayed(msgs);
  return rp.endings.filter((e) => {
    if (!e.name.trim() || played.has(e.id) || rp.passed?.includes(e.id)) return false;
    const limits = (e.stats ?? []).filter((c) => c.statId in values);
    if (!e.when?.trim() && !e.turn && !limits.length) return false; // no condition: only played by hand
    return (!e.turn || turn >= e.turn)
      && limits.every((c) => (c.op === '>=' ? values[c.statId] >= c.value : values[c.statId] <= c.value))
      && (!e.when?.trim() || statuses.some((s) => marksEnding(s, e)));
  });
}

/**
 * Endings that only wait for someone to say that what they ask for has happened: the story model
 * is asked to mark it, but smaller ones forget, so a side job looks too.
 */
export function endingsToJudge(rp: Roleplay, msgs: Message[]): RpEnding[] {
  const open = { ...rp, endings: rp.endings.map((e) => ({ ...e, when: undefined, turn: e.turn || 1 })) };
  const ready = new Set(endingsReady(rp, msgs).map((e) => e.id));
  const met = new Set(endingsReady(open, msgs).map((e) => e.id));
  return rp.endings.filter((e) => e.when?.trim() && met.has(e.id) && !ready.has(e.id));
}
export const withEnding = (status: string, names: string[]) => [status.trimEnd(), ...names.map((n) => `[Ending]: ${n}`)].join('\n');

// ---------- What the model is told ----------

export function playerSheet(p: Player): string {
  const rows: [string, string | undefined][] = [
    ['Name', p.name], ['Gender', p.gender], ['Age', p.age], ['Role', p.role], ['Looks', p.look], ['Personality', p.personality],
    ['Past', p.past], ['Abilities', p.abilities], ['Gear', p.gear],
  ];
  return rows.filter(([, v]) => v?.trim()).map(([k, v]) => `${k}: ${v!.trim()}`).join('\n');
}

/** An ending's conditions in words. */
export function conditionText(rp: Roleplay, e: RpEnding): string {
  const limits = (e.stats ?? []).flatMap((c) => {
    const s = rp.stats.find((x) => x.id === c.statId);
    return s ? [`${s.name} ${c.op === '>=' ? 'at least' : 'at most'} ${c.value}`] : [];
  });
  return [e.when?.trim(), ...limits, e.turn ? `turn ${e.turn} or later` : ''].filter(Boolean).join('; ');
}

const POV = {
  second: 'Address the player\'s character as "you".',
  third: 'Write about the player\'s character in the third person, by name.',
  first: 'Write as the player\'s character, in the first person ("I").',
};
const PULL = {
  light: 'Hint at it now and then; the player should be able to miss it.',
  steady: 'Let events, characters and openings lead there step by step, while the player\'s choices still matter.',
  strong: 'Bring it closer in every scene, and turn detours back towards it.',
};

function rulesText(rp: Roleplay): string {
  const sheet = playerSheet(rp.player);
  const out = [
    `This story is a role-playing game. The user plays one character; you play the world and everyone else in it, and you run the game.
- Each user message is what the player's character does or says. It has been said and done: go straight to what comes of it, and how others react.
- You never speak for the player's character. All dialogue you write is spoken by others. Don't give the player's character new actions, decisions, thoughts or feelings either.
- Let choices have real consequences, good and bad: attempts can fail, and foolish ones cost something. Others have their own goals and memories, and don't bend to the player for no reason.
- The world doesn't wait. When a scene settles or goes in circles, something happens by itself: an arrival, a threat, a contest, bad news, an opportunity that won't last.
- ${POV[rp.pov ?? 'second']}`,
  ];
  if (sheet) out.push(`The player's character:\n${sheet}`);
  if (rp.stats.length)
    out.push(`Stats you keep for the player:\n${rp.stats.map((s) => `- ${s.name} (${s.min} to ${s.max})${s.rule?.trim() ? `: ${s.rule.trim()}` : ''}`).join('\n')}\nChange one only when something in the latest scene causes it under its rule, in the direction the rule gives, usually by 1 to 15. Most turns change one or none.`);
  const named = rp.endings.filter((e) => e.name.trim());
  if (named.length) {
    const aim = named.find((e) => e.id === rp.aim);
    out.push(`Endings this game can reach (don't mention them to the player):\n${named.map((e) => `- ${e.name}${conditionText(rp, e) ? `: ${conditionText(rp, e)}` : ''}`).join('\n')}\n${aim ? `Steer the game towards "${aim.name}". ${PULL[rp.pull ?? 'steady']}` : 'Let the player\'s choices decide which one the game moves towards, and give each a fair chance to come about.'} Don't end the game yourself.`);
  }
  return `[Roleplay\n${out.join('\n\n')}]`;
}

const ITEM_LABEL = 'Best item or skill';
const ITEM_SLOT = '{name of their best item or skill}';
/** What the player's first piece of gear (or ability) is called: "Holy sword" from "Holy sword: a longsword with…". */
function itemName(p: Player): string | undefined {
  const first = (p.gear?.trim() || p.abilities?.trim() || '').split(/[:;,.(\n–—]/)[0].trim();
  const name = first.replace(/^(?:an?|the)\s+/i, '');
  return name && name.length <= 40 ? name[0].toUpperCase() + name.slice(1) : undefined;
}

/** The status layout with the app's own parts filled in. */
export function layoutFor(rp: Roleplay, turn: number, item?: string): string {
  const stats = rp.stats.length ? `[Stats]: ${rp.stats.map((s) => `${s.icon ? `${s.icon} ` : ''}${s.name} {value now}/${s.max}`).join(' ｜ ')}` : '';
  let t = (rp.layout?.trim() || DEFAULT_LAYOUT).replaceAll('{turn}', String(turn));
  if (!t.includes('{stats}') && stats) t += '\n—\n{stats}';
  // No stats: their line goes, with the divider under it.
  t = stats ? t.replace('{stats}', () => stats) : t.replace(/^\{stats\}\n(?:—\n)?/m, '').replace('{stats}', '');
  if (rp.player.name.trim()) t = t.replaceAll("{player's name}", rp.player.name.trim());
  // Labels are filled in here, because smaller models copy a slot that stands where a label should.
  t = t.replaceAll(ITEM_SLOT, item ?? itemName(rp.player) ?? ITEM_LABEL);
  return t.trim();
}

const CHOICE_KINDS = ['a bold move that starts trouble or takes a risk', 'a clever or careful move', 'something nobody here expects', 'a kind or honest move', 'a move somewhere else or towards someone new'];

/** The two blocks to write, as an instruction. */
export function blocksAsk(rp: Roleplay, turn: number, o: { status?: boolean; choices?: boolean; item?: string } = {}): string {
  const status = o.status ?? rp.status;
  const choices = (o.choices ?? true) && rp.choices > 0;
  const parts: string[] = [];
  if (status) {
    const judged = rp.endings.filter((e) => e.name.trim() && e.when?.trim());
    parts.push(`\`\`\`INFO\n${layoutFor(rp, turn, o.item)}\n\`\`\``);
    if (judged.length) parts.push(`(If what an ending asks for has now fully happened in the story, add one last line inside INFO: [Ending]: <its name>. Otherwise leave that line out.)`);
  }
  if (choices) parts.push(`\`\`\`CHOICES\n${Array.from({ length: rp.choices }, (_, i) => `${i + 1}. {${CHOICE_KINDS[i % CHOICE_KINDS.length]}}`).join('\n')}\n\`\`\``);
  return `${parts.join('\n')}
Replace every {slot}, braces included, with what is true at the end of the scene, and keep the other labels, symbols and line order.${status ? ` For example, "[Arms]: {what's in hand, or none}" becomes "[Arms]: none", and a first line reads like "[⌛3][🟡][ 3 Frostmere 1247 ｜ Monday ｜ 11:14 AM ｜ Old harbour ｜ 🌧️ ]" with this story's own date, time and place (make them up if the story hasn't said). The coloured dot is 🟢 when things are calm, 🟡 when tense, 🔴 in danger. Carry over whatever hasn't changed. The clock always moves: a few minutes for a talk, hours for a journey, weeks if weeks were skipped, and the day, date and weather with it.${rp.stats.length ? ' After a stat that changed in this scene, put the cause in brackets, like "Mana 35/100 (cast a light)"; one that nothing changed keeps its number from before this turn, with no brackets.' : ''}` : ''}${choices ? ` Write each choice as the player's move in the first person and present tense, 15 words at most, straight to the action (like "I kick the door open." or "I ask who paid her."), without "I decide to", reasons or hopes. None may repeat a choice from the last turns.` : ''}`;
}

const STUCK = 3;
/** The date and time in a status's first line, if the last few turns all had the same. */
function stuckClock(msgs: Message[]): string | undefined {
  const clocks = msgs.filter(isTurn).slice(-STUCK).map((m) => /^\s*\[⌛[^\]]*\](?:\[[^\]]*\])*\[([^\]]*)/m.exec(viewReply(activeSwipe(m)).status ?? '')?.[1].split('｜').slice(0, 3).map((x) => x.trim()).join(', '));
  return clocks.length === STUCK && clocks[0] && clocks.every((c) => c === clocks[0]) ? clocks[0] : undefined;
}

/** Context blocks: the rules, character, stats and endings at the top; this turn's instructions at the very end. */
export function roleplayBlocks(rp: Roleplay | undefined, msgs: Message[], o: { continuing?: boolean; ending?: string; length?: string } = {}): ContextBlock[] {
  if (!rp?.on) return [];
  const out: ContextBlock[] = [{ id: 'roleplay', label: 'Roleplay', text: rulesText(rp), placement: { kind: 'top', order: 8 }, source: 'roleplay' }];
  const before = o.continuing ? msgs.slice(0, -1) : msgs;
  const ending = o.ending && rp.endings.find((e) => e.id === o.ending);
  const tail = (text: string) => out.push({ id: 'roleplay-now', label: 'Roleplay: this turn', text, placement: { kind: 'tail' }, source: 'roleplay' });
  if (ending) {
    tail(`[The game ends here. Write its ending, "${ending.name}": a full closing scene that grows out of how the game went, then a short epilogue on what became of the player's character and the people who mattered.${ending.epilogue?.trim() ? ` How it plays out: ${ending.epilogue.trim()}` : ''} For this scene you may write the player's character's actions. No title or heading, and no INFO or CHOICES blocks this time.]`);
    return out;
  }
  const turn = turnAfter(before);
  const values = statValues(rp, before);
  const lines = [`Roleplay, turn ${turn}.`];
  if (turn === 1) lines.push(rp.opening?.trim() ? `This is the first scene. It opens like this: ${rp.opening.trim()}` : 'This is the first scene: show where the player\'s character is and give them something to react to.');
  if (rp.stats.length) lines.push(`Stats before this turn: ${rp.stats.map((s) => `${s.name} ${values[s.id]}/${s.max}`).join(', ')}.`);
  const name = rp.player.name.trim() || 'the player\'s character';
  const stuck = stuckClock(before);
  if (stuck) lines.push(`In the INFO block, move the clock on: it has stood at "${stuck}" for ${STUCK} turns. (Don't mention that in the story.)`);
  lines.push(`${POV[rp.pov ?? 'second']} Begin with how the world or someone else answers the user's move${turn === 1 ? ' or with the scene' : ''}. Every spoken line belongs to someone other than ${name}: never write what ${name} says, decides or feels. End on something said or done to ${name}, and stop there.`);
  if (!o.length || o.length === 'any') lines.push('Keep the story part between 120 and 250 words.');
  if (rp.status || rp.choices > 0) lines.push(`Write the story part first. Then finish the reply with ${rp.status && rp.choices > 0 ? 'these two blocks' : 'this block'}, after the story and not counted in its length:\n${blocksAsk(rp, turn, { item: itemIn(before) })}`);
  tail(`[${lines.join('\n')}]`);
  return out;
}

/** The newest replies go back to the model with their blocks on, so it carries them on in the same shape. */
const WITH_BLOCKS = 2;
export function attachBlocks(rp: Roleplay | undefined, msgs: Message[], continuing = false): Map<string, string> {
  const out = new Map<string, string>();
  if (!rp?.on) return out;
  for (const m of msgs.slice(0, continuing ? -1 : undefined).filter((x) => x.role === 'assistant').slice(-WITH_BLOCKS)) {
    const { status, choices, content } = activeSwipe(m);
    if (!content.trim()) continue;
    const t = [
      rp.status && status && `\`\`\`INFO\n${withoutEnding(withoutSlots(status, rp.layout))}\n\`\`\``,
      rp.choices > 0 && choices?.length && `\`\`\`CHOICES\n${choices.map((c, i) => `${i + 1}. ${c}`).join('\n')}\n\`\`\``,
    ].filter(Boolean).join('\n\n');
    if (t) out.set(m.id, `\n\n${t}`);
  }
  return out;
}

// ---------- Showing the status ----------

export interface StatusLine { label?: string; text: string }
/** The status block as sections of lines (split at — dividers), with leading [labels] picked out. */
export function statusSections(status: string): StatusLine[][] {
  const out: StatusLine[][] = [[]];
  for (const raw of status.split('\n')) {
    const l = raw.trim();
    if (!l) continue;
    if (/^[—–\-_=]{1,}$/.test(l)) {
      if (out.at(-1)!.length) out.push([]);
      continue;
    }
    const m = /^\[([^\]⌛]{1,60})\]\s*:?\s*(.*)$/.exec(l);
    out.at(-1)!.push(m ? { label: m[1].trim(), text: m[2] } : { text: l });
  }
  return out.filter((s) => s.length);
}
