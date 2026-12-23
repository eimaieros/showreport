import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { socketFeed } from './socket.ts';
import './style.css';

createRoot(document.getElementById('root')!).render(<App feed={socketFeed(location.href)} />);
