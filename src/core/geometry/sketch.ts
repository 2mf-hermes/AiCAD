import { resolveScalar, type Scalar } from './document';

/**
 * Parametric 2D sketch model with a numeric constraint solver.
 * Geometry lives on a named datum plane; points carry initial guesses and the
 * solver moves them to satisfy constraints (Levenberg-Marquardt, numeric Jacobian).
 * Degree-of-freedom analysis uses the rank of the constraint Jacobian.
 */
export type SketchPlane = 'XY' | 'XZ' | 'YZ';
export interface SketchPoint { id: string; x: Scalar; y: Scalar }
export interface SketchCurve {
  id: string;
  type: 'line' | 'circle' | 'arc';
  /** line: [start, end]; circle: [center]; arc: [center, start, end] counter-clockwise */
  points: string[];
  radius?: Scalar;
  construction?: boolean;
}
export type SketchConstraintType =
  | 'coincident' | 'horizontal' | 'vertical' | 'parallel' | 'perpendicular' | 'tangent' | 'concentric'
  | 'equal' | 'symmetric' | 'midpoint' | 'pointOnCurve' | 'fix'
  | 'distance' | 'horizontalDistance' | 'verticalDistance' | 'radius' | 'diameter' | 'angle';
export interface SketchConstraint { id: string; type: SketchConstraintType; targets: string[]; value?: Scalar }
export interface Sketch { id: string; name: string; plane: SketchPlane; offset?: Scalar; points: SketchPoint[]; curves: SketchCurve[]; constraints: SketchConstraint[] }

export type SketchStatus = 'fully-defined' | 'under-defined' | 'over-defined' | 'conflicting' | 'failed';
export interface SolvedSketch {
  sketch: Sketch;
  status: SketchStatus;
  /** Remaining degrees of freedom (0 when fully defined). */
  dof: number;
  residual: number;
  points: Record<string, [number, number]>;
  radii: Record<string, number>;
  /** Constraint ids that add no information (redundant) or cannot be met together (conflicting). */
  redundant: string[];
  conflicting: string[];
  /** Points that can still move without violating any constraint. */
  freePoints: string[];
}

export const ORIGIN = 'origin';
const constraintTypes = new Set<SketchConstraintType>(['coincident', 'horizontal', 'vertical', 'parallel', 'perpendicular', 'tangent', 'concentric', 'equal', 'symmetric', 'midpoint', 'pointOnCurve', 'fix', 'distance', 'horizontalDistance', 'verticalDistance', 'radius', 'diameter', 'angle']);
const idPattern = /^[\w.-]{1,100}$/;

export function validateSketch(value: unknown, parameters: Record<string, Scalar>): Sketch {
  const sketch = value as Sketch;
  if (!sketch || typeof sketch !== 'object' || typeof sketch.id !== 'string' || !idPattern.test(sketch.id) || typeof sketch.name !== 'string' || sketch.name.length > 200) throw new Error('Invalid sketch header');
  if (!['XY', 'XZ', 'YZ'].includes(sketch.plane)) throw new Error(`Invalid sketch plane: ${sketch.id}`);
  if (sketch.offset !== undefined) resolveScalar(sketch.offset, parameters);
  if (!Array.isArray(sketch.points) || !Array.isArray(sketch.curves) || !Array.isArray(sketch.constraints)) throw new Error(`Invalid sketch content: ${sketch.id}`);
  if (sketch.points.length > 500 || sketch.curves.length > 500 || sketch.constraints.length > 1000) throw new Error(`Sketch budget exceeded: ${sketch.id}`);
  const ids = new Set<string>([ORIGIN]);
  const claim = (id: unknown) => { if (typeof id !== 'string' || !idPattern.test(id) || ids.has(id)) throw new Error(`Invalid or duplicate sketch ID in ${sketch.id}`); ids.add(id); };
  const pointIds = new Set<string>([ORIGIN]);
  for (const point of sketch.points) { claim(point?.id); pointIds.add(point.id); resolveScalar(point.x, parameters); resolveScalar(point.y, parameters); }
  const curveIds = new Map<string, SketchCurve>();
  for (const curve of sketch.curves) {
    claim(curve?.id);
    const arity = { line: 2, circle: 1, arc: 3 }[curve.type];
    if (!arity || !Array.isArray(curve.points) || curve.points.length !== arity || curve.points.some(id => !pointIds.has(id) || id === ORIGIN && curve.type !== 'circle' && curve.type !== 'arc')) throw new Error(`Invalid sketch curve: ${curve.id}`);
    if (new Set(curve.points).size !== arity) throw new Error(`Curve reuses a point: ${curve.id}`);
    if (curve.type === 'circle' && resolveScalar(curve.radius, parameters) <= 0) throw new Error(`Invalid circle radius: ${curve.id}`);
    if (curve.construction !== undefined && typeof curve.construction !== 'boolean') throw new Error(`Invalid construction flag: ${curve.id}`);
    curveIds.set(curve.id, curve);
  }
  for (const constraint of sketch.constraints) {
    claim(constraint?.id);
    if (!constraintTypes.has(constraint.type) || !Array.isArray(constraint.targets) || constraint.targets.length < 1 || constraint.targets.length > 3) throw new Error(`Invalid constraint: ${constraint.id}`);
    for (const target of constraint.targets) if (!pointIds.has(target) && !curveIds.has(target)) throw new Error(`Constraint ${constraint.id} references unknown geometry ${target}`);
    if (constraint.value !== undefined) resolveScalar(constraint.value, parameters);
    if (['distance', 'horizontalDistance', 'verticalDistance', 'radius', 'diameter', 'angle'].includes(constraint.type) && constraint.value === undefined) throw new Error(`Dimension ${constraint.id} needs a value`);
  }
  return sketch;
}

