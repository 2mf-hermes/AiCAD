import { ProjectionCamera, type Edge, type Shape3D } from 'replicad';
import { classifiedProjectedEdges } from './projectedEdges';
import { emptyEngineeringDocument, type EngineeringDocument, type VectorEntity } from './document';
import { sectionEntities } from './section';
import { detailEntities } from './detail';
import { appendProjectedHoleAnnotations, type BuiltHole } from './projectedHoles';

/** OCCT hidden-line removal; curved non-circular edges use tolerance-bounded polylines. */
export function projectBodies(shapes: { id: string; shape: Shape3D }[], source: EngineeringDocument, builtHoles?: ReadonlyMap<string, BuiltHole>): EngineeringDocument {
  const doc = emptyEngineeringDocument('2d');
  doc.name = `${source.name} · 2D`; doc.settings = { ...source.settings }; doc.parameters = { ...source.parameters };
  doc.drawingSource = structuredClone(source);
  delete doc.drawingSource.drawingSource;
  doc.drawingViews = structuredClone(source.drawingViews);
  const gap = source.settings.units === 'in' ? 1 : 25;
  let frontWidth = 0, frontHeight = 0;
  const planes: ('front' | 'top' | 'right' | 'isometric' | 'auxiliary')[] = ['front', 'top', 'right'];
  if (source.drawingViews?.isometric) planes.push('isometric');
  if (source.drawingViews?.auxiliary) planes.push('auxiliary');
  let extraX = 0;
  let orthographicBottom = 0;
  const annotationViews: Array<{ plane: string; scale: number; dx: number; dy: number; bottom: number; right: number; edges: VectorEntity[] }> = [];
  let orthographicRight = 0;
  for (const plane of planes) {
    const entities: VectorEntity[] = [];
    const yUp = source.settings.upAxis === 'Y';
    const direction: [number, number, number] = plane === 'auxiliary' ? source.drawingViews!.auxiliary!.direction : yUp ? [1, 1, 1] : [1, -1, 1];
    const normalLength = Math.hypot(...direction);
    const horizontal: [number, number, number] = yUp
      ? Math.hypot(direction[0], direction[2]) > normalLength * 1e-8 ? [direction[2], 0, -direction[0]] : [1, 0, 0]
      : Math.hypot(direction[0], direction[1]) > normalLength * 1e-8 ? [-direction[1], direction[0], 0] : [1, 0, 0];
    const camera = plane === 'front' ? new ProjectionCamera([0, 0, 0], yUp ? [0, 0, 1] : [0, -1, 0], [1, 0, 0]) : plane === 'top' ? new ProjectionCamera([0, 0, 0], yUp ? [0, 1, 0] : [0, 0, 1], [1, 0, 0]) : plane === 'right' ? new ProjectionCamera([0, 0, 0], [1, 0, 0], yUp ? [0, 0, -1] : [0, 1, 0]) : new ProjectionCamera([0, 0, 0], direction, horizontal);
    try {
      for (const body of shapes) {
        const projected = classifiedProjectedEdges(body.shape, camera);
        const visibleArcs = new Set<string>();
        try {
          for (const layer of ['visible', 'hidden', 'tangent'] as const) for (const [index, edge] of projected[layer].entries()) {
            const id = `${body.id}.${plane}.${layer}.${index}`;
            const targetLayer = layer === 'visible' ? 'geometry' : layer === 'tangent' ? 'tangent' : 'hidden';
            const point = (t: number) => { const v = edge.pointAt(t); try { return [v.x, v.y] as const; } finally { v.delete(); } };
            const line = (a: readonly number[], b: readonly number[], suffix: string) => entities.push({ id: id + suffix, type: 'line', layer: targetLayer, params: { x1: a[0], y1: a[1], x2: b[0], y2: b[1] } });
            if (edge.geomType === 'LINE') line(point(0), point(1), '');
            else if (edge.geomType === 'CIRCLE' && edge.isClosed) {
              const a = point(0), b = point(0.5); const x = (a[0] + b[0]) / 2, y = (a[1] + b[1]) / 2;
              const radius = Math.hypot(a[0] - x, a[1] - y);
              entities.push({ id, type: 'circle', layer: targetLayer, params: { x, y, radius } });
              if (layer === 'visible') {
                const span = radius * 1.2;
                entities.push({ id: id + '.cx', type: 'line', layer: 'center', params: { x1: x - span, y1: y, x2: x + span, y2: y } }, { id: id + '.cy', type: 'line', layer: 'center', params: { x1: x, y1: y - span, x2: x, y2: y + span } });
              }
            } else if (edge.geomType === 'CIRCLE') {
              const a = point(0), m = point(0.5), b = point(1);
              const d = 2 * (a[0] * (m[1] - b[1]) + m[0] * (b[1] - a[1]) + b[0] * (a[1] - m[1]));
              if (Math.abs(d) < 1e-12) {
                const segments = adaptivePoints(edge, source.settings.tolerance);
                for (let i = 0; i < segments.length - 1; i += 499) {
                  entities.push({ id: i ? `${id}.part${i}` : id, type: 'spline', layer: targetLayer, params: { linear: 1 }, points: segments.slice(i, i + 500).map(p => [p[0], p[1]] as [number, number]) });
                }
                continue;
              }
              const q = (p: readonly number[]) => p[0] ** 2 + p[1] ** 2;
              const x = (q(a) * (m[1] - b[1]) + q(m) * (b[1] - a[1]) + q(b) * (a[1] - m[1])) / d;
              const y = (q(a) * (b[0] - m[0]) + q(m) * (a[0] - b[0]) + q(b) * (m[0] - a[0])) / d;
              const angle = (p: readonly number[]) => (Math.atan2(p[1] - y, p[0] - x) * 180 / Math.PI + 360) % 360;
              let startAngle = angle(a), endAngle = angle(b);
              if ((angle(m) - startAngle + 360) % 360 > (endAngle - startAngle + 360) % 360) [startAngle, endAngle] = [endAngle, startAngle];
              const params = { x, y, radius: Math.hypot(a[0] - x, a[1] - y), startAngle, endAngle };
              // Sharp-edge and silhouette compounds can contain the same projected arc.
              if (layer === 'visible') {
                const key = JSON.stringify(Object.values(params));
                if (visibleArcs.has(key)) continue;
                visibleArcs.add(key);
              }
              entities.push({ id, type: 'arc', layer: targetLayer, params });
            } else {
              const segments = adaptivePoints(edge, source.settings.tolerance);
              for (let i = 0; i < segments.length - 1; i += 499) {
                entities.push({ id: i ? `${id}.part${i}` : id, type: 'spline', layer: targetLayer, params: { linear: 1 }, points: segments.slice(i, i + 500).map(p => [p[0], p[1]] as [number, number]) });
              }
            }
          }
        } finally { for (const edge of [...projected.visible, ...projected.hidden, ...projected.tangent]) edge.delete(); }
      }
    } finally { camera.delete(); }
    const viewScale = source.drawingViews?.scales?.[plane] ?? 1;
    for (const entity of entities) {
      if (entity.points) entity.points = entity.points.map(([x, y]) => [x * viewScale, y * viewScale]);
      for (const key of ['x1', 'y1', 'x2', 'y2', 'x', 'y', 'radius']) if (entity.params[key] !== undefined) entity.params[key] = Number(entity.params[key]) * viewScale;
    }
    const xs = entities.flatMap(e => e.points ? e.points.map(p => Number(p[0])) : e.type === 'line' ? [Number(e.params.x1), Number(e.params.x2)] : [Number(e.params.x) - Number(e.params.radius), Number(e.params.x) + Number(e.params.radius)]);
    const min = Math.min(0, ...xs), max = Math.max(0, ...xs);
    const ys = entities.flatMap(e => e.points ? e.points.map(p => Number(p[1])) : e.type === 'line' ? [Number(e.params.y1), Number(e.params.y2)] : [Number(e.params.y) - Number(e.params.radius), Number(e.params.y) + Number(e.params.radius)]);
    const minY = Math.min(0, ...ys), height = Math.max(0, ...ys) - minY, width = max - min;
    const third = source.settings.projection === 'third';
    const extra = plane === 'isometric' || plane === 'auxiliary';
    const offsetX = extra ? extraX : plane === 'right' ? third ? frontWidth + gap : -width - gap : 0;
    const offsetY = extra ? orthographicBottom - height - gap : plane === 'top' ? third ? frontHeight + gap : -height - gap : 0;
    if (extra) extraX += width + gap;
    else orthographicBottom = Math.min(orthographicBottom, offsetY);
    if (plane === 'front') { frontWidth = width; frontHeight = height; }
    for (const e of entities) {
      if (e.points) {
        e.points = e.points.map(p => [Number(p[0]) + offsetX - min, Number(p[1]) + offsetY - minY]);
        continue;
      }
      for (const key of e.type === 'line' ? ['x1', 'x2'] : ['x']) e.params[key] = Number(e.params[key]) + offsetX - min;
      for (const key of e.type === 'line' ? ['y1', 'y2'] : ['y']) e.params[key] = Number(e.params[key]) + offsetY - minY;
    }
    doc.entities.push(...entities);
    if (!extra) {
      orthographicRight = Math.max(orthographicRight, offsetX + width);
      annotationViews.push({ plane, scale: viewScale, dx: offsetX - min, dy: offsetY - minY, bottom: offsetY, right: offsetX + width, edges: entities });
    }
    if (doc.entities.length > 2000) throw new Error(`Projection exceeds vector budget (${doc.entities.length} entities at ${source.settings.tolerance}); simplify the model or increase tolerance`);
  }
  if (source.drawingViews?.section) doc.entities.push(...sectionEntities(shapes, source, source.drawingViews.section.fraction));
  if (source.drawingViews?.detail) doc.entities.push(...detailEntities(doc, source.drawingViews.detail));
  for (const view of annotationViews) appendProjectedHoleAnnotations(doc, source, { ...view, right: view.plane === 'top' ? view.right : orthographicRight }, view.edges, builtHoles);
  if (doc.entities.length > 2000) throw new Error('Projection exceeds vector budget; simplify the model');
  return doc;
}
function adaptivePoints(edge: Edge, tolerance: number): number[][] {
  const at = (t: number) => { const v = edge.pointAt(t); try { return [v.x, v.y]; } finally { v.delete(); } };
  const result = [at(0)];
  const split = (a: number, b: number, pa: number[], pb: number[], depth: number) => {
    const mid = (a + b) / 2, pm = at(mid);
    const error = Math.hypot(pm[0] - (pa[0] + pb[0]) / 2, pm[1] - (pa[1] + pb[1]) / 2);
    if (depth < 12 && error > tolerance) { split(a, mid, pa, pm, depth + 1); split(mid, b, pm, pb, depth + 1); }
    else result.push(pb);
    if (result.length > 2000) throw new Error('Projected curve exceeds complexity budget');
  };
  // Quarter intervals avoid missing symmetric S-curves.
  for (let i = 0; i < 4; i++) split(i / 4, (i + 1) / 4, at(i / 4), at((i + 1) / 4), 0);
  return result;
}
