import './polyfills';
import '@solana/wallet-adapter-react-ui/styles.css'; // without this, the wallet menu renders as a bare bullet list
import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
