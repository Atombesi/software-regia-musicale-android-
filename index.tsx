
import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App'; // UPDATED: Point to the new App structure
import './index.css';

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error("Could not find root element to mount to");
}

const root = ReactDOM.createRoot(rootElement);
root.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);

if (window.location.hash === '#atz-path-diagnostics') {
  void import('./utils/atzPathDiagnostics').catch(error => console.error('Unable to start ATZ diagnostics', error));
}
