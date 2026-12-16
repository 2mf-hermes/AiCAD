import { resolveScalar, type EngineeringDocument, type VectorEntity } from './document';
import { computeDimensionGeometry, computeHatchSegments, expandBlockReference, resolveHatchBoundary } from './cad2d';
import { getDocumentLayers, hexToAci, isEntityPrintable, isEntityVisible, lineTypeDxfName, resolveEntityStyle } from './layers';

export interface VectorExportOptions {
  cutting?: boolean;
  forOutput?: boolean;
}

export function vectorNumbers(entity: VectorEntity, doc: EngineeringDocument): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(entity.params)) {
    out[k] = resolveScalar(v, doc.parameters);
  }
  return out;
}

function escapeXml(value: string): string {
  return value.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[ch]!));
}

export function splineSvgPath(points: Array<[number, number]>, closed = false): string {
  if (points.length < 2) return '';
  if (points.length === 2) return `M ${points[0][0]} ${points[0][1]} L ${points[1][0]} ${points[1][1]}`;
  let d = `M ${points[0][0]} ${points[0][1]}`;
  for (let i = 1; i < points.length - 1; i++) {
    const mx = (points[i][0] + points[i + 1][0]) / 2;
    const my = (points[i][1] + points[i + 1][1]) / 2;
    d += ` Q ${points[i][0]} ${points[i][1]} ${mx} ${my}`;
  }
  const last = points[points.length - 1];
  d += ` L ${last[0]} ${last[1]}`;
  if (closed) d += ' Z';
  return d;
}

export function shouldIncludeEntity(doc: EngineeringDocument, entity: VectorEntity, options?: VectorExportOptions): boolean {
  const visibleOk = options?.forOutput ? isEntityPrintable(doc, entity) : isEntityVisible(doc, entity);
  if (!visibleOk) return false;
  if (options?.cutting) {
    if (entity.type === 'dimension' || entity.type === 'hatch' || entity.type === 'text') return false;
    if (doc.drawingSource && (entity.id.startsWith('detail.') || !entity.id.includes('.front.visible.'))) return false;
    return entity.layer === 'geometry';
  }
  return true;
}

function textBoundsPoints(text: string, x: number, y: number, height: number, centered = false): Array<[number, number]> {
  const width = Array.from(text).reduce((sum, char) => sum + (char.codePointAt(0)! > 0x2ff ? 1 : 0.65) * height, 0);
  const left = x - (centered ? width / 2 : 0);
  return [[left, y - height], [left + width, y + height * 0.4]];
}

function entityPointsForBounds(entity: VectorEntity, doc: EngineeringDocument): Array<[number, number]> {
  const p = vectorNumbers(entity, doc);
  if (entity.type === 'line') return [[p.x1, p.y1], [p.x2, p.y2]];
  if (entity.type === 'circle' || entity.type === 'arc') {
    return [[p.x - p.radius, p.y - p.radius], [p.x + p.radius, p.y + p.radius]];
  }
  if (entity.type === 'rect') return [[p.x, p.y], [p.x + p.width, p.y + p.height]];
  if (entity.type === 'text') {
    const h = p.height || 3;
    return textBoundsPoints(entity.text ?? '', p.x, p.y, h);
  }
  if (entity.type === 'spline') return entity.points ?? [];
  if (entity.type === 'hatch') return resolveHatchBoundary(entity, doc);
  if (entity.type === 'blockRef') {
    return expandBlockReference(entity, doc).flatMap(child => entityPointsForBounds(child, doc));
  }
  if (entity.type === 'dimension') {
    const geom = computeDimensionGeometry(entity, doc);
    if (!geom) return [];
    const angle = geom.textAngleDeg * Math.PI / 180;
    const pts = textBoundsPoints(geom.label, geom.textX, geom.textY, geom.textHeight, true).map(([x, y]): [number, number] => {
      const dx = x - geom.textX, dy = y - geom.textY;
      return [geom.textX + dx * Math.cos(angle) - dy * Math.sin(angle), geom.textY + dx * Math.sin(angle) + dy * Math.cos(angle)];
    });
    for (const l of geom.lines) pts.push([l.x1, l.y1], [l.x2, l.y2]);
    for (const a of geom.arrows) pts.push([a.tipX, a.tipY], [a.base1X, a.base1Y], [a.base2X, a.base2Y]);
    return pts;
  }
  return [];
}

