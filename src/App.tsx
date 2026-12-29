import { useEffect, useState, useSyncExternalStore } from 'react';
import { ChatView } from './components/ChatView';
import { ContextModal } from './components/ContextModal';
import { HelperWindow } from './components/HelperWindow';
import { RetconModal } from './components/RetconModal';
import { SettingsModal } from './components/SettingsModal';
import { LibraryModal } from './components/LibraryModal';
import { CompileModal } from './components/CompileModal';
import { SyncModal } from './components/SyncModal';
import { ImportStoryModal } from './components/ImportStoryModal';
import { PairListener } from './components/PairListener';
import { UpdateBanner } from './components/UpdateBanner';
import { Sidebar } from './components/Sidebar';
import { StoryPanel } from './components/panel/StoryPanel';
import './features/updates';
import './features/outline';
import './features/roleplay';
import './features/summary';
import './features/filter/filter';
import { TopBar } from './components/TopBar';
import { restoreExtract } from './features/extract';
import { restorePrep } from './features/importStory';
import { init, letGo, room, ui, useStore } from './store/store';
import { PHONE } from './lib/room';
import { claimTab, takeOver, useTab } from './lib/oneTab';

const onResize = (f: () => void) => { addEventListener('resize', f); return () => removeEventListener('resize', f); };

export default function App() {
  const ready = useStore((s) => s.ready);
  const panel = useStore((s) => s.panel);
  const settingsOpen = useStore((s) => s.settingsOpen);
  const contextOpen = useStore((s) => s.contextOpen);
  const libraryOpen = useStore((s) => s.libraryOpen);
  const compileOpen = useStore((s) => s.compileOpen);
  const syncOpen = useStore((s) => s.syncOpen);
  const importOpen = useStore((s) => s.importOpen);
  const helperPopped = useStore((s) => s.helperPopped);
  const retconOpen = useStore((s) => s.retconOpen);
  const theme = useStore((s) => s.settings.theme);

  // Storage that won't open (private browsing, a full disk, a blocked upgrade) must not leave
  // "Loading…" on screen for ever with no word on why.
  const [failed, setFailed] = useState<string>();
  const start = (again = false) => void init(again).catch((e: Error) => setFailed(e?.message || String(e)));
  // Nothing is read or written until this is the only tab in use.
  const tab = useTab();
  useEffect(() => claimTab(letGo), []);
  useEffect(() => { if (tab === 'here') start(); }, [tab]);
  // Work cut short by closing the app: Codex extraction results, and a catch-up to continue.
  useEffect(() => {
    if (!ready) return;
    void restoreExtract();
    void restorePrep().then((open) => open && ui.openImport(true));
  }, [ready]);
  const settings = useStore((s) => s.settings);
  useEffect(() => {
    const apply = () => {
      document.documentElement.dataset.theme = theme === 'system' ? (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark') : theme;
    };
    apply();
    if (theme !== 'system') return;
    const mq = matchMedia('(prefers-color-scheme: light)');
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, [theme]);
  useEffect(() => {
    const st = document.documentElement.style;
    const fonts = { serif: 'var(--serif)', sans: 'var(--sans)', mono: 'ui-monospace, Menlo, Consolas, monospace' };
    st.setProperty('--story-size', `${settings.storyFontSize ?? 17}px`);
    st.setProperty('--story-font', fonts[settings.storyFont ?? 'serif']);
    st.setProperty('--story-lh', String(settings.storyLineHeight ?? 1.65));
    st.setProperty('--story-width', `${settings.storyWidth ?? 820}px`);
    st.setProperty('--ui-size', `${settings.uiFontSize ?? 15}px`);
  }, [settings.storyFontSize, settings.storyFont, settings.storyLineHeight, settings.storyWidth, settings.uiFontSize]);

  const focus = useStore((s) => s.focus);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (useStore.getState().focus) ui.setFocus(false);
      else if (useStore.getState().sidebarOpen) useStore.setState({ sidebarOpen: false });
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, []);
  const width = useSyncExternalStore(onResize, () => window.innerWidth);
  const folded = useStore((s) => room(s, width).folded);
  const slim = useStore((s) => room(s, width).slim);
  // A list opened over the story doesn't stay open once it has its own column again, or none.
  useEffect(() => { if (!folded && width > PHONE) useStore.setState({ sidebarOpen: false }); }, [folded, width]);
  if (tab === 'elsewhere' || tab === 'taking')
    return (
      <div className="fatal" role="alert">
        <h2>Writing Studio is open in another tab</h2>
        <p>It works in one tab or window at a time, so two copies can't overwrite each other's changes.</p>
        <p className="muted">Close the other one and this one opens by itself, or carry on here. A reply being written there stops, and what it has so far is kept.</p>
        <div className="row"><button className="primary" disabled={tab === 'taking'} onClick={() => void takeOver()}>{tab === 'taking' ? 'Saving in the other tab…' : 'Use it here'}</button></div>
      </div>
    );
  if (!ready && failed)
    return (
      <div className="fatal" role="alert">
        <h2>Couldn't open your stories</h2>
        <p>Writing Studio couldn't open its storage in this browser, so it can't show your stories. Nothing has been deleted.</p>
        <p className="muted">This usually means the browser is in private mode, the device is out of space, or another tab is running an older version of the app (close the other tabs).</p>
        <p className="muted small">The browser said: {failed}</p>
        <div className="row"><button className="primary" onClick={() => { setFailed(undefined); start(true); }}>Try again</button></div>
      </div>
    );
  if (!ready) return <div className="loading">Loading…</div>;
  return (
    <div className={`app${focus ? ' focus' : ''}${settings.sidebarHidden ? ' no-sidebar' : ''}${folded ? ' folded-list' : ''}${slim ? ' slim' : ''}`}>
      <Sidebar />
      <main className="main">
        <TopBar />
        <ChatView />
      </main>
      {panel !== 'none' && !focus && <StoryPanel />}
      {focus && <button className="focus-exit" onClick={() => ui.setFocus(false)} title="Leave full-screen reading (Esc)">⤡</button>}
      {helperPopped && !focus && <HelperWindow />}
      {retconOpen && <RetconModal key={retconOpen.fromId ?? 'all'} />}
      {contextOpen && <ContextModal />}
      {settingsOpen && <SettingsModal />}
      {libraryOpen && <LibraryModal />}
      {compileOpen && <CompileModal />}
      {syncOpen && <SyncModal />}
      {importOpen && <ImportStoryModal />}
      <PairListener />
      <UpdateBanner />
    </div>
  );
}
