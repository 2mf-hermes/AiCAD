import {
  makeBox,
  makeCylinder,
  makeSphere,
  makeCompound,
  makeLine,
  makePlane,
  assembleWire,
  genericSweep,
  draw,
  drawRectangle,
  drawCircle,
  isShape3D,
  measureVolume,
  measureShapeVolumeProperties,
  measureShapeSurfaceProperties,
  exportSTEP,
  importSTEP,
  getOC,
  cast,
  Transformation,
  Plane,
  Sketch,
  type Shape3D,
  type ShapeMesh,
  type Point,
  type PlaneName,
} from 'replicad';
import { resolveScalar, validateEngineeringDocument, type EngineeringDocument, type GeometryFeature, type HoleType } from './document';
import { computeMassGrams } from './materials';
import { projectBodies } from './projection';
import type { BuiltHole } from './projectedHoles';
import { revolveAxis, sketchProfile } from './sketchSolid';
import { buildTopology, resolveEdges, resolveFaces, type TopologyTable } from './topology';
import { GeometryBuildError, type FeatureDiagnostic } from './featureGraph';
import { evaluateAssembly, relativeAssemblySlides, relativeMotionTerms } from './assembly';
import { Vector3 } from 'three';

export type AssemblyPair = readonly [string, string];
export interface AssemblyClearanceReport {
  status: 'interference' | 'contact' | 'separated';
  overlapVolume: number;
  clearance: number;
}

export type AssemblyPathReport = { range: [number, number]; checks: number } & (
  { status: 'clear' | 'unresolved' } |
  { status: 'interference' | 'contact' | 'below-clearance'; travel: number; measurement: AssemblyClearanceReport }
);

const contactTolerance = (doc: EngineeringDocument) => doc.settings.units === 'in' ? 1e-7 / 25.4 : 1e-7;

function measureAssemblyPath(doc: EngineeringDocument, pair: AssemblyPair, slideId: string, source: (part: string) => Shape3D | undefined, minimumClearance: number): AssemblyPathReport {
  if (!Number.isFinite(minimumClearance) || minimumClearance < 0) throw new Error('Invalid minimum clearance');
  const instances = doc.assembly ?? [];
  const driver = relativeAssemblySlides(instances, pair, true).find(item => item.id === slideId);
  const slide = driver?.slide ?? driver?.hinge;
  if (!slide || !Number.isFinite(slide.max - slide.min)) throw new Error('Invalid relative assembly slide');
  const terms = relativeMotionTerms(instances, pair).filter(term => term.driver === driver);
  const displacementPerUnit = (solved: ReturnType<typeof evaluateAssembly>) => terms.reduce((sum, { joint, body, rate }) => {
    if (!(rate > 0)) return Infinity;
    if (!joint.hinge) return sum + rate;
    const pivot = new Vector3(...joint.hinge.pivot).applyMatrix4(solved.instances.get(joint.id)!.matrix);
    let radius = 0;
    const item = instances.find(item => item.id === body);
    const shape = item?.part && source(item.part);
    if (!shape) throw new Error('Missing assembly shape');
    const [min, max] = shape.boundingBox.bounds;
    for (const x of [min[0], max[0]]) for (const y of [min[1], max[1]]) for (const z of [min[2], max[2]]) {
      radius = Math.max(radius, new Vector3(x, y, z).applyMatrix4(solved.instances.get(body)!.matrix).distanceTo(pivot));
    }
    return sum + rate * radius * Math.PI / 180;
  }, 0);
  const range: [number, number] = [slide.min, slide.max];
  let checks = 0;
  const probe = (travel: number) => {
    checks++;
    const assembly = instances.map(item => item === driver ? (item.hinge ? { ...item, hinge: { ...item.hinge, value: travel } } : { ...item, slide: { ...slide, value: travel } }) : item);
    const solved = evaluateAssembly(assembly);
    return { solved, measurement: measureAssemblyClearance({ ...doc, assembly }, pair, source, solved) };
  };
  const witness = (travel: number, measurement: AssemblyClearanceReport): AssemblyPathReport | undefined => {
    const status = measurement.status !== 'separated' ? measurement.status : measurement.clearance < minimumClearance ? 'below-clearance' : undefined;
    return status && { status, range, checks, travel, measurement };
  };
  for (const travel of range) {
    const { measurement } = probe(travel);
    const hit = witness(travel, measurement);
    if (hit) return hit;
  }
  const intervals = [range];
  let unresolved = false;
  for (let cursor = 0; cursor < intervals.length; cursor++) {
    if (checks >= 65) return { status: 'unresolved', range, checks };
    const [lo, hi] = intervals[cursor];
    const mid = lo + (hi - lo) / 2;
    if (mid === lo || mid === hi) { unresolved = true; continue; }
    const { measurement, solved } = probe(mid);
    const hit = witness(mid, measurement);
    if (hit) return hit;
    // Change ancestors first. Descendants still have their midpoint local pose
    // at each rotation, so the midpoint radius bounds that joint's chord.
    const guard = Math.max(2 * contactTolerance(doc), 32 * Number.EPSILON * Math.max(Math.abs(lo), Math.abs(hi)));
    if (measurement.clearance - minimumClearance > Math.max(mid - lo, hi - mid) * displacementPerUnit(solved) + guard) continue;
    intervals.push([lo, mid], [mid, hi]);
  }
  return { status: unresolved ? 'unresolved' : 'clear', range, checks };
}

