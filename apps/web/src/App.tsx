import { QueryClientProvider } from '@tanstack/react-query';
import { useState } from 'react';
import { BrowserRouter, Link, Navigate, Route, Routes } from 'react-router';
import { Intro } from './intro/Intro';
import { queryClient } from './lib/queries';
import { loadSaved } from './live/saved';
import { useAuth } from './stores/auth';
import { AdminPage } from './pages/AdminPage';
import { AuthPage } from './pages/AuthPage';
import { DemoAdminPage } from './pages/DemoAdminPage';
import { MatchPage } from './pages/MatchPage';

function NotFound() {
  return (
    <main className="mx-auto max-w-md p-6 pt-16 text-center">
      <h1 className="score text-4xl font-bold">That page is not here</h1>
      <p className="mt-2 text-muted">The match is still on, though.</p>
      <Link to="/" className="btn btn-main mt-6">
        Go to the live match
      </Link>
    </main>
  );
}

/** Login comes first. Without a connection nobody can log in, so the saved match opens instead. */
function Home() {
  const allowed = useAuth((s) => s.user !== null || s.guest);
  const [offline] = useState(() => !navigator.onLine && loadSaved() !== null);
  return allowed || offline ? <MatchPage /> : <Navigate to="/login" replace />;
}

export function AppRoutes() {
  return (
    <Routes>
      <Route path="/" element={<Home />} />
      <Route path="/login" element={<AuthPage key="login" mode="login" />} />
      <Route path="/signup" element={<AuthPage key="signup" mode="signup" />} />
      <Route path="/admin" element={<AdminPage />} />
      <Route path="/demo/admin" element={<DemoAdminPage />} />
      <Route path="*" element={<NotFound />} />
    </Routes>
  );
}

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <Intro>
        <BrowserRouter>
          <AppRoutes />
        </BrowserRouter>
      </Intro>
    </QueryClientProvider>
  );
}