interface Model {
  vars: number[];
  pointIndex: Map<string, number>;
  radiusIndex: Map<string, number>;
  curves: Map<string, SketchCurve>;
  equations: { constraint: string; fn: (v: number[]) => number }[];
}

function buildModel(sketch: Sketch, parameters: Record<string, Scalar>): Model {
  const vars: number[] = [];
  const pointIndex = new Map<string, number>();
  const radiusIndex = new Map<string, number>();
  for (const point of sketch.points) { pointIndex.set(point.id, vars.length); vars.push(resolveScalar(point.x, parameters), resolveScalar(point.y, parameters)); }
  const curves = new Map(sketch.curves.map(curve => [curve.id, curve]));
  for (const curve of sketch.curves) if (curve.type === 'circle') { radiusIndex.set(curve.id, vars.length); vars.push(resolveScalar(curve.radius, parameters)); }
  const equations: Model['equations'] = [];
  const pt = (id: string) => {
    if (id === ORIGIN) return () => [0, 0] as [number, number];
    const i = pointIndex.get(id); if (i === undefined) throw new Error(`Expected point: ${id}`);
    return (v: number[]) => [v[i], v[i + 1]] as [number, number];
  };
  const curve = (id: string, ...types: SketchCurve['type'][]) => { const c = curves.get(id); if (!c || !types.includes(c.type)) throw new Error(`Expected ${types.join('/')}: ${id}`); return c; };
  const line = (id: string) => { const c = curve(id, 'line'); const a = pt(c.points[0]), b = pt(c.points[1]); return (v: number[]) => [a(v), b(v)] as const; };
  const center = (id: string) => pt(curve(id, 'circle', 'arc').points[0]);
  const radius = (id: string) => {
    const c = curve(id, 'circle', 'arc');
    if (c.type === 'circle') { const i = radiusIndex.get(id)!; return (v: number[]) => v[i]; }
    const cc = pt(c.points[0]), s = pt(c.points[1]); return (v: number[]) => dist(cc(v), s(v));
  };
  const add = (constraint: string, fn: (v: number[]) => number) => equations.push({ constraint, fn });
  // Arcs keep start and end on the same circle.
  for (const c of sketch.curves) if (c.type === 'arc') { const cc = pt(c.points[0]), s = pt(c.points[1]), e = pt(c.points[2]); add(`${c.id}:arc`, v => dist(cc(v), s(v)) - dist(cc(v), e(v))); }
  const isPoint = (id: string) => id === ORIGIN || pointIndex.has(id);
  for (const c of sketch.constraints) {
    const t = c.targets; const value = c.value === undefined ? 0 : resolveScalar(c.value, parameters);
    const pair = (): [(v: number[]) => [number, number], (v: number[]) => [number, number]] => {
      if (t.length === 2 && isPoint(t[0]) && isPoint(t[1])) return [pt(t[0]), pt(t[1])];
      if (t.length === 1) { const l = curve(t[0], 'line'); return [pt(l.points[0]), pt(l.points[1])]; }
      throw new Error(`Constraint ${c.id} needs a line or two points`);
    };
    switch (c.type) {
      case 'coincident': case 'concentric': {
        const [a, b] = c.type === 'concentric' ? [center(t[0]), center(t[1])] : [pt(t[0]), pt(t[1])];
        add(c.id, v => a(v)[0] - b(v)[0]); add(c.id, v => a(v)[1] - b(v)[1]); break;
      }
      case 'fix': { const a = pt(t[0]); const i = pointIndex.get(t[0]); if (i === undefined) throw new Error(`Fix needs a point: ${c.id}`); const x0 = vars[i], y0 = vars[i + 1]; add(c.id, v => a(v)[0] - x0); add(c.id, v => a(v)[1] - y0); break; }
      case 'horizontal': { const [a, b] = pair(); add(c.id, v => a(v)[1] - b(v)[1]); break; }
      case 'vertical': { const [a, b] = pair(); add(c.id, v => a(v)[0] - b(v)[0]); break; }
      case 'horizontalDistance': { const [a, b] = pair(); add(c.id, v => Math.abs(b(v)[0] - a(v)[0]) - value); break; }
      case 'verticalDistance': { const [a, b] = pair(); add(c.id, v => Math.abs(b(v)[1] - a(v)[1]) - value); break; }
      case 'distance': {
        if (value <= 0) throw new Error(`Distance must be positive: ${c.id}`);
        if (t.length === 2 && isPoint(t[0]) && curves.get(t[1])?.type === 'line') { const p = pt(t[0]), l = line(t[1]); add(c.id, v => pointLineDistance(p(v), ...l(v)) - value); }
        else { const [a, b] = pair(); add(c.id, v => dist(a(v), b(v)) - value); }
        break;
      }
      case 'parallel': case 'perpendicular': {
        const a = line(t[0]), b = line(t[1]);
        add(c.id, v => { const [p1, p2] = a(v), [q1, q2] = b(v); const d1 = sub(p2, p1), d2 = sub(q2, q1); const n = (norm(d1) * norm(d2)) || 1; return (c.type === 'parallel' ? cross(d1, d2) : dot(d1, d2)) / n; });
        break;
      }
      case 'angle': {
        const a = line(t[0]), b = line(t[1]); const target = value * Math.PI / 180;
        add(c.id, v => { const [p1, p2] = a(v), [q1, q2] = b(v); const d1 = sub(p2, p1), d2 = sub(q2, q1); const angle = Math.atan2(cross(d1, d2), dot(d1, d2)); return Math.atan2(Math.sin(angle - target), Math.cos(angle - target)); });
        break;
      }
      case 'equal': {
        const types = t.map(id => curves.get(id)?.type);
        if (types.every(x => x === 'line')) { const a = line(t[0]), b = line(t[1]); add(c.id, v => dist(...a(v)) - dist(...b(v))); }
        else if (types.every(x => x === 'circle' || x === 'arc')) { const a = radius(t[0]), b = radius(t[1]); add(c.id, v => a(v) - b(v)); }
        else throw new Error(`Equal needs two lines or two circles/arcs: ${c.id}`);
        break;
      }
      case 'radius': case 'diameter': { if (value <= 0) throw new Error(`Radius must be positive: ${c.id}`); const r = radius(t[0]); add(c.id, v => (c.type === 'diameter' ? 2 : 1) * r(v) - value); break; }
      case 'midpoint': { const p = pt(t[0]), l = line(t[1]); add(c.id, v => p(v)[0] - (l(v)[0][0] + l(v)[1][0]) / 2); add(c.id, v => p(v)[1] - (l(v)[0][1] + l(v)[1][1]) / 2); break; }
      case 'symmetric': {
        const a = pt(t[0]), b = pt(t[1]), l = line(t[2]);
        add(c.id, v => { const [p1, p2] = l(v); const m: [number, number] = [(a(v)[0] + b(v)[0]) / 2, (a(v)[1] + b(v)[1]) / 2]; return cross(sub(p2, p1), sub(m, p1)) / (norm(sub(p2, p1)) || 1); });
        add(c.id, v => { const [p1, p2] = l(v); return dot(sub(p2, p1), sub(b(v), a(v))) / (norm(sub(p2, p1)) || 1); });
        break;
      }
      case 'pointOnCurve': {
        const p = pt(t[0]); const target = curves.get(t[1]);
        if (target?.type === 'line') { const l = line(t[1]); add(c.id, v => { const [p1, p2] = l(v); return cross(sub(p2, p1), sub(p(v), p1)) / (norm(sub(p2, p1)) || 1); }); }
        else { const cc = center(t[1]), r = radius(t[1]); add(c.id, v => dist(p(v), cc(v)) - r(v)); }
        break;
      }
      case 'tangent': {
        const types = t.map(id => curves.get(id)?.type);
        const lineIndex = types.indexOf('line');
        if (lineIndex >= 0 && types.length === 2 && types[1 - lineIndex] !== 'line') {
          const l = line(t[lineIndex]), cc = center(t[1 - lineIndex]), r = radius(t[1 - lineIndex]);
          add(c.id, v => pointLineDistance(cc(v), ...l(v)) - r(v));
        } else if (types.length === 2 && types.every(x => x === 'circle' || x === 'arc')) {
          const c1 = center(t[0]), c2 = center(t[1]), r1 = radius(t[0]), r2 = radius(t[1]);
          const d0 = dist(c1(vars), c2(vars)); const internal = Math.abs(d0 - Math.abs(r1(vars) - r2(vars))) < Math.abs(d0 - (r1(vars) + r2(vars)));
          add(c.id, v => dist(c1(v), c2(v)) - (internal ? Math.abs(r1(v) - r2(v)) : r1(v) + r2(v)));
        } else throw new Error(`Tangent needs a line and a circle/arc, or two circles/arcs: ${c.id}`);
        break;
      }
    }
  }
  return { vars, pointIndex, radiusIndex, curves, equations };
}

