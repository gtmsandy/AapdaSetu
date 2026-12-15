/**
 * The shared map (FR-2.2–2.4, FR-4.3). Cesium in 2D, same engine and tiles as the
 * starter cockpit. Entities are synced from props; nothing here is a source of truth.
 *
 * Testability and accessibility: after every sync the rendered entity positions are
 * read back from Cesium and reported through onRendered, which the page lists as
 * text ("Map items"), so the map has a non-visual equivalent and tests can compare
 * what is drawn against the simulator.
 */
import { useEffect, useRef } from 'react';
import * as Cesium from 'cesium';
import 'cesium/Build/Cesium/Widgets/widgets.css';
import type { AnnotationDTO, IncidentDTO, LonLat, ObservationDTO, ViewRequestDTO } from '@cockpit/protocol';
import { config } from '../../config';
import type { Freshness } from './freshness';
import { unitText } from './units';
import type { DroneView, PersonView } from './derive';

export { LAYERS, layerOf, KIND_GLYPH, type Layer, type Draft, type RenderedItem } from './map-meta';
import { layerOf, KIND_GLYPH, type Layer, type Draft, type RenderedItem } from './map-meta';

// Theme tokens live on .as-app (light/dark), so read them from the map's own element.
let tokenSource: Element = document.documentElement;
const css = (v: string, a = 1) => {
  const c = getComputedStyle(tokenSource).getPropertyValue(v).trim() || '20 23 28';
  const [r, g, b] = c.split(/\s+/).map(Number);
  return new Cesium.Color(r / 255, g / 255, b / 255, a);
};
const C = () => ({
  ink: css('--ink'),
  paper: css('--paper'),
  ultramarine: css('--ultramarine'),
  ochre: css('--ochre'),
  magenta: css('--magenta'),
  moss: css('--moss'),
  rust: css('--rust'),
  slate: css('--slate'),
});

const fColor = (s: Freshness, live: Cesium.Color, c: ReturnType<typeof C>) => (s === 'LIVE' ? live : s === 'DELAYED' ? c.ochre : c.slate);

type Side = 'above' | 'right' | 'below';
const label = (text: string, c: ReturnType<typeof C>, side: Side = 'above') =>
  new Cesium.LabelGraphics({
    text,
    font: '600 12px "IBM Plex Mono", monospace',
    fillColor: c.ink,
    showBackground: true,
    backgroundColor: c.paper.withAlpha(0.92),
    backgroundPadding: new Cesium.Cartesian2(5, 3),
    // Drones and people label to the side so they never cover the incident pin or each other's dots.
    pixelOffset: side === 'right' ? new Cesium.Cartesian2(14, 0) : side === 'below' ? new Cesium.Cartesian2(0, 14) : new Cesium.Cartesian2(0, -14),
    horizontalOrigin: side === 'right' ? Cesium.HorizontalOrigin.LEFT : Cesium.HorizontalOrigin.CENTER,
    verticalOrigin: side === 'right' ? Cesium.VerticalOrigin.CENTER : side === 'below' ? Cesium.VerticalOrigin.TOP : Cesium.VerticalOrigin.BOTTOM,
    disableDepthTestDistance: Number.POSITIVE_INFINITY,
  });

const M_PER_DEG = 111_320;
/** Approximate camera view cone: 60° wide, length grows with height. Labelled approximate in the legend. */
function cone(lat: number, lon: number, headingDeg: number, heightM: number): Cesium.Cartesian3[] {
  const len = 90 + Math.max(0, heightM) * 1.5;
  const pts: number[] = [lon, lat];
  for (const d of [-30, -15, 0, 15, 30]) {
    const b = ((headingDeg + d) * Math.PI) / 180;
    pts.push(lon + (len * Math.sin(b)) / (M_PER_DEG * Math.cos((lat * Math.PI) / 180)), lat + (len * Math.cos(b)) / M_PER_DEG);
  }
  return Cesium.Cartesian3.fromDegreesArray(pts);
}

const centroid = (pts: LonLat[]): LonLat => {
  const ring = pts.length > 1 && pts[0][0] === pts.at(-1)![0] && pts[0][1] === pts.at(-1)![1] ? pts.slice(0, -1) : pts;
  return [ring.reduce((s, p) => s + p[0], 0) / ring.length, ring.reduce((s, p) => s + p[1], 0) / ring.length];
};



