import React from 'react';
import ReactDOM from 'react-dom/client';
import '@app/styles.css';
import { App } from '@app/App';
import { QuickCaptureApp } from '@app/QuickCaptureApp';
import { isQuickCaptureWindowUrl } from '@features/desktop';

const isQuickCapture = isQuickCaptureWindowUrl();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>{isQuickCapture ? <QuickCaptureApp /> : <App />}</React.StrictMode>,
);