export function solveSketch(input: Sketch, parameters: Record<string, Scalar> = {}): SolvedSketch {
  const sketch = validateSketch(input, parameters);
  const model = buildModel(sketch, parameters);
  const scale = Math.max(1, ...model.vars.map(Math.abs));
  const tolerance = 1e-9 * scale;
  let v = [...model.vars];
  const residuals = (x: number[]) => model.equations.map(eq => eq.fn(x));
  const jacobian = (x: number[]) => {
    const rows = model.equations.map(() => new Array<number>(x.length).fill(0));
    for (let j = 0; j < x.length; j++) {
      const h = 1e-7 * Math.max(1, Math.abs(x[j]));
      const plus = [...x]; plus[j] += h; const minus = [...x]; minus[j] -= h;
      for (let i = 0; i < model.equations.length; i++) rows[i][j] = (model.equations[i].fn(plus) - model.equations[i].fn(minus)) / (2 * h);
    }
    return rows;
  };
  let r = residuals(v); let cost = sumSquares(r); let lambda = 1e-3;
  for (let iteration = 0; iteration < 200 && cost > tolerance * tolerance && model.equations.length; iteration++) {
    const J = jacobian(v);
    let improved = false;
    for (let attempt = 0; attempt < 12 && !improved; attempt++) {
      // Damped minimum-norm step: dx = -J^T (J J^T + lambda I)^-1 r keeps unconstrained variables near their guesses.
      const m = J.length; const A = J.map((row, i) => J.map((other, k) => dot(row, other) + (i === k ? lambda : 0)));
      const y = solveLinear(A, r.map(x => -x));
      if (!y) { lambda *= 10; continue; }
      const step = v.map((_, j) => { let s = 0; for (let i = 0; i < m; i++) s += J[i][j] * y[i]; return s; });
      const candidate = v.map((x, j) => x + step[j]);
      const nextR = residuals(candidate); const nextCost = sumSquares(nextR);
      if (Number.isFinite(nextCost) && nextCost < cost) { v = candidate; r = nextR; cost = nextCost; lambda = Math.max(lambda / 10, 1e-12); improved = true; }
      else lambda *= 10;
    }
    if (!improved) break;
  }
  const residual = Math.sqrt(cost);
  const converged = residual <= 1e-6 * scale;
  // Rank analysis: incremental Gram-Schmidt over Jacobian rows in constraint order.
  const J = model.equations.length ? jacobian(v) : [];
  const basis: number[][] = [];
  const dependentConstraints = new Set<string>();
  const columnScale = 1;
  for (let i = 0; i < J.length; i++) {
    const row = [...J[i]];
    const original = Math.sqrt(sumSquares(row));
    for (const b of basis) { const k = dot(row, b); for (let j = 0; j < row.length; j++) row[j] -= k * b[j]; }
    const n = Math.sqrt(sumSquares(row));
    if (n > 1e-7 * Math.max(original, columnScale)) basis.push(row.map(x => x / n));
    else dependentConstraints.add(model.equations[i].constraint);
  }
  const dof = v.length - basis.length;
  const freePoints: string[] = [];
  const determined = (index: number) => { const e = new Array<number>(v.length).fill(0); e[index] = 1; for (const b of basis) { const k = b[index]; for (let j = 0; j < e.length; j++) e[j] -= k * b[j]; } return Math.sqrt(sumSquares(e)) < 1e-6; };
  for (const [id, index] of model.pointIndex) if (!determined(index) || !determined(index + 1)) freePoints.push(id);
  const unsatisfied = new Set(model.equations.filter((_eq, i) => Math.abs(r[i]) > 1e-6 * scale).map(eq => eq.constraint));
  const conflicting = [...new Set([...dependentConstraints].filter(id => unsatisfied.has(id)).concat([...unsatisfied].filter(id => !id.endsWith(':arc'))))];
  const redundant = [...dependentConstraints].filter(id => !conflicting.includes(id));
  const status: SketchStatus = !converged ? (conflicting.length ? 'conflicting' : 'failed') : redundant.length ? 'over-defined' : dof > 0 ? 'under-defined' : 'fully-defined';
  const points: Record<string, [number, number]> = { [ORIGIN]: [0, 0] };
  for (const [id, index] of model.pointIndex) points[id] = [v[index], v[index + 1]];
  const radii: Record<string, number> = {};
  for (const curve of sketch.curves) if (curve.type === 'circle') radii[curve.id] = v[model.radiusIndex.get(curve.id)!];
  else if (curve.type === 'arc') radii[curve.id] = dist(points[curve.points[0]], points[curve.points[1]]);
  for (const value of Object.values(radii)) if (!(value > 0)) return { sketch, status: 'failed', dof, residual, points, radii, redundant, conflicting, freePoints };
  return { sketch, status, dof, residual, points, radii, redundant, conflicting, freePoints };
}

