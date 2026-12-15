import { Suspense, lazy } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { JoinPage } from './aapda/pages/JoinPage';
import { LandingPage } from './aapda/pages/LandingPage';

// The join and landing pages ship in the first download; everything heavier is fetched
// when it is opened, so a phone on a weak network reaches the join form quickly.
const OwnerPage = lazy(() => import('./aapda/pages/OwnerPage').then((m) => ({ default: m.OwnerPage })));
const IncidentPage = lazy(() => import('./aapda/pages/IncidentPage').then((m) => ({ default: m.IncidentPage })));
const ReviewPage = lazy(() => import('./aapda/pages/ReviewPage').then((m) => ({ default: m.ReviewPage })));
const CockpitPage = lazy(() => import('./pages/CockpitPage').then((m) => ({ default: m.CockpitPage })));

const Loading = () => (
  <p className="as-muted" role="status" style={{ padding: 24 }}>
    Loading…
  </p>
);

export function App() {
  return (
    <BrowserRouter>
      <Suspense fallback={<Loading />}>
        <Routes>
          <Route path="/" element={<LandingPage />} />
          <Route path="/owner" element={<OwnerPage />} />
          <Route path="/join/:token" element={<JoinPage />} />
          <Route path="/i/:id" element={<IncidentPage />} />
          <Route path="/review/:id" element={<ReviewPage />} />
          {/* The starter's operator cockpit, unchanged. */}
          <Route path="/cockpit" element={<CockpitPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Suspense>
    </BrowserRouter>
  );
}