/** Returns [minX, minY, width, height] in document units. */
export function vectorBounds(doc: EngineeringDocument, cutting = false, forOutput = false): [number, number, number, number] {
  const pts: Array<[number, number]> = [];
  for (const entity of doc.entities) {
    if (!shouldIncludeEntity(doc, entity, { cutting, forOutput })) continue;
    pts.push(...entityPointsForBounds(entity, doc));
  }
  if (!pts.length) return [0, 0, 100, 100];
  const xs = pts.map(p => p[0]);
  const ys = pts.map(p => p[1]);
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  const maxX = Math.max(...xs);
  const maxY = Math.max(...ys);
  return [minX, minY, Math.max(1, maxX - minX), Math.max(1, maxY - minY)];
}

export function vectorElement(entity: VectorEntity, doc: EngineeringDocument, options?: VectorExportOptions): string {
  const style = resolveEntityStyle(doc, entity);
  const strokeWidth = Math.max(0.2, style.lineWeight);
  const dashAttr = style.dasharray ? ` stroke-dasharray="${style.dasharray}"` : '';
  const p = vectorNumbers(entity, doc);

  if (entity.type === 'line') {
    return `<line data-entity-id="${escapeXml(entity.id)}" data-layer="${escapeXml(entity.layer)}" x1="${p.x1}" y1="${p.y1}" x2="${p.x2}" y2="${p.y2}" stroke="${escapeXml(style.color)}" stroke-width="${strokeWidth}"${dashAttr} fill="none" />`;
  }
  if (entity.type === 'circle') {
    return `<circle data-entity-id="${escapeXml(entity.id)}" data-layer="${escapeXml(entity.layer)}" cx="${p.x}" cy="${p.y}" r="${p.radius}" stroke="${escapeXml(style.color)}" stroke-width="${strokeWidth}"${dashAttr} fill="none" />`;
  }
  if (entity.type === 'rect') {
    return `<rect data-entity-id="${escapeXml(entity.id)}" data-layer="${escapeXml(entity.layer)}" x="${p.x}" y="${p.y}" width="${p.width}" height="${p.height}" stroke="${escapeXml(style.color)}" stroke-width="${strokeWidth}"${dashAttr} fill="none" />`;
  }
  if (entity.type === 'arc') {
    const a1 = (p.startAngle * Math.PI) / 180;
    const a2 = (p.endAngle * Math.PI) / 180;
    const x1 = p.x + p.radius * Math.cos(a1);
    const y1 = p.y + p.radius * Math.sin(a1);
    const x2 = p.x + p.radius * Math.cos(a2);
    const y2 = p.y + p.radius * Math.sin(a2);
    const sweep = ((p.endAngle - p.startAngle) % 360 + 360) % 360;
    const largeArc = sweep > 180 ? 1 : 0;
    return `<path data-entity-id="${escapeXml(entity.id)}" data-layer="${escapeXml(entity.layer)}" d="M ${x1} ${y1} A ${p.radius} ${p.radius} 0 ${largeArc} 1 ${x2} ${y2}" stroke="${escapeXml(style.color)}" stroke-width="${strokeWidth}"${dashAttr} fill="none" />`;
  }
  if (entity.type === 'text') {
    return `<text data-entity-id="${escapeXml(entity.id)}" data-layer="${escapeXml(entity.layer)}" x="${p.x}" y="${p.y}" font-size="${p.height}" fill="${escapeXml(style.color)}" stroke="none" font-family="sans-serif">${escapeXml(entity.text ?? '')}</text>`;
  }
  if (entity.type === 'spline' && entity.points && entity.points.length >= 2) {
    const d = entity.params.linear === 1 ? `M ${entity.points.map(p => `${p[0]} ${p[1]}`).join(' L ')}${entity.closed ? ' Z' : ''}` : splineSvgPath(entity.points, Boolean(entity.closed));
    return `<path data-entity-id="${escapeXml(entity.id)}" data-layer="${escapeXml(entity.layer)}" d="${d}" stroke="${escapeXml(style.color)}" stroke-width="${strokeWidth}"${dashAttr} fill="none" />`;
  }
  if (entity.type === 'hatch') {
    const boundary = resolveHatchBoundary(entity, doc);
    if (boundary.length < 3) return '';
    if (entity.hatchPattern === 'solid') {
      const pts = boundary.map(([x, y]) => `${x},${y}`).join(' ');
      return `<polygon data-entity-id="${escapeXml(entity.id)}" data-layer="${escapeXml(entity.layer)}" points="${pts}" fill="${escapeXml(style.color)}" fill-opacity="0.22" stroke="${escapeXml(style.color)}" stroke-width="${Math.max(0.18, strokeWidth * 0.7)}" />`;
    }
    const segs = computeHatchSegments(entity, doc);
    const lines = segs.map(s => `<line x1="${s.x1}" y1="${s.y1}" x2="${s.x2}" y2="${s.y2}" stroke="${escapeXml(style.color)}" stroke-width="${Math.max(0.18, strokeWidth * 0.75)}" />`).join('');
    return `<g data-entity-id="${escapeXml(entity.id)}" data-layer="${escapeXml(entity.layer)}" data-hatch="${escapeXml(entity.hatchPattern ?? 'ansi31')}">${lines}</g>`;
  }
  if (entity.type === 'blockRef') {
    const expanded = expandBlockReference(entity, doc)
      .filter(child => !options?.cutting || child.layer === 'geometry')
      .map(child => vectorElement(child, doc, options))
      .join('');
    return `<g data-entity-id="${escapeXml(entity.id)}" data-block="${escapeXml(entity.blockName ?? '')}" data-layer="${escapeXml(entity.layer)}">${expanded}</g>`;
  }
  if (entity.type === 'dimension') {
    const geom = computeDimensionGeometry(entity, doc);
    if (!geom) return '';
    const lineMarkup = geom.lines
      .map(l => `<line x1="${l.x1}" y1="${l.y1}" x2="${l.x2}" y2="${l.y2}" stroke="${escapeXml(style.color)}" stroke-width="${Math.max(0.2, strokeWidth * 0.8)}" />`)
      .join('');
    const arrowMarkup = geom.arrows
      .map(a => `<polygon points="${a.tipX},${a.tipY} ${a.base1X},${a.base1Y} ${a.base2X},${a.base2Y}" fill="${escapeXml(style.color)}" stroke="none" />`)
      .join('');
    const textMarkup = `<text x="${geom.textX}" y="${geom.textY}" transform="rotate(${geom.textAngleDeg} ${geom.textX} ${geom.textY})" font-size="${geom.textHeight}" fill="${escapeXml(style.color)}" stroke="none" text-anchor="middle" font-family="sans-serif">${escapeXml(geom.label)}</text>`;
    return `<g data-entity-id="${escapeXml(entity.id)}" data-dimension="${escapeXml(geom.kind)}" data-layer="${escapeXml(entity.layer)}">${lineMarkup}${arrowMarkup}${textMarkup}</g>`;
  }
  return '';
}