/** Writes solved coordinates back as plain numbers so the next solve starts from the satisfied state. */
export function applySolution(sketch: Sketch, solved: SolvedSketch, precision = 9): Sketch {
  const round = (x: number) => Number(x.toFixed(precision));
  return {
    ...sketch,
    points: sketch.points.map(point => typeof point.x === 'string' && typeof point.y === 'string' ? point : { ...point, x: typeof point.x === 'string' ? point.x : round(solved.points[point.id][0]), y: typeof point.y === 'string' ? point.y : round(solved.points[point.id][1]) }),
    curves: sketch.curves.map(curve => curve.type === 'circle' && typeof curve.radius !== 'string' ? { ...curve, radius: round(solved.radii[curve.id]) } : curve),
  };
}

export type ProfileSegment = { type: 'line'; curve: string; from: [number, number]; to: [number, number] } | { type: 'arc'; curve: string; from: [number, number]; to: [number, number]; mid: [number, number] } | { type: 'circle'; curve: string; center: [number, number]; radius: number };
export interface ProfileLoop { segments: ProfileSegment[]; area: number; polygon: [number, number][]; depth: number }

/** Extracts closed, non-intersecting loops from the solved non-construction curves and orders them by nesting depth. */
export function extractProfile(solved: SolvedSketch): ProfileLoop[] {
  if (solved.status === 'failed' || solved.status === 'conflicting') throw new Error(`Sketch ${solved.sketch.id} is ${solved.status}; fix its constraints first`);
  const curves = solved.sketch.curves.filter(curve => !curve.construction);
  if (!curves.length) throw new Error(`Sketch ${solved.sketch.id} has no profile geometry`);
  const P = solved.points;
  const loops: ProfileSegment[][] = [];
  const chainable: { curve: SketchCurve; a: [number, number]; b: [number, number] }[] = [];
  for (const curve of curves) {
    if (curve.type === 'circle') loops.push([{ type: 'circle', curve: curve.id, center: P[curve.points[0]], radius: solved.radii[curve.id] }]);
    else if (curve.type === 'line') chainable.push({ curve, a: P[curve.points[0]], b: P[curve.points[1]] });
    else chainable.push({ curve, a: P[curve.points[1]], b: P[curve.points[2]] });
  }
  const span = Math.max(1, ...Object.values(P).flat().map(Math.abs));
  const tol = 1e-6 * span;
  const key = (p: [number, number]) => `${Math.round(p[0] / tol)}:${Math.round(p[1] / tol)}`;
  const nodes = new Map<string, number[]>();
  chainable.forEach((item, index) => {
    if (dist(item.a, item.b) <= tol) throw new Error(`Curve ${item.curve.id} has zero length`);
    for (const end of [item.a, item.b]) { const k = nearestKey(nodes, end, tol, key); nodes.set(k, [...(nodes.get(k) ?? []), index]); }
  });
  for (const [k, members] of nodes) if (members.length !== 2) throw new Error(`Profile is not closed at ${k.split(':').map(x => (Number(x) * tol).toFixed(3)).join(', ')} (${members.length} curve ends meet; expected 2)`);
  const used = new Set<number>();
  for (let start = 0; start < chainable.length; start++) {
    if (used.has(start)) continue;
    const loop: ProfileSegment[] = [];
    let index = start; let from = chainable[start].a;
    while (!used.has(index)) {
      used.add(index);
      const item = chainable[index];
      const forward = dist(item.a, from) <= tol * 2;
      const to = forward ? item.b : item.a;
      if (item.curve.type === 'line') loop.push({ type: 'line', curve: item.curve.id, from, to });
      else loop.push({ type: 'arc', curve: item.curve.id, from, to, mid: arcMid(P[item.curve.points[0]], item.a, item.b) });
      const k = nearestKey(nodes, to, tol, key);
      const next = nodes.get(k)!.find(other => other !== index);
      if (next === undefined) break;
      index = next; from = to;
    }
    loops.push(loop);
  }
  const result: ProfileLoop[] = loops.map(segments => { const polygon = samplePolygon(segments); return { segments, polygon, area: Math.abs(signedArea(polygon)), depth: 0 }; });
  for (const loop of result) if (loop.area <= tol * tol) throw new Error('Profile loop has no area');
  for (let i = 0; i < result.length; i++) {
    if (polygonSelfIntersects(result[i].polygon)) throw new Error(`Profile loop through ${result[i].segments[0].curve} intersects itself`);
    for (let j = i + 1; j < result.length; j++) if (polygonsIntersect(result[i].polygon, result[j].polygon)) throw new Error(`Profile loops through ${result[i].segments[0].curve} and ${result[j].segments[0].curve} cross each other`);
  }
  for (const loop of result) loop.depth = result.filter(other => other !== loop && other.area > loop.area && pointInPolygon(loop.polygon[0], other.polygon)).length;
  return result.sort((a, b) => a.depth - b.depth || b.area - a.area);
}

