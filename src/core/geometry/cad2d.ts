import {
  resolveScalar,
  validateEngineeringDocument,
  type DimensionAnchor,
  type DimensionKind,
  type DimensionPointKey,
  type EngineeringDocument,
  type HatchPattern,
  type VectorBlockDefinition,
  type VectorEntity,
} from './document';
import { assertEditableEntities, isEntityLocked, resolveLayer } from './layers';
import {
  angleInArc,
  circleCircleIntersections,
  extractEntityPrimitives,
  normAngleDeg,
  segmentCircleIntersections,
  segmentSegmentIntersection,
  type Circle2D,
  type Segment2D,
} from './snap';

function nums(entity: VectorEntity, doc: EngineeringDocument): Record<string, number> {
  return Object.fromEntries(Object.entries(entity.params).map(([k, v]) => [k, resolveScalar(v, doc.parameters)]));
}

function round(v: number): number {
  const r = Math.round(v * 1e6) / 1e6;
  return Object.is(r, -0) ? 0 : r;
}

function makeId(prefix: string): string {
  const raw = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID().slice(0, 8)
    : Math.random().toString(36).slice(2, 10);
  return `${prefix}_${raw}`;
}

export function resolveEntityPoint(entity: VectorEntity, doc: EngineeringDocument, pointKey?: DimensionPointKey): { x: number; y: number } | null {
  const p = nums(entity, doc);
  if (entity.type === 'line') {
    if (pointKey === 'p2' || pointKey === 'end') return { x: p.x2, y: p.y2 };
    if (pointKey === 'mid') return { x: (p.x1 + p.x2) / 2, y: (p.y1 + p.y2) / 2 };
    return { x: p.x1, y: p.y1 };
  }
  if (entity.type === 'rect') {
    if (pointKey === 'topRight') return { x: p.x + p.width, y: p.y };
    if (pointKey === 'bottomRight') return { x: p.x + p.width, y: p.y + p.height };
    if (pointKey === 'bottomLeft') return { x: p.x, y: p.y + p.height };
    if (pointKey === 'center') return { x: p.x + p.width / 2, y: p.y + p.height / 2 };
    return { x: p.x, y: p.y };
  }
  if (entity.type === 'circle') {
    if (pointKey === 'quadEast') return { x: p.x + p.radius, y: p.y };
    if (pointKey === 'quadNorth') return { x: p.x, y: p.y + p.radius };
    return { x: p.x, y: p.y };
  }
  if (entity.type === 'arc') {
    if (pointKey === 'start') {
      const a = (p.startAngle * Math.PI) / 180;
      return { x: p.x + Math.cos(a) * p.radius, y: p.y + Math.sin(a) * p.radius };
    }
    if (pointKey === 'end') {
      const a = (p.endAngle * Math.PI) / 180;
      return { x: p.x + Math.cos(a) * p.radius, y: p.y + Math.sin(a) * p.radius };
    }
    return { x: p.x, y: p.y };
  }
  if (entity.type === 'spline' && entity.points && entity.points.length >= 2) {
    if (pointKey === 'end') {
      const last = entity.points[entity.points.length - 1];
      return { x: last[0], y: last[1] };
    }
    return { x: entity.points[0][0], y: entity.points[0][1] };
  }
  if (entity.type === 'blockRef' || entity.type === 'text') {
    return { x: p.x, y: p.y };
  }
  return null;
}

export function resolveAnchorPoint(anchor: DimensionAnchor, doc: EngineeringDocument): { x: number; y: number; attached: boolean } {
  if (anchor.entityId) {
    const target = doc.entities.find(e => e.id === anchor.entityId);
    if (target) {
      const pt = resolveEntityPoint(target, doc, anchor.pointKey);
      if (pt) return { x: pt.x, y: pt.y, attached: true };
    }
  }
  return { x: anchor.x, y: anchor.y, attached: false };
}

export interface ComputedDimension {
  kind: DimensionKind;
  value: number;
  label: string;
  attached: boolean;
  lines: Array<{ x1: number; y1: number; x2: number; y2: number; role: 'extension' | 'dim' | 'leader' }>;
  arrows: Array<{ tipX: number; tipY: number; base1X: number; base1Y: number; base2X: number; base2Y: number }>;
  textX: number;
  textY: number;
  textAngleDeg: number;
  textHeight: number;
}

function makeArrow(tipX: number, tipY: number, dirX: number, dirY: number, size: number) {
  const len = Math.hypot(dirX, dirY) || 1;
  const ux = dirX / len;
  const uy = dirY / len;
  const px = -uy;
  const py = ux;
  const backX = tipX - ux * size;
  const backY = tipY - uy * size;
  const halfW = size * 0.32;
  return {
    tipX: round(tipX),
    tipY: round(tipY),
    base1X: round(backX + px * halfW),
    base1Y: round(backY + py * halfW),
    base2X: round(backX - px * halfW),
    base2Y: round(backY - py * halfW),
  };
}

function formatDimensionValue(value: number, kind: DimensionKind, precision: number, dim: NonNullable<VectorEntity['dimension']>): string {
  if (dim.overrideText && dim.overrideText.trim()) return dim.overrideText.trim();
  const base = value.toFixed(precision);
  if (dim.toleranceDisplay === 'limits' && (dim.tolerancePlus !== undefined || dim.toleranceMinus !== undefined)) {
    const upper = (value + (dim.tolerancePlus ?? 0)).toFixed(precision);
    const lower = (value - (dim.toleranceMinus ?? dim.tolerancePlus ?? 0)).toFixed(precision);
    const prefix = kind === 'radius' ? 'R' : kind === 'diameter' ? 'Ø' : kind === 'ordinate' ? `${(dim.axis ?? 'x').toUpperCase()}=` : '';
    return `${prefix}${upper}/${lower}${kind === 'angular' ? '°' : ''}${dim.fit ? ` ${dim.fit}` : ''}`;
  }
  let text = base;
  if (kind === 'radius') text = `R${base}`;
  else if (kind === 'diameter') text = `Ø${base}`;
  else if (kind === 'angular') text = `${base}°`;
  else if (kind === 'ordinate') text = `${(dim.axis ?? 'x').toUpperCase()}=${base}`;
  if (dim.fit) text += ` ${dim.fit}`;
  if (dim.tolerancePlus !== undefined || dim.toleranceMinus !== undefined) {
    const plus = dim.tolerancePlus ?? 0;
    const minus = dim.toleranceMinus ?? plus;
    text += Math.abs(plus - minus) < 1e-6
      ? ` ±${plus.toFixed(precision)}`
      : ` +${plus.toFixed(precision)}/-${minus.toFixed(precision)}`;
  }
  return text;
}

export function computeDimensionGeometry(entity: VectorEntity, doc: EngineeringDocument): ComputedDimension | null {
  const geometry = computePaperDimensionGeometry(entity, doc);
  if (geometry) {
    if (doc.settings.standard === 'ASME') geometry.textAngleDeg = 0;
    else {
      while (geometry.textAngleDeg > 90) geometry.textAngleDeg -= 180;
      while (geometry.textAngleDeg < -90) geometry.textAngleDeg += 180;
    }
  }
  if (!geometry || !entity.dimension || geometry.kind === 'angular') return geometry;
  const views = entity.dimension.anchors.map(anchor => {
    const id = anchor.entityId ?? '';
    const view = /\.(front|top|right|isometric|auxiliary)\.(visible|hidden|tangent)\./.exec(id)?.[1];
    return view ? `${id.startsWith('detail.') ? 'detail:' : ''}${view}` : undefined;
  });
  if (doc.drawingSource && views.length && views[0] && views.every(view => view === views[0])) {
    const detail = views[0].startsWith('detail:');
    const view = views[0].replace('detail:', '') as 'front' | 'top' | 'right' | 'isometric' | 'auxiliary';
    const applied = doc.drawingSource.drawingViews;
    const scale = (applied?.scales?.[view] ?? 1) * (detail ? applied?.detail?.scale ?? 1 : 1);
    geometry.value = round(geometry.value / scale);
    geometry.label = formatDimensionValue(geometry.value, geometry.kind, doc.settings.precision ?? 2, entity.dimension);
  }
  return geometry;
}

