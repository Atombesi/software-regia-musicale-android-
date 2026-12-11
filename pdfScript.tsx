/// <reference types="vite/client" />
import { createRoot } from 'react-dom/client';
import PdfScriptPanel from './components/PdfScriptPanel';
import './index.css';

if (window.location.protocol === 'atz-pdf:') {
    createRoot(document.getElementById('pdf-root')!).render(<PdfScriptPanel />);
}
