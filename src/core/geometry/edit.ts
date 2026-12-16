import { resolveScalar, validateEngineeringDocument, type EngineeringDocument, type VectorEntity } from './document';
import { assertEditableEntities } from './layers';
import { syncAssociativeDimensions } from './cad2d';

function nums(entity: VectorEntity, doc: EngineeringDocument) {
  return Object.fromEntries(Object.entries(entity.params).map(([key, value]) => [key, resolveScalar(value, doc.parameters)]));
}

const clean = (value: number) => Math.abs(value) < 1e-9 ? 0 : value;

function point(x: number, y: number, kind: 'rotate' | 'mirrorX' | 'mirrorY', cx: number, cy: number, rad: number): [number, number] {
  if (kind === 'mirrorX') return [x, clean(2 * cy - y)];
  if (kind === 'mirrorY') return [clean(2 * cx - x), y];
  const dx = x - cx, dy = y - cy;
  return [clean(cx + dx * Math.cos(rad) - dy * Math.sin(rad)), clean(cy + dx * Math.sin(rad) + dy * Math.cos(rad))];
}

function transformEntity(entity: VectorEntity, doc: EngineeringDocument, kind: 'rotate' | 'mirrorX' | 'mirrorY', cx: number, cy: number, angle: number): VectorEntity[] {
  if (entity.type === 'dimension') return [entity];
  const p = nums(entity, doc), rad = angle * Math.PI / 180;
  if (entity.type === 'line') {
    const [x1, y1] = point(p.x1, p.y1, kind, cx, cy, rad), [x2, y2] = point(p.x2, p.y2, kind, cx, cy, rad);
    return [{ ...entity, params: { x1, y1, x2, y2 } }];
  }
  if (entity.type === 'circle' || entity.type === 'text') {
    const [x, y] = point(p.x, p.y, kind, cx, cy, rad);
    return [{ ...entity, params: { ...entity.params, x, y } }];
  }
  if (entity.type === 'arc') {
    const [x, y] = point(p.x, p.y, kind, cx, cy, rad);
    const startAngle = kind === 'rotate' ? p.startAngle + angle : kind === 'mirrorX' ? -p.endAngle : 180 - p.endAngle;
    const endAngle = kind === 'rotate' ? p.endAngle + angle : kind === 'mirrorX' ? -p.startAngle : 180 - p.startAngle;
    return [{ ...entity, params: { ...entity.params, x, y, startAngle, endAngle } }];
  }
  if (entity.type === 'spline' && entity.points) {
    return [{ ...entity, points: entity.points.map(([px, py]) => point(px, py, kind, cx, cy, rad)) }];
  }
  if (entity.type === 'hatch') {
    return [{
      ...entity,
      points: entity.points ? entity.points.map(([px, py]) => point(px, py, kind, cx, cy, rad)) : undefined,
    }];
  }
  if (entity.type === 'blockRef') {
    const [x, y] = point(p.x, p.y, kind, cx, cy, rad);
    const curRot = p.rotation ?? 0;
    const curSx = p.scaleX ?? 1;
    const curSy = p.scaleY ?? 1;
    if (kind === 'rotate') {
      return [{ ...entity, params: { x, y, scaleX: curSx, scaleY: curSy, rotation: clean(curRot + angle) } }];
    }
    return [{ ...entity, params: { x, y, scaleX: kind === 'mirrorY' ? -curSx : curSx, scaleY: kind === 'mirrorX' ? -curSy : curSy, rotation: curRot } }];
  }
  const corners = [[p.x, p.y], [p.x + p.width, p.y], [p.x + p.width, p.y + p.height], [p.x, p.y + p.height]].map(([x, y]) => point(x, y, kind, cx, cy, rad));
  if (kind !== 'rotate') {
    const xs = corners.map(c => c[0]), ys = corners.map(c => c[1]);
    return [{ ...entity, params: { x: Math.min(...xs), y: Math.min(...ys), width: p.width, height: p.height } }];
  }
  return corners.map(([x1, y1], index) => {
    const [x2, y2] = corners[(index + 1) % 4];
    return { ...entity, id: index ? `${entity.id}_r${index}_${crypto.randomUUID().slice(0, 6)}` : entity.id, type: 'line', params: { x1, y1, x2, y2 } };
  });
}

