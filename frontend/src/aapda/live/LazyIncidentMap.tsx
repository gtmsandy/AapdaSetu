import { lazy } from 'react';
import { loadCesium } from './load-cesium';

/** IncidentMap, fetched together with the 3D engine the first time a map is shown. */
export const IncidentMap = lazy(() =>
  loadCesium()
    .then(() => import('./IncidentMap'))
    .then((m) => ({ default: m.IncidentMap }))
);
