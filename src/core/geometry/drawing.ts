import { validateEngineeringDocument, type EngineeringDocument, type VectorEntity } from './document';
import { syncAssociativeDimensions } from './cad2d';
import { isProjectedHoleAnnotation } from './projectedHoles';

export function drawingSourceForRefresh(drawing: EngineeringDocument): EngineeringDocument {
  if (!drawing.drawingSource) throw new Error('此圖紙沒有關聯來源模型');
  return validateEngineeringDocument({ ...drawing.drawingSource, parameters: { ...drawing.parameters }, settings: { ...drawing.settings }, drawingViews: drawing.drawingViews });
}

const generated = (id: string) => /\.(front|top|right|isometric|auxiliary)\.(visible|hidden|tangent)\./.test(id) || id.includes('.section.') || id === 'section.label' || id.startsWith('detail.');
const group = (id: string): string | undefined => id.startsWith('detail.') ? `detail.${group(id.slice(7)) ?? 'geometry'}`
  : /^(.*\.(?:front|top|right|isometric|auxiliary)\.(?:visible|hidden|tangent))\./.exec(id)?.[1]
    ?? /^(.*\.section\.(?:geometry|section|center|tangent))(?:\.step\d+)?\./.exec(id)?.[1];

function signature(entity: VectorEntity, entities: VectorEntity[]): number[] | undefined {
  const peers = entities.filter(e => group(e.id) === group(entity.id) && e.layer === entity.layer);
  const coordinates = peers.flatMap(e => e.points ? e.points.map(p => p.map(Number)) : e.type === 'line' ? [[Number(e.params.x1), Number(e.params.y1)], [Number(e.params.x2), Number(e.params.y2)]] : e.type === 'circle' || e.type === 'arc' ? [[Number(e.params.x) - Number(e.params.radius), Number(e.params.y) - Number(e.params.radius)], [Number(e.params.x) + Number(e.params.radius), Number(e.params.y) + Number(e.params.radius)]] : []);
  if (!coordinates.length) return;
  const xmin = Math.min(...coordinates.map(p => p[0])), ymin = Math.min(...coordinates.map(p => p[1]));
  const w = Math.max(...coordinates.map(p => p[0])) - xmin || 1, h = Math.max(...coordinates.map(p => p[1])) - ymin || 1;
  const p = entity.params as Record<string, number>;
  if (entity.type === 'line') {
    let a = [(p.x1 - xmin) / w, (p.y1 - ymin) / h], b = [(p.x2 - xmin) / w, (p.y2 - ymin) / h];
    if (a[0] > b[0] || (a[0] === b[0] && a[1] > b[1])) [a, b] = [b, a];
    return [...a, ...b];
  }
  if (entity.type === 'circle') return [(p.x - xmin) / w, (p.y - ymin) / h];
  if (entity.type === 'arc') return [(p.x - xmin) / w, (p.y - ymin) / h, p.radius / w, p.startAngle / 360, p.endAngle / 360];
  if (entity.type === 'spline' && entity.points?.length) {
    const points = entity.points.map(([x, y]) => [(Number(x) - xmin) / w, (Number(y) - ymin) / h]);
    const first = points[0], last = points[points.length - 1];
    if (first[0] > last[0] || (first[0] === last[0] && first[1] > last[1])) points.reverse();
    return [...points[0], ...points[Math.floor((points.length - 1) / 2)], ...points[points.length - 1]];
  }
}

/** Match projected geometry independently of OCCT edge enumeration; ambiguity detaches. */
export function mergeRefreshedDrawing(drawing: EngineeringDocument, projected: EngineeringDocument): { document: EngineeringDocument; orphaned: string[] } {
  if (!drawing.drawingSource || projected.mode !== '2d' || !projected.drawingSource) throw new Error('Invalid associative drawing refresh');
  const retained = structuredClone(drawing.entities.filter(entity => !generated(entity.id) && !isProjectedHoleAnnotation(entity.id)));
  const ids = new Set([...projected.entities, ...retained].map(entity => entity.id));
  const orphaned: string[] = [];
  for (const entity of retained) {
    for (const anchor of entity.dimension?.anchors ?? []) {
      if (!anchor.entityId) continue;
      const old = drawing.entities.find(e => e.id === anchor.entityId);
      if (!old || !generated(old.id)) {
        if (!ids.has(anchor.entityId)) orphaned.push(entity.id);
        continue;
      }
      const before = signature(old, drawing.entities);
      const candidates = before ? projected.entities.filter(e => e.type === old.type && e.layer === old.layer && group(e.id) === group(old.id)).map(e => {
        const after = signature(e, projected.entities);
        return { entity: e, distance: after?.length === before.length ? Math.hypot(...after.map((v, i) => v - before[i])) : Infinity };
      }).sort((a, b) => a.distance - b.distance) : [];
      if (!candidates.length || candidates[0].distance > 0.08 || (candidates[1] && candidates[1].distance - candidates[0].distance < 0.02)) {
        anchor.entityId = `orphan.${anchor.entityId}`;
        orphaned.push(entity.id);
      } else {
        const target = candidates[0].entity;
        if (old.type === 'spline' && old.points?.length && target.points?.length && (anchor.pointKey === 'start' || anchor.pointKey === 'end')) {
          const forward = (points: NonNullable<VectorEntity['points']>) => Number(points[0][0]) < Number(points[points.length - 1][0]) || (points[0][0] === points[points.length - 1][0] && Number(points[0][1]) < Number(points[points.length - 1][1]));
          if (forward(old.points) !== forward(target.points)) anchor.pointKey = anchor.pointKey === 'start' ? 'end' : 'start';
        }
        // Keep endpoint identity when HLR reverses an edge's orientation.
        if (old.type === 'line' && (anchor.pointKey === 'p1' || anchor.pointKey === 'p2' || anchor.pointKey === 'start' || anchor.pointKey === 'end')) {
          const forwardOld = Number(old.params.x1) < Number(old.params.x2) || (old.params.x1 === old.params.x2 && Number(old.params.y1) < Number(old.params.y2));
          const forwardNew = Number(target.params.x1) < Number(target.params.x2) || (target.params.x1 === target.params.x2 && Number(target.params.y1) < Number(target.params.y2));
          if (forwardOld !== forwardNew) anchor.pointKey = anchor.pointKey === 'p1' || anchor.pointKey === 'start' ? 'p2' : 'p1';
        }
        anchor.entityId = target.id;
      }
    }
  }
  const next = validateEngineeringDocument({ ...drawing, drawingSource: projected.drawingSource, entities: [...projected.entities, ...retained] });
  return { document: syncAssociativeDimensions(next), orphaned: [...new Set(orphaned)] };
}
