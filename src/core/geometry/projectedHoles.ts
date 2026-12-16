import { createDimensionFromSelection, placeDimensionWithoutLabelOverlap } from './cad2d';
import { resolveScalar, type EngineeringDocument, type VectorEntity } from './document';
import { resolveLayer } from './layers';
import { manufacturingEntities } from './manufacturing';

export const isProjectedHoleAnnotation = (id: string) => /^projection-hole\..+\.(dimension|text|leader)$/.test(id);

export interface BuiltHole {
  params: Record<string, number>;
  threadSpec?: string;
}

/** Only annotate a final hole body with an identifiable rim in an entry-side view. */
export function appendProjectedHoleAnnotations(
  doc: EngineeringDocument,
  source: EngineeringDocument,
  view: { plane: string; scale: number; dx: number; dy: number; right: number; bottom: number },
  edges: VectorEntity[],
  builtHoles?: ReadonlyMap<string, BuiltHole>,
): void {
  const yUp = source.settings.upAxis === 'Y';
  const axes: [string, string, string, number] | undefined = view.plane === 'top' ? yUp ? ['Y', 'x', 'z', -1] : ['Z', 'x', 'y', 1]
    : view.plane === 'right' ? yUp ? ['X', 'z', 'y', 1] : ['X', 'y', 'z', 1]
    : view.plane === 'front' && yUp ? ['Z', 'x', 'y', 1] : undefined;
  if (!axes) return;
  const [axis, u, v, vSign] = axes;
  const uSign = view.plane === 'right' && yUp ? -1 : 1;
  const tolerance = Math.min(source.settings.tolerance, 0.001) * view.scale;
  const format = (value: number) => Number(value.toFixed(Math.max(3, source.settings.precision))).toString();
  let lastNoteY = -Infinity;
  for (const feature of source.features) {
    if (feature.type !== 'hole' || feature.suppressed || (feature.axis ?? 'Z') !== axis) continue;
    const built = builtHoles?.get(feature.id);
    if (builtHoles && !built) continue;
    const param = (key: string) => built ? built.params[key] : feature.params[key] === undefined ? undefined : resolveScalar(feature.params[key], source.parameters);
    const pu = param(u), pv = param(v), diameter = param('diameter');
    if (pu === undefined || pv === undefined || !diameter || diameter < 0) continue;
    const type = feature.holeType ?? 'simple';
    const outer = type === 'counterbore' ? param('counterboreDiameter') : type === 'countersink' ? param('countersinkDiameter') : diameter;
    if (!outer || outer < diameter) continue;
    const x = pu * uSign * view.scale + view.dx, y = pv * vSign * view.scale + view.dy;
    const prefix = `${feature.id}.${view.plane}.visible.`;
    const rim = (d: number) => edges.filter(e => e.id.startsWith(prefix) && e.layer === 'geometry' && (e.type === 'circle' || e.type === 'arc')
      && Math.hypot(Number(e.params.x) - x, Number(e.params.y) - y) <= tolerance
      && Math.abs(Number(e.params.radius) - d * view.scale / 2) <= tolerance);
    const candidates = rim(outer);
    const full = candidates.filter(e => e.type === 'circle');
    if (!candidates.length || full.length > 1 || (full.length && candidates.length > 1)) continue;
    const arcSpan = (e: VectorEntity) => (Number(e.params.endAngle) - Number(e.params.startAngle) + 360) % 360;
    const arc = full[0] ?? candidates.sort((a, b) => arcSpan(b) - arcSpan(a))[0];
    const id = `projection-hole.${feature.id}`;
    if (id.length > 90) continue;
    const base = rim(diameter);
    if (base.length === 1 && base[0].type === 'circle' && !resolveLayer(doc, 'dimensions').locked) {
      const dim = createDimensionFromSelection(doc, [base[0].id], 'diameter');
      doc.entities.push(placeDimensionWithoutLabelOverlap(doc, { ...dim, id: `${id}.dimension` }));
    }
    if (resolveLayer(doc, 'annotations').locked) continue;
    const units = source.settings.units;
    const fmt = (n: number) => `${format(n)} ${units}`;
    const cbDepth = param('counterboreDepth'), csAngle = param('countersinkAngle'), threadDepth = param('threadDepth');
    const spec = (built?.threadSpec ?? feature.threadSpec)?.trim().replace(/\s+/g, ' ');
    const bore = `\u00d8${fmt(diameter)}`;
    const text = type === 'counterbore' ? `${bore}; C'BORE \u00d8${fmt(outer)}${cbDepth && cbDepth > 0 ? ` DEPTH ${fmt(cbDepth)}` : ''}`
      : type === 'countersink' ? `${bore}; C'SINK \u00d8${fmt(outer)}${csAngle && csAngle > 0 ? ` ${format(csAngle)}\u00b0` : ''}`
      : spec ? `${spec}${threadDepth && threadDepth > 0 ? ` THREAD DEPTH ${fmt(threadDepth)}` : ''}` : bore;
    const angle = arc.type === 'circle' ? 0 : (Number(arc.params.startAngle) + arcSpan(arc) / 2) * Math.PI / 180;
    const radius = Number(arc.params.radius);
    lastNoteY = Math.max(view.bottom + 6, y, lastNoteY + 6);
    const note = manufacturingEntities({ id: 'projected-hole', kind: 'hole', value: text, x: view.right + 8,
      y: lastNoteY,
      targetX: Number(arc.params.x) + radius * Math.cos(angle), targetY: Number(arc.params.y) + radius * Math.sin(angle) });
    doc.entities.push(...note.map(e => ({ ...e, id: `${id}.${e.type === 'text' ? 'text' : 'leader'}` })));
  }
}