function computePaperDimensionGeometry(entity: VectorEntity, doc: EngineeringDocument): ComputedDimension | null {
  if (entity.type !== 'dimension' || !entity.dimension) return null;
  const dim = entity.dimension;
  const precision = doc.settings.precision ?? 2;
  const resolved = dim.anchors.map(anchor => resolveAnchorPoint(anchor, doc));
  const attached = resolved.length > 0 && resolved.every(a => a.attached);
  const arrowSize = Math.max(1.8, Math.min(4.5, Math.abs(dim.offset) * 0.25 || 2.5));
  const textHeight = Math.max(2.4, arrowSize * 1.15);

  if (dim.kind === 'radius' || dim.kind === 'diameter') {
    const firstAnchor = dim.anchors[0];
    const target = firstAnchor?.entityId ? doc.entities.find(e => e.id === firstAnchor.entityId) : undefined;
    let cx = resolved[0]?.x ?? 0;
    let cy = resolved[0]?.y ?? 0;
    let radius = 0;
    if (target && (target.type === 'circle' || target.type === 'arc')) {
      const tp = nums(target, doc);
      cx = tp.x;
      cy = tp.y;
      radius = tp.radius;
    } else if (resolved.length >= 2) {
      radius = Math.hypot(resolved[1].x - cx, resolved[1].y - cy);
    }
    const value = dim.kind === 'diameter' ? radius * 2 : radius;
    const angleRad = Math.PI / 4;
    const edgeX = cx + Math.cos(angleRad) * radius;
    const edgeY = cy + Math.sin(angleRad) * radius;
    const oppX = cx - Math.cos(angleRad) * radius;
    const oppY = cy - Math.sin(angleRad) * radius;
    const tailLen = Math.max(6, Math.abs(dim.offset));
    const outX = edgeX + Math.cos(angleRad) * tailLen;
    const outY = edgeY + Math.sin(angleRad) * tailLen;
    const lines: ComputedDimension['lines'] = dim.kind === 'diameter'
      ? [
          { x1: round(oppX), y1: round(oppY), x2: round(edgeX), y2: round(edgeY), role: 'dim' },
          { x1: round(edgeX), y1: round(edgeY), x2: round(outX), y2: round(outY), role: 'leader' },
        ]
      : [
          { x1: round(cx), y1: round(cy), x2: round(outX), y2: round(outY), role: 'dim' },
        ];
    const arrows = dim.kind === 'diameter'
      ? [
          makeArrow(edgeX, edgeY, Math.cos(angleRad), Math.sin(angleRad), arrowSize),
          makeArrow(oppX, oppY, -Math.cos(angleRad), -Math.sin(angleRad), arrowSize),
        ]
      : [makeArrow(edgeX, edgeY, Math.cos(angleRad), Math.sin(angleRad), arrowSize)];
    return {
      kind: dim.kind,
      value,
      label: formatDimensionValue(value, dim.kind, precision, dim),
      attached,
      lines,
      arrows,
      textX: round(outX + 1.5),
      textY: round(outY + 1.5),
      textAngleDeg: 0,
      textHeight,
    };
  }

  if (dim.kind === 'angular' && resolved.length >= 3) {
    const [v, p1, p2] = resolved;
    const a1 = Math.atan2(p1.y - v.y, p1.x - v.x);
    const a2 = Math.atan2(p2.y - v.y, p2.x - v.x);
    let diff = ((a2 - a1) * 180) / Math.PI;
    while (diff < 0) diff += 360;
    if (diff > 180) diff = 360 - diff;
    const arcR = Math.max(8, Math.abs(dim.offset) || 16);
    const midA = a1 + (((a2 - a1 + Math.PI * 3) % (Math.PI * 2)) - Math.PI) / 2;
    const e1x = v.x + Math.cos(a1) * arcR;
    const e1y = v.y + Math.sin(a1) * arcR;
    const e2x = v.x + Math.cos(a2) * arcR;
    const e2y = v.y + Math.sin(a2) * arcR;
    const segments = 12;
    const lines: ComputedDimension['lines'] = [
      { x1: round(v.x), y1: round(v.y), x2: round(e1x), y2: round(e1y), role: 'extension' },
      { x1: round(v.x), y1: round(v.y), x2: round(e2x), y2: round(e2y), role: 'extension' },
    ];
    let sweep = a2 - a1;
    while (sweep < -Math.PI) sweep += Math.PI * 2;
    while (sweep > Math.PI) sweep -= Math.PI * 2;
    for (let i = 0; i < segments; i++) {
      const t0 = a1 + (sweep * i) / segments;
      const t1 = a1 + (sweep * (i + 1)) / segments;
      lines.push({
        x1: round(v.x + Math.cos(t0) * arcR),
        y1: round(v.y + Math.sin(t0) * arcR),
        x2: round(v.x + Math.cos(t1) * arcR),
        y2: round(v.y + Math.sin(t1) * arcR),
        role: 'dim',
      });
    }
    const tx = v.x + Math.cos(midA) * (arcR + textHeight * 1.1);
    const ty = v.y + Math.sin(midA) * (arcR + textHeight * 1.1);
    return {
      kind: 'angular',
      value: round(diff),
      label: formatDimensionValue(diff, 'angular', precision, dim),
      attached,
      lines,
      arrows: [],
      textX: round(tx),
      textY: round(ty),
      textAngleDeg: 0,
      textHeight,
    };
  }

  if (dim.kind === 'ordinate' && resolved.length >= 2) {
    const [datum, target] = resolved;
    const axis = dim.axis ?? 'x';
    const value = axis === 'x' ? target.x - datum.x : target.y - datum.y;
    const off = dim.offset || 10;
    const endX = axis === 'x' ? target.x : target.x + off;
    const endY = axis === 'x' ? target.y + off : target.y;
    return {
      kind: 'ordinate',
      value,
      label: formatDimensionValue(value, 'ordinate', precision, dim),
      attached,
      lines: [{ x1: round(target.x), y1: round(target.y), x2: round(endX), y2: round(endY), role: 'leader' }],
      arrows: [],
      textX: round(endX + 1.2),
      textY: round(endY + (axis === 'x' ? (off >= 0 ? 1.5 : -1.5) : 0)),
      textAngleDeg: 0,
      textHeight,
    };
  }

  // Linear or Aligned (default)
  if (resolved.length < 2) return null;
  const [p1, p2] = resolved;
  const off = dim.offset;
  if (dim.kind === 'linear' && (dim.axis === 'x' || dim.axis === 'y')) {
    if (dim.axis === 'x') {
      const dimY = (off >= 0 ? Math.max(p1.y, p2.y) : Math.min(p1.y, p2.y)) + off;
      const value = Math.abs(p2.x - p1.x);
      const dir = p2.x >= p1.x ? 1 : -1;
      return {
        kind: 'linear',
        value,
        label: formatDimensionValue(value, 'linear', precision, dim),
        attached,
        lines: [
          { x1: round(p1.x), y1: round(p1.y), x2: round(p1.x), y2: round(dimY), role: 'extension' },
          { x1: round(p2.x), y1: round(p2.y), x2: round(p2.x), y2: round(dimY), role: 'extension' },
          { x1: round(p1.x), y1: round(dimY), x2: round(p2.x), y2: round(dimY), role: 'dim' },
        ],
        arrows: [
          makeArrow(p1.x, dimY, -dir, 0, arrowSize),
          makeArrow(p2.x, dimY, dir, 0, arrowSize),
        ],
        textX: round((p1.x + p2.x) / 2),
        textY: round(dimY + (off >= 0 ? textHeight * 0.75 : -textHeight * 0.75)),
        textAngleDeg: 0,
        textHeight,
      };
    }
    const dimX = (off >= 0 ? Math.max(p1.x, p2.x) : Math.min(p1.x, p2.x)) + off;
    const value = Math.abs(p2.y - p1.y);
    const dir = p2.y >= p1.y ? 1 : -1;
    return {
      kind: 'linear',
      value,
      label: formatDimensionValue(value, 'linear', precision, dim),
      attached,
      lines: [
        { x1: round(p1.x), y1: round(p1.y), x2: round(dimX), y2: round(p1.y), role: 'extension' },
        { x1: round(p2.x), y1: round(p2.y), x2: round(dimX), y2: round(p2.y), role: 'extension' },
        { x1: round(dimX), y1: round(p1.y), x2: round(dimX), y2: round(p2.y), role: 'dim' },
      ],
      arrows: [
        makeArrow(dimX, p1.y, 0, -dir, arrowSize),
        makeArrow(dimX, p2.y, 0, dir, arrowSize),
      ],
      textX: round(dimX + (off >= 0 ? textHeight * 0.8 : -textHeight * 0.8)),
      textY: round((p1.y + p2.y) / 2),
      textAngleDeg: 90,
      textHeight,
    };
  }

  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const dist = Math.hypot(dx, dy);
  const ux = dist > 1e-9 ? dx / dist : 1;
  const uy = dist > 1e-9 ? dy / dist : 0;
  const nx = -uy;
  const ny = ux;
  const d1x = p1.x + nx * off;
  const d1y = p1.y + ny * off;
  const d2x = p2.x + nx * off;
  const d2y = p2.y + ny * off;
  const angleDeg = (Math.atan2(dy, dx) * 180) / Math.PI;
  return {
    kind: dim.kind,
    value: dist,
    label: formatDimensionValue(dist, dim.kind, precision, dim),
    attached,
    lines: [
      { x1: round(p1.x), y1: round(p1.y), x2: round(d1x), y2: round(d1y), role: 'extension' },
      { x1: round(p2.x), y1: round(p2.y), x2: round(d2x), y2: round(d2y), role: 'extension' },
      { x1: round(d1x), y1: round(d1y), x2: round(d2x), y2: round(d2y), role: 'dim' },
    ],
    arrows: [
      makeArrow(d1x, d1y, -ux, -uy, arrowSize),
      makeArrow(d2x, d2y, ux, uy, arrowSize),
    ],
    textX: round((d1x + d2x) / 2 + nx * (off >= 0 ? textHeight * 0.65 : -textHeight * 0.65)),
    textY: round((d1y + d2y) / 2 + ny * (off >= 0 ? textHeight * 0.65 : -textHeight * 0.65)),
    textAngleDeg: round(angleDeg),
    textHeight,
  };
}

