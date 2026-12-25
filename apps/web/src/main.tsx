import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource/teko/latin-500.css';
import '@fontsource/teko/latin-600.css';
import '@fontsource/hind/latin-400.css';
import '@fontsource/hind/latin-600.css';
import '@fontsource/hind/devanagari-400.css';
import '@fontsource/hind/devanagari-600.css';
import { App } from './App';
import './index.css';

const root = document.getElementById('root');
if (root === null) throw new Error('Missing #root element');

// Opens the app without a connection. Development stays uncached so changes show at once.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  void navigator.serviceWorker.register('/sw.js').catch(() => undefined);
}

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
