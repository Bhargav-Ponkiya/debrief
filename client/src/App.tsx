import { lazy, Suspense, useEffect } from 'react';
import { Link, Route, Routes, useLocation } from 'react-router';
import { Layout } from './components/Layout';
import { Home } from './pages/Home';
import { ServerContext, useServerState } from './lib/useServer';

// The call screen pulls in WebRTC code; load it only when needed.
const CallPage = lazy(() => import('./pages/CallPage').then((m) => ({ default: m.CallPage })));
const RecordedCallPage = lazy(() => import('./pages/RecordedCallPage').then((m) => ({ default: m.RecordedCallPage })));
const ResultPage = lazy(() => import('./pages/ResultPage').then((m) => ({ default: m.ResultPage })));
const HistoryPage = lazy(() => import('./pages/HistoryPage').then((m) => ({ default: m.HistoryPage })));
const SetupPage = lazy(() => import('./pages/SetupPage').then((m) => ({ default: m.SetupPage })));
const WorkspacePage = lazy(() => import('./pages/WorkspacePage').then((m) => ({ default: m.WorkspacePage })));
const ImprovePage = lazy(() => import('./pages/ImprovePage').then((m) => ({ default: m.ImprovePage })));
const HowItWorks = lazy(() => import('./pages/HowItWorks').then((m) => ({ default: m.HowItWorks })));

function NotFound() {
  return (
    <div className="mx-auto max-w-lg px-4 py-24 text-center">
      <p className="eyebrow">404</p>
      <h1 className="mt-2 text-2xl font-semibold">This page doesn’t exist</h1>
      <Link to="/" className="btn btn-primary mt-6">
        Go home
      </Link>
    </div>
  );
}

function ScrollToTop() {
  const { pathname, hash } = useLocation();
  useEffect(() => {
    if (hash.startsWith('#key=')) return; // a private workspace link, not a place on the page
    if (hash) document.getElementById(hash.slice(1))?.scrollIntoView();
    else window.scrollTo(0, 0);
  }, [pathname, hash]);
  return null;
}

export function App() {
  const server = useServerState();
  useEffect(() => {
    document.title = 'Debrief — voice support that answers from your documents';
  }, []);
  return (
    <ServerContext.Provider value={server}>
      <ScrollToTop />
      <Suspense fallback={<div className="min-h-dvh" />}>
        <Routes>
          <Route element={<Layout />}>
            <Route index element={<Home />} />
            <Route path="call" element={<CallPage />} />
            <Route path="recorded-call" element={<RecordedCallPage />} />
            <Route path="calls/:callId" element={<ResultPage />} />
            <Route path="setup" element={<SetupPage />} />
            <Route path="w/:workspaceId" element={<WorkspacePage />} />
            <Route path="w/:workspaceId/improve" element={<ImprovePage />} />
            <Route path="w/:workspaceId/call" element={<CallPage />} />
            <Route path="w/:workspaceId/calls/:callId" element={<ResultPage />} />
            <Route path="history" element={<HistoryPage />} />
            <Route path="how-it-works" element={<HowItWorks />} />
            <Route path="*" element={<NotFound />} />
          </Route>
        </Routes>
      </Suspense>
    </ServerContext.Provider>
  );
}