export function exportVectorSvg(doc: EngineeringDocument, cutting = false, forOutput = true): string {
  const options: VectorExportOptions = { cutting, forOutput };
  const [x, y, w, h] = vectorBounds(doc, cutting, forOutput);
  const pad = Math.max(8, Math.max(w, h) * 0.08);
  const body = doc.entities
    .filter(entity => shouldIncludeEntity(doc, entity, options))
    .map(entity => vectorElement(entity, doc, options))
    .filter(Boolean)
    .join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${x - pad} ${y - pad} ${w + pad * 2} ${h + pad * 2}" width="${w + pad * 2}${doc.settings.units}" height="${h + pad * 2}${doc.settings.units}">${body}</svg>`;
}

const CRLF = '\r\n';

function dxfLine(layer: string, x1: number, y1: number, x2: number, y2: number, lineType?: string, colorIndex?: number): string {
  const parts = ['0', 'LINE', '8', layer];
  if (lineType && lineType !== 'CONTINUOUS') parts.push('6', lineType);
  if (colorIndex !== undefined) parts.push('62', String(colorIndex));
  parts.push('10', String(x1), '20', String(y1), '11', String(x2), '21', String(y2));
  return parts.join(CRLF) + CRLF;
}

function dxfEntity(entity: VectorEntity, doc: EngineeringDocument, options?: VectorExportOptions): string {
  const style = resolveEntityStyle(doc, entity);
  const lt = style.dxfLineType;
  const col = entity.color ? style.dxfColorIndex : undefined;
  const p = vectorNumbers(entity, doc);

  if (entity.type === 'line') return dxfLine(entity.layer, p.x1, p.y1, p.x2, p.y2, lt, col);
  if (entity.type === 'circle') {
    const parts = ['0', 'CIRCLE', '8', entity.layer];
    if (lt !== 'CONTINUOUS') parts.push('6', lt);
    if (col !== undefined) parts.push('62', String(col));
    parts.push('10', String(p.x), '20', String(p.y), '40', String(p.radius));
    return parts.join(CRLF) + CRLF;
  }
  if (entity.type === 'arc') {
    const parts = ['0', 'ARC', '8', entity.layer];
    if (lt !== 'CONTINUOUS') parts.push('6', lt);
    if (col !== undefined) parts.push('62', String(col));
    parts.push('10', String(p.x), '20', String(p.y), '40', String(p.radius), '50', String(p.startAngle), '51', String(p.endAngle));
    return parts.join(CRLF) + CRLF;
  }
  if (entity.type === 'rect') {
    const corners: Array<[number, number]> = [
      [p.x, p.y],
      [p.x + p.width, p.y],
      [p.x + p.width, p.y + p.height],
      [p.x, p.y + p.height],
    ];
    return corners
      .map(([x1, y1], i) => {
        const [x2, y2] = corners[(i + 1) % 4];
        return dxfLine(entity.layer, x1, y1, x2, y2, lt, col);
      })
      .join('');
  }
  if (entity.type === 'text') {
    const parts = ['0', 'TEXT', '8', entity.layer];
    if (col !== undefined) parts.push('62', String(col));
    parts.push('10', String(p.x), '20', String(p.y), '40', String(p.height), '1', entity.text ?? '');
    return parts.join(CRLF) + CRLF;
  }
  if (entity.type === 'spline' && entity.points && entity.points.length >= 2) {
    const parts = ['0', 'POLYLINE', '8', entity.layer];
    if (lt !== 'CONTINUOUS') parts.push('6', lt);
    if (col !== undefined) parts.push('62', String(col));
    parts.push('66', '1', '70', entity.closed ? '1' : '0', '10', '0', '20', '0', '30', '0');
    for (const [x, y] of entity.points) parts.push('0', 'VERTEX', '8', entity.layer, '10', String(x), '20', String(y), '30', '0');
    parts.push('0', 'SEQEND', '8', entity.layer);
    return parts.join(CRLF) + CRLF;
  }
  if (entity.type === 'hatch') {
    const segs = computeHatchSegments(entity, doc);
    if (segs.length > 0) return segs.map(s => dxfLine(entity.layer, s.x1, s.y1, s.x2, s.y2, lt, col)).join('');
    const boundary = resolveHatchBoundary(entity, doc);
    if (boundary.length >= 3) {
      return boundary
        .map(([x1, y1], i) => {
          const [x2, y2] = boundary[(i + 1) % boundary.length];
          return dxfLine(entity.layer, x1, y1, x2, y2, lt, col);
        })
        .join('');
    }
    return '';
  }
  if (entity.type === 'blockRef' && entity.blockName) {
    if (options?.cutting) {
      return expandBlockReference(entity, doc)
        .filter(child => child.layer === 'geometry')
        .map(child => dxfEntity(child, doc, options))
        .join('');
    }
    const sx = p.scaleX ?? 1;
    const sy = p.scaleY ?? 1;
    const rot = p.rotation ?? 0;
    return ['0', 'INSERT', '8', entity.layer, '2', entity.blockName, '10', String(p.x), '20', String(p.y), '41', String(sx), '42', String(sy), '50', String(rot)].join(CRLF) + CRLF;
  }
  if (entity.type === 'dimension') {
    const geom = computeDimensionGeometry(entity, doc);
    if (!geom) return '';
    const lineChunk = geom.lines.map(l => dxfLine(entity.layer, l.x1, l.y1, l.x2, l.y2, undefined, col)).join('');
    const arrowChunk = geom.arrows
      .map(a => `${dxfLine(entity.layer, a.tipX, a.tipY, a.base1X, a.base1Y, undefined, col)}${dxfLine(entity.layer, a.tipX, a.tipY, a.base2X, a.base2Y, undefined, col)}`)
      .join('');
    const textParts = ['0', 'TEXT', '8', entity.layer];
    if (col !== undefined) textParts.push('62', String(col));
    textParts.push('10', String(geom.textX), '20', String(geom.textY), '40', String(geom.textHeight), '50', String(geom.textAngleDeg), '1', geom.label);
    return `${lineChunk}${arrowChunk}${textParts.join(CRLF)}${CRLF}`;
  }
  return '';
}

