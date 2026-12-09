// What Proofread is doing right now (waiting, thinking, writing) with its thinking as it streams,
// and the thinking of the last check afterwards, so a slow check doesn't look stuck.
import { useEffect, useState } from 'react';
import { useProofLive, type ProofLive } from '../features/proofread';

const words = (chars: number) => Math.round(chars / 5.5).toLocaleString();

function phaseText(l: ProofLive): string {
  switch (l.phase) {
    case 'queued': return 'Waiting its turn (the story reply and other jobs go first)';
    case 'sent': return 'Sent; waiting for the model to start';
    case 'busy': return 'Your plan is busy with another request; trying again shortly';
    case 'thinking': return `Thinking it through (~${words(l.thoughts.length)} words)`;
    case 'writing': return 'Writing up what it found';
  }
}

/** The live line for a check: for one message (messageId), or whichever is running in a chat. */
export function ProofProgress({ chatId, messageId }: { chatId: string; messageId?: string }) {
  const live = useProofLive((s) => (s.live?.chatId === chatId && (!messageId || s.live.messageId === messageId) ? s.live : undefined));
  const [now, setNow] = useState(() => Date.now());
  const running = !!live;
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [running]);
  if (!live) return null;
  const secs = Math.max(0, Math.floor((now - live.startedAt) / 1000));
  return (
    <div className="proof-progress">
      <p className="muted small">
        <span className="spinner" /> {live.step ? `Checking ${live.step}: ` : ''}{phaseText(live)} · {Math.floor(secs / 60)}:{String(secs % 60).padStart(2, '0')}
      </p>
      {live.thoughts && (
        <details className="reasoning">
          <summary>Its thinking so far (~{words(live.thoughts.length)} words)</summary>
          <div className="reasoning-body">{live.thoughts}</div>
        </details>
      )}
    </div>
  );
}

/** The last check's thinking, folded away, while nothing is running. */
export function LastProofThinking({ chatId, messageId }: { chatId: string; messageId?: string }) {
  const last = useProofLive((s) => (!s.live && s.last?.chatId === chatId && (!messageId || s.last.messageId === messageId) ? s.last : undefined));
  if (!last) return null;
  return (
    <details className="reasoning">
      <summary>Its thinking on the last check (~{words(last.thoughts.length)} words{last.cards ? `, ${last.cards} fix${last.cards === 1 ? '' : 'es'}` : ''})</summary>
      <div className="reasoning-body">{last.thoughts}</div>
    </details>
  );
}
