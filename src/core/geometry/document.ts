import { validateSketch, type Sketch } from './sketch';
import { isTopologyRef, parseTopologyRef, type TopologyRef } from './topology';
import type { AppearanceSettings, CustomMetadata, TextureStyle } from './materials';
import { evaluateAssembly, type AssemblyInstance } from './assembly';
import { inspectMesh, type EditableMesh } from './editableMesh';
export type Scalar = number | string;
export type GeometryMode = '3d' | '2d';
export type HoleType = 'simple' | 'counterbore' | 'countersink' | 'tapped';
export interface GeometryFeature {
  id: string;
  name: string;
  type:
    | 'box' | 'cylinder' | 'sphere' | 'extrude' | 'revolve'
    | 'union' | 'cut' | 'intersect' | 'fillet' | 'chamfer' | 'translate'
    | 'shell' | 'draft' | 'hole' | 'rib' | 'loft' | 'sweep'
    | 'mirror' | 'linearArray' | 'circularArray' | 'transform';
  params: Record<string, Scalar>;
  inputs: string[];
  /** Sketch id that drives an extrude/revolve/sweep profile (outer loops become material, nested loops become holes). */
  sketch?: string;
  /** Ordered sketch ids for multi-section `loft`. */
  sketches?: string[];
  /** 3D path vertices `[x, y, z]` for `sweep` (minimum 2 points). */
  points?: Array<[number, number, number]>;
  /** Datum plane for `mirror` (default `YZ`). */
  plane?: 'XY' | 'XZ' | 'YZ';
  /** Primary axis for `hole` or `circularArray` (default `Z`). */
  axis?: 'X' | 'Y' | 'Z';
  /** Hole subtype (`hole` feature). */
  holeType?: HoleType;
  /** Cosmetic thread callout such as `M6x1.0` (`hole` feature with `tapped` subtype). */
  threadSpec?: string;
  /** Shell offset direction (`shell` feature, default `inward`). */
  direction?: 'inward' | 'outward';
  /** Optional persistent topology refs (edge ids for fillet/chamfer, face ids for shell/draft/hole). */
  targets?: string[];
  /** Optional geometric fingerprints captured when `targets` were picked, for rebinding after edits. */
  targetHints?: Record<string, TopologyRef>;
  suppressed?: boolean;
}
export type VectorLineType = 'continuous' | 'hidden' | 'center' | 'dashed';
export interface VectorLayer {
  name: string;
  visible: boolean;
  locked: boolean;
  printable: boolean;
  color: string;
  lineType: VectorLineType;
  lineWeight: number;
}
export type HatchPattern = 'ansi31' | 'cross' | 'horizontal' | 'solid';
export type DimensionKind = 'linear' | 'aligned' | 'radius' | 'diameter' | 'angular' | 'ordinate';
export type DimensionPointKey = 'p1' | 'p2' | 'mid' | 'center' | 'start' | 'end' | 'topLeft' | 'topRight' | 'bottomLeft' | 'bottomRight' | 'quadEast' | 'quadNorth';
export interface DimensionAnchor {
  entityId?: string;
  pointKey?: DimensionPointKey;
  x: number;
  y: number;
}
export interface VectorDimension {
  kind: DimensionKind;
  anchors: DimensionAnchor[];
  offset: number;
  axis?: 'x' | 'y';
  overrideText?: string;
  tolerancePlus?: number;
  toleranceMinus?: number;
  toleranceDisplay?: 'deviation' | 'limits';
  fit?: string;
}
export interface VectorBlockDefinition {
  name: string;
  baseX: number;
  baseY: number;
  entities: VectorEntity[];
}
export interface VectorEntity {
  id: string;
  type: 'line' | 'circle' | 'rect' | 'arc' | 'text' | 'spline' | 'hatch' | 'blockRef' | 'dimension';
  layer: string;
  params: Record<string, Scalar>;
  text?: string;
  /** Optional ByEntity visual overrides (otherwise inherited from its layer). */
  color?: string;
  lineType?: VectorLineType;
  lineWeight?: number;
  /** Control points for `spline` or closed polygon boundary for `hatch`. */
  points?: Array<[number, number]>;
  /** Whether a `spline` curve is closed. */
  closed?: boolean;
  /** Hatch pattern style (`hatch` entity). */
  hatchPattern?: HatchPattern;
  /** Optional closed source entity id for associative `hatch`. */
  sourceId?: string;
  /** Referenced block definition name (`blockRef` entity). */
  blockName?: string;
  /** Associative dimension payload (`dimension` entity). */
  dimension?: VectorDimension;
}
export interface EngineeringSettings {
  units: 'mm' | 'in';
  precision: number;
  /** Decimal places for displayed angles (optional; defaults to 1). */
  anglePrecision?: number;
  upAxis: 'Y' | 'Z';
  tolerance: number;
  meshTolerance: number;
  density: number;
  material: string;
  standard: 'ISO' | 'JIS' | 'ASME' | 'CNS';
  projection: 'first' | 'third';
  /** Appearance of visible smooth surface boundaries; omitted preserves thin lines. */
  tangentEdges?: 'solid' | 'dashed' | 'hidden';
  paper: 'A4' | 'A3' | 'A2' | 'A1' | 'A0';
  scale: number;
  title: string;
  partNumber: string;
  revision: string;
  generalTolerance: string;
  /** Visual appearance override (color, metalness, roughness, opacity, texture). */
  appearance?: AppearanceSettings;
  /** Extended custom engineering metadata linked to title block & BOM. */
  metadata?: CustomMetadata;
  /** STL chord height tolerance in model units (optional; defaults to meshTolerance). */
  stlTolerance?: number;
  /** STL angular deflection in radians (optional; defaults to 0.2). */
  stlAngularTolerance?: number;
  /** Export binary STL when true, ASCII when false (optional; defaults to true). */
  stlBinary?: boolean;
  /** How to export STL when multiple solid bodies are active (optional; defaults to 'compound'). */
  stlMultiBody?: 'compound' | 'single';
}
export interface EngineeringDocument {
  schemaVersion: 1;
  id: string;
  name: string;
  mode: GeometryMode;
  parameters: Record<string, Scalar>;
  designTable?: { name: string; values: Record<string, Scalar>; assembly?: AssemblyInstance[] }[];
  features: GeometryFeature[];
  entities: VectorEntity[];
  /** 3D component instances referencing feature IDs in this document. */
  assembly?: AssemblyInstance[];
  /** Named assembly snapshots; the active assembly remains explicit. */
  assemblyConfigurations?: { name: string; assembly: AssemblyInstance[] }[];
  /** Indexed mesh independent of the parametric feature chain. */
  editableMesh?: EditableMesh;
  /** Parametric datum-plane sketches referenced by sketch-driven features. */
  sketches?: Sketch[];
  /** Explicit 2D CAD layer table (visibility, lock, printability, color, line type & weight). */
  layers?: VectorLayer[];
  /** Reusable 2D CAD block definitions referenced by `blockRef` entities. */
  blocks?: VectorBlockDefinition[];
  /** Paper revision history, oldest first; bounded to keep the table readable. */
  revisions?: Array<{ revision: string; date: string; description: string; approvedBy: string }>;
  /** Non-recursive source snapshot for associative manufacturing drawings. */
  drawingSource?: EngineeringDocument;
  /** Active paper is at the root; inactive papers are non-recursive snapshots. */
  drawingSheets?: { activeId: string; activeName: string; order: string[]; stored: Array<{ id: string; name: string; document: EngineeringDocument }> };
  drawingViews?: { scales?: Partial<Record<'front' | 'top' | 'right' | 'isometric' | 'auxiliary', number>>; isometric?: boolean; auxiliary?: { direction: [number, number, number] }; section?: { fraction: number; kind?: 'full' | 'half' | 'stepped' | 'rotated'; rotationAngle?: number; stepPosition?: number; secondFraction?: number; hatchAngle?: number; hatchSpacing?: number }; detail?: { x: number; y: number; radius: number; scale: number } };
  settings: EngineeringSettings;
}
export const defaultEngineeringSettings: EngineeringSettings = {
  units: 'mm', precision: 2, upAxis: 'Z', tolerance: 0.001, meshTolerance: 0.1,
  density: 2.7, material: 'AL6061-T6', standard: 'ISO', projection: 'third',
  paper: 'A4', scale: 1, title: '', partNumber: '', revision: 'A', generalTolerance: 'ISO 2768-mK',
};
export function emptyEngineeringDocument(mode: GeometryMode): EngineeringDocument {
  return { schemaVersion: 1, id: crypto.randomUUID(), name: 'Untitled', mode, parameters: {}, features: [], entities: [], settings: { ...defaultEngineeringSettings } };
}

