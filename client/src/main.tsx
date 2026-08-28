import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { AuthProvider } from '@crystal/auth/react';
import { QueryClientProvider } from '@tanstack/react-query';
import '@crystal/ui/styles.css';
import './styles/app.css';
import './styles/exam.css';
import { queryClient } from './lib/queryClient';
import App from './App';

/**
 * Entry point.
 *
 * `basename` must equal `basePath` in crystal.app.json, and Vite's `base` must
 * match it too. All three drift together or the SPA mounts at a path where its
 * own assets do not resolve.
 */

const root = document.getElementById('root');
if (!root) throw new Error('#root is missing from index.html');

createRoot(root).render(
  <StrictMode>
    <BrowserRouter basename="/assessment-engine">
      <AuthProvider
        apiUrl={import.meta.env.VITE_API_URL ?? 'http://localhost:4000'}
        appKey="assessment-engine"
      >
        {/* Inside AuthProvider: every query needs the token, and a cache that
            outlived a user switch would serve one person's attempts to another. */}
        <QueryClientProvider client={queryClient}>
          <App />
        </QueryClientProvider>
      </AuthProvider>
    </BrowserRouter>
  </StrictMode>,
);
