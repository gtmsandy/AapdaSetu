import type { AnnotationProps, UnitStatus, UnitType } from '@cockpit/protocol';

/** Responder units on the map: what they are and where they are in the response. */
export const UNIT_TYPE_INFO: Record<UnitType, { label: string; glyph: string }> = {
  police: { label: 'Police', glyph: '🚓' },
  fire: { label: 'Fire', glyph: '🚒' },
  ambulance: { label: 'Ambulance', glyph: '🚑' },
  medical: { label: 'Medical team', glyph: '⚕' },
  hazmat: { label: 'Hazmat', glyph: '☣' },
  utility: { label: 'Utility / gas', glyph: '🔧' },
  rescue: { label: 'Rescue (NDRF/SDRF)', glyph: '🛟' },
  other: { label: 'Other unit', glyph: '◉' },
};

export const UNIT_STATUS_INFO: Record<UnitStatus, { label: string; tone: 'ok' | 'warn' | 'accent' | 'muted' }> = {
  available: { label: 'Available', tone: 'ok' },
  responding: { label: 'Responding', tone: 'warn' },
  on_scene: { label: 'On scene', tone: 'accent' },
  left: { label: 'Left / stood down', tone: 'muted' },
};

export const unitText = (p: AnnotationProps) => {
  const t = UNIT_TYPE_INFO[p.unitType ?? 'other'];
  const s = p.unitStatus ? UNIT_STATUS_INFO[p.unitStatus].label : '';
  return `${t.glyph} ${p.label || t.label}${s ? ` · ${s}` : ''}`;
};