export function transformVectors(doc: EngineeringDocument, ids: string[], kind: 'rotate' | 'mirrorX' | 'mirrorY', cx: number, cy: number, angle = 0) {
  if (!ids.length) throw new Error('Select at least one entity');
  if (![cx, cy, angle].every(Number.isFinite)) throw new Error('Invalid transform input');
  assertEditableEntities(doc, ids);
  const selected = new Set(ids);
  const entities = doc.entities.flatMap(entity => selected.has(entity.id) ? transformEntity(entity, doc, kind, cx, cy, angle) : [entity]);
  return validateEngineeringDocument(syncAssociativeDimensions({ ...doc, entities }));
}

export function moveVector(entity: VectorEntity, doc: EngineeringDocument, dx: number, dy: number): VectorEntity {
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) throw new Error('Invalid move offset');
  const p = nums(entity, doc);
  if (entity.type === 'line') return { ...entity, params: { ...entity.params, x1: p.x1 + dx, y1: p.y1 + dy, x2: p.x2 + dx, y2: p.y2 + dy } };
  if (entity.type === 'spline' && entity.points) return { ...entity, points: entity.points.map(([x, y]) => [x + dx, y + dy]) };
  if (entity.type === 'hatch') return { ...entity, points: entity.points ? entity.points.map(([x, y]) => [x + dx, y + dy]) : undefined };
  if (entity.type === 'dimension' && entity.dimension) {
    return {
      ...entity,
      dimension: {
        ...entity.dimension,
        anchors: entity.dimension.anchors.map(a => ({ ...a, x: a.x + dx, y: a.y + dy })),
      },
    };
  }
  return { ...entity, params: { ...entity.params, x: p.x + dx, y: p.y + dy } };
}

export function moveVectors(doc: EngineeringDocument, ids: string[], dx: number, dy: number): EngineeringDocument {
  if (!ids.length) throw new Error('Select at least one entity');
  assertEditableEntities(doc, ids);
  const selected = new Set(ids);
  const entities = doc.entities.map(entity => (selected.has(entity.id) && entity.type !== 'dimension' ? moveVector(entity, doc, dx, dy) : entity));
  return validateEngineeringDocument(syncAssociativeDimensions({ ...doc, entities }));
}

export function arrayVectors(doc: EngineeringDocument, ids: string[], count: number, dx: number, dy: number) {
  const selected = doc.entities.filter(entity => ids.includes(entity.id) && entity.type !== 'dimension');
  if (!selected.length) throw new Error('Select at least one entity');
  if (!Number.isInteger(count) || count < 2 || count > 100 || !Number.isFinite(dx) || !Number.isFinite(dy)) throw new Error('Array count must be 2 to 100');
  const copies: VectorEntity[] = [];
  for (let index = 1; index < count; index++) for (const entity of selected) copies.push({ ...moveVector(entity, doc, dx * index, dy * index), id: `${entity.id}_a${index}_${crypto.randomUUID().slice(0, 6)}` });
  return validateEngineeringDocument({ ...doc, entities: [...doc.entities, ...copies] });
}

export function offsetVector(entity: VectorEntity, doc: EngineeringDocument, distance: number): VectorEntity {
  if (!Number.isFinite(distance) || distance === 0) throw new Error('Offset distance must be non-zero');
  const p = nums(entity, doc);
  if (entity.type === 'line') {
    const dx = p.x2 - p.x1, dy = p.y2 - p.y1, len = Math.hypot(dx, dy);
    if (!len) throw new Error('Cannot offset zero-length line');
    const ox = -dy / len * distance, oy = dx / len * distance;
    return { ...entity, params: { x1: p.x1 + ox, y1: p.y1 + oy, x2: p.x2 + ox, y2: p.y2 + oy } };
  }
  if (entity.type === 'circle' || entity.type === 'arc') {
    if (p.radius + distance <= 0) throw new Error('Offset radius must remain positive');
    return { ...entity, params: { ...entity.params, radius: p.radius + distance } };
  }
  if (entity.type === 'rect') {
    if (p.width + distance * 2 <= 0 || p.height + distance * 2 <= 0) throw new Error('Offset rectangle must remain positive');
    return { ...entity, params: { x: p.x - distance, y: p.y - distance, width: p.width + distance * 2, height: p.height + distance * 2 } };
  }
  throw new Error(`Offset is not supported for ${entity.type}`);
}