/** Synchronize cached snapshot coordinates of all associative dimensions to match current target entities. */
export function syncAssociativeDimensions(doc: EngineeringDocument): EngineeringDocument {
  let changed = false;
  const entities = doc.entities.map(entity => {
    if (entity.type !== 'dimension' || !entity.dimension) return entity;
    const nextAnchors = entity.dimension.anchors.map(anchor => {
      const resolved = resolveAnchorPoint(anchor, doc);
      const rx = round(resolved.x);
      const ry = round(resolved.y);
      if (rx !== anchor.x || ry !== anchor.y) changed = true;
      return { ...anchor, x: rx, y: ry };
    });
    return { ...entity, dimension: { ...entity.dimension, anchors: nextAnchors } };
  });
  return changed ? { ...doc, entities } : doc;
}

/** Place a new dimension without overlapping existing dimension labels. */
export function placeDimensionWithoutLabelOverlap(doc: EngineeringDocument, entity: VectorEntity): VectorEntity {
  if (!entity.dimension) return entity;
  const occupied = doc.entities.filter(e => e.id !== entity.id && e.type === 'dimension').map(e => computeDimensionGeometry(e, doc)).filter((g): g is ComputedDimension => !!g);
  const bounds = (g: ComputedDimension) => {
    const angle = g.textAngleDeg * Math.PI / 180;
    const width = Math.max(g.textHeight, Array.from(g.label).reduce((sum, char) => sum + (char.codePointAt(0)! > 0x2ff ? 1 : 0.7) * g.textHeight, 0));
    const height = g.textHeight * 1.5;
    return { x: g.textX, y: g.textY, w: Math.abs(Math.cos(angle)) * width + Math.abs(Math.sin(angle)) * height, h: Math.abs(Math.sin(angle)) * width + Math.abs(Math.cos(angle)) * height };
  };
  const boxes = occupied.map(bounds);
  const direction = entity.dimension.offset < 0 ? -1 : 1;
  const initial = computeDimensionGeometry(entity, doc);
  if (!initial) return entity;
  const step = Math.max(5, initial.textHeight * 2.5);
  for (let attempt = 0; attempt < 80; attempt++) {
    const offset = entity.dimension.offset + direction * step * attempt;
    const candidate = { ...entity, params: { ...entity.params, offset }, dimension: { ...entity.dimension, offset } };
    const geometry = computeDimensionGeometry(candidate, doc);
    if (!geometry) return entity;
    const box = bounds(geometry);
    if (boxes.every(other => Math.abs(box.x - other.x) >= (box.w + other.w) / 2 + 1 || Math.abs(box.y - other.y) >= (box.h + other.h) / 2 + 1)) return candidate;
  }
  throw new Error('尺寸文字過於密集，請調整偏移距離或標註位置');
}

/** Build an open dimension scheme from ordered, associative geometry points. */
export function createDimensionScheme(doc: EngineeringDocument, selectedIds: string[], scheme: 'baseline' | 'chain' | 'ordinate', axis: 'x' | 'y', offset = 10): VectorEntity[] {
  if (resolveLayer(doc, 'dimensions').locked) throw new Error('圖層「dimensions」已鎖定，無法建立尺寸');
  if (!Number.isFinite(offset)) throw new Error('無效的尺寸偏移距離');
  const anchors: DimensionAnchor[] = [];
  for (const entity of doc.entities.filter(e => selectedIds.includes(e.id))) {
    const keys: DimensionPointKey[] = entity.type === 'line' ? ['p1', 'p2'] : entity.type === 'rect' ? ['topLeft', 'topRight', 'bottomLeft', 'bottomRight'] : entity.type === 'circle' || entity.type === 'arc' ? ['center'] : [];
    for (const pointKey of keys) {
      const point = resolveEntityPoint(entity, doc, pointKey);
      if (point) anchors.push({ entityId: entity.id, pointKey, ...point });
    }
  }
  anchors.sort((a, b) => a[axis] - b[axis]);
  const points: DimensionAnchor[] = [];
  for (const anchor of anchors) {
    const previous = points.at(-1);
    if (!previous || anchor[axis] - previous[axis] > doc.settings.tolerance) points.push(anchor);
  }
  if (points.length < 2) throw new Error('請選取沿指定軸至少有兩個不同測點的線、矩形或圓');
  if (points.length > 100) throw new Error('整組尺寸最多支援 100 個測點，請縮小選取範圍');
  const result: VectorEntity[] = [];
  const direction = offset < 0 ? -1 : 1;
  for (let i = 1; i < points.length; i++) {
    const distance = offset + (scheme === 'baseline' ? direction * (i - 1) * 8 : 0);
    const entity: VectorEntity = { id: makeId('dim'), type: 'dimension', layer: 'dimensions', params: { offset: distance }, dimension: { kind: scheme === 'ordinate' ? 'ordinate' : 'linear', axis, offset: distance, anchors: [{ ...points[scheme === 'chain' ? i - 1 : 0] }, { ...points[i] }] } };
    result.push(placeDimensionWithoutLabelOverlap({ ...doc, entities: [...doc.entities, ...result] }, entity));
  }
  return result;
}

