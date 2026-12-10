import React from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App.jsx';
import '@fontsource-variable/unbounded';
import '@fontsource-variable/onest';
import '@fontsource/jetbrains-mono/500.css';
import './styles.css';

try {
  const t = localStorage.getItem('tf-theme');
  if (t) document.documentElement.dataset.theme = t;
} catch { /* без сохранённой темы */ }

createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </React.StrictMode>,
);

// подсветка под курсором для карточек и плиток
document.addEventListener('pointermove', (e) => {
  const el = e.target instanceof Element ? e.target.closest('.card, .tile, .tcard') : null;
  if (!el) return;
  const r = el.getBoundingClientRect();
  el.style.setProperty('--mx', `${e.clientX - r.left}px`);
  el.style.setProperty('--my', `${e.clientY - r.top}px`);
}, { passive: true });
