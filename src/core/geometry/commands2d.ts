import { validateEngineeringDocument, type DimensionKind, type EngineeringDocument, type HatchPattern, type VectorEntity } from './document';
import {
  alignEntities,
  copyEntities,
  createBlockFromSelection,
  createDimensionFromSelection,
  createHatchFromSelection,
  eraseEntities,
  explodeBlockReferences,
  extendEntityAtPoint,
  insertBlockInstance,
  matchEntityProperties,
  mirrorEntitiesAcrossLine,
  polarArrayEntities,
  rectangularArrayEntities,
  syncAssociativeDimensions,
  trimEntityAtPoint,
} from './cad2d';
import { assertEditableEntities } from './layers';
import { moveVectors, offsetVector, transformVectors } from './edit';

export type Cad2DToolId =
  | 'select'
  | 'line'
  | 'circle'
  | 'rect'
  | 'arc'
  | 'spline'
  | 'text'
  | 'trim'
  | 'extend'
  | 'move'
  | 'copy'
  | 'offset'
  | 'rotate'
  | 'mirror'
  | 'align'
  | 'matchprop'
  | 'dim-linear'
  | 'dim-aligned'
  | 'dim-radius'
  | 'dim-diameter'
  | 'dim-angular'
  | 'dim-ordinate';

export interface ParsedPointInput {
  x: number;
  y: number;
}

