import { useDeferredValue, useMemo } from 'react';
import { findModel, selectChat, replyReserve, saveSettings, previewFor, contextLimitFor, currentChat, modelLabel, ui, updateChat, useStore } from '../store/store';
import { isPayg, priceLabel, priceOf } from '../providers/billing';
import { SUMMARY_TRIGGER } from '../features/summary';
import { stopJob } from '../ai/jobs';

/** Opens a Helper's conversation, switching story first if it belongs to another. */
async function openHelperAt(at: { chatId: string; helperId: string }) {
  if (useStore.getState().currentChatId !== at.chatId) await selectChat(at.chatId);
  ui.openHelper(at.helperId);
}

export function TopBar() {
  const chat = useStore((s) => currentChat(s));
  const models = useStore((s) => s.models);
  const providers = useStore((s) => s.providers);
  const defaultKey = useStore((s) => s.settings.defaultModelKey);
  const messages = useStore((s) => s.messages);
  const streaming = useStore((s) => !!s.streamingId);
  const panel = useStore((s) => s.panel);
  const limit = useStore((s) => contextLimitFor(currentChat(s), s));
  const jobs = useStore((s) => s.jobs);
  const helperLive = useStore((s) => s.helperLive);
  const helperDone = useStore((s) => s.helperDone);
  const pending = useStore((s) => s.suggestions.filter((x) => x.chatId === s.currentChatId && x.status === 'pending').length);

  // Deferred: typing in Setup shouldn't wait for a context rebuild on every key.
  const lazyChat = useDeferredValue(chat);
  const stats = useMemo(() => (lazyChat && !streaming ? previewFor(lazyChat, messages) : undefined), [lazyChat, messages, streaming, limit]); // eslint-disable-line react-hooks/exhaustive-deps
  const used = stats ? stats.tokens.total : 0;
  const pct = Math.min(100, Math.round((used / Math.max(1, limit)) * 100));
  const sorted = [...models].sort((a, b) => modelLabel(a).localeCompare(modelLabel(b)));
  /** Paying per token, each model shows its price per million tokens. */
  const priceTag = (m: (typeof models)[number]) => {
    const price = isPayg(providers.find((p) => p.id === m.providerId)) ? priceOf(m) : undefined;
    return price ? ` (${priceLabel(price)})` : '';
  };
  // The same point at which Auto-summary steps in.
  const dropped = stats?.droppedIds.length ?? 0;
  const share = stats ? stats.tokens.total / Math.max(1, stats.tokens.budget) : 0;
  const warn = dropped > 0 || share > SUMMARY_TRIGGER;
  const value = (findModel(chat?.modelKey, models) ?? findModel(defaultKey, models))?.key ?? '';
  const model = models.find((m) => m.key === value);
  const modelName = model ? modelLabel(model) + priceTag(model) : 'Choose a model…';

  return (
    <header className="topbar">
      <button className="icon menu" onClick={() => ui.toggleSidebar()} title="Show or hide the story list">☰</button>
      {/* The picker lies over both lines, so one tap anywhere on them opens it. */}
      <div className="story-head">
        <span className="story-title" title={chat?.title}>{chat?.title || 'New story'}</span>
        <span className="model-name" aria-hidden="true"><span>{modelName}</span> ▾</span>
        <select
          className="model-picker"
          aria-label="Model"
          title={`Model: ${modelName}. Choose another.`}
          value={models.some((m) => m.key === value) ? value : ''}
          onChange={(e) => {
            if (e.target.value === '__manage') return ui.openSettings(true, 'models');
            if (chat) updateChat({ modelKey: e.target.value });
            else saveSettings({ defaultModelKey: e.target.value });
          }}
        >
          {!models.some((m) => m.key === value) && <option value="">Choose a model…</option>}
          {sorted.map((m) => (
            <option key={m.key} value={m.key}>{modelLabel(m)}{priceTag(m)}</option>
          ))}
          <option value="__manage">＋ Add / manage models…</option>
        </select>
      </div>
      <div className="spacer" />
      {chat && (
        <button
          className={`meter${warn ? ' warn' : ''}`}
          title={`~${used.toLocaleString()} prompt tokens + ${replyReserve(chat)} kept for the reply, of ${limit.toLocaleString()}${dropped ? `. ${dropped} older messages don't fit.` : ''}. Click to see what gets sent.`}
          onClick={() => ui.openContext(true)}
        >
          <span className="meter-bar"><span style={{ width: `${pct}%` }} /></span>
          {warn && <span>⚠</span>}
          <span className="meter-words">{dropped ? 'Full' : warn ? `${Math.round(share * 100)}% full` : `${(used / 1000).toFixed(1)}k/${Math.round(limit / 1000)}k`}</span>
        </button>
      )}
      {(jobs.length > 0 || helperLive || helperDone) && (
        <div className="topbar-jobs">
          {jobs.length > 0 && <span className={`jobs muted small${helperLive ? ' link' : ''}`} title={jobs.map((j) => j.label).join(', ')} onClick={helperLive ? () => openHelperAt(helperLive) : undefined}>⟳ {jobs[0].label}…</span>}
          {jobs.length > 0 && <button className="icon small job-stop" onClick={() => stopJob(jobs[0].id)} title={`Stop: ${jobs[0].label}`} aria-label="Stop this job">■</button>}
          {helperLive && !jobs.length && <button className="jobs small ghost" onClick={() => openHelperAt(helperLive)}>{helperLive.error ? '⚠ Helper failed' : '⟳ Helper is waiting…'}</button>}
          {helperDone && !helperLive && <button className="jobs small ghost done" onClick={() => openHelperAt(helperDone)} title="Open the Helper's reply">● Helper replied</button>}
        </div>
      )}
      <button className="icon" onClick={() => ui.setFocus(true)} title="Full-screen reading: hide everything but the story (Esc to leave)">⤢</button>
      {chat && (
        <button className={`icon panel-btn${panel === 'chat-settings' ? ' active' : ''}`} onClick={() => ui.toggleStoryPanel()} title={`Story panel: setup, Codex, Helper, suggestions${pending ? ` (${pending} suggestion${pending === 1 ? '' : 's'} to review)` : ''}`}>
          ▤{pending > 0 && <span className="badge">{pending}</span>}
        </button>
      )}
    </header>
  );
}