export function createDimensionFromSelection(
  doc: EngineeringDocument,
  selectedIds: string[],
  kind?: DimensionKind,
  offset = 10,
  axis?: 'x' | 'y',
): VectorEntity {
  if (resolveLayer(doc, 'dimensions').locked) throw new Error('圖層「dimensions」已鎖定，無法建立尺寸');
  const targets = doc.entities.filter(e => selectedIds.includes(e.id));
  if (targets.length === 0) throw new Error('請先選取要標註的幾何實體');
  const first = targets[0];

  if (kind === 'radius' || kind === 'diameter' || (!kind && (first.type === 'circle' || first.type === 'arc'))) {
    const circleTarget = targets.find(e => e.type === 'circle' || e.type === 'arc');
    if (!circleTarget) throw new Error('半徑／直徑標註需要選取圓或圓弧');
    const center = resolveEntityPoint(circleTarget, doc, 'center')!;
    const rim = resolveEntityPoint(circleTarget, doc, 'quadEast')!;
    return {
      id: makeId('dim'),
      type: 'dimension',
      layer: 'dimensions',
      params: { offset },
      dimension: {
        kind: kind === 'radius' ? 'radius' : kind === 'diameter' ? 'diameter' : 'diameter',
        anchors: [
          { entityId: circleTarget.id, pointKey: 'center', x: round(center.x), y: round(center.y) },
          { entityId: circleTarget.id, pointKey: 'quadEast', x: round(rim.x), y: round(rim.y) },
        ],
        offset,
      },
    };
  }

  if (kind === 'angular') {
    if (targets.length < 2 || targets[0].type !== 'line' || targets[1].type !== 'line') {
      throw new Error('角度標註請選取兩條直線');
    }
    const l1 = nums(targets[0], doc);
    const l2 = nums(targets[1], doc);
    const hit = segmentSegmentIntersection(
      { x1: l1.x1, y1: l1.y1, x2: l1.x2, y2: l1.y2, entityId: targets[0].id },
      { x1: l2.x1, y1: l2.y1, x2: l2.x2, y2: l2.y2, entityId: targets[1].id },
      true,
      true,
    );
    if (!hit) throw new Error('兩條直線平行，無法建立角度標註');
    const far1: DimensionPointKey = Math.hypot(l1.x2 - hit.x, l1.y2 - hit.y) >= Math.hypot(l1.x1 - hit.x, l1.y1 - hit.y) ? 'p2' : 'p1';
    const far2: DimensionPointKey = Math.hypot(l2.x2 - hit.x, l2.y2 - hit.y) >= Math.hypot(l2.x1 - hit.x, l2.y1 - hit.y) ? 'p2' : 'p1';
    const p1 = resolveEntityPoint(targets[0], doc, far1)!;
    const p2 = resolveEntityPoint(targets[1], doc, far2)!;
    return {
      id: makeId('dim'),
      type: 'dimension',
      layer: 'dimensions',
      params: { offset },
      dimension: {
        kind: 'angular',
        anchors: [
          { x: round(hit.x), y: round(hit.y) },
          { entityId: targets[0].id, pointKey: far1, x: round(p1.x), y: round(p1.y) },
          { entityId: targets[1].id, pointKey: far2, x: round(p2.x), y: round(p2.y) },
        ],
        offset: Math.max(12, Math.abs(offset)),
      },
    };
  }

  if (kind === 'ordinate') {
    const pt = resolveEntityPoint(first, doc, first.type === 'line' ? 'p2' : 'center')!;
    return {
      id: makeId('dim'),
      type: 'dimension',
      layer: 'dimensions',
      params: { offset },
      dimension: {
        kind: 'ordinate',
        anchors: [
          { x: 0, y: 0 },
          { entityId: first.id, pointKey: first.type === 'line' ? 'p2' : 'center', x: round(pt.x), y: round(pt.y) },
        ],
        offset,
        axis: axis ?? 'x',
      },
    };
  }

  // Linear or Aligned from line, rect, or two entities
  if (first.type === 'line') {
    const p1 = resolveEntityPoint(first, doc, 'p1')!;
    const p2 = resolveEntityPoint(first, doc, 'p2')!;
    return {
      id: makeId('dim'),
      type: 'dimension',
      layer: 'dimensions',
      params: { offset },
      dimension: {
        kind: kind ?? 'aligned',
        anchors: [
          { entityId: first.id, pointKey: 'p1', x: round(p1.x), y: round(p1.y) },
          { entityId: first.id, pointKey: 'p2', x: round(p2.x), y: round(p2.y) },
        ],
        offset,
        axis,
      },
    };
  }
  if (first.type === 'rect') {
    const useY = axis === 'y';
    const k1: DimensionPointKey = useY ? 'topRight' : 'topLeft';
    const k2: DimensionPointKey = useY ? 'bottomRight' : 'topRight';
    const p1 = resolveEntityPoint(first, doc, k1)!;
    const p2 = resolveEntityPoint(first, doc, k2)!;
    return {
      id: makeId('dim'),
      type: 'dimension',
      layer: 'dimensions',
      params: { offset },
      dimension: {
        kind: kind ?? 'linear',
        anchors: [
          { entityId: first.id, pointKey: k1, x: round(p1.x), y: round(p1.y) },
          { entityId: first.id, pointKey: k2, x: round(p2.x), y: round(p2.y) },
        ],
        offset,
        axis: useY ? 'y' : 'x',
      },
    };
  }
  if (targets.length >= 2) {
    const p1 = resolveEntityPoint(targets[0], doc, 'center')!;
    const p2 = resolveEntityPoint(targets[1], doc, 'center')!;
    return {
      id: makeId('dim'),
      type: 'dimension',
      layer: 'dimensions',
      params: { offset },
      dimension: {
        kind: kind ?? 'aligned',
        anchors: [
          { entityId: targets[0].id, pointKey: 'center', x: round(p1.x), y: round(p1.y) },
          { entityId: targets[1].id, pointKey: 'center', x: round(p2.x), y: round(p2.y) },
        ],
        offset,
        axis,
      },
    };
  }
  throw new Error('請選取線段、矩形、圓／弧或兩個實體以建立關聯尺寸');
}

/** Compute clipped hatch pattern segments for screen, SVG, and DXF export consistency. */
export function resolveHatchBoundary(entity: VectorEntity, doc: EngineeringDocument): Array<[number, number]> {
  if (entity.sourceId) {
    const source = doc.entities.find(e => e.id === entity.sourceId);
    if (source) {
      const p = nums(source, doc);
      if (source.type === 'rect') {
        return [
          [p.x, p.y],
          [p.x + p.width, p.y],
          [p.x + p.width, p.y + p.height],
          [p.x, p.y + p.height],
        ];
      }
      if (source.type === 'circle') {
        const pts: Array<[number, number]> = [];
        const steps = 48;
        for (let i = 0; i < steps; i++) {
          const a = (i * 2 * Math.PI) / steps;
          pts.push([p.x + Math.cos(a) * p.radius, p.y + Math.sin(a) * p.radius]);
        }
        return pts;
      }
      if (source.type === 'spline' && source.points && source.points.length >= 3) {
        return source.points;
      }
    }
  }
  return entity.points ?? [];
}

