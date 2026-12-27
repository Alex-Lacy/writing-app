import { useRef, useState, type ReactNode } from 'react';
import { conditionText, DEFAULT_LAYOUT, endingsPlayed, newRoleplay, statValues, turnsIn } from '../../context/roleplay';
import { applyStarter, beginGame, inventGame, inventPlayer, playEnding, updateRoleplay, type SetupBefore } from '../../features/roleplay';
import { STARTERS } from '../../features/roleplayStarters';
import { readPortrait } from '../../lib/attach';
import { uid } from '../../lib/id';
import { currentChat, save, saved, saveSettings, ui, updateChat, useStore } from '../../store/store';
import type { Player, Rarity, Roleplay, RpEnding, RpStat } from '../../types';
import { NumberInput } from '../NumberInput';
import { StatBars } from '../StatusCard';
import { useDraft } from '../useDraft';

const showError = (e: unknown) => {
  if ((e as Error).name !== 'AbortError') useStore.setState({ error: (e as Error).message });
};

/** Story panel → Roleplay: play the story as a game. */
export function RoleplayTab() {
  const chat = useStore((s) => currentChat(s));
  const started = useStore((s) => s.messages.length > 0);
  const busy = useStore((s) => !!s.streamingId || !!s.waiting);
  if (!chat) return null;
  const rp = chat.roleplay ?? { ...newRoleplay(), on: false };
  const set = (p: Partial<Roleplay>) => void updateRoleplay(p, chat.id);
  return (
    <div className="panel-body rp-panel">
      <label className="switch"><input type="checkbox" checked={rp.on} onChange={(e) => set({ on: e.target.checked })} /> <b>Roleplay mode</b></label>
      <p className="muted small">Plays the story as a game: you are one character, the AI runs everyone else. Replies end with a status block and actions to pick from.</p>
      {rp.on && (
        <>
          {started ? (
            <>
              <StatsSection rp={rp} set={set} />
              <EndingsSection rp={rp} set={set} />
              <Fold id="player" title="Your character" hint={rp.player.name}>
                <PlayerBasics key={chat.id} chatId={chat.id} p={rp.player} set={(player) => set({ player })} />
                <PlayerRest p={rp.player} set={(player) => set({ player })} />
              </Fold>
              <RepliesSection rp={rp} set={set} />
              <GameSetup key={chat.id} chatId={chat.id} world={rp.world} hasWorld started />
            </>
          ) : (
            <>
              <GameSetup key={chat.id} chatId={chat.id} world={rp.world} hasWorld={!!chat.writing.background.trim() || rp.stats.length > 0 || rp.endings.length > 0} started={false} />
              <div className="section rp-block">
                <b>Your character</b>
                <PlayerBasics key={chat.id} chatId={chat.id} p={rp.player} set={(player) => set({ player })} />
              </div>
              <Fold id="more" title="More" hint="looks, abilities, stats, endings, replies">
                <PlayerRest p={rp.player} set={(player) => set({ player })} />
                <StatsSection rp={rp} set={set} />
                <EndingsSection rp={rp} set={set} />
                <RepliesSection rp={rp} set={set} />
              </Fold>
            </>
          )}
          {!started && (
            <div className="rp-begin">
              {!rp.player.name.trim() && <p className="muted small">Your character has no name yet. Give them one above, or begin and be surprised.</p>}
              <button className="primary wide" disabled={busy} onClick={() => void beginGame()}>▶ Begin the game</button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

/** A section that remembers whether it was left open. */
function Fold({ id, title, hint, open = false, children }: { id: string; title: string; hint?: ReactNode; open?: boolean; children: ReactNode }) {
  const key = `ui:rp:${id}`;
  const was = saved(key);
  return (
    <details className="section rp-block" open={was ? was === '1' : open}>
      <summary onClick={(e) => save(key, (e.currentTarget.parentElement as HTMLDetailsElement).open ? '0' : '1')}><b>{title}</b> {hint && <span className="muted small">{hint}</span>}</summary>
      {children}
    </details>
  );
}

function GameSetup({ chatId, world, hasWorld, started }: { chatId: string; world?: string; hasWorld: boolean; started: boolean }) {
  const [idea, setIdea] = useDraft(`rp-idea:${chatId}`);
  const [working, setWorking] = useState(false);
  const [undo, setUndo] = useState<SetupBefore>();
  const run = async (make: () => Promise<SetupBefore | undefined>) => {
    if (hasWorld && !confirm('This replaces the Background, stats and endings of this story. Your character stays. Go on?')) return;
    setWorking(true);
    try {
      setUndo(await make());
    } catch (e) {
      showError(e);
    } finally {
      setWorking(false);
    }
  };
  return (
    <details className="section rp-block" open={!hasWorld && !started}>
      <summary><b>World</b> {world ? <>{world} <span className="muted small">open to change it</span></> : <span className="muted small">start from a ready-made game, or describe one</span>}</summary>
      <div className="rp-starters">
        {STARTERS.map((s) => (
          <button key={s.id} disabled={working} onClick={() => void run(() => applyStarter(chatId, s.id))}><b>{s.title}</b><span className="muted small">{s.blurb}</span></button>
        ))}
      </div>
      <textarea rows={3} aria-label="Your idea for a game" value={idea} onChange={(e) => setIdea(e.target.value)} placeholder="Or your own idea: I wake up as the villain's butler in a magic academy, and the story's plot has already started going wrong…" />
      <div className="row">
        <button disabled={!idea.trim() || working} onClick={() => void run(() => inventGame(chatId, idea))}>{working ? <><span className="spinner" /> Setting up, about a minute…</> : 'Set up this game'}</button>
        {undo && !working && <button className="ghost small" onClick={() => { void updateChat(undo, chatId); setUndo(undefined); }}>Undo the setup</button>}
      </div>
      <p className="muted small">Want to talk it through first? Ask the <button className="link small" onClick={() => ui.openHelper('helper-gm')}>Game master Helper</button>.</p>
      <p className="muted small">Fills in the Background (in Setup), stats, endings, the opening scene and any blanks in your character. All of it can be changed.</p>
    </details>
  );
}

const FIELDS: { key: Exclude<keyof Player, 'id' | 'picture'>; label: string; hint: string; long?: boolean }[] = [
  { key: 'name', label: 'Name', hint: 'Chad Magnum' },
  { key: 'gender', label: 'Gender', hint: '' },
  { key: 'age', label: 'Age', hint: '' },
  { key: 'role', label: 'Role', hint: '1st-year student, exiled knight…' },
  { key: 'look', label: 'Looks', hint: 'Build, hair, eyes, what they wear', long: true },
  { key: 'personality', label: 'Personality', hint: '', long: true },
  { key: 'past', label: 'Past', hint: 'Who they were, and how they came to this world', long: true },
  { key: 'abilities', label: 'Abilities', hint: 'Skills, magic, a cheat skill and its catch', long: true },
  { key: 'gear', label: 'Gear', hint: 'Holy sword (crownslayer longsword): anti-structure burst of magic', long: true },
];

const Line = ({ f, p, set }: { f: (typeof FIELDS)[number]; p: Player; set: (p: Player) => void }) => (
  <label className="rp-field"><span>{f.label}</span><input value={p[f.key] ?? ''} placeholder={f.hint} onChange={(e) => set({ ...p, [f.key]: e.target.value })} /></label>
);
const BASICS = FIELDS.filter((f) => f.key === 'name' || f.key === 'role');

/** Who you are, in the few fields a game needs to start. */
function PlayerBasics({ chatId, p, set }: { chatId: string; p: Player; set: (p: Player) => void }) {
  const players = useStore((s) => s.settings.players) ?? [];
  const [working, setWorking] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const invent = async () => {
    setWorking(true);
    try {
      await inventPlayer(chatId);
    } catch (e) {
      showError(e);
    } finally {
      setWorking(false);
    }
  };
  return (
    <>
      {players.length > 0 && (
        <div className="row">
          <select aria-label="Use a saved character" value="" onChange={(e) => { const x = players.find((y) => y.id === e.target.value); if (x) set({ ...x }); }}>
            <option value="">Use a saved character…</option>
            {players.map((x) => <option key={x.id} value={x.id}>{x.name || 'Unnamed'}</option>)}
          </select>
        </div>
      )}
      <div className="rp-who">
        <button className="rp-portrait" title="Pick a picture" aria-label="Pick a picture for your character" onClick={() => file.current?.click()}>{p.picture ? <img src={p.picture} alt="" /> : <span>＋<br />Picture</span>}</button>
        <input ref={file} type="file" accept="image/*" hidden onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) await readPortrait(f).then((picture) => set({ ...p, picture }), showError);
        }} />
        <div className="grow">
          {BASICS.map((f) => <Line key={f.key} f={f} p={p} set={set} />)}
          <button className="small" disabled={working} onClick={() => void invent()} title="Keeps what you wrote and makes up the rest of the character to fit the world">{working ? <><span className="spinner" /> Thinking…</> : p.name.trim() ? 'Fill in the blanks' : 'Surprise me'}</button>
        </div>
      </div>
      <p className="muted small">Not sure who to be? The <button className="link small" onClick={() => ui.openHelper('helper-character')}>Character maker Helper</button> works it out with you.</p>
    </>
  );
}

/** The rest of the sheet, and keeping the character for other stories. */
function PlayerRest({ p, set }: { p: Player; set: (p: Player) => void }) {
  const players = useStore((s) => s.settings.players) ?? [];
  const [kept, setKept] = useState(false);
  const inLibrary = players.some((x) => x.id === p.id);
  return (
    <>
      <div className="grid2">{FIELDS.filter((f) => !f.long && !BASICS.includes(f)).map((f) => <Line key={f.key} f={f} p={p} set={set} />)}</div>
      {FIELDS.filter((f) => f.long).map((f) => (
        <label key={f.key} className="field"><span>{f.label}</span><textarea rows={2} value={p[f.key] ?? ''} placeholder={f.hint} onChange={(e) => set({ ...p, [f.key]: e.target.value })} /></label>
      ))}
      <div className="row">
        <button className="small ghost" disabled={!p.name.trim()} title="Keep this character to use in other stories" onClick={() => {
          void saveSettings({ players: [...players.filter((x) => x.id !== p.id), p] });
          setKept(true);
          setTimeout(() => setKept(false), 1500);
        }}>{kept ? 'Saved' : inLibrary ? 'Update saved character' : 'Save character'}</button>
        {inLibrary && <button className="small ghost" onClick={() => confirm(`Remove ${p.name || 'this character'} from your saved characters? This story keeps its copy.`) && void saveSettings({ players: players.filter((x) => x.id !== p.id) })}>Remove from saved</button>}
        {p.picture && <button className="small ghost" onClick={() => set({ ...p, picture: undefined })}>Remove picture</button>}
      </div>
    </>
  );
}

const swap = <T extends { id: string }>(list: T[], next: T) => list.map((x) => (x.id === next.id ? next : x));

function StatsSection({ rp, set }: { rp: Roleplay; set: (p: Partial<Roleplay>) => void }) {
  const messages = useStore((s) => s.messages);
  const [open, setOpen] = useState<string>();
  const edit = (s: RpStat) => set({ stats: swap(rp.stats, s) });
  return (
    <Fold id="stats" title="Stats" hint={rp.stats.length ? `turn ${turnsIn(messages)}` : 'health, reputation, affection…'} open>
      {rp.stats.length > 0 && <StatBars stats={rp.stats} values={statValues(rp, messages)} />}
      {rp.stats.map((s) => (
        <div key={s.id} className="rp-item-edit">
          <button className="link" aria-expanded={open === s.id} onClick={() => setOpen(open === s.id ? undefined : s.id)}>{open === s.id ? '▾' : '▸'} {s.icon} {s.name || 'New stat'}</button>
          {open === s.id && (
            <>
              <div className="rp-stat-form">
                <label><span>Icon</span><input value={s.icon ?? ''} onChange={(e) => edit({ ...s, icon: e.target.value || undefined })} /></label>
                <label className="grow"><span>Name</span><input value={s.name} onChange={(e) => edit({ ...s, name: e.target.value })} /></label>
              </div>
              <div className="rp-stat-form">
                <label><span>Lowest</span><NumberInput step={1} fallback={0} value={s.min} onChange={(n) => edit({ ...s, min: n })} /></label>
                <label><span>Highest</span><NumberInput step={1} fallback={100} value={s.max} onChange={(n) => edit({ ...s, max: n })} /></label>
                <label><span>Starts at</span><NumberInput step={1} fallback={0} value={s.start} onChange={(n) => edit({ ...s, start: n })} /></label>
              </div>
              <label className="field"><span>What makes it rise or fall</span><textarea rows={2} value={s.rule ?? ''} onChange={(e) => edit({ ...s, rule: e.target.value })} /></label>
              <button className="small ghost danger" onClick={() => set({ stats: rp.stats.filter((x) => x.id !== s.id) })}>Delete stat</button>
            </>
          )}
        </div>
      ))}
      <button className="small ghost" onClick={() => { const s: RpStat = { id: uid(), name: '', min: 0, max: 100, start: 50 }; set({ stats: [...rp.stats, s] }); setOpen(s.id); }}>+ Add a stat</button>
    </Fold>
  );
}

const RARITIES: Rarity[] = ['N', 'R', 'SR', 'SSR'];

function EndingsSection({ rp, set }: { rp: Roleplay; set: (p: Partial<Roleplay>) => void }) {
  const messages = useStore((s) => s.messages);
  const busy = useStore((s) => !!s.streamingId || !!s.waiting);
  const [open, setOpen] = useState<string>();
  const played = endingsPlayed(messages);
  const edit = (e: RpEnding) => set({ endings: swap(rp.endings, e) });
  const nameOf = (e: RpEnding) => (e.secret && !played.has(e.id) ? '??? (secret)' : e.name || 'New ending');
  return (
    <Fold id="endings" title="Endings" hint={rp.endings.length ? `${rp.endings.filter((e) => played.has(e.id)).length} of ${rp.endings.length} played` : 'where the game can lead'} open>
      {rp.endings.length > 0 && (
        <div className="grid2">
          <label className="field"><span>Steer towards</span>
            <select value={rp.aim ?? ''} onChange={(e) => set({ aim: e.target.value || undefined })}>
              <option value="">Whatever my choices lead to</option>
              {rp.endings.map((e) => <option key={e.id} value={e.id}>{nameOf(e)}</option>)}
            </select>
          </label>
          <label className="field"><span>How hard</span>
            <select disabled={!rp.aim} value={rp.pull ?? 'steady'} onChange={(e) => set({ pull: e.target.value as Roleplay['pull'] })}>
              <option value="light">Light hints</option>
              <option value="steady">Steady</option>
              <option value="strong">Strong pull</option>
            </select>
          </label>
        </div>
      )}
      {rp.endings.map((e) => (
        <div key={e.id} className={`rp-item-edit rar-${e.rarity ?? 'R'}`}>
          <button className="link" aria-expanded={open === e.id} onClick={() => setOpen(open === e.id ? undefined : e.id)}>{open === e.id ? '▾' : '▸'} <span className="rp-rarity">{e.rarity ?? 'R'}</span> {nameOf(e)}{played.has(e.id) ? ' ✓' : ''}</button>
          {open !== e.id && !(e.secret && !played.has(e.id)) && <div className="muted small">{conditionText(rp, e) || 'No condition: play it yourself when you want it.'}</div>}
          {open === e.id && (
            <>
              <div className="rp-stat-form">
                <label className="grow"><span>Name</span><input value={e.name} onChange={(ev) => edit({ ...e, name: ev.target.value })} /></label>
                <label><span>Rarity</span><select value={e.rarity ?? 'R'} onChange={(ev) => edit({ ...e, rarity: ev.target.value as Rarity })}>{RARITIES.map((r) => <option key={r}>{r}</option>)}</select></label>
              </div>
              <label className="field"><span>What has to have happened (the AI judges it)</span><textarea rows={2} value={e.when ?? ''} onChange={(ev) => edit({ ...e, when: ev.target.value || undefined })} /></label>
              {(e.stats ?? []).map((c, i) => {
                const put = (x: typeof c) => edit({ ...e, stats: e.stats!.map((y, j) => (j === i ? x : y)) });
                return (
                  <div key={i} className="row">
                    <select aria-label="Stat" value={c.statId} onChange={(ev) => put({ ...c, statId: ev.target.value })}>{rp.stats.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
                    <select aria-label="Limit" value={c.op} onChange={(ev) => put({ ...c, op: ev.target.value as '>=' })}><option value=">=">at least</option><option value="<=">at most</option></select>
                    <NumberInput step={1} fallback={0} value={c.value} onChange={(value) => put({ ...c, value })} />
                    <button className="icon" title="Remove" onClick={() => edit({ ...e, stats: e.stats!.filter((_, j) => j !== i) })}>×</button>
                  </div>
                );
              })}
              {rp.stats.length > 0 && <button className="small ghost" onClick={() => edit({ ...e, stats: [...(e.stats ?? []), { statId: rp.stats[0].id, op: '>=', value: 50 }] })}>+ Stat limit</button>}
              <label className="rp-field"><span>Not before turn</span><input type="number" min={0} value={e.turn ?? ''} placeholder="any" onChange={(ev) => edit({ ...e, turn: Number(ev.target.value) > 0 ? Math.round(Number(ev.target.value)) : undefined })} /></label>
              <label className="field"><span>How it plays out</span><textarea rows={2} value={e.epilogue ?? ''} onChange={(ev) => edit({ ...e, epilogue: ev.target.value })} /></label>
              <label className="switch small"><input type="checkbox" checked={!!e.secret} onChange={(ev) => edit({ ...e, secret: ev.target.checked || undefined })} /> Keep it secret from me until it's played</label>
              <div className="row">
                <button className="small" disabled={busy || !messages.length || !e.name.trim()} onClick={() => void playEnding(e.id)} title="Write this ending now, whatever its conditions">Play it now</button>
                {rp.passed?.includes(e.id) && <button className="small ghost" onClick={() => set({ passed: rp.passed!.filter((x) => x !== e.id) })} title="You chose Keep playing when it came up">Offer it again</button>}
                <button className="small ghost danger" onClick={() => set({ endings: rp.endings.filter((x) => x.id !== e.id), aim: rp.aim === e.id ? undefined : rp.aim })}>Delete ending</button>
              </div>
            </>
          )}
        </div>
      ))}
      <button className="small ghost" onClick={() => { const e: RpEnding = { id: uid(), name: '', rarity: 'R' }; set({ endings: [...rp.endings, e] }); setOpen(e.id); }}>+ Add an ending</button>
    </Fold>
  );
}

function RepliesSection({ rp, set }: { rp: Roleplay; set: (p: Partial<Roleplay>) => void }) {
  return (
    <Fold id="replies" title="Replies" hint="status layout, actions, point of view, opening">
      <div className="grid2">
        <label className="field"><span>Suggested actions</span>
          <select value={rp.choices} onChange={(e) => set({ choices: Number(e.target.value) })}>{[0, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n || 'None'}</option>)}</select>
        </label>
        <label className="field"><span>Point of view</span>
          <select value={rp.pov ?? 'second'} onChange={(e) => set({ pov: e.target.value as Roleplay['pov'] })}>
            <option value="second">"You"</option>
            <option value="third">Third person</option>
            <option value="first">"I"</option>
          </select>
        </label>
      </div>
      <label className="field"><span>Opening scene</span><textarea rows={2} value={rp.opening ?? ''} onChange={(e) => set({ opening: e.target.value })} placeholder="Where and how the game begins. Leave empty to be surprised." /></label>
      <label className="switch small"><input type="checkbox" checked={rp.status} onChange={(e) => set({ status: e.target.checked })} /> End each reply with a status block</label>
      {rp.status && (
        <>
          <label className="field"><span>Status layout</span><textarea className="rp-layout" rows={12} value={rp.layout ?? DEFAULT_LAYOUT} onChange={(e) => set({ layout: e.target.value })} /></label>
          <p className="muted small">Text in {'{braces}'} tells the AI what to fill in; the rest is copied as it is. {'{turn}'} and {'{stats}'} are filled in by the app. A line with only — starts a new section.</p>
          {rp.layout !== undefined && <button className="small ghost" onClick={() => set({ layout: undefined })}>Back to the built-in layout</button>}
        </>
      )}
    </Fold>
  );
}
