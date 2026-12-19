import { Component, type ReactNode } from 'react';
import { downloadBackup } from '../db/db';

/**
 * If a screen fails to draw, the whole page would go blank with no way back to the stories.
 * This shows what happened instead, with a reload and a way to save a backup first (the stories
 * themselves are in storage and aren't touched by the failure).
 */
export class ErrorBoundary extends Component<{ children: ReactNode }, { error?: Error; note?: string }> {
  state: { error?: Error; note?: string } = {};
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  componentDidCatch(error: Error) {
    console.error('Writing Studio failed to draw', error);
  }
  render() {
    const { error, note } = this.state;
    if (!error) return this.props.children;
    const backup = () => downloadBackup().then(() => this.setState({ note: 'Backup saved.' }), (e: Error) => this.setState({ note: `Couldn't make a backup: ${e.message}` }));
    return (
      <div className="fatal" role="alert">
        <h2>Something went wrong</h2>
        <p>Writing Studio hit an error and couldn't show this screen. Your stories are still saved on this device. Reloading usually fixes it.</p>
        <div className="row">
          <button className="primary" onClick={() => location.reload()}>Reload</button>
          <button onClick={() => void backup()}>Save a backup first</button>
        </div>
        {note && <p className="small">{note}</p>}
        <details>
          <summary className="muted small">What went wrong</summary>
          <pre className="small">{String(error.stack || error.message || error)}</pre>
        </details>
      </div>
    );
  }
}