export function computeHatchSegments(entity: VectorEntity, doc: EngineeringDocument): Array<{ x1: number; y1: number; x2: number; y2: number }> {
  if (entity.type !== 'hatch') return [];
  const boundary = resolveHatchBoundary(entity, doc);
  if (boundary.length < 3) return [];
  const pattern: HatchPattern = entity.hatchPattern ?? 'ansi31';
  if (pattern === 'solid') return [];

  const p = nums(entity, doc);
  const spacing = Math.max(0.5, p.spacing ?? 4);
  const baseAngle = p.angle ?? (pattern === 'horizontal' ? 0 : 45);
  const angles = pattern === 'cross' ? [baseAngle, baseAngle + 90] : [baseAngle];
  const segments: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];

  for (const angleDeg of angles) {
    const rad = (angleDeg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    // Rotate polygon by -rad so scanlines are horizontal y' = const
    const rot = boundary.map(([x, y]): [number, number] => [x * cos + y * sin, -x * sin + y * cos]);
    let minY = Infinity;
    let maxY = -Infinity;
    for (const [, ry] of rot) {
      if (ry < minY) minY = ry;
      if (ry > maxY) maxY = ry;
    }
    const maxLines = 400;
    const effectiveSpacing = Math.max(spacing, (maxY - minY) / maxLines);
    const startY = Math.ceil(minY / effectiveSpacing) * effectiveSpacing;
    for (let sy = startY; sy < maxY - 1e-6; sy += effectiveSpacing) {
      const xs: number[] = [];
      for (let i = 0; i < rot.length; i++) {
        const [x1, y1] = rot[i];
        const [x2, y2] = rot[(i + 1) % rot.length];
        if ((y1 <= sy && y2 > sy) || (y2 <= sy && y1 > sy)) {
          const t = (sy - y1) / (y2 - y1);
          xs.push(x1 + t * (x2 - x1));
        }
      }
      xs.sort((a, b) => a - b);
      for (let i = 0; i + 1 < xs.length; i += 2) {
        const ax = xs[i];
        const bx = xs[i + 1];
        if (bx - ax < 1e-4) continue;
        // Rotate back by +rad
        const p1x = ax * cos - sy * sin;
        const p1y = ax * sin + sy * cos;
        const p2x = bx * cos - sy * sin;
        const p2y = bx * sin + sy * cos;
        segments.push({ x1: round(p1x), y1: round(p1y), x2: round(p2x), y2: round(p2y) });
      }
    }
  }
  return segments;
}

export function createHatchFromSelection(
  doc: EngineeringDocument,
  selectedIds: string[],
  pattern: HatchPattern = 'ansi31',
  spacing = 4,
  angle = 45,
): EngineeringDocument {
  const targets = doc.entities.filter(e => selectedIds.includes(e.id));
  if (!targets.length) throw new Error('請選取封閉輪廓（矩形、圓或封閉線段）以建立填充');

  const closedSingle = targets.find(e => e.type === 'rect' || e.type === 'circle');
  if (closedSingle) {
    const hatch: VectorEntity = {
      id: makeId('hatch'),
      type: 'hatch',
      layer: 'hatch',
      hatchPattern: pattern,
      sourceId: closedSingle.id,
      params: { spacing, angle },
    };
    return validateEngineeringDocument({ ...doc, entities: [...doc.entities, hatch] });
  }

  // Chain closed line segments into a polygon
  const lines = targets.filter(e => e.type === 'line').map(e => nums(e, doc));
  if (lines.length < 3) throw new Error('請選取矩形、圓或至少 3 條封閉相連的直線');
  const unused = lines.map(l => ({ x1: l.x1, y1: l.y1, x2: l.x2, y2: l.y2 }));
  const poly: Array<[number, number]> = [[unused[0].x1, unused[0].y1], [unused[0].x2, unused[0].y2]];
  unused.splice(0, 1);
  while (unused.length > 0) {
    const [cx, cy] = poly[poly.length - 1];
    const idx = unused.findIndex(s => Math.hypot(s.x1 - cx, s.y1 - cy) < 0.2 || Math.hypot(s.x2 - cx, s.y2 - cy) < 0.2);
    if (idx < 0) throw new Error('選取的直線未首尾相連成封閉輪廓');
    const seg = unused.splice(idx, 1)[0];
    if (Math.hypot(seg.x1 - cx, seg.y1 - cy) < 0.2) poly.push([seg.x2, seg.y2]);
    else poly.push([seg.x1, seg.y1]);
  }
  const first = poly[0];
  const last = poly[poly.length - 1];
  if (Math.hypot(first[0] - last[0], first[1] - last[1]) > 0.2) throw new Error('選取的輪廓未封閉，無法建立填充');
  poly.pop();

  const hatch: VectorEntity = {
    id: makeId('hatch'),
    type: 'hatch',
    layer: 'hatch',
    hatchPattern: pattern,
    points: poly.map(([x, y]) => [round(x), round(y)]),
    params: { spacing, angle },
  };
  return validateEngineeringDocument({ ...doc, entities: [...doc.entities, hatch] });
}

