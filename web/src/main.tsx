import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { captureEnrollToken } from './lib/enroll';
import { watchSystemTheme } from './lib/theme';
import './styles.css';

captureEnrollToken();
watchSystemTheme();

// iOS does not shrink the page when the keyboard opens: follow the visible area instead.
const viewport = window.visualViewport;
if (viewport) {
  const fit = () => {
    if (viewport.scale === 1) document.documentElement.style.setProperty('--app-height', `${viewport.height}px`);
  };
  viewport.addEventListener('resize', fit);
  fit();
}

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