interface Props {
  incident: IncidentDTO;
  drones: DroneView[];
  people: PersonView[];
  observations: ObservationDTO[];
  viewRequests: ViewRequestDTO[];
  /** Another form is waiting for a map point: clicks go to onMapClick. */
  picking: boolean;
  annotations: AnnotationDTO[];
  layers: Record<Layer, boolean>;
  selectedDroneId: string | null;
  selectedAnnotationId: string | null;
  groupName: (id: string | null | undefined) => string | null;
  draft: Draft | null;
  onSelectDrone: (id: string) => void;
  onSelectAnnotation: (id: string) => void;
  onMapClick: (p: LonLat) => void;
  onMapDoubleClick: () => void;
  onRendered: (items: RenderedItem[]) => void;
  /** Bumped by the page to re-centre on the incident. */
  homeSignal: number;
}

export function IncidentMap(props: Props) {
  const host = useRef<HTMLDivElement>(null);
  const viewer = useRef<Cesium.Viewer | null>(null);
  const cb = useRef(props);
  cb.current = props;
  const lastReport = useRef('');

  // Create once.
  useEffect(() => {
    if (!host.current) return;
    const v = new Cesium.Viewer(host.current, {
      animation: false,
      timeline: false,
      homeButton: false,
      infoBox: false,
      sceneModePicker: false,
      navigationHelpButton: false,
      fullscreenButton: false,
      geocoder: false,
      baseLayerPicker: false,
      selectionIndicator: false,
      sceneMode: Cesium.SceneMode.SCENE2D,
      mapMode2D: Cesium.MapMode2D.INFINITE_SCROLL,
      requestRenderMode: true,
      maximumRenderTimeChange: Infinity,
      skyAtmosphere: false,
      skyBox: false,
      baseLayer: new Cesium.ImageryLayer(
        config.mapTiles === 'osm'
          ? new Cesium.UrlTemplateImageryProvider({ url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', credit: '© OpenStreetMap contributors' })
          : new Cesium.UrlTemplateImageryProvider({ url: 'https://mt{s}.google.com/vt/lyrs=y&x={x}&y={y}&z={z}', subdomains: ['0', '1', '2', '3'], credit: 'Google' })
      ),
    });
    v.scene.globe.showGroundAtmosphere = false;
    v.scene.screenSpaceCameraController.minimumZoomDistance = 50;
    (v.cesiumWidget.creditContainer as HTMLElement).style.fontSize = '10px';
    const h = new Cesium.ScreenSpaceEventHandler(v.scene.canvas);
    h.setInputAction((e: { position: Cesium.Cartesian2 }) => {
      if (cb.current.draft || cb.current.picking) {
        const c = v.camera.pickEllipsoid(e.position, v.scene.globe.ellipsoid);
        if (!c) return;
        const g = Cesium.Cartographic.fromCartesian(c);
        cb.current.onMapClick([Cesium.Math.toDegrees(g.longitude), Cesium.Math.toDegrees(g.latitude)]);
        return;
      }
      const picked = v.scene.pick(e.position);
      const id = picked?.id instanceof Cesium.Entity ? picked.id.id : null;
      if (!id) return;
      if (id.startsWith('drone:') || id.startsWith('cone:')) cb.current.onSelectDrone(id.split(':')[1]);
      else if (id.startsWith('ann:')) cb.current.onSelectAnnotation(id.split(':')[1]);
    }, Cesium.ScreenSpaceEventType.LEFT_CLICK);
    h.setInputAction(() => cb.current.draft && cb.current.onMapDoubleClick(), Cesium.ScreenSpaceEventType.LEFT_DOUBLE_CLICK);
    viewer.current = v;
    return () => {
      h.destroy();
      v.destroy();
      viewer.current = null;
    };
  }, []);

  // Centre on the incident on first load and when asked.
  useEffect(() => {
    const v = viewer.current;
    if (!v) return;
    const { latitude: lat, longitude: lon } = props.incident.location;
    v.camera.setView({ destination: Cesium.Rectangle.fromDegrees(lon - 0.006, lat - 0.004, lon + 0.006, lat + 0.004) });
    v.scene.requestRender();
  }, [props.incident.location.latitude, props.incident.location.longitude, props.homeSignal]);

  // Sync entities on every change.
  useEffect(() => {
    const v = viewer.current;
    if (!v || !host.current) return;
    tokenSource = host.current;
    const c = C();
    const keep = new Set<string>();
    const rendered: RenderedItem[] = [];
    const ent = (id: string) => {
      keep.add(id);
      return v.entities.getOrCreateEntity(id);
    };
    const pos = (lon: number, lat: number) => new Cesium.ConstantPositionProperty(Cesium.Cartesian3.fromDegrees(lon, lat));
    const { layers } = props;

    // Incident location.
    const inc = ent('incident');
    inc.position = pos(props.incident.location.longitude, props.incident.location.latitude);
    inc.point = new Cesium.PointGraphics({ pixelSize: 14, color: c.rust, outlineColor: c.paper, outlineWidth: 3 });
    inc.label = label(`◆ ${props.incident.location.label ?? 'Incident'}`, c, 'below');

    // Annotations (under drones and people).
    for (const a of props.annotations) {
      if (!layers[layerOf(a.kind)]) continue;
      const id = `ann:${a.id}`;
      const e = ent(id);
      const sel = a.id === props.selectedAnnotationId;
      const name = a.props.label || a.kind.replace('_', ' ');
      e.point = undefined;
      e.polyline = undefined;
      e.polygon = undefined;
      e.ellipse = undefined;
      const g = a.geometry;
      let at: LonLat;
      if (g.type === 'Point') {
        at = g.coordinates;
        // Units: green available, amber responding, blue on scene, grey once they have left.
        const unitTone = a.props.unitStatus === 'available' ? c.moss : a.props.unitStatus === 'responding' ? c.ochre : a.props.unitStatus === 'on_scene' ? c.ultramarine : c.slate;
        const colour = a.kind === 'unit' ? unitTone : a.kind === 'hazard' ? c.rust : a.kind === 'staging' ? c.moss : a.kind === 'circle' ? c.rust : c.ink;
        if (a.kind === 'circle') {
          e.ellipse = new Cesium.EllipseGraphics({ semiMajorAxis: a.props.radiusM, semiMinorAxis: a.props.radiusM, material: c.rust.withAlpha(sel ? 0.35 : 0.2), outline: true, outlineColor: c.rust, height: 0 });
        }
        e.point = new Cesium.PointGraphics({ pixelSize: a.kind === 'hazard' || a.kind === 'unit' ? 16 : 12, color: colour, outlineColor: sel ? c.ultramarine : c.paper, outlineWidth: sel ? 4 : 2 });
      } else if (g.type === 'LineString') {
        at = g.coordinates[Math.floor(g.coordinates.length / 2)];
        e.polyline = new Cesium.PolylineGraphics({
          positions: Cesium.Cartesian3.fromDegreesArray(g.coordinates.flat()),
          width: sel ? 6 : 4,
          material: new Cesium.PolylineDashMaterialProperty({ color: c.rust, dashLength: 14 }),
        });
      } else {
        const ring = g.coordinates[0];
        at = centroid(ring);
        const tone = a.kind === 'search_area' ? c.ultramarine : a.kind === 'boundary' ? c.magenta : c.ochre;
        e.polygon = new Cesium.PolygonGraphics({ hierarchy: Cesium.Cartesian3.fromDegreesArray(ring.flat()), material: tone.withAlpha(a.kind === 'boundary' ? 0.08 : sel ? 0.35 : 0.2), height: 0 });
        const edge = ent(`${id}:edge`);
        edge.polyline = new Cesium.PolylineGraphics({ positions: Cesium.Cartesian3.fromDegreesArray(ring.flat()), width: sel ? 5 : 3, material: tone });
      }
      e.position = pos(at[0], at[1]);
      const group = a.kind === 'search_area' ? props.groupName(a.props.groupId) : null;
      const text = a.kind === 'unit' ? unitText(a.props) : `${KIND_GLYPH[a.kind]} ${name}${group ? ` → ${group}` : ''}${a.version > 1 ? ` · v${a.version}` : ''}`;
      e.label = label(text, c);
      rendered.push({ id, kind: a.kind === 'unit' ? 'unit' : a.kind, label: a.kind === 'unit' ? unitText(a.props) : name, lat: at[1], lon: at[0] });
    }

    // Field reports with a location.
    if (layers.reports) {
      for (const o of props.observations) {
        if (!o.location) continue;
        const id = `obs:${o.id}`;
        const e = ent(id);
        e.position = pos(o.location.longitude, o.location.latitude);
        e.point = new Cesium.PointGraphics({ pixelSize: 9, color: c.magenta, outlineColor: c.paper, outlineWidth: 2 });
        const n = o.attachments.length;
        const text = (o.body || (n ? (o.attachments[0].contentType.startsWith('video') ? 'video' : 'photo') : 'report')).slice(0, 28);
        e.label = label(`▣ ${text}${n ? ` · ${n} 📎` : ''}`, c, 'below');
        rendered.push({ id, kind: 'field report', label: text, lat: o.location.latitude, lon: o.location.longitude });
      }
    }
    // Open drone view requests for a place.
    if (layers.requests) {
      for (const r of props.viewRequests) {
        if (r.target.kind !== 'location' || !['open', 'assigned', 'accepted', 'in_progress'].includes(r.status)) continue;
        const id = `req:${r.id}`;
        const e = ent(id);
        e.position = pos(r.target.longitude, r.target.latitude);
        e.point = new Cesium.PointGraphics({ pixelSize: 13, color: c.paper.withAlpha(0.01), outlineColor: c.ultramarine, outlineWidth: 3 });
        const text = r.target.label || 'look here';
        e.label = label(`◎ ${text} · ${r.status.replace('_', ' ')}`, c, 'below');
        rendered.push({ id, kind: 'view request', label: text, lat: r.target.latitude, lon: r.target.longitude });
      }
    }

    // People.
    if (layers.people) {
      for (const p of props.people) {
        if (!p.loc || p.member.leftAt) continue;
        const id = `person:${p.member.id}`;
        const e = ent(id);
        e.position = pos(p.loc.longitude, p.loc.latitude);
        const tone = fColor(p.f.state, c.moss, c);
        e.point = new Cesium.PointGraphics({ pixelSize: 11, color: tone, outlineColor: c.paper, outlineWidth: 2 });
        const sim = p.loc.source === 'simulated' ? ' (SIM)' : '';
        e.label = label(`${p.member.displayName}${sim}${p.stopped ? ' · stopped sharing' : p.f.state === 'LIVE' ? '' : ` · ${p.f.state}`}`, c, 'right');
        e.ellipse =
          p.loc.accuracyM && p.loc.accuracyM > 5
            ? new Cesium.EllipseGraphics({ semiMajorAxis: p.loc.accuracyM, semiMinorAxis: p.loc.accuracyM, material: tone.withAlpha(0.12), height: 0 })
            : undefined;
        rendered.push({ id, kind: p.loc.source === 'simulated' ? 'person (simulated)' : 'person', label: p.member.displayName, lat: p.loc.latitude, lon: p.loc.longitude, state: p.f.state });
      }
    }

    // Drones on top.
    if (layers.drones) {
      for (const d of props.drones) {
        if (d.lat === null || d.lon === null) continue;
        const sel = d.id === props.selectedDroneId;
        const st = d.f.position.state;
        const tone = fColor(st, c.ultramarine, c);
        if (d.headingDeg !== null) {
          const k = ent(`cone:${d.id}`);
          k.polygon = new Cesium.PolygonGraphics({ hierarchy: new Cesium.PolygonHierarchy(cone(d.lat, d.lon, d.headingDeg, d.heightM ?? 0)), material: tone.withAlpha(sel ? 0.3 : 0.15), height: 0 });
        }
        const e = ent(`drone:${d.id}`);
        e.position = pos(d.lon, d.lat);
        e.point = new Cesium.PointGraphics({ pixelSize: sel ? 18 : 14, color: tone, outlineColor: sel ? c.ink : c.paper, outlineWidth: 3 });
        e.label = label(`✈ ${d.id}${d.heightM !== null ? ` · ${Math.round(d.heightM)} m` : ''}${st === 'LIVE' ? '' : ` · ${st}`}`, c, 'right');
        rendered.push({ id: `drone:${d.id}`, kind: 'drone', label: d.id, lat: d.lat, lon: d.lon, state: st });
      }
    }

    // Draft being drawn.
    if (props.draft && props.draft.points.length) {
      const e = ent('draft');
      const pts = props.draft.points;
      e.position = pos(pts[0][0], pts[0][1]);
      e.point = new Cesium.PointGraphics({ pixelSize: 9, color: c.magenta });
      e.polyline = pts.length > 1 ? new Cesium.PolylineGraphics({ positions: Cesium.Cartesian3.fromDegreesArray(pts.flat()), width: 3, material: c.magenta }) : undefined;
      e.ellipse = props.draft.radiusM ? new Cesium.EllipseGraphics({ semiMajorAxis: props.draft.radiusM, semiMinorAxis: props.draft.radiusM, material: c.magenta.withAlpha(0.2), height: 0 }) : undefined;
    }

    for (const e of [...v.entities.values]) if (!keep.has(e.id)) v.entities.remove(e);
    v.scene.requestRender();

    // Read back what Cesium actually holds for each listed item.
    const now = Cesium.JulianDate.now();
    const out = rendered.map((r) => {
        const p = v.entities.getById(r.id)?.position?.getValue(now);
        if (!p) return r;
        const g = Cesium.Cartographic.fromCartesian(p);
        return { ...r, lat: Cesium.Math.toDegrees(g.latitude), lon: Cesium.Math.toDegrees(g.longitude) };
    });
    // Report only real changes (the parent re-renders on report).
    const key = JSON.stringify(out);
    if (key !== lastReport.current) {
      lastReport.current = key;
      props.onRendered(out);
    }
  });

  return <div ref={host} className="as-map" data-testid="incident-map" role="application" aria-label="Incident map. A text list of everything on the map follows it." />;
}