/** Trim a line, circle, or arc at intersections with all other visible entities, removing the segment closest to `pick`. */
export function trimEntityAtPoint(doc: EngineeringDocument, targetId: string, pick: { x: number; y: number }): EngineeringDocument {
  const target = doc.entities.find(e => e.id === targetId);
  if (!target) throw new Error('找不到修剪目標實體');
  if (isEntityLocked(doc, target)) throw new Error(`圖層「${target.layer}」已鎖定，無法修剪`);

  const { segments, circles } = extractEntityPrimitives(doc, { visibleOnly: true, excludeIds: new Set([targetId]) });
  const p = nums(target, doc);

  if (target.type === 'line') {
    const seg: Segment2D = { x1: p.x1, y1: p.y1, x2: p.x2, y2: p.y2, entityId: target.id };
    const ts: number[] = [0, 1];
    for (const other of segments) {
      const hit = segmentSegmentIntersection(seg, other);
      if (hit && hit.t > 1e-4 && hit.t < 1 - 1e-4) ts.push(hit.t);
    }
    for (const circle of circles) {
      for (const hit of segmentCircleIntersections(seg, circle)) {
        if (hit.t > 1e-4 && hit.t < 1 - 1e-4) ts.push(hit.t);
      }
    }
    ts.sort((a, b) => a - b);
    const uniq: number[] = [];
    for (const t of ts) if (!uniq.length || t - uniq[uniq.length - 1] > 1e-4) uniq.push(t);
    if (uniq.length <= 2) throw new Error('此線段無相交邊界可供修剪');

    const dx = p.x2 - p.x1;
    const dy = p.y2 - p.y1;
    const lenSq = dx * dx + dy * dy || 1;
    const pickT = Math.max(0, Math.min(1, ((pick.x - p.x1) * dx + (pick.y - p.y1) * dy) / lenSq));
    let removeIdx = 0;
    for (let i = 0; i < uniq.length - 1; i++) {
      if (pickT >= uniq[i] - 1e-5 && pickT <= uniq[i + 1] + 1e-5) {
        removeIdx = i;
        break;
      }
    }

    const replacements: VectorEntity[] = [];
    const cutStart = uniq[removeIdx];
    const cutEnd = uniq[removeIdx + 1];
    const keepSpans: Array<[number, number]> = [];
    if (cutStart > 1e-4) keepSpans.push([0, cutStart]);
    if (1 - cutEnd > 1e-4) keepSpans.push([cutEnd, 1]);
    keepSpans.forEach(([t0, t1], idx) => {
      replacements.push({
        ...target,
        id: idx === 0 ? target.id : makeId('trim'),
        params: {
          x1: round(p.x1 + t0 * dx),
          y1: round(p.y1 + t0 * dy),
          x2: round(p.x1 + t1 * dx),
          y2: round(p.y1 + t1 * dy),
        },
      });
    });

    const entities = doc.entities.flatMap(e => (e.id === targetId ? replacements : [e]));
    return validateEngineeringDocument(syncAssociativeDimensions({ ...doc, entities }));
  }

  if (target.type === 'circle' || target.type === 'arc') {
    const circle: Circle2D = target.type === 'arc'
      ? { cx: p.x, cy: p.y, r: p.radius, startAngle: p.startAngle, endAngle: p.endAngle, entityId: target.id }
      : { cx: p.x, cy: p.y, r: p.radius, entityId: target.id };
    const angles: number[] = [];
    for (const seg of segments) {
      for (const hit of segmentCircleIntersections(seg, circle)) angles.push(normAngleDeg(hit.angleDeg));
    }
    for (const other of circles) {
      for (const hit of circleCircleIntersections(circle, other)) {
        angles.push(normAngleDeg((Math.atan2(hit.y - p.y, hit.x - p.x) * 180) / Math.PI));
      }
    }
    angles.sort((a, b) => a - b);
    const uniq: number[] = [];
    for (const a of angles) if (!uniq.length || a - uniq[uniq.length - 1] > 0.05) uniq.push(a);

    if (target.type === 'circle') {
      if (uniq.length < 2) throw new Error('修剪圓形需要至少兩個邊界交點');
      const pickDeg = normAngleDeg((Math.atan2(pick.y - p.y, pick.x - p.x) * 180) / Math.PI);
      let startIdx = uniq.length - 1;
      for (let i = 0; i < uniq.length; i++) {
        const nextIdx = (i + 1) % uniq.length;
        if (angleInArc(pickDeg, uniq[i], uniq[nextIdx])) {
          startIdx = i;
          break;
        }
      }
      const nextIdx = (startIdx + 1) % uniq.length;
      const keepStart = uniq[nextIdx];
      const keepEnd = uniq[startIdx];
      const arc: VectorEntity = {
        ...target,
        type: 'arc',
        params: { x: round(p.x), y: round(p.y), radius: round(p.radius), startAngle: round(keepStart), endAngle: round(keepEnd) },
      };
      const entities = doc.entities.map(e => (e.id === targetId ? arc : e));
      return validateEngineeringDocument(syncAssociativeDimensions({ ...doc, entities }));
    }

    // Arc trim
    if (!uniq.length) throw new Error('此圓弧無相交邊界可供修剪');
    const s = normAngleDeg(p.startAngle);
    const e = normAngleDeg(p.endAngle);
    const rel = (deg: number) => normAngleDeg(deg - s);
    const span = rel(e) || 360;
    const cuts = [0, ...uniq.map(rel).filter(r => r > 0.05 && r < span - 0.05), span].sort((a, b) => a - b);
    const pickRel = rel(normAngleDeg((Math.atan2(pick.y - p.y, pick.x - p.x) * 180) / Math.PI));
    let removeIdx = 0;
    for (let i = 0; i < cuts.length - 1; i++) {
      if (pickRel >= cuts[i] - 0.1 && pickRel <= cuts[i + 1] + 0.1) {
        removeIdx = i;
        break;
      }
    }
    const replacements: VectorEntity[] = [];
    const cutStart = cuts[removeIdx];
    const cutEnd = cuts[removeIdx + 1];
    const keepSpans: Array<[number, number]> = [];
    if (cutStart > 0.05) keepSpans.push([0, cutStart]);
    if (span - cutEnd > 0.05) keepSpans.push([cutEnd, span]);
    keepSpans.forEach(([a0, a1], idx) => {
      replacements.push({
        ...target,
        id: idx === 0 ? target.id : makeId('trim'),
        params: {
          x: round(p.x),
          y: round(p.y),
          radius: round(p.radius),
          startAngle: round(normAngleDeg(s + a0)),
          endAngle: round(normAngleDeg(s + a1)),
        },
      });
    });
    const entities = doc.entities.flatMap(ent => (ent.id === targetId ? replacements : [ent]));
    return validateEngineeringDocument(syncAssociativeDimensions({ ...doc, entities }));
  }

  throw new Error('修剪目前支援直線、圓形與圓弧');
}

/** Extend a line segment from the endpoint closest to `pick` until it reaches the nearest boundary entity. */
export function extendEntityAtPoint(doc: EngineeringDocument, targetId: string, pick: { x: number; y: number }): EngineeringDocument {
  const target = doc.entities.find(e => e.id === targetId);
  if (!target) throw new Error('找不到延伸目標實體');
  if (isEntityLocked(doc, target)) throw new Error(`圖層「${target.layer}」已鎖定，無法延伸`);
  if (target.type !== 'line') throw new Error('延伸目前支援直線實體');

  const p = nums(target, doc);
  const seg: Segment2D = { x1: p.x1, y1: p.y1, x2: p.x2, y2: p.y2, entityId: target.id };
  const d1 = Math.hypot(pick.x - p.x1, pick.y - p.y1);
  const d2 = Math.hypot(pick.x - p.x2, pick.y - p.y2);
  const extendEnd = d2 <= d1;

  const { segments, circles } = extractEntityPrimitives(doc, { visibleOnly: true, excludeIds: new Set([targetId]) });
  const candidates: Array<{ x: number; y: number; dist: number }> = [];

  const consider = (x: number, y: number, t: number) => {
    if (extendEnd && t > 1 + 1e-4) candidates.push({ x, y, dist: t - 1 });
    if (!extendEnd && t < -1e-4) candidates.push({ x, y, dist: -t });
  };

  for (const other of segments) {
    const hit = segmentSegmentIntersection(seg, other, true, false);
    if (hit) consider(hit.x, hit.y, hit.t);
  }
  for (const circle of circles) {
    for (const hit of segmentCircleIntersections(seg, circle, true)) {
      consider(hit.x, hit.y, hit.t);
    }
  }
  if (!candidates.length) throw new Error('延伸方向上找不到可交會的邊界實體');
  candidates.sort((a, b) => a.dist - b.dist);
  const best = candidates[0];
  const updated: VectorEntity = {
    ...target,
    params: extendEnd
      ? { x1: p.x1, y1: p.y1, x2: round(best.x), y2: round(best.y) }
      : { x1: round(best.x), y1: round(best.y), x2: p.x2, y2: p.y2 },
  };
  const entities = doc.entities.map(e => (e.id === targetId ? updated : e));
  return validateEngineeringDocument(syncAssociativeDimensions({ ...doc, entities }));
}

