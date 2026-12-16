import type { EngineeringDocument, VectorEntity } from './document';
import { resolveLayer } from './layers';

/** Add annotations only when their destination layer permits editing. */
export function addManufacturingNote(doc: EngineeringDocument, note: ManufacturingNote): EngineeringDocument {
  if (resolveLayer(doc, 'annotations').locked) throw new Error('圖層「annotations」已鎖定，無法建立製造註記');
  const added = manufacturingEntities(note);
  if (added.some(entity => doc.entities.some(existing => existing.id === entity.id))) throw new Error('製造註記 ID 已存在');
  return { ...doc, entities: [...doc.entities, ...added] };
}

export const gdtCharacteristics = {
  position: { label: '位置度', symbol: '⌖', materialCondition: true },
  straightness: { label: '直線度', symbol: '⏤', materialCondition: true },
  flatness: { label: '平面度', symbol: '⏥', materialCondition: false },
  circularity: { label: '真圓度', symbol: '○', materialCondition: false },
  cylindricity: { label: '圓柱度', symbol: '⌭', materialCondition: false },
  parallelism: { label: '平行度', symbol: '∥', materialCondition: true },
  perpendicularity: { label: '垂直度', symbol: '⟂', materialCondition: true },
  angularity: { label: '傾斜度', symbol: '∠', materialCondition: true },
  profileLine: { label: '線輪廓度', symbol: '⌒', materialCondition: false },
  profileSurface: { label: '面輪廓度', symbol: '⌓', materialCondition: false },
  circularRunout: { label: '圓偏轉', symbol: '↗', materialCondition: false },
  totalRunout: { label: '全偏轉', symbol: '⌰', materialCondition: false },
} as const;
export type GdtCharacteristic = keyof typeof gdtCharacteristics;

/** Draw symbols with document geometry so PDF does not depend on Unicode glyph coverage. */
function characteristicEntities(note: ManufacturingNote, characteristic: GdtCharacteristic): VectorEntity[] {
  const entities: VectorEntity[] = [];
  const x = note.x + 1.5, y = note.y - 1.5;
  const line = (x1: number, y1: number, x2: number, y2: number) => entities.push({ id: `mfg.${note.id}.symbol.${entities.length}`, type: 'line', layer: 'annotations', params: { x1: x + x1, y1: y + y1, x2: x + x2, y2: y + y2 } });
  const circle = (cx: number, cy: number, radius: number) => entities.push({ id: `mfg.${note.id}.symbol.${entities.length}`, type: 'circle', layer: 'annotations', params: { x: x + cx, y: y + cy, radius } });
  const arc = () => entities.push({ id: `mfg.${note.id}.symbol.${entities.length}`, type: 'spline', layer: 'annotations', points: Array.from({ length: 17 }, (_, i) => { const a = Math.PI * i / 16; return [x - 1.2 * Math.cos(a), y - 1.2 * Math.sin(a)] as [number, number]; }), params: {} });
  const arrow = (dx: number) => { line(-1 + dx, 1, 0.6 + dx, -1); line(0.6 + dx, -1, -0.2 + dx, -0.8); line(0.6 + dx, -1, 0.5 + dx, -0.2); };
  switch (characteristic) {
    case 'position': circle(0, 0, 1); line(-1.4, 0, 1.4, 0); line(0, -1.4, 0, 1.4); break;
    case 'straightness': line(-1.3, 0, 1.3, 0); break;
    case 'flatness': line(-1.4, 0.7, 0.6, 0.7); line(0.6, 0.7, 1.4, -0.7); line(1.4, -0.7, -0.6, -0.7); line(-0.6, -0.7, -1.4, 0.7); break;
    case 'circularity': circle(0, 0, 1.2); break;
    case 'cylindricity': circle(0, 0, 0.8); line(-1.4, 1.2, -0.6, -1.2); line(0.6, 1.2, 1.4, -1.2); break;
    case 'parallelism': line(-1.2, 1.2, -0.2, -1.2); line(0.2, 1.2, 1.2, -1.2); break;
    case 'perpendicularity': line(-1.3, 1, 1.3, 1); line(0, 1, 0, -1.3); break;
    case 'angularity': line(-1.2, 1, 1.2, 1); line(-1.2, 1, 0.6, -1.2); break;
    case 'profileLine': arc(); break;
    case 'profileSurface': arc(); line(-1.2, 0, 1.2, 0); break;
    case 'circularRunout': arrow(0); break;
    case 'totalRunout': arrow(-0.4); arrow(0.5); line(-1.4, 1, -0.5, 1); break;
  }
  return entities;
}