function buildDxfTables(doc: EngineeringDocument, cutting = false): string {
  const allLayers = getDocumentLayers(doc);
  const layers = cutting ? allLayers.filter(l => l.name === 'geometry') : allLayers;
  const ltypes: string[] = cutting
    ? [
      '0', 'TABLE', '2', 'LTYPE', '70', '1',
      '0', 'LTYPE', '2', 'CONTINUOUS', '70', '0', '3', 'Solid line', '72', '65', '73', '0', '40', '0.0',
      '0', 'ENDTAB',
    ]
    : [
      '0', 'TABLE', '2', 'LTYPE', '70', '4',
      '0', 'LTYPE', '2', 'CONTINUOUS', '70', '0', '3', 'Solid line', '72', '65', '73', '0', '40', '0.0',
      '0', 'LTYPE', '2', 'HIDDEN', '70', '0', '3', 'Hidden', '72', '65', '73', '2', '40', '3.0', '49', '2.0', '49', '-1.0',
      '0', 'LTYPE', '2', 'CENTER', '70', '0', '3', 'Center', '72', '65', '73', '4', '40', '7.0', '49', '4.0', '49', '-1.0', '49', '1.0', '49', '-1.0',
      '0', 'LTYPE', '2', 'DASHED', '70', '0', '3', 'Dashed', '72', '65', '73', '2', '40', '4.5', '49', '3.0', '49', '-1.5',
      '0', 'ENDTAB',
    ];
  const parts: string[] = [
    '0', 'SECTION', '2', 'TABLES',
    ...ltypes,
    '0', 'TABLE', '2', 'LAYER', '70', String(layers.length),
  ];
  for (const layer of layers) {
    const aci = hexToAci(layer.color);
    const colorVal = layer.visible ? aci : -aci;
    const flags = layer.locked ? 4 : 0;
    parts.push('0', 'LAYER', '2', layer.name, '70', String(flags), '62', String(colorVal), '6', lineTypeDxfName(layer.lineType));
  }
  parts.push('0', 'ENDTAB', '0', 'ENDSEC');
  return parts.join(CRLF) + CRLF;
}

