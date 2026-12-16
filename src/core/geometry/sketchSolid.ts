import { draw, drawCircle, type Drawing } from 'replicad';
import { resolveScalar, type Scalar } from './document';
import { extractProfile, solveSketch, type ProfileLoop, type Sketch, type SketchPlane } from './sketch';

type V3 = [number, number, number];
/** World-space basis of each datum plane, matching replicad's `makePlane` conventions. */
export function planeBasis(plane: SketchPlane, offset: number): { origin: V3; xDir: V3; yDir: V3; normal: V3 } {
  switch (plane) {
    case 'XY': return { origin: [0, 0, offset], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] };
    case 'XZ': return { origin: [0, -offset, 0], xDir: [1, 0, 0], yDir: [0, 0, 1], normal: [0, -1, 0] };
    case 'YZ': return { origin: [offset, 0, 0], xDir: [0, 1, 0], yDir: [0, 0, 1], normal: [1, 0, 0] };
  }
}
export function toWorld(plane: SketchPlane, offset: number, p: [number, number], vector = false): V3 {
  const b = planeBasis(plane, offset); const o = vector ? [0, 0, 0] : b.origin;
  return [0, 1, 2].map(i => o[i] + p[0] * b.xDir[i] + p[1] * b.yDir[i]) as V3;
}

/** Quantise solved coordinates to 1e-6 mm so sub-nanometre LM residuals do not break downstream OCCT fillets/booleans. */
function snap(v: number): number {
  const r = Math.round(v * 1e6) / 1e6;
  return Object.is(r, -0) ? 0 : r;
}
function snapPoint(p: [number, number]): [number, number] {
  return [snap(p[0]), snap(p[1])];
}

function loopDrawing(loop: ProfileLoop): Drawing {
  const [first] = loop.segments;
  if (first.type === 'circle') return drawCircle(snap(first.radius)).translate(snap(first.center[0]), snap(first.center[1]));
  const start = snapPoint(first.from);
  const pen = draw(start);
  loop.segments.forEach((segment, index) => {
    if (segment.type === 'circle') throw new Error('Circle inside a chained loop');
    // Snap the final segment onto the exact start so close() does not add a zero-length edge.
    const to = index === loop.segments.length - 1 ? start : snapPoint(segment.to);
    if (segment.type === 'line') { if (index < loop.segments.length - 1) pen.lineTo(to); }
    else pen.threePointsArcTo(to, snapPoint(segment.mid));
  });
  return pen.close();
}

export interface SketchProfile { drawing: Drawing; loops: ProfileLoop[]; plane: SketchPlane; offset: number; status: string }
/**
 * Solves the sketch and converts its closed loops into one planar region.
 * Loops alternate by nesting depth: depth 0 adds material, depth 1 cuts holes, depth 2 adds islands, …
 */
export function sketchProfile(sketch: Sketch, parameters: Record<string, Scalar>): SketchProfile {
  const solved = solveSketch(sketch, parameters);
  const loops = extractProfile(solved);
  let drawing: Drawing | undefined;
  for (const loop of loops) {
    const piece = loopDrawing(loop);
    drawing = !drawing ? piece : loop.depth % 2 === 0 ? drawing.fuse(piece) : drawing.cut(piece);
  }
  if (!drawing) throw new Error(`Sketch ${sketch.id} has no closed profile`);
  return { drawing, loops, plane: sketch.plane, offset: sketch.offset === undefined ? 0 : resolveScalar(sketch.offset, parameters), status: solved.status };
}

/** Revolve axis in world space from sketch-local axis parameters; rejects profiles that straddle the axis. */
export function revolveAxis(profile: SketchProfile, params: Record<string, Scalar>, parameters: Record<string, Scalar>): { origin: V3; direction: V3 } {
  const n = (key: string, fallback: number) => resolveScalar(params[key] ?? fallback, parameters);
  const point: [number, number] = [n('axisX', 0), n('axisY', 0)];
  const dir: [number, number] = [n('axisDx', 0), n('axisDy', 1)];
  const length = Math.hypot(dir[0], dir[1]);
  if (length < 1e-9) throw new Error('Revolve axis direction is zero');
  const span = Math.max(1, ...profile.loops.flatMap(loop => loop.polygon.flat().map(Math.abs)));
  let min = Infinity, max = -Infinity;
  for (const loop of profile.loops) for (const p of loop.polygon) {
    const side = ((p[0] - point[0]) * dir[1] - (p[1] - point[1]) * dir[0]) / length;
    min = Math.min(min, side); max = Math.max(max, side);
  }
  if (min < -1e-6 * span && max > 1e-6 * span) throw new Error('Revolve profile crosses its axis');
  return { origin: toWorld(profile.plane, profile.offset, point), direction: toWorld(profile.plane, profile.offset, dir, true) };
}