function measureAssemblyClearance(doc: EngineeringDocument, pair: AssemblyPair, source: (part: string) => Shape3D | undefined, solved = evaluateAssembly(doc.assembly ?? [])): AssemblyClearanceReport {
  if (pair[0] === pair[1]) throw new Error('選取兩個不同的裝配實例');
  const instances = doc.assembly ?? [];
  const place = (id: string) => {
    const instance = instances.find(item => item.id === id);
    const state = solved.instances.get(id);
    const shape = instance?.part && source(instance.part);
    if (!state || state.suppressed || !shape) throw new Error('所選實例已抑制、已移除或缺少有效實體');
    const m = state.matrix.elements;
    const transform = new Transformation();
    try {
      // Three.js stores columns; OCCT SetValues takes rows.
      transform.wrapped.SetValues(m[0], m[4], m[8], m[12], m[1], m[5], m[9], m[13], m[2], m[6], m[10], m[14]);
      const placed = cast(transform.transform(shape.wrapped));
      if (isShape3D(placed)) return placed;
      placed.delete();
      throw new Error('無法定位裝配實體');
    } finally { transform.delete(); }
  };
  const a = place(pair[0]);
  try {
    const b = place(pair[1]);
    try {
      const common = a.intersect(b, { simplify: false });
      let overlapVolume: number;
      try { overlapVolume = Math.abs(measureVolume(common)); }
      finally { common.delete(); }
      if (!Number.isFinite(overlapVolume)) throw new Error('無法計算交集體積');
      if (overlapVolume > 0) return { status: 'interference', overlapVolume, clearance: 0 };

      const distance = new (getOC().BRepExtrema_DistShapeShape)();
      try {
        distance.LoadS1(a.wrapped);
        distance.LoadS2(b.wrapped);
        if (!distance.Perform()) throw new Error('無法計算最短間隙');
        const clearance = distance.Value();
        if (!Number.isFinite(clearance) || clearance < 0) throw new Error('無法計算最短間隙');
        const tolerance = contactTolerance(doc);
        return { status: clearance <= tolerance ? 'contact' : 'separated', overlapVolume, clearance };
      } finally { distance.delete(); }
    } finally { b.delete(); }
  } finally { a.delete(); }
}

export interface EdgeGroup { start: number; count: number; edgeId: number }

export interface CosmeticThreadRecord {
  featureId: string;
  featureName: string;
  spec: string;
  x: number;
  y: number;
  z: number;
  axis: 'X' | 'Y' | 'Z';
  diameter: number;
  depth: number;
  threadDepth: number;
}

export interface BoundingBox3D {
  min: [number, number, number];
  max: [number, number, number];
}

export interface BodyMesh {
  id: string;
  mesh: ShapeMesh;
  edges: number[];
  edgeGroups: EdgeGroup[];
  topology: TopologyTable;
  volume: number;
  surfaceArea: number;
  centerOfMass: [number, number, number];
  boundingBox: BoundingBox3D;
}

export interface GeometryResult {
  bodies: BodyMesh[];
  volume: number;
  surfaceArea: number;
  massGrams: number;
  centerOfMass: [number, number, number];
  boundingBox: BoundingBox3D;
  cosmeticThreads: CosmeticThreadRecord[];
  diagnostics: FeatureDiagnostic[];
}

export interface StepRoundtripReport {
  valid: boolean;
  passed: boolean;
  originalVolume: number;
  importedVolume: number;
  volumeDeltaPct: number;
  originalSurfaceArea: number;
  importedSurfaceArea: number;
  areaDeltaPct: number;
  originalCenterOfMass: [number, number, number];
  importedCenterOfMass: [number, number, number];
  cgDelta: number;
  importedSolids: number;
  importedFaces: number;
  importedEdges: number;
  message: string;
}

type V3 = [number, number, number];

function readBounds(shape: Shape3D): BoundingBox3D {
  const [min, max] = shape.boundingBox.bounds;
  return { min: [min[0], min[1], min[2]], max: [max[0], max[1], max[2]] };
}

function measureShapePhysical(shape: Shape3D): { volume: number; surfaceArea: number; centerOfMass: V3; boundingBox: BoundingBox3D } {
  const volProps = measureShapeVolumeProperties(shape);
  let volume = 0;
  let centerOfMass: V3 = [0, 0, 0];
  try {
    volume = volProps.volume;
    const cm = volProps.centerOfMass;
    centerOfMass = [cm[0], cm[1], cm[2]];
  } finally {
    volProps.delete();
  }
  const surfProps = measureShapeSurfaceProperties(shape);
  let surfaceArea = 0;
  try {
    surfaceArea = surfProps.area;
  } finally {
    surfProps.delete();
  }
  return { volume, surfaceArea, centerOfMass, boundingBox: readBounds(shape) };
}

function mergeBounds(boxes: BoundingBox3D[]): BoundingBox3D {
  if (!boxes.length) return { min: [0, 0, 0], max: [0, 0, 0] };
  const min: V3 = [Infinity, Infinity, Infinity];
  const max: V3 = [-Infinity, -Infinity, -Infinity];
  for (const box of boxes) {
    for (let i = 0; i < 3; i++) {
      min[i] = Math.min(min[i], box.min[i]);
      max[i] = Math.max(max[i], box.max[i]);
    }
  }
  return { min, max };
}

function axisVector(axis: 'X' | 'Y' | 'Z'): V3 {
  if (axis === 'X') return [1, 0, 0];
  if (axis === 'Y') return [0, 1, 0];
  return [0, 0, 1];
}

