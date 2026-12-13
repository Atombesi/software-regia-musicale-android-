import { Capacitor } from '@capacitor/core';
import { createRoot } from 'react-dom/client';
import AndroidPdfPanel from './components/AndroidPdfPanel';
import './index.css';

const root = document.getElementById('pdf-root')!;
createRoot(root).render(Capacitor.getPlatform() === 'android'
    ? <AndroidPdfPanel />
    : <p>Apri il prototipo nell’app Android.</p>);