function buildDxfBlocks(doc: EngineeringDocument, options?: VectorExportOptions): string {
  if (options?.cutting || !doc.blocks?.length) return '';
  const blocksBody = doc.blocks.map(block => {
    const inner = block.entities.map(child => dxfEntity(child, doc, options)).join('');
    const head = ['0', 'BLOCK', '8', '0', '2', block.name, '70', '0', '10', String(block.baseX), '20', String(block.baseY), '30', '0.0'].join(CRLF) + CRLF;
    return `${head}${inner}0${CRLF}ENDBLK${CRLF}`;
  }).join('');
  return `0${CRLF}SECTION${CRLF}2${CRLF}BLOCKS${CRLF}${blocksBody}0${CRLF}ENDSEC${CRLF}`;
}

export function exportVectorDxf(doc: EngineeringDocument, cutting = false): string {
  if (cutting && doc.drawingSource && (doc.drawingSource.drawingViews?.scales?.front ?? 1) !== 1) {
    const scale = doc.drawingSource.drawingViews!.scales!.front!;
    const restored = structuredClone(doc);
    restored.drawingSource!.drawingViews = { ...restored.drawingSource!.drawingViews, scales: { ...restored.drawingSource!.drawingViews?.scales, front: 1 } };
    for (const entity of restored.entities.filter(e => e.id.includes('.front.visible.'))) {
      if (entity.points) entity.points = entity.points.map(([x, y]) => [x / scale, y / scale]);
      for (const key of ['x1', 'y1', 'x2', 'y2', 'x', 'y', 'radius']) if (entity.params[key] !== undefined) entity.params[key] = Number(entity.params[key]) / scale;
    }
    return exportVectorDxf(restored, true);
  }
  const options: VectorExportOptions = { cutting, forOutput: true };
  const filtered = doc.entities.filter(entity => shouldIncludeEntity(doc, entity, options));
  if (cutting) assertClosedCuttingProfiles(doc, filtered);
  const header = ['0', 'SECTION', '2', 'HEADER', '9', '$ACADVER', '1', 'AC1009', '9', '$INSUNITS', '70', doc.settings.units === 'mm' ? '4' : '1', '0', 'ENDSEC'].join(CRLF) + CRLF;
  const tables = buildDxfTables(doc, cutting);
  const blocks = buildDxfBlocks(doc, options);
  const body = filtered.map(entity => dxfEntity(entity, doc, options)).join('');
  return `${header}${tables}${blocks}0${CRLF}SECTION${CRLF}2${CRLF}ENTITIES${CRLF}${body}0${CRLF}ENDSEC${CRLF}0${CRLF}EOF${CRLF}`;
}

