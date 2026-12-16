import { resolveScalar, type DimensionPointKey, type EngineeringDocument, type VectorEntity } from './document';
import { isEntityVisible } from './layers';

export type SnapKind = 'endpoint' | 'midpoint' | 'center' | 'quadrant' | 'intersection' | 'perpendicular' | 'nearest' | 'grid';

export interface SnapConfig {
  enabled: boolean;
  ortho: boolean;
  gridStep: number;
  tolerance: number;
  modes: Record<SnapKind, boolean>;
}

export const DEFAULT_SNAP_CONFIG: SnapConfig = {
  enabled: true,
  ortho: false,
  gridStep: 5,
  tolerance: 4,
  modes: {
    endpoint: true,
    midpoint: true,
    center: true,
    quadrant: true,
    intersection: true,
    perpendicular: true,
    nearest: false,
    grid: true,
  },
};

export interface SnapResult {
  x: number;
  y: number;
  kind: SnapKind;
  label: string;
  entityId?: string;
  pointKey?: DimensionPointKey;
  distance: number;
}

export interface Segment2D {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  entityId: string;
}

export interface Circle2D {
  cx: number;
  cy: number;
  r: number;
  startAngle?: number;
  endAngle?: number;
  entityId: string;
}

const SNAP_LABELS: Record<SnapKind, string> = {
  endpoint: '端點',
  midpoint: '中點',
  center: '圓心',
  quadrant: '四分點',
  intersection: '交點',
  perpendicular: '垂足',
  nearest: '最近點',
  grid: '格點',
};

const SNAP_PRIORITY: Record<SnapKind, number> = {
  endpoint: 1,
  intersection: 2,
  center: 3,
  midpoint: 4,
  quadrant: 5,
  perpendicular: 6,
  nearest: 7,
  grid: 8,
};

function nums(entity: VectorEntity, doc: EngineeringDocument): Record<string, number> {
  return Object.fromEntries(Object.entries(entity.params).map(([k, v]) => [k, resolveScalar(v, doc.parameters)]));
}