function makePerpendicularBasis(dir: V3): { xDir: V3; zDir: V3 } {
  const len = Math.hypot(dir[0], dir[1], dir[2]);
  if (len < 1e-9) throw new Error('Sweep path segment has zero length');
  const zDir: V3 = [dir[0] / len, dir[1] / len, dir[2] / len];
  const ref: V3 = Math.abs(zDir[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const cx = ref[1] * zDir[2] - ref[2] * zDir[1];
  const cy = ref[2] * zDir[0] - ref[0] * zDir[2];
  const cz = ref[0] * zDir[1] - ref[1] * zDir[0];
  const cl = Math.hypot(cx, cy, cz);
  return { xDir: [cx / cl, cy / cl, cz / cl], zDir };
}

/** Build a conical frustum / cone solid centered on +Z from z=0 (rBottom) to z=height (rTop). */
function makeConicalTool(rBottom: number, rTop: number, height: number): Shape3D {
  if (height <= 1e-6 || (rBottom <= 1e-6 && rTop <= 1e-6)) throw new Error('Invalid countersink cone dimensions');
  const pen = draw([0, 0]);
  if (rBottom > 1e-6) pen.lineTo([rBottom, 0]);
  pen.lineTo([Math.max(1e-5, rTop), height]);
  pen.lineTo([0, height]);
  const drawing = pen.close();
  const sketch = drawing.sketchOnPlane('XZ');
  try {
    const revolved = sketch.revolve([0, 0, 1], { origin: [0, 0, 0], angle: 360 });
    if (!isShape3D(revolved)) { (revolved as { delete(): void }).delete(); throw new Error('Failed to build countersink cone'); }
    return revolved;
  } finally {
    (sketch as { delete?: () => void }).delete?.();
  }
}

/** Build a hole cutting tool oriented along `axis` starting at `(x, y, z)` and penetrating inward (`-axis`). */
function buildHoleTool(
  holeType: HoleType,
  axis: 'X' | 'Y' | 'Z',
  origin: V3,
  diameter: number,
  depth: number,
  cbDiameter: number,
  cbDepth: number,
  csDiameter: number,
  csAngleDeg: number,
): Shape3D {
  const r = diameter / 2;
  const overcut = 0.5;
  // Build along +Z where z=0 is the entry surface, extending from -depth to +overcut.
  let tool: Shape3D = makeCylinder(r, depth + overcut, [0, 0, -depth], [0, 0, 1]);
  if (holeType === 'counterbore') {
    if (cbDiameter <= diameter) throw new Error('Counterbore diameter must exceed hole diameter');
    if (cbDepth <= 0 || cbDepth >= depth) throw new Error('Counterbore depth must be positive and less than hole depth');
    const cb = makeCylinder(cbDiameter / 2, cbDepth + overcut, [0, 0, -cbDepth], [0, 0, 1]);
    try {
      const fused = tool.fuse(cb);
      tool.delete();
      tool = fused;
    } finally {
      cb.delete();
    }
  } else if (holeType === 'countersink') {
    if (csDiameter <= diameter) throw new Error('Countersink diameter must exceed hole diameter');
    if (csAngleDeg <= 10 || csAngleDeg >= 170) throw new Error('Countersink angle must be in (10, 170) degrees');
    const halfRad = (csAngleDeg * Math.PI) / 360;
    const csHeight = ((csDiameter - diameter) / 2) / Math.tan(halfRad);
    if (csHeight <= 1e-4) throw new Error('Invalid countersink geometry');
    const cone = makeConicalTool(r, csDiameter / 2, csHeight);
    const coneAtSurface = cone.translate(0, 0, -csHeight);
    cone.delete();
    const topCap = makeCylinder(csDiameter / 2, overcut, [0, 0, 0], [0, 0, 1]);
    try {
      const withCone = tool.fuse(coneAtSurface);
      tool.delete();
      tool = withCone;
      const withCap = tool.fuse(topCap);
      tool.delete();
      tool = withCap;
    } finally {
      coneAtSurface.delete();
      topCap.delete();
    }
  }

  // Rotate from +Z entry axis to requested axis.
  if (axis === 'X') {
    const rotated = tool.rotate(90, [0, 0, 0], [0, 1, 0]);
    tool.delete();
    tool = rotated;
  } else if (axis === 'Y') {
    const rotated = tool.rotate(-90, [0, 0, 0], [1, 0, 0]);
    tool.delete();
    tool = rotated;
  }

  const placed = tool.translate(origin[0], origin[1], origin[2]);
  tool.delete();
  return placed;
}

function asSingleSketch(raw: unknown, context: string): Sketch {
  if (raw instanceof Sketch) return raw;
  throw new Error(`${context} requires a single closed loop sketch`);
}

function planeOrigin(plane: PlaneName, offset: number): Point {
  if (plane === 'XY') return [0, 0, offset];
  if (plane === 'XZ') return [0, offset, 0];
  return [offset, 0, 0];
}

function isBRepValid(shape: Shape3D): boolean {
  const analyzer = new (getOC().BRepCheck_Analyzer)(shape.wrapped, true, false, true);
  try {
    return Boolean(analyzer.IsValid());
  } finally {
    analyzer.delete();
  }
}

export function buildGeometry(input: EngineeringDocument): { result: GeometryResult; dispose: () => void; step: () => Blob; stl: () => Blob; project: () => EngineeringDocument; assemblyClearance: (pair: AssemblyPair) => AssemblyClearanceReport; assemblyPath: (pair: AssemblyPair, slideId: string, minimumClearance?: number) => AssemblyPathReport } {
  const doc = validateEngineeringDocument(input);
  const shapes = new Map<string, Shape3D>();
  const topologies = new Map<string, TopologyTable>();
  const consumed = new Set<string>();
  const diagnostics: FeatureDiagnostic[] = [];
  const cosmeticThreads: CosmeticThreadRecord[] = [];
  const builtHoles = new Map<string, BuiltHole>();
  const dispose = () => { for (const shape of shapes.values()) shape.delete(); shapes.clear(); };
  try {
    for (const feature of doc.features) {
      if (feature.suppressed) {
        diagnostics.push({ featureId: feature.id, featureName: feature.name, status: 'suppressed' });
        continue;
      }
      try {
        const n = (key: string, fallback?: number) => resolveScalar(feature.params[key] ?? fallback, doc.parameters);
        const positive = (key: string, fallback?: number) => {
          const v = n(key, fallback);
          if (v <= 0 || v > 100000) throw new Error(`Invalid ${key}`);
          return v;
        };
        const source = (index: number) => {
          const id = feature.inputs[index];
          const s = shapes.get(id);
          if (!s) throw new Error(`Missing input ${id}`);
          consumed.add(id);
          return s.clone();
        };
        const parentTopos = feature.inputs.map(id => topologies.get(id)).filter((t): t is TopologyTable => Boolean(t));
        let shape: Shape3D;
        const sketch = feature.sketch ? doc.sketches?.find(item => item.id === feature.sketch) : undefined;
        if (feature.sketch && !sketch) throw new Error(`Missing sketch ${feature.sketch}`);

        switch (feature.type) {
          case 'box': shape = makeBox([0, 0, 0], [positive('width'), positive('height'), positive('depth')]); break;
          case 'extrude': {
            if (sketch) {
              const profile = sketchProfile(sketch, doc.parameters);
              const extruded = profile.drawing.sketchOnPlane(profile.plane, profile.offset).extrude(positive('depth'));
              if (!isShape3D(extruded)) { extruded.delete(); throw new Error('Profile does not form a solid'); }
              shape = extruded;
              break;
            }
            const circular = 'radius' in feature.params;
            const width = circular ? 0 : positive('width'), height = circular ? 0 : positive('height');
            const profile = circular ? drawCircle(positive('radius')) : drawRectangle(width, height);
            const extruded = profile.sketchOnPlane('XY').extrude(positive('depth'));
            if (!isShape3D(extruded)) { extruded.delete(); throw new Error('Profile does not form a solid'); }
            shape = circular ? extruded : extruded.translate(width / 2, height / 2, 0);
            break;
          }
          case 'revolve': {
            const profile = sketchProfile(sketch!, doc.parameters);
            const axis = revolveAxis(profile, feature.params, doc.parameters);
            const revolved = profile.drawing.sketchOnPlane(profile.plane, profile.offset).revolve(axis.direction, { origin: axis.origin, angle: n('angle', 360) });
            if (!isShape3D(revolved)) { (revolved as { delete(): void }).delete(); throw new Error('Revolved profile does not form a solid'); }
            shape = revolved;
            break;
          }
          case 'cylinder': shape = makeCylinder(positive('radius'), positive('height')); break;
          case 'sphere': shape = makeSphere(positive('radius')); break;
          case 'union': { const a = source(0), b = source(1); try { shape = a.fuse(b); } finally { a.delete(); b.delete(); } break; }
          case 'cut': { const a = source(0), b = source(1); try { shape = a.cut(b); } finally { a.delete(); b.delete(); } break; }
          case 'intersect': { const a = source(0), b = source(1); try { shape = a.intersect(b); } finally { a.delete(); b.delete(); } break; }
          case 'fillet':
          case 'chamfer': {
            const original = source(0);
            const radius = positive('radius');
            try {
              if (feature.targets?.length) {
                const parentTable = topologies.get(feature.inputs[0]);
                if (!parentTable) throw new Error(`Missing topology for input ${feature.inputs[0]}`);
                const liveTable = buildTopology(feature.inputs[0], original, [parentTable]);
                const resolved = resolveEdges(original, liveTable, feature.targets, feature.targetHints);
                try {
                  if (resolved.missing.length) throw new Error(`Unresolved edge targets: ${resolved.missing.join(', ')}`);
                  if (!resolved.edges.length) throw new Error('No edges resolved for operation');
                  const filter = (finder: Parameters<NonNullable<Parameters<Shape3D['fillet']>[1]>>[0]) => finder.inList(resolved.edges);
                  shape = feature.type === 'fillet' ? original.fillet(radius, filter) : original.chamfer(radius, filter);
                } finally {
                  for (const edge of resolved.edges) edge.delete();
                }
              } else {
                shape = feature.type === 'fillet' ? original.fillet(radius) : original.chamfer(radius);
              }
            } finally { original.delete(); }
            break;
          }
          case 'shell': {
            const original = source(0);
            const thickness = positive('thickness');
            const signedThickness = feature.direction === 'outward' ? thickness : -thickness;
            try {
              const parentTable = topologies.get(feature.inputs[0]);
              const liveTable = buildTopology(feature.inputs[0], original, parentTable ? [parentTable] : []);
              let targetFaces = feature.targets?.length
                ? resolveFaces(original, liveTable, feature.targets, feature.targetHints)
                : null;
              if (targetFaces) {
                try {
                  if (targetFaces.missing.length) throw new Error(`Unresolved face targets: ${targetFaces.missing.join(', ')}`);
                  if (!targetFaces.faces.length) throw new Error('No opening faces resolved for shell');
                  shape = original.shell(signedThickness, finder => finder.inList(targetFaces!.faces), doc.settings.tolerance);
                } finally {
                  for (const face of targetFaces.faces) face.delete();
                }
              } else {
                // Default opening: top planar face (+Z max) so one-click shell hollows an enclosure cleanly.
                const topFaces = [...liveTable.faces]
                  .filter(f => f.direction[2] > 0.7)
                  .sort((a, b) => b.center[2] - a.center[2]);
                if (!topFaces.length) throw new Error('Select at least one opening face for shell');
                const resolved = resolveFaces(original, liveTable, [topFaces[0].id]);
                try {
                  shape = original.shell(signedThickness, finder => finder.inList(resolved.faces), doc.settings.tolerance);
                } finally {
                  for (const face of resolved.faces) face.delete();
                }
              }
            } finally { original.delete(); }
            break;
          }
          case 'draft': {
            const original = source(0);
            const angle = n('angle');
            if (!Number.isFinite(angle) || Math.abs(angle) < 0.05 || Math.abs(angle) >= 85) {
              original.delete();
              throw new Error('Draft angle must be between 0.05 and 85 degrees (non-zero)');
            }
            try {
              const bounds = readBounds(original);
              const neutralZ = 'neutralZ' in feature.params ? n('neutralZ') : bounds.min[2];
              const neutralPlane = makePlane('XY', neutralZ);
              const parentTable = topologies.get(feature.inputs[0]);
              const liveTable = buildTopology(feature.inputs[0], original, parentTable ? [parentTable] : []);
              let faceRefs: string[];
              if (feature.targets?.length) {
                faceRefs = feature.targets;
              } else {
                // Default: draft all side faces roughly parallel to Z pull direction (|nz| < 0.25).
                faceRefs = liveTable.faces.filter(f => Math.abs(f.direction[2]) < 0.25).map(f => f.id);
              }
              if (!faceRefs.length) throw new Error('No side faces found for draft operation');
              const resolved = resolveFaces(original, liveTable, faceRefs, feature.targetHints);
              try {
                if (resolved.missing.length) throw new Error(`Unresolved face targets: ${resolved.missing.join(', ')}`);
                if (!resolved.faces.length) throw new Error('No faces resolved for draft');
                shape = original.draft(angle, finder => finder.inList(resolved.faces), neutralPlane);
              } finally {
                for (const face of resolved.faces) face.delete();
              }
            } finally { original.delete(); }
            break;
          }
          case 'hole': {
            const original = source(0);
            const holeType: HoleType = feature.holeType ?? 'simple';
            const axis = feature.axis ?? 'Z';
            const diameter = positive('diameter');
            try {
              const bounds = readBounds(original);
              const defaultEntryZ = axis === 'Z' ? bounds.max[2] : (bounds.min[2] + bounds.max[2]) / 2;
              const defaultEntryX = axis === 'X' ? bounds.max[0] : (bounds.min[0] + bounds.max[0]) / 2;
              const defaultEntryY = axis === 'Y' ? bounds.max[1] : (bounds.min[1] + bounds.max[1]) / 2;
              const hx = 'x' in feature.params ? n('x') : defaultEntryX;
              const hy = 'y' in feature.params ? n('y') : defaultEntryY;
              const hz = 'z' in feature.params ? n('z') : defaultEntryZ;
              const span = axis === 'X' ? bounds.max[0] - bounds.min[0] : axis === 'Y' ? bounds.max[1] - bounds.min[1] : bounds.max[2] - bounds.min[2];
              const rawDepth = 'depth' in feature.params ? n('depth') : 0;
              const depth = rawDepth > 0 ? rawDepth : Math.max(1, span + 2);
              const cbDiameter = n('counterboreDiameter', diameter * 1.65);
              const cbDepth = n('counterboreDepth', Math.min(depth * 0.45, diameter * 0.65));
              const csDiameter = n('countersinkDiameter', diameter * 1.8);
              const csAngle = n('countersinkAngle', 90);
              const tool = buildHoleTool(holeType, axis, [hx, hy, hz], diameter, depth, cbDiameter, cbDepth, csDiameter, csAngle);
              try {
                shape = original.cut(tool);
              } finally {
                tool.delete();
              }
              const builtHole: BuiltHole = { params: { x: hx, y: hy, z: hz, diameter,
                counterboreDiameter: cbDiameter, counterboreDepth: cbDepth, countersinkDiameter: csDiameter, countersinkAngle: csAngle } };
              builtHoles.set(feature.id, builtHole);
              if (holeType === 'tapped' || feature.threadSpec) {
                const spec = feature.threadSpec?.trim() || `M${Math.round(diameter)}`;
                const threadDepth = n('threadDepth', Math.min(depth, diameter * 2));
                // Do not publish a guessed nominal thread designation on a manufacturing drawing.
                builtHole.threadSpec = feature.threadSpec?.trim() || undefined;
                builtHole.params.threadDepth = threadDepth;
                cosmeticThreads.push({
                  featureId: feature.id,
                  featureName: feature.name,
                  spec,
                  x: hx,
                  y: hy,
                  z: hz,
                  axis,
                  diameter,
                  depth,
                  threadDepth,
                });
              }
            } finally { original.delete(); }
            break;
          }
          case 'rib': {
            const original = source(0);
            const thickness = positive('thickness');
            const height = positive('height');
            const x1 = n('x1', 0), y1 = n('y1', 0);
            const x2 = n('x2', 20), y2 = n('y2', 0);
            const dx = x2 - x1, dy = y2 - y1;
            const len = Math.hypot(dx, dy);
            if (len < 1e-4) { original.delete(); throw new Error('Rib length must be positive'); }
            const nx = (-dy / len) * (thickness / 2);
            const ny = (dx / len) * (thickness / 2);
            try {
              const bounds = readBounds(original);
              const baseZ = 'baseZ' in feature.params ? n('baseZ') : bounds.min[2];
              const ribDrawing = draw([x1 + nx, y1 + ny])
                .lineTo([x2 + nx, y2 + ny])
                .lineTo([x2 - nx, y2 - ny])
                .lineTo([x1 - nx, y1 - ny])
                .close();
              const ribSketch = ribDrawing.sketchOnPlane('XY', baseZ);
              const ribSolid = ribSketch.extrude(height);
              (ribSketch as { delete?: () => void }).delete?.();
              try {
                if (!isShape3D(ribSolid)) throw new Error('Rib does not form a valid solid');
                shape = original.fuse(ribSolid);
              } finally {
                ribSolid.delete();
              }
            } finally { original.delete(); }
            break;
          }
          case 'loft': {
            const ruled = Boolean(n('ruled', 0));
            const sections: Sketch[] = [];
            try {
              if (feature.sketches?.length) {
                for (const sid of feature.sketches) {
                  const sk = doc.sketches?.find(item => item.id === sid);
                  if (!sk) throw new Error(`Missing loft sketch ${sid}`);
                  const profile = sketchProfile(sk, doc.parameters);
                  const onPlane = profile.drawing.sketchOnPlane(profile.plane, profile.offset);
                  sections.push(asSingleSketch(onPlane, `Loft sketch ${sid}`));
                }
              } else {
                const height = positive('height');
                const circular = 'bottomRadius' in feature.params || 'topRadius' in feature.params;
                if (circular) {
                  const r1 = positive('bottomRadius');
                  const r2 = positive('topRadius', r1 * 0.6);
                  sections.push(asSingleSketch(drawCircle(r1).sketchOnPlane('XY', 0), 'Loft bottom circle'));
                  if ('midRadius' in feature.params) {
                    const rm = positive('midRadius');
                    const zm = n('midZ', height / 2);
                    sections.push(asSingleSketch(drawCircle(rm).sketchOnPlane('XY', zm), 'Loft mid circle'));
                  }
                  sections.push(asSingleSketch(drawCircle(r2).sketchOnPlane('XY', height), 'Loft top circle'));
                } else {
                  const bw = positive('bottomWidth', 40);
                  const bd = positive('bottomDepth', bw);
                  const tw = positive('topWidth', bw * 0.6);
                  const td = positive('topDepth', bd * 0.6);
                  sections.push(asSingleSketch(drawRectangle(bw, bd).sketchOnPlane('XY', 0), 'Loft bottom rect'));
                  if ('midWidth' in feature.params || 'midDepth' in feature.params) {
                    const mw = positive('midWidth', (bw + tw) / 2);
                    const md = positive('midDepth', (bd + td) / 2);
                    const zm = n('midZ', height / 2);
                    sections.push(asSingleSketch(drawRectangle(mw, md).sketchOnPlane('XY', zm), 'Loft mid rect'));
                  }
                  sections.push(asSingleSketch(drawRectangle(tw, td).sketchOnPlane('XY', height), 'Loft top rect'));
                }
              }
              if (sections.length < 2) throw new Error('Loft requires at least 2 cross sections');
              const [first, ...rest] = sections;
              shape = first.loftWith(rest, { ruled });
            } finally {
              for (const sec of sections) sec.delete();
            }
            break;
          }
          case 'sweep': {
            const pts: V3[] = feature.points?.length
              ? feature.points.map(p => [p[0], p[1], p[2]] as V3)
              : [
                  [0, 0, 0],
                  [0, 0, positive('length', 40)],
                  [n('turnX', 30), n('turnY', 0), positive('length', 40) + n('turnZ', 0)],
                ];
            if (pts.length < 2) throw new Error('Sweep requires at least 2 path points');
            const edges = [];
            for (let i = 0; i < pts.length - 1; i++) {
              const a = pts[i], b = pts[i + 1];
              if (Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) < 1e-6) continue;
              edges.push(makeLine(a, b));
            }
            if (!edges.length) throw new Error('Sweep path has zero length');
            const spine = assembleWire(edges);
            for (const e of edges) e.delete();
            const firstDir: V3 = [pts[1][0] - pts[0][0], pts[1][1] - pts[0][1], pts[1][2] - pts[0][2]];
            const basis = makePerpendicularBasis(firstDir);
            const profilePlane = new Plane(pts[0], basis.xDir, basis.zDir);
            let profileSketch: Sketch | null = null;
            try {
              if (sketch) {
                const profile = sketchProfile(sketch, doc.parameters);
                profileSketch = asSingleSketch(profile.drawing.sketchOnPlane(profilePlane), `Sweep sketch ${sketch.id}`);
              } else if ('width' in feature.params && 'height' in feature.params) {
                profileSketch = asSingleSketch(drawRectangle(positive('width'), positive('height')).sketchOnPlane(profilePlane), 'Sweep rect');
              } else {
                const r = positive('radius', 5);
                profileSketch = asSingleSketch(drawCircle(r).sketchOnPlane(profilePlane), 'Sweep circle');
              }
              const sweepModes: Array<{ frenet: boolean; transitionMode: 'round' | 'right' | 'transformed' }> = [
                { frenet: false, transitionMode: 'round' },
                { frenet: false, transitionMode: 'right' },
                { frenet: true, transitionMode: 'transformed' },
              ];
              let swept: Shape3D | null = null;
              let lastErr: unknown = null;
              for (const cfg of sweepModes) {
                try {
                  const candidate = genericSweep(profileSketch.wire, spine, cfg);
                  if (isBRepValid(candidate)) {
                    swept = candidate;
                    break;
                  }
                  candidate.delete();
                } catch (e) { lastErr = e; }
              }
              if (!swept) throw (lastErr instanceof Error ? lastErr : new Error('Sweep failed to produce a valid solid'));
              shape = swept;
            } finally {
              profileSketch?.delete();
              spine.delete();
            }
            break;
          }
          case 'mirror': {
            const original = source(0);
            const plane: PlaneName = feature.plane ?? 'YZ';
            const offset = n('offset', 0);
            const keepOriginal = n('keepOriginal', 1) !== 0;
            const merge = n('merge', 1) !== 0;
            try {
              const mirroredSrc = original.clone();
              const mirrored = mirroredSrc.mirror(plane, planeOrigin(plane, offset));
              if (mirrored !== mirroredSrc) { try { mirroredSrc.delete(); } catch { /* consumed */ } }
              if (!keepOriginal) {
                shape = mirrored;
              } else if (merge) {
                try {
                  shape = original.fuse(mirrored);
                } finally {
                  try { mirrored.delete(); } catch { /* consumed */ }
                }
              } else {
                const clone = original.clone();
                const comp = makeCompound([clone, mirrored]);
                if (!isShape3D(comp)) { comp.delete(); throw new Error('Mirror compound is not a 3D shape'); }
                shape = comp;
              }
            } finally {
              try { original.delete(); } catch { /* consumed */ }
            }
            break;
          }
          case 'linearArray': {
            const original = source(0);
            const countX = Math.round(n('countX', 2));
            const countY = Math.round(n('countY', 1));
            const countZ = Math.round(n('countZ', 1));
            if (countX < 1 || countY < 1 || countZ < 1) { original.delete(); throw new Error('Linear array counts must be >= 1'); }
            const total = countX * countY * countZ;
            if (total > 64) { original.delete(); throw new Error('Linear array exceeds maximum 64 instances'); }
            const spacingX = n('spacingX', 25);
            const spacingY = n('spacingY', 0);
            const spacingZ = n('spacingZ', 0);
            const merge = n('merge', 0) !== 0;
            const copies: Shape3D[] = [];
            try {
              for (let ix = 0; ix < countX; ix++) {
                for (let iy = 0; iy < countY; iy++) {
                  for (let iz = 0; iz < countZ; iz++) {
                    const dx = ix * spacingX, dy = iy * spacingY, dz = iz * spacingZ;
                    const c = original.clone();
                    if (dx === 0 && dy === 0 && dz === 0) {
                      copies.push(c);
                    } else {
                      const moved = c.translate(dx, dy, dz);
                      if (moved !== c) { try { c.delete(); } catch { /* consumed */ } }
                      copies.push(moved);
                    }
                  }
                }
              }
              if (merge) {
                let acc = copies[0];
                for (let i = 1; i < copies.length; i++) {
                  const next = acc.fuse(copies[i]);
                  acc.delete();
                  copies[i].delete();
                  acc = next;
                }
                shape = acc;
              } else {
                const comp = makeCompound(copies);
                if (!isShape3D(comp)) { comp.delete(); throw new Error('Linear array compound is not a 3D shape'); }
                shape = comp;
              }
            } catch (err) {
              for (const c of copies) { try { c.delete(); } catch { /* ignore */ } }
              throw err;
            } finally {
              try { original.delete(); } catch { /* consumed */ }
            }
            break;
          }
          case 'circularArray': {
            const original = source(0);
            const count = Math.round(n('count', 4));
            if (count < 2 || count > 36) { original.delete(); throw new Error('Circular array count must be between 2 and 36'); }
            const totalAngle = n('angle', 360);
            if (!Number.isFinite(totalAngle) || Math.abs(totalAngle) < 1e-3 || Math.abs(totalAngle) > 360) {
              original.delete();
              throw new Error('Circular array angle must be in (0, 360]');
            }
            const center: V3 = [n('centerX', 0), n('centerY', 0), n('centerZ', 0)];
            const axisDir = axisVector(feature.axis ?? 'Z');
            const merge = n('merge', 0) !== 0;
            const step = Math.abs(Math.abs(totalAngle) - 360) < 1e-6 ? totalAngle / count : totalAngle / (count - 1);
            const copies: Shape3D[] = [];
            try {
              for (let i = 0; i < count; i++) {
                const ang = i * step;
                const c = original.clone();
                if (Math.abs(ang) < 1e-9) {
                  copies.push(c);
                } else {
                  const rot = c.rotate(ang, center, axisDir);
                  if (rot !== c) { try { c.delete(); } catch { /* consumed */ } }
                  copies.push(rot);
                }
              }
              if (merge) {
                let acc = copies[0];
                for (let i = 1; i < copies.length; i++) {
                  const next = acc.fuse(copies[i]);
                  acc.delete();
                  copies[i].delete();
                  acc = next;
                }
                shape = acc;
              } else {
                const comp = makeCompound(copies);
                if (!isShape3D(comp)) { comp.delete(); throw new Error('Circular array compound is not a 3D shape'); }
                shape = comp;
              }
            } catch (err) {
              for (const c of copies) { try { c.delete(); } catch { /* ignore */ } }
              throw err;
            } finally {
              try { original.delete(); } catch { /* consumed */ }
            }
            break;
          }
          case 'transform': {
            let cur = source(0);
            const center: V3 = [n('cx', 0), n('cy', 0), n('cz', 0)];
            const scaleVal = n('scale', 1);
            if (scaleVal <= 0 || scaleVal > 1000) { cur.delete(); throw new Error('Transform scale must be positive'); }
            if (Math.abs(scaleVal - 1) > 1e-9) {
              const scaled = cur.scale(scaleVal, center);
              if (scaled !== cur) { try { cur.delete(); } catch { /* consumed */ } }
              cur = scaled;
            }
            for (const [key, dir] of [['rx', [1, 0, 0]], ['ry', [0, 1, 0]], ['rz', [0, 0, 1]]] as const) {
              const deg = n(key, 0);
              if (Math.abs(deg) > 1e-9) {
                const rot = cur.rotate(deg, center, [dir[0], dir[1], dir[2]]);
                if (rot !== cur) { try { cur.delete(); } catch { /* consumed */ } }
                cur = rot;
              }
            }
            const tx = n('x', 0), ty = n('y', 0), tz = n('z', 0);
            if (tx !== 0 || ty !== 0 || tz !== 0) {
              const moved = cur.translate(tx, ty, tz);
              if (moved !== cur) { try { cur.delete(); } catch { /* consumed */ } }
              cur = moved;
            }
            shape = cur;
            break;
          }
          case 'translate': shape = source(0); break;
          default: throw new Error(`Unsupported feature: ${(feature as GeometryFeature).type}`);
        }

        const skipPostTranslate = feature.type === 'hole' || feature.type === 'transform';
        if (!skipPostTranslate) {
          const tx = n('x', 0), ty = n('y', 0), tz = n('z', 0);
          if (tx !== 0 || ty !== 0 || tz !== 0) {
            const moved = shape.translate(tx, ty, tz);
            shape.delete();
            shape = moved;
          }
        }

        shapes.set(feature.id, shape);
        if (!isBRepValid(shape)) throw new Error(`Invalid B-Rep at feature ${feature.id}`);
        const volume = measureVolume(shape);
        const solids = shape.solids;
        try { if (!Number.isFinite(volume) || volume <= 1e-9 || !solids.length) throw new Error('Feature does not form a closed solid'); }
        finally { for (const solid of solids) solid.delete(); }
        topologies.set(feature.id, buildTopology(feature.id, shape, parentTopos));
        diagnostics.push({ featureId: feature.id, featureName: feature.name, status: 'ok' });
      } catch (err) {
        const raw = err instanceof Error ? err.message : String(err);
        const message = raw === '[object WebAssembly.Exception]' || !raw.trim()
          ? `幾何核心無法完成「${feature.name}」（請檢查半徑、尺寸、拔模/抽殼厚度或拓撲參考是否超出可行範圍）`
          : raw;
        diagnostics.push({ featureId: feature.id, featureName: feature.name, status: 'error', message });
        throw new GeometryBuildError(feature.id, feature.name, message, diagnostics);
      }
    }

    const bodies: BodyMesh[] = [];
    for (const [id, shape] of shapes) if (!consumed.has(id)) {
      const mesh = shape.mesh({ tolerance: doc.settings.meshTolerance, angularTolerance: 0.2 });
      if (!mesh.triangles.length || mesh.vertices.some(v => !Number.isFinite(v))) throw new Error('Invalid solid mesh');
      const edgeMesh = shape.meshEdges({ tolerance: doc.settings.meshTolerance });
      const topology = topologies.get(id) ?? buildTopology(id, shape);
      const phys = measureShapePhysical(shape);
      bodies.push({
        id,
        mesh,
        edges: edgeMesh.lines,
        edgeGroups: edgeMesh.edgeGroups,
        topology,
        volume: phys.volume,
        surfaceArea: phys.surfaceArea,
        centerOfMass: phys.centerOfMass,
        boundingBox: phys.boundingBox,
      });
    }

    const totalVolume = bodies.reduce((sum, body) => sum + body.volume, 0);
    const totalSurfaceArea = bodies.reduce((sum, body) => sum + body.surfaceArea, 0);
    const centerOfMass: V3 = totalVolume > 1e-9
      ? [
          bodies.reduce((s, b) => s + b.centerOfMass[0] * b.volume, 0) / totalVolume,
          bodies.reduce((s, b) => s + b.centerOfMass[1] * b.volume, 0) / totalVolume,
          bodies.reduce((s, b) => s + b.centerOfMass[2] * b.volume, 0) / totalVolume,
        ]
      : [0, 0, 0];
    const boundingBox = mergeBounds(bodies.map(b => b.boundingBox));
    const massGrams = computeMassGrams(totalVolume, doc.settings.units, doc.settings.density);

    const stlOptions = {
      tolerance: doc.settings.stlTolerance ?? doc.settings.meshTolerance,
      angularTolerance: doc.settings.stlAngularTolerance ?? 0.2,
      binary: doc.settings.stlBinary ?? true,
    };

    return {
      result: {
        bodies,
        volume: totalVolume,
        surfaceArea: totalSurfaceArea,
        massGrams,
        centerOfMass,
        boundingBox,
        cosmeticThreads,
        diagnostics,
      },
      dispose,
      assemblyClearance: pair => measureAssemblyClearance(doc, pair, part => consumed.has(part) ? undefined : shapes.get(part)),
      assemblyPath: (pair, slideId, minimumClearance = 0) => measureAssemblyPath(doc, pair, slideId, part => consumed.has(part) ? undefined : shapes.get(part), minimumClearance),
      project: () => projectBodies(bodies.map(body => ({ id: body.id, shape: shapes.get(body.id)! })), doc, builtHoles),
      step: () => exportSTEP(
        bodies.map(body => ({ shape: shapes.get(body.id)!, name: body.id })),
        { unit: doc.settings.units === 'in' ? 'INCH' : 'MM', modelUnit: doc.settings.units === 'in' ? 'INCH' : 'MM' },
      ),
      stl: () => {
        if (!bodies.length) throw new Error('STL export requires at least one solid body');
        if (bodies.length === 1) return shapes.get(bodies[0].id)!.blobSTL(stlOptions);
        if (doc.settings.stlMultiBody === 'single') {
          throw new Error(`STL export set to single body mode, but ${bodies.length} bodies are active`);
        }
        const comp = makeCompound(bodies.map(b => shapes.get(b.id)!));
        try {
          if (!isShape3D(comp)) throw new Error('Failed to combine multi-body STL compound');
          return comp.blobSTL(stlOptions);
        } finally {
          comp.delete();
        }
      },
    };
  } catch (error) { dispose(); throw error; }
}

/**
 * Re-import an exported STEP blob via OCCT `importSTEP` and verify watertightness,
 * volume, surface area, and center-of-mass parity against the source `GeometryResult`.
 */
export async function verifyStepRoundtrip(stepBlob: Blob, expected: GeometryResult, units: 'mm' | 'in' = 'mm'): Promise<StepRoundtripReport> {
  const imported = await importSTEP(stepBlob);
  try {
    if (!isShape3D(imported)) {
      return {
        valid: false,
        passed: false,
        originalVolume: expected.volume,
        importedVolume: 0,
        volumeDeltaPct: 100,
        originalSurfaceArea: expected.surfaceArea,
        importedSurfaceArea: 0,
        areaDeltaPct: 100,
        originalCenterOfMass: expected.centerOfMass,
        importedCenterOfMass: [0, 0, 0],
        cgDelta: Infinity,
        importedSolids: 0,
        importedFaces: 0,
        importedEdges: 0,
        message: 'STEP 讀回的物件不是 3D 實體',
      };
    }
    // Note: OCCT STEP reader always imports into mm internally when unit is INCH unless scaled;
    // detect unit scale factor (1 for mm; if units === 'in', imported coords are in mm => divide by 25.4).
    const unitScale = units === 'in' ? 1 / 25.4 : 1;
    const valid = isBRepValid(imported);
    const solids = imported.solids;
    const faces = imported.faces;
    const edges = imported.edges;
    const importedSolids = solids.length;
    const importedFaces = faces.length;
    const importedEdges = edges.length;
    for (const s of solids) s.delete();
    for (const f of faces) f.delete();
    for (const e of edges) e.delete();

    const phys = measureShapePhysical(imported);
    const importedVolume = phys.volume * Math.pow(unitScale, 3);
    const importedSurfaceArea = phys.surfaceArea * Math.pow(unitScale, 2);
    const importedCenterOfMass: V3 = [
      phys.centerOfMass[0] * unitScale,
      phys.centerOfMass[1] * unitScale,
      phys.centerOfMass[2] * unitScale,
    ];
    const volumeDeltaPct = expected.volume > 1e-9 ? (Math.abs(importedVolume - expected.volume) / expected.volume) * 100 : 0;
    const areaDeltaPct = expected.surfaceArea > 1e-9 ? (Math.abs(importedSurfaceArea - expected.surfaceArea) / expected.surfaceArea) * 100 : 0;
    const cgDelta = Math.hypot(
      importedCenterOfMass[0] - expected.centerOfMass[0],
      importedCenterOfMass[1] - expected.centerOfMass[1],
      importedCenterOfMass[2] - expected.centerOfMass[2],
    );
    const passed = valid && importedSolids > 0 && volumeDeltaPct <= 0.5 && areaDeltaPct <= 1.0 && cgDelta <= 0.25;
    const message = passed
      ? `STEP 往返驗證通過：水密 B-Rep 有效（${importedSolids} 實體、${importedFaces} 面、${importedEdges} 邊；體積誤差 ${volumeDeltaPct.toFixed(4)}%，重心誤差 ${cgDelta.toFixed(4)} ${units}）`
      : `STEP 往返驗證異常：valid=${valid}，體積誤差 ${volumeDeltaPct.toFixed(3)}%，重心誤差 ${cgDelta.toFixed(3)} ${units}`;
    return {
      valid,
      passed,
      originalVolume: expected.volume,
      importedVolume,
      volumeDeltaPct,
      originalSurfaceArea: expected.surfaceArea,
      importedSurfaceArea,
      areaDeltaPct,
      originalCenterOfMass: expected.centerOfMass,
      importedCenterOfMass,
      cgDelta,
      importedSolids,
      importedFaces,
      importedEdges,
      message,
    };
  } finally {
    imported.delete();
  }
}