function nearestKey(nodes: Map<string, number[]>, p: [number, number], tol: number, key: (p: [number, number]) => string): string {
  for (const k of nodes.keys()) { const [x, y] = k.split(':').map(Number); if (Math.hypot(x * tol - p[0], y * tol - p[1]) <= tol * 3) return k; }
  return key(p);
}
function arcMid(center: [number, number], start: [number, number], end: [number, number]): [number, number] {
  const a0 = Math.atan2(start[1] - center[1], start[0] - center[0]);
  let a1 = Math.atan2(end[1] - center[1], end[0] - center[0]);
  while (a1 <= a0) a1 += Math.PI * 2;
  const r = dist(center, start); const am = (a0 + a1) / 2;
  return [center[0] + r * Math.cos(am), center[1] + r * Math.sin(am)];
}
function samplePolygon(segments: ProfileSegment[]): [number, number][] {
  const out: [number, number][] = [];
  for (const s of segments) {
    if (s.type === 'circle') { for (let i = 0; i < 64; i++) out.push([s.center[0] + s.radius * Math.cos(i * Math.PI / 32), s.center[1] + s.radius * Math.sin(i * Math.PI / 32)]); continue; }
    if (s.type === 'line') { out.push(s.from); continue; }
    const c = circumcenter(s.from, s.mid, s.to); const r = dist(c, s.from);
    const angle = (p: [number, number]) => Math.atan2(p[1] - c[1], p[0] - c[0]);
    const a0 = angle(s.from), am = angle(s.mid), a1 = angle(s.to);
    // Choose the sweep direction that passes through the mid point.
    let sweep = normalizeAngle(a1 - a0); const midSweep = normalizeAngle(am - a0);
    if (midSweep > sweep) sweep -= Math.PI * 2;
    for (let i = 0; i < 24; i++) { const t = a0 + sweep * i / 24; out.push([c[0] + r * Math.cos(t), c[1] + r * Math.sin(t)]); }
  }
  return out;
}
function normalizeAngle(a: number): number { const t = a % (Math.PI * 2); return t < 0 ? t + Math.PI * 2 : t; }
function circumcenter(a: [number, number], b: [number, number], c: [number, number]): [number, number] {
  const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
  const sq = (p: [number, number]) => p[0] * p[0] + p[1] * p[1];
  return [(sq(a) * (b[1] - c[1]) + sq(b) * (c[1] - a[1]) + sq(c) * (a[1] - b[1])) / d, (sq(a) * (c[0] - b[0]) + sq(b) * (a[0] - c[0]) + sq(c) * (b[0] - a[0])) / d];
}
function signedArea(poly: [number, number][]): number { let s = 0; for (let i = 0; i < poly.length; i++) { const a = poly[i], b = poly[(i + 1) % poly.length]; s += a[0] * b[1] - b[0] * a[1]; } return s / 2; }
function segmentsCross(a: [number, number], b: [number, number], c: [number, number], d: [number, number]): boolean {
  const o = (p: [number, number], q: [number, number], r: [number, number]) => cross(sub(q, p), sub(r, p));
  const d1 = o(c, d, a), d2 = o(c, d, b), d3 = o(a, b, c), d4 = o(a, b, d);
  const eps = 1e-12 * Math.max(1, norm(sub(b, a)) * norm(sub(d, c)));
  return ((d1 > eps && d2 < -eps) || (d1 < -eps && d2 > eps)) && ((d3 > eps && d4 < -eps) || (d3 < -eps && d4 > eps));
}
function polygonSelfIntersects(poly: [number, number][]): boolean {
  const n = poly.length;
  for (let i = 0; i < n; i++) for (let j = i + 2; j < n; j++) { if (i === 0 && j === n - 1) continue; if (segmentsCross(poly[i], poly[(i + 1) % n], poly[j], poly[(j + 1) % n])) return true; }
  return false;
}
function polygonsIntersect(a: [number, number][], b: [number, number][]): boolean {
  for (let i = 0; i < a.length; i++) for (let j = 0; j < b.length; j++) if (segmentsCross(a[i], a[(i + 1) % a.length], b[j], b[(j + 1) % b.length])) return true;
  return false;
}
function pointInPolygon(p: [number, number], poly: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const a = poly[i], b = poly[j]; if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0]) inside = !inside; }
  return inside;
}
function solveLinear(A: number[][], b: number[]): number[] | null {
  const n = b.length; const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let pivot = col; for (let r = col + 1; r < n; r++) if (Math.abs(M[r][col]) > Math.abs(M[pivot][col])) pivot = r;
    if (Math.abs(M[pivot][col]) < 1e-300) return null;
    [M[col], M[pivot]] = [M[pivot], M[col]];
    for (let r = 0; r < n; r++) if (r !== col) { const f = M[r][col] / M[col][col]; if (f) for (let k = col; k <= n; k++) M[r][k] -= f * M[col][k]; }
  }
  const x = M.map((row, i) => row[n] / row[i]);
  return x.every(Number.isFinite) ? x : null;
}
const sub = (a: [number, number], b: [number, number]): [number, number] => [a[0] - b[0], a[1] - b[1]];
const dot = (a: ArrayLike<number>, b: ArrayLike<number>) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
const cross = (a: [number, number], b: [number, number]) => a[0] * b[1] - a[1] * b[0];
const norm = (a: [number, number]) => Math.hypot(a[0], a[1]);
const dist = (a: [number, number], b: [number, number]) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const sumSquares = (a: number[]) => a.reduce((s, x) => s + x * x, 0);
function pointLineDistance(p: [number, number], a: [number, number], b: [number, number]): number { return Math.abs(cross(sub(b, a), sub(p, a))) / (norm(sub(b, a)) || 1); }
