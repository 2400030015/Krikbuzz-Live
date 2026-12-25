import { QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter, Link, Route, Routes } from 'react-router';
import { queryClient } from './lib/queries';
import { AuthPage } from './pages/AuthPage';
import { MatchPage } from './pages/MatchPage';

function NotFound() {
  return (
    <main className="mx-auto max-w-md p-6 pt-16 text-center">
      <h1 className="score text-4xl font-bold">That page is not here</h1>
      <p className="mt-2 text-muted">The match is still on, though.</p>
      <Link to="/" className="btn mt-6 bg-text text-bg">
        Go to the live match
      </Link>
    </main>
  );
}

export function AppRoutes() {
  return (
    <Routes>
      <Route path="/" element={<MatchPage />} />
      <Route path="/login" element={<AuthPage key="login" mode="login" />} />
      <Route path="/signup" element={<AuthPage key="signup" mode="signup" />} />
      <Route path="*" element={<NotFound />} />
    </Routes>
  );
}

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <AppRoutes />
      </BrowserRouter>
    </QueryClientProvider>
  );
}