/** Restricted arithmetic grammar. No eval, property access, calls or executable code. */
export function resolveScalar(value: Scalar | undefined, parameters: Record<string, Scalar>, stack: string[] = []): number {
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || Math.abs(value) > 1e7) throw new Error('Parameter outside supported range');
    return value;
  }
  if (typeof value !== 'string' || value.length > 200) throw new Error('Missing or invalid parameter');
  const source = value.replace(/\$([A-Za-z_][A-Za-z0-9_]*)/g, '$1');
  const tokens = source.match(/(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|[A-Za-z_][A-Za-z0-9_]*|[()+*/-]/g) ?? [];
  if (tokens.join('') !== source.replace(/\s/g, '') || tokens.length > 100) throw new Error('Invalid parameter expression');
  let index = 0;
  function atom(): number {
    const token = tokens[index++];
    if (token === '-') return -atom();
    if (token === '+') return atom();
    if (token === '(') { const result = sum(); if (tokens[index++] !== ')') throw new Error('Unbalanced expression'); return result; }
    if (/^[A-Za-z_]/.test(token ?? '')) {
      if (stack.includes(token) || stack.length > 30 || !Object.hasOwn(parameters, token)) throw new Error(`Invalid parameter dependency: ${token}`);
      return resolveScalar(parameters[token], parameters, [...stack, token]);
    }
    if (!token || !Number.isFinite(Number(token))) throw new Error('Invalid number');
    return Number(token);
  }
  function product(): number { let n = atom(); while (tokens[index] === '*' || tokens[index] === '/') { const op = tokens[index++]; const b = atom(); n = op === '*' ? n * b : n / b; } return n; }
  function sum(): number { let n = product(); while (tokens[index] === '+' || tokens[index] === '-') { const op = tokens[index++]; const b = product(); n = op === '+' ? n + b : n - b; } return n; }
  const result = sum();
  if (index !== tokens.length) throw new Error('Unexpected expression token');
  return resolveScalar(result, {});
}
const types = new Set([
  'box', 'cylinder', 'sphere', 'extrude', 'revolve',
  'union', 'cut', 'intersect', 'fillet', 'chamfer', 'translate',
  'shell', 'draft', 'hole', 'rib', 'loft', 'sweep',
  'mirror', 'linearArray', 'circularArray', 'transform',
]);
const unaryFeatureTypes = new Set([
  'fillet', 'chamfer', 'translate', 'shell', 'draft', 'hole', 'rib', 'mirror', 'linearArray', 'circularArray', 'transform',
]);
const vectorTypes = new Set(['line', 'circle', 'rect', 'arc', 'text', 'spline', 'hatch', 'blockRef', 'dimension']);
const lineTypes = new Set<VectorLineType>(['continuous', 'hidden', 'center', 'dashed']);
const hatchPatterns = new Set<HatchPattern>(['ansi31', 'cross', 'horizontal', 'solid']);
const dimensionKinds = new Set<DimensionKind>(['linear', 'aligned', 'radius', 'diameter', 'angular', 'ordinate']);
const dimensionPointKeys = new Set<DimensionPointKey>(['p1', 'p2', 'mid', 'center', 'start', 'end', 'topLeft', 'topRight', 'bottomLeft', 'bottomRight', 'quadEast', 'quadNorth']);
const holeTypes = new Set<HoleType>(['simple', 'counterbore', 'countersink', 'tapped']);
const textureStyles = new Set<TextureStyle>(['none', 'brushed', 'matte', 'glossy', 'anodized']);

