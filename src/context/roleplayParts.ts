// The parts of a game a Helper can propose (character, stats, endings, opening): reading them from a
// model's JSON, and showing them as plain text on a suggestion card.
import { uid } from '../lib/id';
import type { Player, Rarity, Roleplay, RpEnding, RpStat } from '../types';
import { conditionText, playerSheet } from './roleplay';

const PLAYER_KEYS = ['name', 'gender', 'age', 'role', 'look', 'personality', 'past', 'abilities', 'gear'] as const;
const str = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '');
const num = (v: unknown, or: number) => (v !== '' && v !== null && v !== undefined && Number.isFinite(Number(v)) ? Math.round(Number(v)) : or);
const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object') : []);

/** The character fields in a model's answer. */
export function readPlayer(got: unknown): Partial<Player> {
  if (!got || typeof got !== 'object') return {};
  return Object.fromEntries(PLAYER_KEYS.flatMap((k) => {
    const v = str((got as Record<string, unknown>)[k]);
    return v ? [[k, v]] : [];
  }));
}

/** Keeps every field the person filled in; only blank ones are taken from the model. */
export function fillPlayer(p: Player, got: unknown): Player {
  const out = { ...p };
  const g = readPlayer(got);
  for (const k of PLAYER_KEYS) if (!out[k]?.trim() && g[k]) out[k] = g[k]!;
  return out;
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Stats from a model's answer; one with the name of an existing stat stays that stat. */
export function readStats(raw: unknown, now: RpStat[] = []): RpStat[] {
  return list(raw).filter((s) => str(s.name)).slice(0, 7).map((s) => {
    const old = now.find((x) => same(x.name, str(s.name)));
    const min = num(s.min, old?.min ?? 0);
    const max = Math.max(min + 1, num(s.max, old?.max ?? 100));
    return { id: old?.id ?? uid(), name: str(s.name), icon: str(s.icon) || old?.icon, min, max, start: Math.max(min, Math.min(max, num(s.start, old?.start ?? min))), rule: str(s.rule) || old?.rule };
  });
}

/** Endings from a model's answer, their stat limits (given by name) pointed at `stats`. */
export function readEndings(raw: unknown, stats: RpStat[], now: RpEnding[] = []): RpEnding[] {
  return list(raw).filter((e) => str(e.name)).slice(0, 10).map((e) => ({
    id: now.find((x) => same(x.name, str(e.name)))?.id ?? uid(),
    name: str(e.name),
    rarity: (['N', 'R', 'SR', 'SSR'].includes(str(e.rarity)) ? str(e.rarity) : 'R') as Rarity,
    // "Turn 40 or later" is already the turn limit; as something for the story model to judge it could hold the ending back.
    when: (Number(e.turn) > 0 && /^(?:at |from |after |not before )?turn \d+(?: or later| onwards?)?\.?$/i.test(str(e.when)) ? '' : str(e.when)) || undefined,
    turn: num(e.turn, 0) > 0 ? num(e.turn, 0) : undefined,
    stats: list(e.stats).flatMap((c) => {
      const s = stats.find((x) => same(x.name, str(c.stat)));
      return s && str(c.value) && Number.isFinite(Number(c.value)) ? [{ statId: s.id, op: str(c.op).startsWith('<') ? '<=' as const : '>=' as const, value: num(c.value, 0) }] : [];
    }),
    epilogue: str(e.epilogue) || undefined,
    secret: e.secret === true || undefined,
  }));
}

export type RpPart = 'player' | 'stats' | 'endings' | 'opening';
export const RP_PART_NAME: Record<RpPart, string> = { player: 'Your character', stats: 'Stats', endings: 'Endings', opening: 'Opening scene' };

/** A part in plain words. `secrets` false hides what a secret ending is (cards the player reads). */
export function partText(rp: Roleplay, part: RpPart, secrets = false): string {
  switch (part) {
    case 'player': return playerSheet(rp.player);
    case 'opening': return rp.opening?.trim() ?? '';
    case 'stats': return rp.stats.map((s) => `${s.icon ? `${s.icon} ` : ''}${s.name}: ${s.min} to ${s.max}, starts at ${s.start}.${s.rule ? ` ${s.rule}` : ''}`).join('\n');
    case 'endings': return rp.endings.map((e) => (e.secret && !secrets ? `[${e.rarity ?? 'R'}] ??? (a secret ending)` : `[${e.rarity ?? 'R'}] ${e.name}: ${conditionText(rp, e) || 'no condition'}.${e.epilogue ? ` ${e.epilogue}` : ''}${e.secret ? ' (secret from the player)' : ''}`)).join('\n');
  }
}