export function extractEntityPrimitives(
  doc: EngineeringDocument,
  options?: { visibleOnly?: boolean; excludeIds?: Set<string> },
): { segments: Segment2D[]; circles: Circle2D[] } {
  const segments: Segment2D[] = [];
  const circles: Circle2D[] = [];
  const visibleOnly = options?.visibleOnly ?? true;
  for (const entity of doc.entities) {
    if (options?.excludeIds?.has(entity.id)) continue;
    if (visibleOnly && !isEntityVisible(doc, entity)) continue;
    if (entity.type === 'dimension' || entity.type === 'hatch' || entity.type === 'text') continue;
    const p = nums(entity, doc);
    if (entity.type === 'line') {
      segments.push({ x1: p.x1, y1: p.y1, x2: p.x2, y2: p.y2, entityId: entity.id });
    } else if (entity.type === 'rect') {
      const x1 = p.x;
      const y1 = p.y;
      const x2 = p.x + p.width;
      const y2 = p.y + p.height;
      segments.push(
        { x1, y1, x2, y2: y1, entityId: entity.id },
        { x1: x2, y1, x2, y2, entityId: entity.id },
        { x1: x2, y1: y2, x2: x1, y2, entityId: entity.id },
        { x1, y1: y2, x2: x1, y2: y1, entityId: entity.id },
      );
    } else if (entity.type === 'circle') {
      circles.push({ cx: p.x, cy: p.y, r: p.radius, entityId: entity.id });
    } else if (entity.type === 'arc') {
      circles.push({ cx: p.x, cy: p.y, r: p.radius, startAngle: p.startAngle, endAngle: p.endAngle, entityId: entity.id });
    } else if (entity.type === 'spline' && entity.points && entity.points.length >= 2) {
      for (let i = 0; i < entity.points.length - 1; i++) {
        segments.push({
          x1: entity.points[i][0],
          y1: entity.points[i][1],
          x2: entity.points[i + 1][0],
          y2: entity.points[i + 1][1],
          entityId: entity.id,
        });
      }
    } else if (entity.type === 'blockRef' && entity.blockName) {
      const def = doc.blocks?.find(b => b.name === entity.blockName);
      if (!def) continue;
      const bx = p.x;
      const by = p.y;
      const sx = p.scaleX ?? 1;
      const sy = p.scaleY ?? 1;
      const rad = ((p.rotation ?? 0) * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const mapPt = (lx: number, ly: number): [number, number] => {
        const dx = (lx - def.baseX) * sx;
        const dy = (ly - def.baseY) * sy;
        return [bx + dx * cos - dy * sin, by + dx * sin + dy * cos];
      };
      for (const child of def.entities) {
        const cp = nums(child, doc);
        if (child.type === 'line') {
          const [x1, y1] = mapPt(cp.x1, cp.y1);
          const [x2, y2] = mapPt(cp.x2, cp.y2);
          segments.push({ x1, y1, x2, y2, entityId: entity.id });
        } else if (child.type === 'rect') {
          const corners = [
            mapPt(cp.x, cp.y),
            mapPt(cp.x + cp.width, cp.y),
            mapPt(cp.x + cp.width, cp.y + cp.height),
            mapPt(cp.x, cp.y + cp.height),
          ];
          for (let i = 0; i < 4; i++) {
            const a = corners[i];
            const b = corners[(i + 1) % 4];
            segments.push({ x1: a[0], y1: a[1], x2: b[0], y2: b[1], entityId: entity.id });
          }
        } else if (child.type === 'circle') {
          const [cx, cy] = mapPt(cp.x, cp.y);
          circles.push({ cx, cy, r: Math.abs(cp.radius * Math.max(Math.abs(sx), Math.abs(sy))), entityId: entity.id });
        }
      }
    }
  }
  return { segments, circles };
}

export function normAngleDeg(deg: number): number {
  let a = deg % 360;
  if (a < 0) a += 360;
  return a;
}

export function angleInArc(angleDeg: number, startDeg: number, endDeg: number, eps = 1e-4): boolean {
  const a = normAngleDeg(angleDeg);
  const s = normAngleDeg(startDeg);
  const e = normAngleDeg(endDeg);
  if (Math.abs(e - s) < eps) return true;
  if (s < e) return a >= s - eps && a <= e + eps;
  return a >= s - eps || a <= e + eps;
}

export function segmentSegmentIntersection(a: Segment2D, b: Segment2D, infiniteA = false, infiniteB = false): { x: number; y: number; t: number; u: number } | null {
  const dx1 = a.x2 - a.x1;
  const dy1 = a.y2 - a.y1;
  const dx2 = b.x2 - b.x1;
  const dy2 = b.y2 - b.y1;
  const denom = dx1 * dy2 - dy1 * dx2;
  if (Math.abs(denom) < 1e-9) return null;
  const rx = b.x1 - a.x1;
  const ry = b.y1 - a.y1;
  const t = (rx * dy2 - ry * dx2) / denom;
  const u = (rx * dy1 - ry * dx1) / denom;
  if (!infiniteA && (t < -1e-6 || t > 1 + 1e-6)) return null;
  if (!infiniteB && (u < -1e-6 || u > 1 + 1e-6)) return null;
  return { x: a.x1 + t * dx1, y: a.y1 + t * dy1, t, u };
}

export function segmentCircleIntersections(seg: Segment2D, circle: Circle2D, infiniteLine = false): Array<{ x: number; y: number; t: number; angleDeg: number }> {
  const dx = seg.x2 - seg.x1;
  const dy = seg.y2 - seg.y1;
  const fx = seg.x1 - circle.cx;
  const fy = seg.y1 - circle.cy;
  const a = dx * dx + dy * dy;
  if (a < 1e-12) return [];
  const b = 2 * (fx * dx + fy * dy);
  const c = fx * fx + fy * fy - circle.r * circle.r;
  let disc = b * b - 4 * a * c;
  if (disc < -1e-7) return [];
  disc = Math.max(0, disc);
  const sqrtD = Math.sqrt(disc);
  const ts = disc < 1e-9 ? [-b / (2 * a)] : [(-b - sqrtD) / (2 * a), (-b + sqrtD) / (2 * a)];
  const results: Array<{ x: number; y: number; t: number; angleDeg: number }> = [];
  for (const t of ts) {
    if (!infiniteLine && (t < -1e-6 || t > 1 + 1e-6)) continue;
    const x = seg.x1 + t * dx;
    const y = seg.y1 + t * dy;
    const angleDeg = normAngleDeg((Math.atan2(y - circle.cy, x - circle.cx) * 180) / Math.PI);
    if (circle.startAngle !== undefined && circle.endAngle !== undefined) {
      if (!angleInArc(angleDeg, circle.startAngle, circle.endAngle)) continue;
    }
    results.push({ x, y, t, angleDeg });
  }
  return results;
}

export function circleCircleIntersections(a: Circle2D, b: Circle2D): Array<{ x: number; y: number }> {
  const dx = b.cx - a.cx;
  const dy = b.cy - a.cy;
  const d = Math.hypot(dx, dy);
  if (d < 1e-9 || d > a.r + b.r + 1e-6 || d < Math.abs(a.r - b.r) - 1e-6) return [];
  const l = (a.r * a.r - b.r * b.r + d * d) / (2 * d);
  const hSq = Math.max(0, a.r * a.r - l * l);
  const h = Math.sqrt(hSq);
  const mx = a.cx + (l * dx) / d;
  const my = a.cy + (l * dy) / d;
  const pts = h < 1e-7
    ? [{ x: mx, y: my }]
    : [
        { x: mx + (h * -dy) / d, y: my + (h * dx) / d },
        { x: mx - (h * -dy) / d, y: my - (h * dx) / d },
      ];
  return pts.filter(pt => {
    const aDeg = normAngleDeg((Math.atan2(pt.y - a.cy, pt.x - a.cx) * 180) / Math.PI);
    const bDeg = normAngleDeg((Math.atan2(pt.y - b.cy, pt.x - b.cx) * 180) / Math.PI);
    const okA = a.startAngle === undefined || a.endAngle === undefined || angleInArc(aDeg, a.startAngle, a.endAngle);
    const okB = b.startAngle === undefined || b.endAngle === undefined || angleInArc(bDeg, b.startAngle, b.endAngle);
    return okA && okB;
  });
}

export function applyOrthoConstraint(cursor: { x: number; y: number }, reference?: { x: number; y: number }): { x: number; y: number } {
  if (!reference) return cursor;
  const dx = cursor.x - reference.x;
  const dy = cursor.y - reference.y;
  return Math.abs(dx) >= Math.abs(dy) ? { x: cursor.x, y: reference.y } : { x: reference.x, y: cursor.y };
}

export function findSnapPoint(
  doc: EngineeringDocument,
  rawCursor: { x: number; y: number },
  config: SnapConfig,
  referencePoint?: { x: number; y: number },
): SnapResult | null {
  const cursor = config.ortho && referencePoint ? applyOrthoConstraint(rawCursor, referencePoint) : rawCursor;
  if (!config.enabled) return null;

  const candidates: SnapResult[] = [];
  const push = (x: number, y: number, kind: SnapKind, entityId?: string, pointKey?: DimensionPointKey) => {
    if (!config.modes[kind]) return;
    const distance = Math.hypot(x - cursor.x, y - cursor.y);
    if (distance <= config.tolerance) {
      candidates.push({ x, y, kind, label: SNAP_LABELS[kind], entityId, pointKey, distance });
    }
  };

  for (const entity of doc.entities) {
    if (!isEntityVisible(doc, entity)) continue;
    if (entity.type === 'dimension' || entity.type === 'hatch' || entity.type === 'text') continue;
    const p = nums(entity, doc);
    if (entity.type === 'line') {
      push(p.x1, p.y1, 'endpoint', entity.id, 'p1');
      push(p.x2, p.y2, 'endpoint', entity.id, 'p2');
      push((p.x1 + p.x2) / 2, (p.y1 + p.y2) / 2, 'midpoint', entity.id, 'mid');
    } else if (entity.type === 'rect') {
      const x1 = p.x;
      const y1 = p.y;
      const x2 = p.x + p.width;
      const y2 = p.y + p.height;
      push(x1, y1, 'endpoint', entity.id, 'topLeft');
      push(x2, y1, 'endpoint', entity.id, 'topRight');
      push(x2, y2, 'endpoint', entity.id, 'bottomRight');
      push(x1, y2, 'endpoint', entity.id, 'bottomLeft');
      push((x1 + x2) / 2, y1, 'midpoint', entity.id);
      push(x2, (y1 + y2) / 2, 'midpoint', entity.id);
      push((x1 + x2) / 2, y2, 'midpoint', entity.id);
      push(x1, (y1 + y2) / 2, 'midpoint', entity.id);
      push((x1 + x2) / 2, (y1 + y2) / 2, 'center', entity.id, 'center');
    } else if (entity.type === 'circle') {
      push(p.x, p.y, 'center', entity.id, 'center');
      push(p.x + p.radius, p.y, 'quadrant', entity.id, 'quadEast');
      push(p.x - p.radius, p.y, 'quadrant', entity.id);
      push(p.x, p.y + p.radius, 'quadrant', entity.id, 'quadNorth');
      push(p.x, p.y - p.radius, 'quadrant', entity.id);
    } else if (entity.type === 'arc') {
      const a1 = (p.startAngle * Math.PI) / 180;
      const a2 = (p.endAngle * Math.PI) / 180;
      push(p.x, p.y, 'center', entity.id, 'center');
      push(p.x + Math.cos(a1) * p.radius, p.y + Math.sin(a1) * p.radius, 'endpoint', entity.id, 'start');
      push(p.x + Math.cos(a2) * p.radius, p.y + Math.sin(a2) * p.radius, 'endpoint', entity.id, 'end');
    } else if (entity.type === 'spline' && entity.points && entity.points.length >= 2) {
      push(entity.points[0][0], entity.points[0][1], 'endpoint', entity.id, 'start');
      const last = entity.points[entity.points.length - 1];
      push(last[0], last[1], 'endpoint', entity.id, 'end');
      for (let i = 1; i < entity.points.length - 1; i++) {
        push(entity.points[i][0], entity.points[i][1], 'endpoint', entity.id);
      }
    } else if (entity.type === 'blockRef') {
      push(p.x, p.y, 'center', entity.id, 'center');
    }
  }

  const { segments, circles } = extractEntityPrimitives(doc, { visibleOnly: true });

  if (config.modes.intersection) {
    for (let i = 0; i < segments.length; i++) {
      for (let j = i + 1; j < segments.length; j++) {
        if (segments[i].entityId === segments[j].entityId) continue;
        const hit = segmentSegmentIntersection(segments[i], segments[j]);
        if (hit) push(hit.x, hit.y, 'intersection');
      }
      for (const circle of circles) {
        if (segments[i].entityId === circle.entityId) continue;
        for (const hit of segmentCircleIntersections(segments[i], circle)) {
          push(hit.x, hit.y, 'intersection');
        }
      }
    }
    for (let i = 0; i < circles.length; i++) {
      for (let j = i + 1; j < circles.length; j++) {
        if (circles[i].entityId === circles[j].entityId) continue;
        for (const hit of circleCircleIntersections(circles[i], circles[j])) {
          push(hit.x, hit.y, 'intersection');
        }
      }
    }
  }

  if (config.modes.perpendicular && referencePoint) {
    for (const seg of segments) {
      const dx = seg.x2 - seg.x1;
      const dy = seg.y2 - seg.y1;
      const lenSq = dx * dx + dy * dy;
      if (lenSq < 1e-9) continue;
      const t = ((referencePoint.x - seg.x1) * dx + (referencePoint.y - seg.y1) * dy) / lenSq;
      if (t >= 0 && t <= 1) {
        push(seg.x1 + t * dx, seg.y1 + t * dy, 'perpendicular', seg.entityId);
      }
    }
  }

  if (config.modes.nearest) {
    for (const seg of segments) {
      const dx = seg.x2 - seg.x1;
      const dy = seg.y2 - seg.y1;
      const lenSq = dx * dx + dy * dy;
      if (lenSq < 1e-9) continue;
      const t = Math.max(0, Math.min(1, ((cursor.x - seg.x1) * dx + (cursor.y - seg.y1) * dy) / lenSq));
      push(seg.x1 + t * dx, seg.y1 + t * dy, 'nearest', seg.entityId);
    }
  }

  if (config.modes.grid && config.gridStep > 0) {
    const gx = Math.round(cursor.x / config.gridStep) * config.gridStep;
    const gy = Math.round(cursor.y / config.gridStep) * config.gridStep;
    push(gx, gy, 'grid');
  }

  if (!candidates.length) return null;
  candidates.sort((a, b) => {
    const pa = SNAP_PRIORITY[a.kind];
    const pb = SNAP_PRIORITY[b.kind];
    if (pa !== pb && Math.abs(a.distance - b.distance) < config.tolerance * 0.45) return pa - pb;
    return a.distance - b.distance;
  });
  return candidates[0];
}