function validateVectorEntity(item: VectorEntity, parameters: Record<string, Scalar>, blockNames: Set<string>, allowBlockRef: boolean) {
  if (!vectorTypes.has(item.type) || typeof item.layer !== 'string' || !item.layer.trim() || item.layer.length > 100 || (item.text !== undefined && (typeof item.text !== 'string' || item.text.length > 5000))) {
    throw new Error('Invalid vector entity');
  }
  if (item.color !== undefined && (typeof item.color !== 'string' || item.color.length > 32)) throw new Error('Invalid entity color');
  if (item.lineType !== undefined && !lineTypes.has(item.lineType)) throw new Error('Invalid entity lineType');
  if (item.lineWeight !== undefined && (typeof item.lineWeight !== 'number' || !Number.isFinite(item.lineWeight) || item.lineWeight <= 0 || item.lineWeight > 5)) throw new Error('Invalid entity lineWeight');
  const requiredMap: Record<VectorEntity['type'], string[]> = {
    line: ['x1', 'y1', 'x2', 'y2'],
    circle: ['x', 'y', 'radius'],
    rect: ['x', 'y', 'width', 'height'],
    arc: ['x', 'y', 'radius', 'startAngle', 'endAngle'],
    text: ['x', 'y', 'height'],
    spline: [],
    hatch: [],
    blockRef: ['x', 'y'],
    dimension: [],
  };
  for (const key of requiredMap[item.type]) resolveScalar(item.params[key], parameters);
  for (const key of ['radius', 'width', 'height']) {
    if (key in item.params && resolveScalar(item.params[key], parameters) <= 0) throw new Error('Invalid vector size');
  }
  if (item.type === 'spline') {
    if (!Array.isArray(item.points) || item.points.length < 2 || item.points.length > 500) throw new Error('Invalid spline points');
    for (const pt of item.points) {
      if (!Array.isArray(pt) || pt.length !== 2 || !Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) throw new Error('Invalid spline coordinate');
    }
  }
  if (item.type === 'hatch') {
    const pattern = item.hatchPattern ?? 'ansi31';
    if (!hatchPatterns.has(pattern)) throw new Error('Invalid hatch pattern');
    const hasPoints = Array.isArray(item.points) && item.points.length >= 3;
    const hasSource = typeof item.sourceId === 'string' && item.sourceId.length > 0;
    if (!hasPoints && !hasSource) throw new Error('Hatch requires boundary points or sourceId');
    if (item.points !== undefined) {
      if (!Array.isArray(item.points) || item.points.length > 500) throw new Error('Invalid hatch boundary');
      for (const pt of item.points) {
        if (!Array.isArray(pt) || pt.length !== 2 || !Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) throw new Error('Invalid hatch coordinate');
      }
    }
    if ('spacing' in item.params && resolveScalar(item.params.spacing, parameters) <= 0) throw new Error('Invalid hatch spacing');
  }
  if (item.type === 'blockRef') {
    if (!allowBlockRef) throw new Error('Nested blockRef inside block definition is not allowed');
    if (typeof item.blockName !== 'string' || !item.blockName.trim() || !blockNames.has(item.blockName)) throw new Error(`Unknown block definition: ${item.blockName ?? ''}`);
    if ('scaleX' in item.params && resolveScalar(item.params.scaleX, parameters) === 0) throw new Error('Invalid block scaleX');
    if ('scaleY' in item.params && resolveScalar(item.params.scaleY, parameters) === 0) throw new Error('Invalid block scaleY');
  }
  if (item.type === 'dimension') {
    const dim = item.dimension;
    if (!dim || typeof dim !== 'object' || !dimensionKinds.has(dim.kind)) throw new Error('Invalid dimension definition');
    if (!Array.isArray(dim.anchors) || dim.anchors.length < 1 || dim.anchors.length > 4) throw new Error('Invalid dimension anchors');
    for (const anchor of dim.anchors) {
      if (!anchor || typeof anchor.x !== 'number' || !Number.isFinite(anchor.x) || typeof anchor.y !== 'number' || !Number.isFinite(anchor.y)) throw new Error('Invalid dimension anchor coordinate');
      if (anchor.entityId !== undefined && (typeof anchor.entityId !== 'string' || !/^[\w.-]{1,100}$/.test(anchor.entityId))) throw new Error('Invalid dimension entityId');
      if (anchor.pointKey !== undefined && !dimensionPointKeys.has(anchor.pointKey)) throw new Error('Invalid dimension pointKey');
    }
    if (typeof dim.offset !== 'number' || !Number.isFinite(dim.offset)) throw new Error('Invalid dimension offset');
    if (dim.axis !== undefined && dim.axis !== 'x' && dim.axis !== 'y') throw new Error('Invalid dimension axis');
    if (dim.overrideText !== undefined && (typeof dim.overrideText !== 'string' || dim.overrideText.length > 200)) throw new Error('Invalid dimension text');
    if (dim.fit !== undefined && (typeof dim.fit !== 'string' || !/^[A-Za-z0-9/+-]{1,24}$/.test(dim.fit))) throw new Error('Invalid dimension fit');
    if (dim.toleranceDisplay !== undefined && dim.toleranceDisplay !== 'deviation' && dim.toleranceDisplay !== 'limits') throw new Error('Invalid tolerance display');
    if (dim.tolerancePlus !== undefined && (typeof dim.tolerancePlus !== 'number' || !Number.isFinite(dim.tolerancePlus) || dim.tolerancePlus < 0)) throw new Error('Invalid dimension tolerance');
    if (dim.toleranceMinus !== undefined && (typeof dim.toleranceMinus !== 'number' || !Number.isFinite(dim.toleranceMinus) || dim.toleranceMinus < 0)) throw new Error('Invalid dimension tolerance');
  }
}

