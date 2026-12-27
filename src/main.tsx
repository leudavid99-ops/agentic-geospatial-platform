import '@fontsource/barlow/400.css';
import '@fontsource/barlow/500.css';
import '@fontsource/barlow/600.css';
import '@fontsource/jetbrains-mono/400.css';
import 'maplibre-gl/dist/maplibre-gl.css';
import './index.css';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { initWorkspace } from './store/workspace.ts';

await initWorkspace();
createRoot(document.getElementById('root')!).render(<App />);