export interface ManufacturingNote {
  id: string;
  kind: 'datum' | 'gdt' | 'roughness' | 'weld' | 'hole' | 'general';
  value: string;
  datum?: string;
  modifier?: 'MMC' | 'LMC';
  characteristic?: GdtCharacteristic;
  x: number;
  y: number;
  targetX: number;
  targetY: number;
}

/** Editable vectors for manufacturing callouts. No rasterized or model-generated text. */
export function manufacturingEntities(note: ManufacturingNote): VectorEntity[] {
  if (!/^[\w.-]{1,60}$/.test(note.id) || ![note.x, note.y, note.targetX, note.targetY].every(Number.isFinite) || !note.value.trim() || note.value.length > 200) throw new Error('Invalid manufacturing annotation');
  if (!['datum', 'gdt', 'roughness', 'weld', 'hole', 'general'].includes(note.kind)) throw new Error('Invalid manufacturing annotation type');
  const id = `mfg.${note.id}`, height = 3;
  let text = note.value.trim();
  if (note.kind === 'gdt') {
    const characteristic = note.characteristic ?? 'position';
    if (!Object.hasOwn(gdtCharacteristics, characteristic)) throw new Error('無效的幾何公差特性');
    const definition = gdtCharacteristics[characteristic];
    if (note.modifier && (!['MMC', 'LMC'].includes(note.modifier) || !definition.materialCondition)) throw new Error('此幾何公差不適用指定的材料條件');
    if (note.datum && (note.datum.length > 20 || !/^[A-Z0-9]+(?:[ -][A-Z0-9]+)*$/.test(note.datum))) throw new Error('基準參照請使用大寫英文字母或數字，以空格或連字號分隔');
    if (note.datum && ['straightness', 'flatness', 'circularity', 'cylindricity'].includes(characteristic)) throw new Error('形狀公差不可指定基準參照');
    text = `${text}${note.modifier === 'MMC' ? ' Ⓜ' : note.modifier === 'LMC' ? ' Ⓛ' : ''}${note.datum ? ` | ${note.datum}` : ''}`;
  }
  if (note.kind === 'roughness') text = `Ra ${text}`;
  // CJK and full-width glyphs occupy approximately one em in the embedded font.
  const textWidth = Array.from(text).reduce((width, char) => width + (char.codePointAt(0)! > 0x2ff ? 1 : 0.65) * height, 0);
  const result: VectorEntity[] = [
    { id: `${id}.text`, type: 'text', layer: 'annotations', text, params: { x: note.x + (note.kind === 'gdt' ? 5 : 0), y: note.y, height } },
  ];
  if (note.kind === 'gdt') {
    result.push(...characteristicEntities(note, note.characteristic ?? 'position'));
    result.push({ id: `${id}.divider`, type: 'line', layer: 'annotations', params: { x1: note.x + 4, y1: note.y - height - 1, x2: note.x + 4, y2: note.y + 1 } });
  }
  if (note.kind !== 'general') result.push({ id: `${id}.leader`, type: 'line', layer: 'annotations', params: { x1: note.targetX, y1: note.targetY, x2: note.x, y2: note.y + 1 } });
  if (note.kind === 'gdt' || note.kind === 'datum') result.push({ id: `${id}.frame`, type: 'rect', layer: 'annotations', params: { x: note.x - 1, y: note.y - height - 1, width: Math.max(7, textWidth + 2) + (note.kind === 'gdt' ? 5 : 0), height: height + 2 } });
  if (note.kind === 'roughness' || note.kind === 'weld') {
    result.push({ id: `${id}.symbol1`, type: 'line', layer: 'annotations', params: { x1: note.x - 5, y1: note.y - 2, x2: note.x - 3, y2: note.y + 1 } });
    result.push({ id: `${id}.symbol2`, type: 'line', layer: 'annotations', params: { x1: note.x - 3, y1: note.y + 1, x2: note.kind === 'weld' ? note.x - 5 : note.x, y2: note.y - 5 } });
  }
  return result;
}