export function parsePointToken(token: string, origin: { x: number; y: number } = { x: 0, y: 0 }): ParsedPointInput | null {
  const raw = token.trim();
  if (!raw) return null;
  // Polar relative: @dist<angle
  const polar = /^@(-?\d+(?:\.\d+)?)<(-?\d+(?:\.\d+)?)$/.exec(raw);
  if (polar) {
    const dist = Number(polar[1]);
    const deg = Number(polar[2]);
    if (!Number.isFinite(dist) || !Number.isFinite(deg)) return null;
    const rad = (deg * Math.PI) / 180;
    return { x: origin.x + Math.cos(rad) * dist, y: origin.y + Math.sin(rad) * dist };
  }
  // Cartesian relative: @dx,dy
  const rel = /^@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/.exec(raw);
  if (rel) {
    const dx = Number(rel[1]);
    const dy = Number(rel[2]);
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) return null;
    return { x: origin.x + dx, y: origin.y + dy };
  }
  // Absolute: x,y
  const abs = /^(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/.exec(raw);
  if (abs) {
    const x = Number(abs[1]);
    const y = Number(abs[2]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    return { x, y };
  }
  return null;
}

export interface CommandDefinition {
  canonical: string;
  aliases: string[];
  label: string;
  syntax: string;
  tool?: Cad2DToolId;
}

export const CAD_2D_COMMANDS: CommandDefinition[] = [
  { canonical: 'SELECT', aliases: ['SEL', 'ESC'], label: '選取', syntax: 'SEL', tool: 'select' },
  { canonical: 'LINE', aliases: ['L'], label: '直線', syntax: 'L [x1,y1 x2,y2]', tool: 'line' },
  { canonical: 'CIRCLE', aliases: ['C'], label: '圓', syntax: 'C [cx,cy r]', tool: 'circle' },
  { canonical: 'RECT', aliases: ['REC'], label: '矩形', syntax: 'REC [x,y w h]', tool: 'rect' },
  { canonical: 'ARC', aliases: ['A'], label: '圓弧', syntax: 'A [cx,cy r start end]', tool: 'arc' },
  { canonical: 'SPLINE', aliases: ['SPL'], label: '樣條曲線', syntax: 'SPL [x1,y1 x2,y2 x3,y3 ...]', tool: 'spline' },
  { canonical: 'TEXT', aliases: ['T', 'DT'], label: '文字', syntax: 'T [x,y height text]', tool: 'text' },
  { canonical: 'MOVE', aliases: ['M'], label: '移動', syntax: 'M [dx,dy]', tool: 'move' },
  { canonical: 'COPY', aliases: ['CO', 'CP'], label: '複製', syntax: 'CO [dx,dy]', tool: 'copy' },
  { canonical: 'OFFSET', aliases: ['O'], label: '偏移', syntax: 'O [distance]', tool: 'offset' },
  { canonical: 'TRIM', aliases: ['TR'], label: '修剪', syntax: 'TR [x,y]', tool: 'trim' },
  { canonical: 'EXTEND', aliases: ['EX'], label: '延伸', syntax: 'EX [x,y]', tool: 'extend' },
  { canonical: 'ROTATE', aliases: ['RO'], label: '旋轉', syntax: 'RO [angle [cx,cy]]', tool: 'rotate' },
  { canonical: 'MIRROR', aliases: ['MI'], label: '鏡射', syntax: 'MI [x1,y1 x2,y2 | X | Y]', tool: 'mirror' },
  { canonical: 'ARRAY', aliases: ['AR'], label: '陣列', syntax: 'AR cols rows dx dy | AR POLAR cx,cy count [angle]' },
  { canonical: 'ALIGN', aliases: ['AL'], label: '對齊', syntax: 'AL [s1 s2 d1 d2 [SCALE]]', tool: 'align' },
  { canonical: 'MATCHPROP', aliases: ['MA'], label: '性質複製', syntax: 'MA', tool: 'matchprop' },
  { canonical: 'BLOCK', aliases: ['B'], label: '建立圖塊', syntax: 'B name [bx,by]' },
  { canonical: 'INSERT', aliases: ['I'], label: '插入圖塊', syntax: 'I name x,y [scale] [rot]' },
  { canonical: 'EXPLODE', aliases: ['X'], label: '炸開圖塊', syntax: 'X' },
  { canonical: 'HATCH', aliases: ['H'], label: '剖面填充', syntax: 'H [ansi31|cross|horizontal|solid] [spacing] [angle]' },
  { canonical: 'DIM', aliases: ['D', 'DIMLIN', 'DIMALI', 'DIMRAD', 'DIMDIA', 'DIMANG', 'DIMORD'], label: '關聯尺寸', syntax: 'DIM [linear|aligned|radius|diameter|angular|ordinate] [offset]', tool: 'dim-aligned' },
  { canonical: 'ERASE', aliases: ['E', 'DEL'], label: '刪除', syntax: 'E' },
  { canonical: 'OSNAP', aliases: ['OS'], label: '切換 OSNAP', syntax: 'OS [ON|OFF]' },
  { canonical: 'ORTHO', aliases: ['F8'], label: '切換正交', syntax: 'ORTHO [ON|OFF]' },
  { canonical: 'ZOOM', aliases: ['Z'], label: '縮放檢視', syntax: 'Z [EXTENTS]' },
  { canonical: 'UNDO', aliases: ['U'], label: '復原', syntax: 'U' },
  { canonical: 'REDO', aliases: ['Y'], label: '重做', syntax: 'REDO' },
];

const ALIAS_MAP = new Map<string, string>();
for (const def of CAD_2D_COMMANDS) {
  ALIAS_MAP.set(def.canonical, def.canonical);
  for (const alias of def.aliases) ALIAS_MAP.set(alias.toUpperCase(), def.canonical);
}

export function resolveCommandAlias(rawVerb: string): string | null {
  const key = rawVerb.trim().toUpperCase();
  return ALIAS_MAP.get(key) ?? null;
}

export interface ExecuteCommandContext {
  doc: EngineeringDocument;
  selectedIds: string[];
  activeLayer: string;
}

export interface ExecuteCommandResult {
  handled: boolean;
  doc?: EngineeringDocument;
  activateTool?: Cad2DToolId;
  selectIds?: string[];
  toggleOsnap?: boolean | 'toggle';
  toggleOrtho?: boolean | 'toggle';
  zoomFit?: boolean;
  undo?: boolean;
  redo?: boolean;
  message: string;
}

function makeEntityId(prefix: string): string {
  const raw = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID().slice(0, 8)
    : Math.random().toString(36).slice(2, 10);
  return `${prefix}_${raw}`;
}

export function executeCad2DCommand(input: string, ctx: ExecuteCommandContext): ExecuteCommandResult {
  const trimmed = input.trim();
  if (!trimmed) return { handled: false, message: '' };
  const tokens = trimmed.split(/\s+/);
  const rawVerb = tokens[0].toUpperCase();
  const canonical = resolveCommandAlias(rawVerb);
  if (!canonical) return { handled: false, message: `無法辨識指令「${tokens[0]}」` };
  const args = tokens.slice(1);
  const { doc, selectedIds, activeLayer } = ctx;

  if (canonical === 'SELECT') return { handled: true, activateTool: 'select', message: '已切換至選取工具' };
  if (canonical === 'ZOOM') return { handled: true, zoomFit: true, message: '已縮放至全圖範圍' };
  if (canonical === 'UNDO') return { handled: true, undo: true, message: '已復原上一步' };
  if (canonical === 'REDO') return { handled: true, redo: true, message: '已重做上一步' };
  if (canonical === 'OSNAP') {
    const toggleOsnap = args[0]?.toUpperCase() === 'ON' ? true : args[0]?.toUpperCase() === 'OFF' ? false : 'toggle';
    return { handled: true, toggleOsnap, message: '已更新物件鎖點 (OSNAP) 設定' };
  }
  if (canonical === 'ORTHO') {
    const toggleOrtho = args[0]?.toUpperCase() === 'ON' ? true : args[0]?.toUpperCase() === 'OFF' ? false : 'toggle';
    return { handled: true, toggleOrtho, message: '已更新正交模式 (ORTHO) 設定' };
  }

  if (canonical === 'LINE') {
    if (args.length < 2) return { handled: true, activateTool: 'line', message: '直線工具：請於畫布依序點選起點與終點，或輸入 L x1,y1 x2,y2' };
    const p1 = parsePointToken(args[0]);
    const p2 = p1 ? parsePointToken(args[1], p1) : null;
    if (!p1 || !p2) throw new Error('LINE 座標格式錯誤，範例：L 0,0 80,0 或 L 0,0 @80<0');
    const ent: VectorEntity = {
      id: makeEntityId('line'),
      type: 'line',
      layer: activeLayer,
      params: { x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y },
    };
    const next = validateEngineeringDocument({ ...doc, entities: [...doc.entities, ent] });
    return { handled: true, doc: next, selectIds: [ent.id], message: `已繪製直線 ${ent.id}` };
  }

  if (canonical === 'CIRCLE') {
    if (args.length < 2) return { handled: true, activateTool: 'circle', message: '圓工具：請於畫布點選圓心與半徑，或輸入 C cx,cy r' };
    const c = parsePointToken(args[0]);
    const r = Number(args[1]);
    if (!c || !Number.isFinite(r) || r <= 0) throw new Error('CIRCLE 參數錯誤，範例：C 40,20 12');
    const ent: VectorEntity = {
      id: makeEntityId('circle'),
      type: 'circle',
      layer: activeLayer,
      params: { x: c.x, y: c.y, radius: r },
    };
    const next = validateEngineeringDocument({ ...doc, entities: [...doc.entities, ent] });
    return { handled: true, doc: next, selectIds: [ent.id], message: `已繪製圓 ${ent.id} (R=${r})` };
  }

  if (canonical === 'RECT') {
    if (args.length < 2) return { handled: true, activateTool: 'rect', message: '矩形工具：請於畫布點選兩對角，或輸入 REC x,y w h' };
    const p1 = parsePointToken(args[0]);
    if (!p1) throw new Error('RECT 起點錯誤，範例：REC 0,0 80 40');
    let width: number;
    let height: number;
    let x = p1.x;
    let y = p1.y;
    const p2 = parsePointToken(args[1], p1);
    if (p2) {
      x = Math.min(p1.x, p2.x);
      y = Math.min(p1.y, p2.y);
      width = Math.abs(p2.x - p1.x);
      height = Math.abs(p2.y - p1.y);
    } else {
      width = Number(args[1]);
      height = Number(args[2]);
    }
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
      throw new Error('RECT 寬高必須為正數，範例：REC 0,0 80 40');
    }
    const ent: VectorEntity = {
      id: makeEntityId('rect'),
      type: 'rect',
      layer: activeLayer,
      params: { x, y, width, height },
    };
    const next = validateEngineeringDocument({ ...doc, entities: [...doc.entities, ent] });
    return { handled: true, doc: next, selectIds: [ent.id], message: `已繪製矩形 ${ent.id} (${width}×${height})` };
  }

  if (canonical === 'ARC') {
    if (args.length < 4) return { handled: true, activateTool: 'arc', message: '圓弧工具：請於畫布點選圓心與起終點，或輸入 A cx,cy r start end' };
    const c = parsePointToken(args[0]);
    const radius = Number(args[1]);
    const startAngle = Number(args[2]);
    const endAngle = Number(args[3]);
    if (!c || !Number.isFinite(radius) || radius <= 0 || !Number.isFinite(startAngle) || !Number.isFinite(endAngle)) {
      throw new Error('ARC 參數錯誤，範例：A 40,20 15 0 180');
    }
    const ent: VectorEntity = {
      id: makeEntityId('arc'),
      type: 'arc',
      layer: activeLayer,
      params: { x: c.x, y: c.y, radius, startAngle, endAngle },
    };
    const next = validateEngineeringDocument({ ...doc, entities: [...doc.entities, ent] });
    return { handled: true, doc: next, selectIds: [ent.id], message: `已繪製圓弧 ${ent.id}` };
  }

  if (canonical === 'SPLINE') {
    if (args.length < 2) return { handled: true, activateTool: 'spline', message: '樣條曲線工具：請於畫布連續點選控制點並雙擊結束，或輸入 SPL x1,y1 x2,y2 x3,y3' };
    const pts: Array<[number, number]> = [];
    let prev = { x: 0, y: 0 };
    for (const tok of args) {
      const pt = parsePointToken(tok, prev);
      if (!pt) throw new Error(`無效控制點座標：${tok}`);
      pts.push([pt.x, pt.y]);
      prev = pt;
    }
    const ent: VectorEntity = {
      id: makeEntityId('spline'),
      type: 'spline',
      layer: activeLayer,
      params: {},
      points: pts,
    };
    const next = validateEngineeringDocument({ ...doc, entities: [...doc.entities, ent] });
    return { handled: true, doc: next, selectIds: [ent.id], message: `已繪製樣條曲線 ${ent.id}（${pts.length} 控制點）` };
  }

  if (canonical === 'TEXT') {
    if (args.length < 3) return { handled: true, activateTool: 'text', message: '文字工具：請輸入 T x,y height 文字內容' };
    const pt = parsePointToken(args[0]);
    const height = Number(args[1]);
    const text = args.slice(2).join(' ');
    if (!pt || !Number.isFinite(height) || height <= 0 || !text) throw new Error('TEXT 格式錯誤，範例：T 10,10 4 NOTE');
    const ent: VectorEntity = {
      id: makeEntityId('text'),
      type: 'text',
      layer: activeLayer === 'geometry' ? 'notes' : activeLayer,
      params: { x: pt.x, y: pt.y, height },
      text,
    };
    const next = validateEngineeringDocument({ ...doc, entities: [...doc.entities, ent] });
    return { handled: true, doc: next, selectIds: [ent.id], message: `已加入註記文字 ${ent.id}` };
  }

  if (canonical === 'MOVE') {
    if (!args.length) return { handled: true, activateTool: 'move', message: '移動工具：請點選基準點與目標點，或輸入 M dx,dy' };
    const delta = parsePointToken(args[0]) ?? (args.length >= 2 ? { x: Number(args[0]), y: Number(args[1]) } : null);
    if (!delta || !Number.isFinite(delta.x) || !Number.isFinite(delta.y)) throw new Error('MOVE 格式錯誤，範例：M 10,5');
    const next = moveVectors(doc, selectedIds, delta.x, delta.y);
    return { handled: true, doc: next, message: `已移動 ${selectedIds.length} 個實體 (${delta.x}, ${delta.y})` };
  }

  if (canonical === 'COPY') {
    if (!args.length) return { handled: true, activateTool: 'copy', message: '複製工具：請點選基準點與目標點，或輸入 CO dx,dy' };
    const delta = parsePointToken(args[0]) ?? (args.length >= 2 ? { x: Number(args[0]), y: Number(args[1]) } : null);
    if (!delta || !Number.isFinite(delta.x) || !Number.isFinite(delta.y)) throw new Error('COPY 格式錯誤，範例：CO 20,0');
    const next = copyEntities(doc, selectedIds, delta.x, delta.y);
    return { handled: true, doc: next, message: `已複製 ${selectedIds.length} 個實體 (${delta.x}, ${delta.y})` };
  }

  if (canonical === 'OFFSET') {
    if (!args.length) return { handled: true, activateTool: 'offset', message: '偏移工具：請輸入 O 偏移距離，例如 O 5' };
    const distance = Number(args[0]);
    if (!Number.isFinite(distance) || distance === 0) throw new Error('OFFSET 距離必須為非零數值');
    const targets = doc.entities.filter(e => selectedIds.includes(e.id));
    if (!targets.length) throw new Error('請先選取要偏移的實體');
    assertEditableEntities(doc, selectedIds);
    const created = targets.map(t => ({ ...offsetVector(t, doc, distance), id: makeEntityId('off') }));
    const next = validateEngineeringDocument(syncAssociativeDimensions({ ...doc, entities: [...doc.entities, ...created] }));
    return { handled: true, doc: next, selectIds: created.map(c => c.id), message: `已偏移產生 ${created.length} 個實體（距離 ${distance}）` };
  }

  if (canonical === 'TRIM') {
    if (!args.length) return { handled: true, activateTool: 'trim', message: '修剪工具 (TRIM)：請直接點選要裁除的線段或圓弧區段' };
    const pick = parsePointToken(args[0]);
    const targetId = args[1] ?? selectedIds[0];
    if (!pick || !targetId) throw new Error('TRIM 格式：先選取實體再輸入 TR x,y，或切換 TRIM 工具直接點選');
    const next = trimEntityAtPoint(doc, targetId, pick);
    return { handled: true, doc: next, message: `已修剪實體 ${targetId}` };
  }

  if (canonical === 'EXTEND') {
    if (!args.length) return { handled: true, activateTool: 'extend', message: '延伸工具 (EXTEND)：請直接點選欲延伸線段的端點側' };
    const pick = parsePointToken(args[0]);
    const targetId = args[1] ?? selectedIds[0];
    if (!pick || !targetId) throw new Error('EXTEND 格式：先選取直線再輸入 EX x,y，或切換 EXTEND 工具直接點選');
    const next = extendEntityAtPoint(doc, targetId, pick);
    return { handled: true, doc: next, message: `已延伸實體 ${targetId}` };
  }

  if (canonical === 'ROTATE') {
    if (!args.length) return { handled: true, activateTool: 'rotate', message: '旋轉工具：請輸入 RO 角度 [中心點x,y]，例如 RO 90 0,0' };
    const angle = Number(args[0]);
    const center = args[1] ? parsePointToken(args[1]) : { x: 0, y: 0 };
    if (!Number.isFinite(angle) || !center) throw new Error('ROTATE 格式錯誤，範例：RO 45 40,20');
    const next = transformVectors(doc, selectedIds, 'rotate', center.x, center.y, angle);
    return { handled: true, doc: next, message: `已旋轉 ${selectedIds.length} 個實體 ${angle}°` };
  }

  if (canonical === 'MIRROR') {
    if (!args.length) return { handled: true, activateTool: 'mirror', message: '鏡射工具：請於畫布點選鏡射軸兩點，或輸入 MI x1,y1 x2,y2' };
    const upper = args[0].toUpperCase();
    if (upper === 'X' || upper === 'Y') {
      const next = transformVectors(doc, selectedIds, upper === 'X' ? 'mirrorX' : 'mirrorY', 0, 0, 0);
      return { handled: true, doc: next, message: `已沿 ${upper} 軸鏡射 ${selectedIds.length} 個實體` };
    }
    const p1 = parsePointToken(args[0]);
    const p2 = p1 && args[1] ? parsePointToken(args[1], p1) : null;
    if (!p1 || !p2) throw new Error('MIRROR 格式錯誤，範例：MI 0,0 0,100 或 MI X');
    const keepSource = args[2]?.toUpperCase() === 'KEEP';
    const next = mirrorEntitiesAcrossLine(doc, selectedIds, p1.x, p1.y, p2.x, p2.y, keepSource);
    return { handled: true, doc: next, message: `已沿自訂軸線鏡射 ${selectedIds.length} 個實體` };
  }

  if (canonical === 'ARRAY') {
    if (args[0]?.toUpperCase() === 'POLAR') {
      const center = args[1] ? parsePointToken(args[1]) : null;
      const count = Number(args[2]);
      const angle = args[3] !== undefined ? Number(args[3]) : 360;
      if (!center || !Number.isInteger(count)) throw new Error('環形陣列格式：AR POLAR cx,cy count [angle]');
      const next = polarArrayEntities(doc, selectedIds, center.x, center.y, count, angle);
      return { handled: true, doc: next, message: `已完成環形陣列（${count} 份，總角度 ${angle}°）` };
    }
    if (args.length < 4) throw new Error('矩形陣列格式：AR cols rows dx dy，或環形：AR POLAR cx,cy count [angle]');
    const cols = Number(args[0]);
    const rows = Number(args[1]);
    const dx = Number(args[2]);
    const dy = Number(args[3]);
    const next = rectangularArrayEntities(doc, selectedIds, cols, rows, dx, dy);
    return { handled: true, doc: next, message: `已完成矩形陣列 ${cols}×${rows}` };
  }

  if (canonical === 'ALIGN') {
    if (args.length < 4) return { handled: true, activateTool: 'align', message: '對齊工具：請點選 來源點1→目標點1→來源點2→目標點2，或輸入 AL s1 s2 d1 d2 [SCALE]' };
    const s1 = parsePointToken(args[0]);
    const s2 = parsePointToken(args[1]);
    const d1 = parsePointToken(args[2]);
    const d2 = parsePointToken(args[3]);
    if (!s1 || !s2 || !d1 || !d2) throw new Error('ALIGN 座標格式錯誤，範例：AL 0,0 10,0 20,20 20,30');
    const scale = args[4]?.toUpperCase() === 'SCALE';
    const next = alignEntities(doc, selectedIds, s1, s2, d1, d2, scale);
    return { handled: true, doc: next, message: `已完成對齊${scale ? '（含等比縮放）' : ''}` };
  }

  if (canonical === 'MATCHPROP') {
    if (selectedIds.length >= 2) {
      const [sourceId, ...targetIds] = selectedIds;
      const next = matchEntityProperties(doc, sourceId, targetIds);
      return { handled: true, doc: next, message: `已將 ${sourceId} 的圖層與線型屬性複製至 ${targetIds.length} 個目標實體` };
    }
    return { handled: true, activateTool: 'matchprop', message: '性質複製 (MATCHPROP)：請先點選來源實體，再點選目標實體' };
  }

  if (canonical === 'BLOCK') {
    const name = args[0] || `block_${(doc.blocks?.length ?? 0) + 1}`;
    const base = args[1] ? parsePointToken(args[1]) ?? undefined : undefined;
    const next = createBlockFromSelection(doc, selectedIds, name, base, activeLayer);
    const created = next.entities[next.entities.length - 1];
    return { handled: true, doc: next, selectIds: created ? [created.id] : [], message: `已建立圖塊「${name}」並置換為圖塊引用` };
  }

  if (canonical === 'INSERT') {
    if (args.length < 2) throw new Error('INSERT 格式：I 圖塊名稱 x,y [scale] [rotation]');
    const name = args[0];
    const pt = parsePointToken(args[1]);
    const scale = args[2] !== undefined ? Number(args[2]) : 1;
    const rot = args[3] !== undefined ? Number(args[3]) : 0;
    if (!pt || !Number.isFinite(scale) || !Number.isFinite(rot)) throw new Error('INSERT 參數無效');
    const next = insertBlockInstance(doc, name, pt.x, pt.y, scale, rot, activeLayer);
    const created = next.entities[next.entities.length - 1];
    return { handled: true, doc: next, selectIds: created ? [created.id] : [], message: `已插入圖塊「${name}」於 (${pt.x}, ${pt.y})` };
  }

  if (canonical === 'EXPLODE') {
    const next = explodeBlockReferences(doc, selectedIds);
    return { handled: true, doc: next, selectIds: [], message: '已炸開所選圖塊引用' };
  }

  if (canonical === 'HATCH') {
    const patternArg = (args[0] ?? 'ansi31').toLowerCase();
    const pattern: HatchPattern = (patternArg === 'ansi31' || patternArg === 'cross' || patternArg === 'horizontal' || patternArg === 'solid')
      ? patternArg
      : 'ansi31';
    const spacing = args[1] !== undefined ? Number(args[1]) : 4;
    const angle = args[2] !== undefined ? Number(args[2]) : (pattern === 'horizontal' ? 0 : 45);
    const next = createHatchFromSelection(doc, selectedIds, pattern, spacing, angle);
    const created = next.entities[next.entities.length - 1];
    return { handled: true, doc: next, selectIds: created ? [created.id] : [], message: `已建立 ${pattern} 剖面填充` };
  }

  if (canonical === 'DIM') {
    const kindByVerb: Record<string, DimensionKind | undefined> = {
      DIMLIN: 'linear',
      DIMALI: 'aligned',
      DIMRAD: 'radius',
      DIMDIA: 'diameter',
      DIMANG: 'angular',
      DIMORD: 'ordinate',
    };
    let kind: DimensionKind | undefined = kindByVerb[rawVerb];
    let offset = 10;
    let axis: 'x' | 'y' | undefined;
    for (const arg of args) {
      const low = arg.toLowerCase();
      if (low === 'linear' || low === 'aligned' || low === 'radius' || low === 'diameter' || low === 'angular' || low === 'ordinate') {
        kind = low;
      } else if (low === 'x' || low === 'y') {
        axis = low;
      } else if (Number.isFinite(Number(arg))) {
        offset = Number(arg);
      }
    }
    if (!selectedIds.length) {
      const toolMap: Record<DimensionKind, Cad2DToolId> = {
        linear: 'dim-linear',
        aligned: 'dim-aligned',
        radius: 'dim-radius',
        diameter: 'dim-diameter',
        angular: 'dim-angular',
        ordinate: 'dim-ordinate',
      };
      return { handled: true, activateTool: toolMap[kind ?? 'aligned'], message: '關聯尺寸工具：請於畫布點選兩點（或先選取目標實體再執行 DIM）' };
    }
    const dimEntity = createDimensionFromSelection(doc, selectedIds, kind, offset, axis);
    const next = validateEngineeringDocument({ ...doc, entities: [...doc.entities, dimEntity] });
    return { handled: true, doc: next, selectIds: [dimEntity.id], message: `已建立關聯尺寸 ${dimEntity.id}` };
  }

  if (canonical === 'ERASE') {
    const next = eraseEntities(doc, selectedIds);
    return { handled: true, doc: next, selectIds: [], message: `已刪除 ${selectedIds.length} 個實體` };
  }

  return { handled: false, message: '' };
}