function apply2DMatrixToEntity(
  entity: VectorEntity,
  doc: EngineeringDocument,
  mapPoint: (x: number, y: number) => [number, number],
  angleDeltaDeg: number,
  scale: number,
  mirrored: boolean,
): VectorEntity[] {
  const p = nums(entity, doc);
  if (entity.type === 'line') {
    const [x1, y1] = mapPoint(p.x1, p.y1);
    const [x2, y2] = mapPoint(p.x2, p.y2);
    return [{ ...entity, params: { x1: round(x1), y1: round(y1), x2: round(x2), y2: round(y2) } }];
  }
  if (entity.type === 'circle') {
    const [x, y] = mapPoint(p.x, p.y);
    return [{ ...entity, params: { x: round(x), y: round(y), radius: round(p.radius * scale) } }];
  }
  if (entity.type === 'arc') {
    const [x, y] = mapPoint(p.x, p.y);
    const a1 = (p.startAngle * Math.PI) / 180;
    const a2 = (p.endAngle * Math.PI) / 180;
    const [sx, sy] = mapPoint(p.x + Math.cos(a1) * p.radius, p.y + Math.sin(a1) * p.radius);
    const [ex, ey] = mapPoint(p.x + Math.cos(a2) * p.radius, p.y + Math.sin(a2) * p.radius);
    const ns = round((Math.atan2(sy - y, sx - x) * 180) / Math.PI);
    const ne = round((Math.atan2(ey - y, ex - x) * 180) / Math.PI);
    return [{ ...entity, params: { x: round(x), y: round(y), radius: round(p.radius * scale), startAngle: mirrored ? ne : ns, endAngle: mirrored ? ns : ne } }];
  }
  if (entity.type === 'rect') {
    const corners = [
      mapPoint(p.x, p.y),
      mapPoint(p.x + p.width, p.y),
      mapPoint(p.x + p.width, p.y + p.height),
      mapPoint(p.x, p.y + p.height),
    ];
    // Keep as rect if axis-aligned (rotation multiple of 90 deg)
    const aligned = Math.abs(Math.sin((angleDeltaDeg * Math.PI) / 90)) < 1e-4;
    if (aligned) {
      const xs = corners.map(c => c[0]);
      const ys = corners.map(c => c[1]);
      const minX = Math.min(...xs);
      const minY = Math.min(...ys);
      return [{ ...entity, params: { x: round(minX), y: round(minY), width: round(Math.max(...xs) - minX), height: round(Math.max(...ys) - minY) } }];
    }
    return corners.map((c, idx) => {
      const next = corners[(idx + 1) % 4];
      return {
        ...entity,
        id: idx === 0 ? entity.id : makeId('edge'),
        type: 'line' as const,
        params: { x1: round(c[0]), y1: round(c[1]), x2: round(next[0]), y2: round(next[1]) },
      };
    });
  }
  if (entity.type === 'text') {
    const [x, y] = mapPoint(p.x, p.y);
    return [{ ...entity, params: { ...entity.params, x: round(x), y: round(y), height: round(p.height * scale) } }];
  }
  if (entity.type === 'spline' && entity.points) {
    return [{ ...entity, points: entity.points.map(([px, py]) => mapPoint(px, py).map(round) as [number, number]) }];
  }
  if (entity.type === 'hatch') {
    return [{
      ...entity,
      points: entity.points ? entity.points.map(([px, py]) => mapPoint(px, py).map(round) as [number, number]) : undefined,
    }];
  }
  if (entity.type === 'blockRef') {
    const [x, y] = mapPoint(p.x, p.y);
    const curRot = p.rotation ?? 0;
    const curSx = p.scaleX ?? 1;
    const curSy = p.scaleY ?? 1;
    return [{
      ...entity,
      params: {
        x: round(x),
        y: round(y),
        scaleX: round(curSx * scale * (mirrored ? -1 : 1)),
        scaleY: round(curSy * scale),
        rotation: round(curRot + angleDeltaDeg),
      },
    }];
  }
  return [entity];
}

/** Copy selected entities by displacement (dx, dy). */
export function copyEntities(doc: EngineeringDocument, selectedIds: string[], dx: number, dy: number): EngineeringDocument {
  if (!selectedIds.length) throw new Error('請先選取要複製的實體');
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) throw new Error('無效的位移數值');
  const copies: VectorEntity[] = [];
  for (const entity of doc.entities) {
    if (!selectedIds.includes(entity.id) || entity.type === 'dimension') continue;
    const shifted = apply2DMatrixToEntity(entity, doc, (x, y) => [x + dx, y + dy], 0, 1, false);
    for (const item of shifted) copies.push({ ...item, id: makeId('copy') });
  }
  if (!copies.length) throw new Error('找不到可複製的實體');
  return validateEngineeringDocument({ ...doc, entities: [...doc.entities, ...copies] });
}

/** Mirror selected entities across an arbitrary 2-point axis. */
export function mirrorEntitiesAcrossLine(
  doc: EngineeringDocument,
  selectedIds: string[],
  ax1: number,
  ay1: number,
  ax2: number,
  ay2: number,
  keepSource = false,
): EngineeringDocument {
  if (!selectedIds.length) throw new Error('請先選取要鏡射的實體');
  if (!keepSource) assertEditableEntities(doc, selectedIds);
  const dx = ax2 - ax1;
  const dy = ay2 - ay1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-9) throw new Error('鏡射軸的兩個端點不可重合');
  const ux = dx / Math.sqrt(lenSq);
  const uy = dy / Math.sqrt(lenSq);
  const reflect = (x: number, y: number): [number, number] => {
    const vx = x - ax1;
    const vy = y - ay1;
    const dot = vx * ux + vy * uy;
    const px = ax1 + dot * ux;
    const py = ay1 + dot * uy;
    return [2 * px - x, 2 * py - y];
  };
  const nextEntities: VectorEntity[] = [];
  for (const entity of doc.entities) {
    if (!selectedIds.includes(entity.id) || entity.type === 'dimension') {
      nextEntities.push(entity);
      continue;
    }
    if (keepSource) nextEntities.push(entity);
    const transformed = apply2DMatrixToEntity(entity, doc, reflect, 0, 1, true);
    for (const item of transformed) {
      nextEntities.push(keepSource ? { ...item, id: makeId('mirror') } : item);
    }
  }
  return validateEngineeringDocument(syncAssociativeDimensions({ ...doc, entities: nextEntities }));
}

/** Rectangular grid array (rows × cols) of selected entities. */
export function rectangularArrayEntities(
  doc: EngineeringDocument,
  selectedIds: string[],
  cols: number,
  rows: number,
  dx: number,
  dy: number,
): EngineeringDocument {
  const targets = doc.entities.filter(e => selectedIds.includes(e.id) && e.type !== 'dimension');
  if (!targets.length) throw new Error('請先選取要陣列的實體');
  if (!Number.isInteger(cols) || cols < 1 || cols > 50 || !Number.isInteger(rows) || rows < 1 || rows > 50) {
    throw new Error('行列數須為 1–50 的整數');
  }
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) throw new Error('間距必須為有效數值');
  const totalCopies = (cols * rows - 1) * targets.length;
  if (doc.entities.length + totalCopies > 2000) throw new Error('陣列後實體數超過 2000 上限');
  const copies: VectorEntity[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (r === 0 && c === 0) continue;
      for (const target of targets) {
        const shifted = apply2DMatrixToEntity(target, doc, (x, y) => [x + c * dx, y + r * dy], 0, 1, false);
        for (const item of shifted) copies.push({ ...item, id: makeId('arr') });
      }
    }
  }
  return validateEngineeringDocument({ ...doc, entities: [...doc.entities, ...copies] });
}

