import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App';
import { ErrorBoundary } from './components/ErrorBoundary';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);

// Ask the browser to keep our data (stories live only on this device). Chrome, Edge and Safari
// decide by themselves, with no prompt, from how much the site is used, so asking on every start
// lets it be granted once that's enough. Firefox shows a permission prompt, which would be odd on
// a first visit: there only once installed. Settings, Data has a button too.
if (matchMedia('(display-mode: standalone)').matches || !/Firefox\//.test(navigator.userAgent)) void navigator.storage?.persist?.().catch(() => {});

// Offline install (not for the dev server or the single-file build opened from disk).
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost') && !import.meta.env.DEV) {
  const register = () => void navigator.serviceWorker.register('./sw.js').catch((e) => console.warn('Offline support unavailable', e));
  if (document.readyState === 'complete') register();
  else addEventListener('load', register);
}
