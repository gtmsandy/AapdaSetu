/** Map metadata with no Cesium dependency, so pages can use it before the 3D engine loads. */
import type { AnnotationDTO, LonLat } from '@cockpit/protocol';
import type { Freshness } from './freshness';

export type Layer = 'drones' | 'people' | 'units' | 'reports' | 'requests' | 'hazards' | 'markers' | 'staging' | 'shapes' | 'search' | 'boundary';
export const LAYERS: { id: Layer; label: string }[] = [
  { id: 'drones', label: 'Drones' },
  { id: 'people', label: 'People' },
  { id: 'units', label: 'Responder units' },
  { id: 'reports', label: 'Field reports' },
  { id: 'requests', label: 'View requests' },
  { id: 'hazards', label: 'Hazards' },
  { id: 'markers', label: 'Markers' },
  { id: 'staging', label: 'Staging' },
  { id: 'shapes', label: 'Lines & areas' },
  { id: 'search', label: 'Search areas' },
  { id: 'boundary', label: 'Boundary' },
];
export const layerOf = (kind: AnnotationDTO['kind']): Layer =>
  kind === 'unit' ? 'units' : kind === 'hazard' ? 'hazards' : kind === 'marker' ? 'markers' : kind === 'staging' ? 'staging' : kind === 'search_area' ? 'search' : kind === 'boundary' ? 'boundary' : 'shapes';

export interface Draft {
  kind: AnnotationDTO['kind'];
  points: LonLat[];
  /** Circle: second click sets the radius. */
  radiusM?: number;
}

export interface RenderedItem {
  id: string;
  kind: string;
  label: string;
  lat: number;
  lon: number;
  state?: Freshness;
}


export const KIND_GLYPH: Record<AnnotationDTO['kind'], string> = {
  marker: '●',
  hazard: '⚠',
  staging: '✚',
  circle: '◯',
  line: '━',
  polygon: '▱',
  search_area: '⌕',
  boundary: '▢',
  unit: '◉',
};
