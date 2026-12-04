import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './style.css';

// StrictMode on purpose: in development React mounts every component twice (effect, cleanup, effect).
// This is the situation that duplicates requests in real React apps.
createRoot(document.getElementById('root')!).render(
    <StrictMode>
        <App />
    </StrictMode>,
);
