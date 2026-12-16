import type { EngineeringDocument, VectorEntity, VectorLayer, VectorLineType } from './document';

export const DEFAULT_LAYERS: VectorLayer[] = [
  { name: 'geometry', visible: true, locked: false, printable: true, color: '#0f172a', lineType: 'continuous', lineWeight: 0.5 },
  { name: 'hidden', visible: true, locked: false, printable: true, color: '#475569', lineType: 'hidden', lineWeight: 0.25 },
  { name: 'tangent', visible: true, locked: false, printable: true, color: '#475569', lineType: 'continuous', lineWeight: 0.18 },
  { name: 'center', visible: true, locked: false, printable: true, color: '#dc2626', lineType: 'center', lineWeight: 0.18 },
  { name: 'dimensions', visible: true, locked: false, printable: true, color: '#0284c7', lineType: 'continuous', lineWeight: 0.18 },
  { name: 'hatch', visible: true, locked: false, printable: true, color: '#64748b', lineType: 'continuous', lineWeight: 0.18 },
  { name: 'notes', visible: true, locked: false, printable: true, color: '#1e293b', lineType: 'continuous', lineWeight: 0.25 },
];

export function fallbackLayer(name: string): VectorLayer {
  const builtin = DEFAULT_LAYERS.find(layer => layer.name === name);
  if (builtin) return { ...builtin };
  const lineType: VectorLineType = name === 'hidden' ? 'hidden' : name === 'center' ? 'center' : 'continuous';
  return { name, visible: true, locked: false, printable: true, color: '#0f172a', lineType, lineWeight: 0.35 };
}

export function getDocumentLayers(doc: EngineeringDocument): VectorLayer[] {
  const byName = new Map<string, VectorLayer>();
  for (const base of DEFAULT_LAYERS) byName.set(base.name, { ...base });
  for (const custom of doc.layers ?? []) byName.set(custom.name, { ...custom });
  for (const entity of doc.entities) {
    if (!byName.has(entity.layer)) byName.set(entity.layer, fallbackLayer(entity.layer));
  }
  return [...byName.values()];
}

export function resolveLayer(doc: EngineeringDocument, layerName: string): VectorLayer {
  const explicit = doc.layers?.find(layer => layer.name === layerName);
  if (explicit) return explicit;
  return fallbackLayer(layerName);
}

export interface ResolvedEntityStyle {
  color: string;
  lineType: VectorLineType;
  lineWeight: number;
  visible: boolean;
  locked: boolean;
  printable: boolean;
  dasharray: string;
  dxfLineType: string;
  dxfColorIndex: number;
}

export function lineTypeDashArray(lineType: VectorLineType): string {
  switch (lineType) {
    case 'hidden': return '2 1';
    case 'center': return '4 1 1 1';
    case 'dashed': return '3 1.5';
    default: return '';
  }
}

export function lineTypeDxfName(lineType: VectorLineType): string {
  switch (lineType) {
    case 'hidden': return 'HIDDEN';
    case 'center': return 'CENTER';
    case 'dashed': return 'DASHED';
    default: return 'CONTINUOUS';
  }
}

/** Approximate AutoCAD Color Index (ACI 1..7) from hex color for crisp DXF interchange. */
export function hexToAci(color: string): number {
  const hex = color.trim().toLowerCase();
  const match = /^#([0-9a-f]{6})$/.exec(hex);
  if (!match) return 7;
  const r = parseInt(match[1].slice(0, 2), 16);
  const g = parseInt(match[1].slice(2, 4), 16);
  const b = parseInt(match[1].slice(4, 6), 16);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (max - min < 32) return max < 110 ? 7 : 8; // white/black or gray
  if (r > g + 45 && r > b + 45) return 1; // red
  if (r > 180 && g > 150 && b < 90) return 2; // yellow
  if (g > r + 35 && g > b + 35) return 3; // green
  if (g > 120 && b > 140 && r < 110) return 4; // cyan
  if (b > r + 40 && b > g + 20) return 5; // blue
  if (r > 140 && b > 140 && g < 110) return 6; // magenta
  return 7;
}

export function resolveEntityStyle(doc: EngineeringDocument, entity: VectorEntity): ResolvedEntityStyle {
  const layer = resolveLayer(doc, entity.layer);
  const color = entity.color ?? layer.color;
  const lineType = entity.lineType ?? (entity.layer === 'tangent' && doc.settings.tangentEdges === 'dashed' ? 'dashed' : layer.lineType);
  const lineWeight = entity.lineWeight ?? layer.lineWeight;
  return {
    color,
    lineType,
    lineWeight,
    visible: isEntityVisible(doc, entity),
    locked: layer.locked,
    printable: isEntityPrintable(doc, entity),
    dasharray: lineTypeDashArray(lineType),
    dxfLineType: lineTypeDxfName(lineType),
    dxfColorIndex: hexToAci(color),
  };
}

export function isEntityVisible(doc: EngineeringDocument, entity: VectorEntity): boolean {
  return resolveLayer(doc, entity.layer).visible && !(entity.layer === 'tangent' && doc.settings.tangentEdges === 'hidden');
}

export function isEntityLocked(doc: EngineeringDocument, entity: VectorEntity): boolean {
  return resolveLayer(doc, entity.layer).locked;
}

export function isEntitySelectable(doc: EngineeringDocument, entity: VectorEntity): boolean {
  const layer = resolveLayer(doc, entity.layer);
  return isEntityVisible(doc, entity) && !layer.locked;
}

export function isEntityPrintable(doc: EngineeringDocument, entity: VectorEntity): boolean {
  const layer = resolveLayer(doc, entity.layer);
  return isEntityVisible(doc, entity) && layer.printable;
}

export function assertEditableEntities(doc: EngineeringDocument, ids: string[]): void {
  const idSet = new Set(ids);
  for (const entity of doc.entities) {
    if (!idSet.has(entity.id)) continue;
    const layer = resolveLayer(doc, entity.layer);
    if (layer.locked) {
      throw new Error(`圖層「${layer.name}」已鎖定，無法編輯實體 ${entity.id}`);
    }
  }
}

export function upsertLayer(doc: EngineeringDocument, layer: VectorLayer): EngineeringDocument {
  const name = layer.name.trim();
  if (!name || name.length > 100) throw new Error('圖層名稱無效');
  const existing = getDocumentLayers(doc);
  const nextLayers = existing.some(l => l.name === name)
    ? existing.map(l => (l.name === name ? { ...layer, name } : l))
    : [...existing, { ...layer, name }];
  return { ...doc, layers: nextLayers };
}

export function deleteLayer(doc: EngineeringDocument, name: string): EngineeringDocument {
  if (name === 'geometry') throw new Error('預設主圖層 geometry 不可刪除');
  if (doc.entities.some(entity => entity.layer === name)) {
    throw new Error(`圖層「${name}」仍包含實體，請先搬移或刪除實體`);
  }
  const nextLayers = getDocumentLayers(doc).filter(layer => layer.name !== name);
  return { ...doc, layers: nextLayers };
}