export function validateEngineeringDocument(value: unknown): EngineeringDocument {
  return validateDocument(value, false);
}

let importInspection = new WeakMap<EditableMesh, ReturnType<typeof inspectMesh>>();
export const importedPreviewInspection = (mesh: EditableMesh) => importInspection.get(mesh);

export function validateImportedDocument(value: unknown): EngineeringDocument {
  return validateDocument(value, true);
}

function validateDocument(value: unknown, prepareImport: boolean): EngineeringDocument {
  if (!value || typeof value !== 'object') throw new Error('Expected geometry document');
  const doc = structuredClone(value) as EngineeringDocument;
  if (doc.schemaVersion !== 1 || !['3d', '2d'].includes(doc.mode) || typeof doc.id !== 'string' || typeof doc.name !== 'string') throw new Error('Invalid geometry document header');
  if (doc.drawingSource !== undefined) {
    if (doc.mode !== '2d' || !doc.drawingSource || doc.drawingSource.mode !== '3d' || doc.drawingSource.drawingSource !== undefined || doc.drawingSource.drawingSheets !== undefined) throw new Error('Invalid drawing source');
    doc.drawingSource = validateEngineeringDocument(doc.drawingSource);
  }
  if (doc.drawingSheets !== undefined) {
    const sheets = doc.drawingSheets;
    const validName = (name: unknown): name is string => typeof name === 'string' && !!name.trim() && name.length <= 60;
    if (doc.mode !== '2d' || !sheets || typeof sheets.activeId !== 'string' || !sheets.activeId || !validName(sheets.activeName) || !Array.isArray(sheets.stored) || sheets.stored.length > 9) throw new Error('Invalid drawing sheets');
    const ids = new Set([sheets.activeId]);
    for (const sheet of sheets.stored) {
      if (!sheet || typeof sheet.id !== 'string' || !sheet.id || ids.has(sheet.id) || !validName(sheet.name) || !sheet.document || sheet.document.mode !== '2d' || sheet.document.drawingSheets !== undefined) throw new Error('Invalid drawing sheet');
      ids.add(sheet.id);
      sheet.document = validateEngineeringDocument(sheet.document);
    }
    if (!Array.isArray(sheets.order) || sheets.order.length !== ids.size || new Set(sheets.order).size !== ids.size || sheets.order.some(id => !ids.has(id))) throw new Error('Invalid drawing sheet order');
  }
  if (doc.drawingViews !== undefined) {
    const views = doc.drawingViews;
    if (!views || typeof views !== 'object' || Array.isArray(views)) throw new Error('Invalid drawing views');
    if (views.scales !== undefined && (!views.scales || typeof views.scales !== 'object' || Array.isArray(views.scales) || Object.entries(views.scales).some(([key, scale]) => !['front', 'top', 'right', 'isometric', 'auxiliary'].includes(key) || !Number.isFinite(scale) || scale <= 0 || scale > 100))) throw new Error('Invalid view scale');
    if (views.isometric !== undefined && typeof views.isometric !== 'boolean') throw new Error('Invalid isometric view');
    if (views.auxiliary !== undefined && (!views.auxiliary || typeof views.auxiliary !== 'object' || !Array.isArray(views.auxiliary.direction) || views.auxiliary.direction.length !== 3 || !views.auxiliary.direction.every(Number.isFinite) || !Number.isFinite(Math.hypot(...views.auxiliary.direction)) || Math.hypot(...views.auxiliary.direction) < 1e-9)) throw new Error('Invalid auxiliary direction');
    if (views.section && (!Number.isFinite(views.section.fraction) || views.section.fraction <= 0 || views.section.fraction >= 1)) throw new Error('Invalid section fraction');
    if (views.section?.kind !== undefined && !['full', 'half', 'stepped', 'rotated'].includes(views.section.kind)) throw new Error('Invalid section kind');
    if (views.section?.rotationAngle !== undefined && (!Number.isFinite(views.section.rotationAngle) || Math.abs(views.section.rotationAngle) > 180)) throw new Error('Invalid section rotation angle');
    for (const key of ['stepPosition', 'secondFraction'] as const) if (views.section?.[key] !== undefined && (!Number.isFinite(views.section[key]) || views.section[key]! <= 0 || views.section[key]! >= 1)) throw new Error(`Invalid section ${key}`);
    if (views.section?.hatchAngle !== undefined && (!Number.isFinite(views.section.hatchAngle) || Math.abs(views.section.hatchAngle) > 180)) throw new Error('Invalid section hatch angle');
    if (views.section?.hatchSpacing !== undefined && (!Number.isFinite(views.section.hatchSpacing) || views.section.hatchSpacing <= 0 || views.section.hatchSpacing > 1000)) throw new Error('Invalid section hatch spacing');
    if (views.detail && (![views.detail.x, views.detail.y, views.detail.radius, views.detail.scale].every(Number.isFinite) || views.detail.radius <= 0 || views.detail.scale <= 1 || views.detail.scale > 20)) throw new Error('Invalid detail view');
  }
  if (doc.revisions !== undefined) {
    if (!Array.isArray(doc.revisions) || doc.revisions.length > 6) throw new Error('Invalid revision history');
    for (const row of doc.revisions) {
      if (!row || typeof row !== 'object' || typeof row.revision !== 'string' || !row.revision.trim() || row.revision.length > 12 || typeof row.description !== 'string' || !row.description.trim() || row.description.length > 80 || typeof row.approvedBy !== 'string' || row.approvedBy.length > 20 || typeof row.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(row.date) || !Number.isFinite(Date.parse(row.date)) || new Date(row.date).toISOString().slice(0, 10) !== row.date) throw new Error('Invalid revision entry');
    }
    if (new Set(doc.revisions.map(row => row.revision)).size !== doc.revisions.length) throw new Error('Duplicate revision');
  }
  if (!doc.parameters || typeof doc.parameters !== 'object' || Array.isArray(doc.parameters) || Object.keys(doc.parameters).length > 200) throw new Error('Invalid parameters');
  for (const [key, val] of Object.entries(doc.parameters)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(key)) throw new Error('Invalid parameter name');
    resolveScalar(val, doc.parameters, [key]);
  }
  if (doc.designTable !== undefined) {
    if (!Array.isArray(doc.designTable) || doc.designTable.length > 50) throw new Error('Invalid design table');
    const names = new Set<string>();
    for (const row of doc.designTable) {
      if (!row || typeof row.name !== 'string' || !row.name || row.name !== row.name.trim() || row.name.length > 64 || names.has(row.name) ||
          !row.values || typeof row.values !== 'object' || Array.isArray(row.values) || Object.keys(row.values).length > 200) throw new Error('Invalid design row');
      names.add(row.name);
      const parameters = { ...doc.parameters, ...row.values };
      for (const key of Object.keys(row.values)) if (!Object.hasOwn(doc.parameters, key)) throw new Error('Unknown design parameter');
      for (const [key, val] of Object.entries(parameters)) resolveScalar(val, parameters, [key]);
    }
  }
  if (!Array.isArray(doc.features) || doc.features.length > 150 || !Array.isArray(doc.entities) || doc.entities.length > 2000) throw new Error('Geometry budget exceeded');
  if (!doc.settings || !['mm', 'in'].includes(doc.settings.units)) throw new Error('Invalid units');
  const settings = { ...defaultEngineeringSettings, ...doc.settings };
  if (!['Y', 'Z'].includes(settings.upAxis) || !['ISO', 'JIS', 'ASME', 'CNS'].includes(settings.standard) || !['first', 'third'].includes(settings.projection) || !['A0', 'A1', 'A2', 'A3', 'A4'].includes(settings.paper)) throw new Error('Invalid engineering standard');
  if (settings.tangentEdges !== undefined && !['solid', 'dashed', 'hidden'].includes(settings.tangentEdges)) throw new Error('Invalid tangent edge style');
  for (const key of ['material', 'title', 'partNumber', 'revision', 'generalTolerance'] as const) if (typeof settings[key] !== 'string' || settings[key].length > 1000) throw new Error(`Invalid metadata: ${key}`);
  for (const key of ['precision', 'tolerance', 'meshTolerance', 'density', 'scale'] as const) if (typeof settings[key] !== 'number' || !Number.isFinite(settings[key])) throw new Error(`Invalid setting: ${key}`);
  if (!Number.isInteger(settings.precision) || settings.precision < 0 || settings.precision > 6 || settings.meshTolerance < 0.01 || settings.meshTolerance > 5 || settings.tolerance <= 0 || settings.density <= 0 || settings.scale <= 0) throw new Error('Settings outside supported range');
  if (settings.anglePrecision !== undefined && (!Number.isInteger(settings.anglePrecision) || settings.anglePrecision < 0 || settings.anglePrecision > 4)) throw new Error('Invalid setting: anglePrecision');
  if (settings.stlTolerance !== undefined && (typeof settings.stlTolerance !== 'number' || !Number.isFinite(settings.stlTolerance) || settings.stlTolerance < 0.001 || settings.stlTolerance > 10)) throw new Error('Invalid setting: stlTolerance');
  if (settings.stlAngularTolerance !== undefined && (typeof settings.stlAngularTolerance !== 'number' || !Number.isFinite(settings.stlAngularTolerance) || settings.stlAngularTolerance < 0.01 || settings.stlAngularTolerance > 1.5)) throw new Error('Invalid setting: stlAngularTolerance');
  if (settings.stlBinary !== undefined && typeof settings.stlBinary !== 'boolean') throw new Error('Invalid setting: stlBinary');
  if (settings.stlMultiBody !== undefined && !['compound', 'single'].includes(settings.stlMultiBody)) throw new Error('Invalid setting: stlMultiBody');
  if (settings.appearance !== undefined) {
    const a = settings.appearance;
    if (!a || typeof a !== 'object' || Array.isArray(a)) throw new Error('Invalid appearance settings');
    if (typeof a.color !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(a.color)) throw new Error('Invalid appearance color');
    for (const k of ['metalness', 'roughness', 'opacity'] as const) {
      if (typeof a[k] !== 'number' || !Number.isFinite(a[k]) || a[k] < 0 || a[k] > 1) throw new Error(`Invalid appearance ${k}`);
    }
    if (!textureStyles.has(a.textureStyle)) throw new Error('Invalid appearance textureStyle');
  }
  if (settings.metadata !== undefined) {
    const m = settings.metadata;
    if (!m || typeof m !== 'object' || Array.isArray(m)) throw new Error('Invalid custom metadata');
    for (const k of ['designer', 'surfaceFinish', 'heatTreatment', 'notes'] as const) {
      if (m[k] !== undefined && (typeof m[k] !== 'string' || m[k]!.length > 2000)) throw new Error(`Invalid metadata field: ${k}`);
    }
    if (m.customFields !== undefined) {
      if (!m.customFields || typeof m.customFields !== 'object' || Array.isArray(m.customFields) || Object.keys(m.customFields).length > 50) throw new Error('Invalid customFields');
      for (const [k, v] of Object.entries(m.customFields)) {
        if (!k.trim() || k.length > 100 || typeof v !== 'string' || v.length > 1000) throw new Error(`Invalid customField: ${k}`);
      }
    }
  }
  doc.settings = settings;
  if (doc.layers !== undefined) {
    if (!Array.isArray(doc.layers) || doc.layers.length > 100) throw new Error('Invalid layers');
    const seenLayers = new Set<string>();
    for (const layer of doc.layers) {
      if (!layer || typeof layer.name !== 'string' || !layer.name.trim() || layer.name.length > 100 || seenLayers.has(layer.name)) throw new Error('Invalid or duplicate layer');
      if (typeof layer.visible !== 'boolean' || typeof layer.locked !== 'boolean' || typeof layer.printable !== 'boolean') throw new Error('Invalid layer flags');
      if (typeof layer.color !== 'string' || !layer.color.trim() || layer.color.length > 32) throw new Error('Invalid layer color');
      if (!lineTypes.has(layer.lineType)) throw new Error('Invalid layer lineType');
      if (typeof layer.lineWeight !== 'number' || !Number.isFinite(layer.lineWeight) || layer.lineWeight <= 0 || layer.lineWeight > 5) throw new Error('Invalid layer lineWeight');
      seenLayers.add(layer.name);
    }
  }
  const blockNames = new Set<string>();
  if (doc.blocks !== undefined) {
    if (!Array.isArray(doc.blocks) || doc.blocks.length > 100) throw new Error('Invalid blocks');
    for (const block of doc.blocks) {
      if (!block || typeof block.name !== 'string' || !/^[\w\u3400-\u9fff.-]{1,100}$/.test(block.name) || blockNames.has(block.name)) throw new Error('Invalid or duplicate block name');
      if (typeof block.baseX !== 'number' || !Number.isFinite(block.baseX) || typeof block.baseY !== 'number' || !Number.isFinite(block.baseY)) throw new Error('Invalid block base point');
      if (!Array.isArray(block.entities) || block.entities.length > 500) throw new Error('Invalid block entities');
      const localSeen = new Set<string>();
      for (const child of block.entities) {
        if (!child || typeof child.id !== 'string' || !/^[\w.-]{1,100}$/.test(child.id) || localSeen.has(child.id)) throw new Error('Invalid block entity ID');
        if (!child.params || typeof child.params !== 'object' || Array.isArray(child.params) || Object.keys(child.params).length > 30) throw new Error('Invalid block entity parameters');
        for (const val of Object.values(child.params)) resolveScalar(val, doc.parameters);
        validateVectorEntity(child, doc.parameters, blockNames, false);
        localSeen.add(child.id);
      }
      blockNames.add(block.name);
    }
  }
  const seen = new Set<string>();
  if (doc.sketches !== undefined) {
    if (!Array.isArray(doc.sketches) || doc.sketches.length > 50) throw new Error('Sketch budget exceeded');
    for (const sketch of doc.sketches) {
      validateSketch(sketch, doc.parameters);
      if (seen.has(sketch.id)) throw new Error('Invalid or duplicate geometry ID');
      seen.add(sketch.id);
    }
  }
  const sketchIds = new Set((doc.sketches ?? []).map(sketch => sketch.id));
  for (const item of [...doc.features, ...doc.entities]) {
    if (!item || typeof item.id !== 'string' || !/^[\w.-]{1,100}$/.test(item.id) || seen.has(item.id)) throw new Error('Invalid or duplicate geometry ID');
    if (!item.params || typeof item.params !== 'object' || Array.isArray(item.params) || Object.keys(item.params).length > 30) throw new Error('Invalid feature parameters');
    for (const val of Object.values(item.params)) resolveScalar(val, doc.parameters);
    if ('inputs' in item) {
      if (!types.has(item.type) || !Array.isArray(item.inputs) || item.inputs.some(id => !seen.has(id))) throw new Error(`Invalid feature dependency: ${item.id}`);
      const arity = ['union', 'cut', 'intersect'].includes(item.type) ? 2 : unaryFeatureTypes.has(item.type) ? 1 : 0;
      if (item.inputs.length !== arity || typeof item.name !== 'string' || (item.suppressed !== undefined && typeof item.suppressed !== 'boolean')) throw new Error('Invalid feature definition');
      if (item.sketch !== undefined && (typeof item.sketch !== 'string' || !sketchIds.has(item.sketch) || !['extrude', 'revolve', 'sweep'].includes(item.type))) throw new Error(`Invalid sketch reference: ${item.id}`);
      if (item.sketches !== undefined) {
        if (item.type !== 'loft' || !Array.isArray(item.sketches) || item.sketches.length < 2 || item.sketches.length > 20 || item.sketches.some(sid => typeof sid !== 'string' || !sketchIds.has(sid))) {
          throw new Error(`Invalid loft sketches on feature: ${item.id}`);
        }
      }
      if (item.points !== undefined) {
        if (item.type !== 'sweep' || !Array.isArray(item.points) || item.points.length < 2 || item.points.length > 100 || item.points.some(pt => !Array.isArray(pt) || pt.length !== 3 || pt.some(v => typeof v !== 'number' || !Number.isFinite(v)))) {
          throw new Error(`Invalid sweep path points on feature: ${item.id}`);
        }
      }
      if (item.plane !== undefined && !['XY', 'XZ', 'YZ'].includes(item.plane)) throw new Error(`Invalid plane on feature: ${item.id}`);
      if (item.axis !== undefined && !['X', 'Y', 'Z'].includes(item.axis)) throw new Error(`Invalid axis on feature: ${item.id}`);
      if (item.holeType !== undefined && !holeTypes.has(item.holeType)) throw new Error(`Invalid holeType on feature: ${item.id}`);
      if (item.threadSpec !== undefined && (typeof item.threadSpec !== 'string' || item.threadSpec.length > 80)) throw new Error(`Invalid threadSpec on feature: ${item.id}`);
      if (item.direction !== undefined && !['inward', 'outward'].includes(item.direction)) throw new Error(`Invalid shell direction on feature: ${item.id}`);
      if (item.type === 'revolve' && item.sketch === undefined) throw new Error(`Revolve needs a sketch: ${item.id}`);
      if (item.type === 'revolve' && 'angle' in item.params) { const angle = resolveScalar(item.params.angle, doc.parameters); if (angle <= 0 || angle > 360) throw new Error(`Revolve angle must be in (0, 360]: ${item.id}`); }
      if (item.targets !== undefined) {
        const edgeFeature = item.type === 'fillet' || item.type === 'chamfer';
        const faceFeature = item.type === 'shell' || item.type === 'draft' || item.type === 'hole';
        if (!Array.isArray(item.targets) || item.targets.length > 200 || (!edgeFeature && !faceFeature)) throw new Error(`Invalid topology targets on feature: ${item.id}`);
        for (const ref of item.targets) {
          if (typeof ref !== 'string' || !isTopologyRef(ref)) throw new Error(`Invalid topology reference on ${item.id}: ${ref}`);
          const parsed = parseTopologyRef(ref);
          if (edgeFeature && (!parsed || parsed.kind !== 'edge')) throw new Error(`Feature ${item.id} requires edge references: ${ref}`);
          if (faceFeature && (!parsed || parsed.kind !== 'face')) throw new Error(`Feature ${item.id} requires face references: ${ref}`);
        }
      }
      if (item.targetHints !== undefined) {
        if (!item.targetHints || typeof item.targetHints !== 'object' || Array.isArray(item.targetHints)) throw new Error(`Invalid topology hints on feature: ${item.id}`);
      }
    } else {
      validateVectorEntity(item, doc.parameters, blockNames, true);
    }
    seen.add(item.id);
  }
  if (doc.assemblyConfigurations !== undefined) {
    if (doc.mode !== '3d' || !Array.isArray(doc.assemblyConfigurations) || doc.assemblyConfigurations.length > 20) throw new Error('Invalid assembly configurations');
    const names = new Set<string>();
    for (const config of doc.assemblyConfigurations) {
      if (!config || typeof config.name !== 'string' || !config.name.trim() || config.name !== config.name.trim() || config.name.length > 80 || names.has(config.name) || !Array.isArray(config.assembly)) throw new Error('Invalid assembly configuration');
      names.add(config.name);
    }
  }
  for (const assembly of [doc.assembly, ...(doc.assemblyConfigurations ?? []).map(config => config.assembly), ...(doc.designTable ?? []).map(row => row.assembly)]) {
    if (assembly === undefined) continue;
    const featureIds = new Set(doc.features.map(feature => feature.id));
    const isId = (id: unknown): id is string => typeof id === 'string' && /^[\w.-]{1,100}$/.test(id);
    if (doc.mode !== '3d' || !Array.isArray(assembly) || assembly.length > 500) throw new Error('Invalid assembly document');
    for (const item of assembly) {
      if (!item || !isId(item.id) || (item.parent !== undefined && !isId(item.parent)) ||
        (item.fixedTo !== undefined && !isId(item.fixedTo)) ||
        (item.hinge !== undefined && (!item.hinge || typeof item.hinge !== 'object' || Array.isArray(item.hinge))) ||
        (item.mate !== undefined && (!item.mate || typeof item.mate !== 'object' || Array.isArray(item.mate))) ||
        (item.coupling !== undefined && (!item.coupling || typeof item.coupling !== 'object' || Array.isArray(item.coupling))) ||
        (item.part !== undefined && (!isId(item.part) || !featureIds.has(item.part))) ||
        (item.suppressed !== undefined && typeof item.suppressed !== 'boolean') ||
        (item.slide !== undefined && (!item.slide || typeof item.slide !== 'object' || Array.isArray(item.slide)))) {
        throw new Error('Invalid assembly instance or part reference');
      }
      if (item.mate && (!isId(item.mate.target) || !['coincident', 'distance', 'concentric', 'angle'].includes(item.mate.kind) ||
        !Number.isFinite(item.mate.value) || (item.mate.kind === 'angle' && (item.mate.value < 0 || item.mate.value > 180)) ||
        [item.mate.origin, item.mate.axis, item.mate.targetOrigin, item.mate.targetAxis].some(v => !Array.isArray(v) || v.length !== 3 || !v.every(Number.isFinite)))) throw new Error('Invalid geometry mate');
      if (item.coupling) {
        const c = item.coupling;
        if (!isId(c.driver) || c.driver === item.id || !Number.isFinite(c.offset) ||
          !['gear', 'screw', 'cam', 'path'].includes(c.kind) ||
          (c.kind === 'gear' && (!Number.isFinite(c.ratio) || c.ratio === 0)) ||
          (c.kind === 'screw' && (!Number.isFinite(c.lead) || c.lead === 0)) ||
          (c.kind === 'cam' && (!Number.isFinite(c.lift) || c.lift <= 0 || !Number.isFinite(c.phase))) ||
          (c.kind === 'path' && (!Array.isArray(c.points) || c.points.length < 2 || c.points.length > 256 || c.points.some(p => !Array.isArray(p) || p.length !== 3 || !p.every(Number.isFinite))))) throw new Error('Invalid assembly coupling');
      }
    }
    evaluateAssembly(assembly);
  }
  if (doc.editableMesh !== undefined) {
    if (doc.mode !== '3d') throw new Error('Editable mesh requires a 3D document');
    const mesh = doc.editableMesh;
    const inspection = inspectMesh(mesh);
    if (prepareImport && mesh.faces.length >= 10_000) {
      mesh.vertices.forEach(p => Object.freeze(p));
      mesh.faces.forEach(f => Object.freeze(f));
      Object.freeze(mesh.vertices);
      Object.freeze(mesh.faces);
      Object.freeze(mesh);
      // History may retain many meshes; retain at most one import's edge map.
      importInspection = new WeakMap([[mesh, inspection]]);
    }
  }
  return doc;
}
export function protectLocalEdit(previous: EngineeringDocument, next: EngineeringDocument, selected: string[]): void {
  if (!selected.length) throw new Error('Select geometry before local editing');
  if (JSON.stringify(previous.designTable) !== JSON.stringify(next.designTable)) throw new Error('Local edits cannot change design tables');
  if (next.mode !== previous.mode || JSON.stringify(next.settings) !== JSON.stringify(previous.settings) || JSON.stringify(next.parameters) !== JSON.stringify(previous.parameters)) throw new Error('Local edits cannot change document settings or shared parameters');
  if (JSON.stringify(previous.assembly) !== JSON.stringify(next.assembly) || JSON.stringify(previous.assemblyConfigurations) !== JSON.stringify(next.assemblyConfigurations) || JSON.stringify(previous.editableMesh) !== JSON.stringify(next.editableMesh)) throw new Error('Local CAD edits cannot change assembly or editable mesh data');
  // Selecting a face/edge ref (e.g. `f_plate:edge:...`) grants local edit access to its owning feature.
  const allowed = new Set<string>();
  for (const id of selected) {
    allowed.add(id);
    const parsed = parseTopologyRef(id);
    if (parsed) allowed.add(parsed.featureId);
  }
  for (const field of ['features', 'entities'] as const) {
    const oldItems = previous[field]; const newItems = next[field];
    for (const item of oldItems) if (!allowed.has(item.id) && JSON.stringify(item) !== JSON.stringify(newItems.find(candidate => candidate.id === item.id))) throw new Error(`Local edit changed unselected geometry: ${item.id}`);
    const additions = newItems.filter(item => !oldItems.some(old => old.id === item.id));
    if (field === 'entities' && additions.length && !previous.entities.some(item => allowed.has(item.id))) throw new Error('Select drawing geometry before adding local entities');
    if (field === 'features' && additions.length) {
      const connected = new Set(allowed);
      // A new tool body is allowed only when consumed by a feature connected to the selection.
      for (let pass = 0; pass <= additions.length; pass++) for (const item of additions as GeometryFeature[]) {
        if (item.inputs.some(id => connected.has(id))) { connected.add(item.id); item.inputs.forEach(id => connected.add(id)); }
      }
      if (additions.some(item => !connected.has(item.id))) throw new Error('New features must belong to the selected feature chain');
      for (const item of additions as GeometryFeature[]) if (item.inputs.some(id => oldItems.some(old => old.id === id) && !allowed.has(id))) throw new Error('Local edit consumed unselected geometry');
    }
    if (oldItems.filter(item => !allowed.has(item.id)).map(item => item.id).join('|') !== newItems.filter(item => !allowed.has(item.id) && oldItems.some(old => old.id === item.id)).map(item => item.id).join('|')) throw new Error('Local edit reordered dependencies');
  }
  // A sketch counts as selected when it is selected directly or drives a selected feature.
  const oldSketches = previous.sketches ?? []; const newSketches = next.sketches ?? [];
  const editable = new Set(selected);
  for (const feature of next.features) if (feature.sketch && (allowed.has(feature.id) || !previous.features.some(old => old.id === feature.id))) editable.add(feature.sketch);
  for (const feature of previous.features) if (feature.sketch && allowed.has(feature.id)) editable.add(feature.sketch);
  // Shared profiles must not let a local edit change an unselected solid.
  for (const feature of previous.features) {
    if (!feature.sketch || !editable.has(feature.sketch) || allowed.has(feature.id)) continue;
    const before = oldSketches.find(sketch => sketch.id === feature.sketch);
    const after = newSketches.find(sketch => sketch.id === feature.sketch);
    if (JSON.stringify(before) !== JSON.stringify(after)) throw new Error(`Local edit changed sketch used by unselected feature: ${feature.id}`);
  }
  for (const sketch of oldSketches) if (!editable.has(sketch.id) && JSON.stringify(sketch) !== JSON.stringify(newSketches.find(candidate => candidate.id === sketch.id))) throw new Error(`Local edit changed unselected sketch: ${sketch.id}`);
  for (const sketch of newSketches) if (!oldSketches.some(old => old.id === sketch.id) && !editable.has(sketch.id)) throw new Error(`New sketch ${sketch.id} must drive a selected or new feature`);
}