/** Polar circular array around center (cx, cy). */
export function polarArrayEntities(
  doc: EngineeringDocument,
  selectedIds: string[],
  cx: number,
  cy: number,
  count: number,
  totalAngleDeg = 360,
): EngineeringDocument {
  const targets = doc.entities.filter(e => selectedIds.includes(e.id) && e.type !== 'dimension');
  if (!targets.length) throw new Error('請先選取要環形陣列的實體');
  if (!Number.isInteger(count) || count < 2 || count > 100) throw new Error('環形陣列份數須為 2–100');
  if (!Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(totalAngleDeg) || totalAngleDeg === 0) throw new Error('環形陣列參數無效');
  const stepDeg = Math.abs(totalAngleDeg) >= 360 ? totalAngleDeg / count : totalAngleDeg / (count - 1);
  const copies: VectorEntity[] = [];
  for (let i = 1; i < count; i++) {
    const angle = stepDeg * i;
    const rad = (angle * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const rot = (x: number, y: number): [number, number] => {
      const rx = x - cx;
      const ry = y - cy;
      return [cx + rx * cos - ry * sin, cy + rx * sin + ry * cos];
    };
    for (const target of targets) {
      const rotated = apply2DMatrixToEntity(target, doc, rot, angle, 1, false);
      for (const item of rotated) copies.push({ ...item, id: makeId('parr') });
    }
  }
  if (doc.entities.length + copies.length > 2000) throw new Error('陣列後實體數超過 2000 上限');
  return validateEngineeringDocument({ ...doc, entities: [...doc.entities, ...copies] });
}

/** Align selected entities from source pair (s1 -> s2) to destination pair (d1 -> d2), with optional uniform scaling. */
export function alignEntities(
  doc: EngineeringDocument,
  selectedIds: string[],
  s1: { x: number; y: number },
  s2: { x: number; y: number },
  d1: { x: number; y: number },
  d2: { x: number; y: number },
  scaleToFit = false,
): EngineeringDocument {
  if (!selectedIds.length) throw new Error('請先選取要對齊的實體');
  assertEditableEntities(doc, selectedIds);
  const sdx = s2.x - s1.x;
  const sdy = s2.y - s1.y;
  const ddx = d2.x - d1.x;
  const ddy = d2.y - d1.y;
  const sLen = Math.hypot(sdx, sdy);
  const dLen = Math.hypot(ddx, ddy);
  if (sLen < 1e-6 || dLen < 1e-6) throw new Error('對齊參考兩點距離不可為零');
  const angleRad = Math.atan2(ddy, ddx) - Math.atan2(sdy, sdx);
  const angleDeg = (angleRad * 180) / Math.PI;
  const scale = scaleToFit ? dLen / sLen : 1;
  const cos = Math.cos(angleRad) * scale;
  const sin = Math.sin(angleRad) * scale;
  const mapPoint = (x: number, y: number): [number, number] => {
    const rx = x - s1.x;
    const ry = y - s1.y;
    return [d1.x + rx * cos - ry * sin, d1.y + rx * sin + ry * cos];
  };
  const entities = doc.entities.flatMap(entity =>
    selectedIds.includes(entity.id) && entity.type !== 'dimension'
      ? apply2DMatrixToEntity(entity, doc, mapPoint, angleDeg, scale, false)
      : [entity],
  );
  return validateEngineeringDocument(syncAssociativeDimensions({ ...doc, entities }));
}

/** Match layer and visual properties (color, lineType, lineWeight) from source entity to target entities. */
export function matchEntityProperties(doc: EngineeringDocument, sourceId: string, targetIds: string[]): EngineeringDocument {
  const source = doc.entities.find(e => e.id === sourceId);
  if (!source) throw new Error('找不到屬性複製來源實體');
  if (!targetIds.length) throw new Error('請指定要套用屬性的目標實體');
  assertEditableEntities(doc, targetIds);
  const targetSet = new Set(targetIds);
  const entities = doc.entities.map(entity => {
    if (!targetSet.has(entity.id) || entity.id === source.id) return entity;
    return {
      ...entity,
      layer: source.layer,
      color: source.color,
      lineType: source.lineType,
      lineWeight: source.lineWeight,
    };
  });
  return validateEngineeringDocument({ ...doc, entities });
}

/** Create a reusable block definition from selected entities and replace them with a blockRef instance. */
export function createBlockFromSelection(
  doc: EngineeringDocument,
  selectedIds: string[],
  blockName: string,
  basePoint?: { x: number; y: number },
  layer = 'geometry',
): EngineeringDocument {
  const cleanName = blockName.trim();
  if (!/^[\w\u3400-\u9fff.-]{1,100}$/.test(cleanName)) throw new Error('圖塊名稱只允許英數、中文、底線、連字號與句點');
  if ((doc.blocks ?? []).some(b => b.name === cleanName)) throw new Error(`圖塊「${cleanName}」已存在`);
  assertEditableEntities(doc, selectedIds);
  const targets = doc.entities.filter(e => selectedIds.includes(e.id) && e.type !== 'blockRef' && e.type !== 'dimension');
  if (!targets.length) throw new Error('請選取至少一個一般幾何實體以建立圖塊');

  let minX = Infinity;
  let minY = Infinity;
  for (const entity of targets) {
    const pt = resolveEntityPoint(entity, doc, 'p1');
    if (pt) {
      if (pt.x < minX) minX = pt.x;
      if (pt.y < minY) minY = pt.y;
    }
  }
  const bx = round(basePoint?.x ?? (Number.isFinite(minX) ? minX : 0));
  const by = round(basePoint?.y ?? (Number.isFinite(minY) ? minY : 0));

  const blockDef: VectorBlockDefinition = {
    name: cleanName,
    baseX: bx,
    baseY: by,
    entities: targets.map(t => structuredClone(t)),
  };
  const ref: VectorEntity = {
    id: makeId('blk'),
    type: 'blockRef',
    layer,
    blockName: cleanName,
    params: { x: bx, y: by, scaleX: 1, scaleY: 1, rotation: 0 },
  };
  const selectedSet = new Set(targets.map(t => t.id));
  const remaining = doc.entities.filter(e => !selectedSet.has(e.id));
  return validateEngineeringDocument({
    ...doc,
    blocks: [...(doc.blocks ?? []), blockDef],
    entities: [...remaining, ref],
  });
}

/** Insert an instance of an existing block definition at (x, y). */
export function insertBlockInstance(
  doc: EngineeringDocument,
  blockName: string,
  x: number,
  y: number,
  scale = 1,
  rotation = 0,
  layer = 'geometry',
): EngineeringDocument {
  if (!(doc.blocks ?? []).some(b => b.name === blockName)) throw new Error(`找不到圖塊定義「${blockName}」`);
  const ref: VectorEntity = {
    id: makeId('blk'),
    type: 'blockRef',
    layer,
    blockName,
    params: { x: round(x), y: round(y), scaleX: round(scale), scaleY: round(scale), rotation: round(rotation) },
  };
  return validateEngineeringDocument({ ...doc, entities: [...doc.entities, ref] });
}

/** Expand a blockRef entity into world-space primitives (used by rendering, DXF fallback, and Explode). */
export function expandBlockReference(entity: VectorEntity, doc: EngineeringDocument): VectorEntity[] {
  if (entity.type !== 'blockRef' || !entity.blockName) return [];
  const def = doc.blocks?.find(b => b.name === entity.blockName);
  if (!def) return [];
  const p = nums(entity, doc);
  const bx = p.x;
  const by = p.y;
  const sx = p.scaleX ?? 1;
  const sy = p.scaleY ?? 1;
  const rotDeg = p.rotation ?? 0;
  const rad = (rotDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const uniformScale = Math.max(Math.abs(sx), Math.abs(sy));
  const mirrored = sx * sy < 0;
  const mapPoint = (lx: number, ly: number): [number, number] => {
    const dx = (lx - def.baseX) * sx;
    const dy = (ly - def.baseY) * sy;
    return [bx + dx * cos - dy * sin, by + dx * sin + dy * cos];
  };
  const out: VectorEntity[] = [];
  for (const child of def.entities) {
    const transformed = apply2DMatrixToEntity(child, doc, mapPoint, rotDeg, uniformScale, mirrored);
    for (const item of transformed) {
      out.push({
        ...item,
        id: `${entity.id}_${item.id}`,
        layer: item.layer || entity.layer,
        color: item.color ?? entity.color,
        lineType: item.lineType ?? entity.lineType,
        lineWeight: item.lineWeight ?? entity.lineWeight,
      });
    }
  }
  return out;
}

/** Explode selected blockRef entities back into editable standalone entities. */
export function explodeBlockReferences(doc: EngineeringDocument, selectedIds: string[]): EngineeringDocument {
  assertEditableEntities(doc, selectedIds);
  const idSet = new Set(selectedIds);
  let exploded = 0;
  const nextEntities: VectorEntity[] = [];
  for (const entity of doc.entities) {
    if (idSet.has(entity.id) && entity.type === 'blockRef') {
      const expanded = expandBlockReference(entity, doc).map(item => ({ ...item, id: makeId('exp') }));
      nextEntities.push(...expanded);
      exploded++;
    } else {
      nextEntities.push(entity);
    }
  }
  if (!exploded) throw new Error('請選取要炸開的圖塊引用');
  return validateEngineeringDocument({ ...doc, entities: nextEntities });
}

/** Erase selected entities while enforcing layer lock rules. */
export function eraseEntities(doc: EngineeringDocument, selectedIds: string[]): EngineeringDocument {
  if (!selectedIds.length) throw new Error('請先選取要刪除的實體');
  assertEditableEntities(doc, selectedIds);
  const idSet = new Set(selectedIds);
  const entities = doc.entities.filter(e => !idSet.has(e.id));
  return validateEngineeringDocument(syncAssociativeDimensions({ ...doc, entities }));
}