/** Every open segment endpoint must have exactly one mate within model tolerance. */
function assertClosedCuttingProfiles(doc: EngineeringDocument, entities: VectorEntity[]): void {
  const endpoints: Array<[number, number]> = [];
  const visit = (entity: VectorEntity) => {
    const p = vectorNumbers(entity, doc);
    if (entity.type === 'circle' || entity.type === 'rect') return;
    if (entity.type === 'blockRef') { expandBlockReference(entity, doc).filter(e => e.layer === 'geometry').forEach(visit); return; }
    if (entity.type === 'line') endpoints.push([p.x1, p.y1], [p.x2, p.y2]);
    else if (entity.type === 'arc') {
      for (const angle of [p.startAngle, p.endAngle]) endpoints.push([p.x + p.radius * Math.cos(angle * Math.PI / 180), p.y + p.radius * Math.sin(angle * Math.PI / 180)]);
    } else if (entity.type === 'spline' && entity.points?.length) {
      if (!entity.closed) endpoints.push(entity.points[0], entity.points[entity.points.length - 1]);
    } else throw new Error('切割輪廓包含不支援的幾何，請先分解為曲線');
  };
  entities.forEach(visit);
  const tolerance = Math.max(doc.settings.tolerance, 1e-6);
  if (!entities.length || endpoints.some((point, i) => endpoints.filter((other, j) => i !== j && Math.hypot(point[0] - other[0], point[1] - other[1]) <= tolerance).length !== 1)) {
    throw new Error('切割輪廓尚未封閉或存在重疊接點，請修復後再匯出');
  }
}
