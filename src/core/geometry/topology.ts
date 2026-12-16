import type { Edge, Face, Shape3D } from 'replicad';

export type TopologyKind = 'face' | 'edge';

/** Semantic + geometric fingerprint attached to a face or edge so downstream features rebind after parameter edits. */
export interface TopologyDescriptor {
  /** Persistent id, e.g. `f_plate:face:plane_zp_mm1` or `f_plate:edge:line_zp_pp0`. */
  id: string;
  bodyId: string;
  kind: TopologyKind;
  /** Feature that created or last modified this topological entity. */
  originFeature: string;
  geomType: string;
  /** Centroid normalised into [0, 1] inside the parent body's bounding box (invariant under uniform/parametric scaling). */
  relCenter: [number, number, number];
  /** World-space centroid (fallback tie-breaker when relative positions coincide). */
  center: [number, number, number];
  /** Face outward normal or undirected edge tangent (sign canonicalised for lines/arcs). */
  direction: [number, number, number];
  /** Length for edges, bounding-box diagonal for faces. */
  size: number;
  /** Index in shape.faces / shape.edges during this build. */
  index: number;
  /** OCCT hashCode matching `mesh().faceGroups[].faceId` / `meshEdges().edgeGroups[].edgeId`. */
  meshId: number;
}

export interface TopologyTable {
  faces: TopologyDescriptor[];
  edges: TopologyDescriptor[];
}

export interface TopologyRef {
  kind: TopologyKind;
  id: string;
  originFeature?: string;
  geomType?: string;
  relCenter?: [number, number, number];
  direction?: [number, number, number];
}

export interface ResolvedTopology<T> {
  ref: string;
  descriptor: TopologyDescriptor;
  element: T;
  confidence: number;
}

const EPS = 1e-6;
const ID_RE = /^[\w.-]+:(face|edge):[\w.+-]+$/;

export function isTopologyRef(id: string): boolean {
  return ID_RE.test(id);
}

export function parseTopologyRef(id: string): { featureId: string; kind: TopologyKind; tag: string } | null {
  const parts = id.split(':');
  if (parts.length !== 3 || (parts[1] !== 'face' && parts[1] !== 'edge') || !parts[0] || !parts[2]) return null;
  return { featureId: parts[0], kind: parts[1], tag: parts[2] };
}

function round(n: number, digits = 4): number {
  const factor = 10 ** digits;
  const v = Math.round(n * factor) / factor;
  return Object.is(v, -0) ? 0 : v;
}

function normaliseVec(v: [number, number, number], undirected = false): [number, number, number] {
  const len = Math.hypot(v[0], v[1], v[2]);
  if (len < EPS) return [0, 0, 0];
  let x = v[0] / len, y = v[1] / len, z = v[2] / len;
  if (undirected) {
    if (x < -EPS || (Math.abs(x) <= EPS && (y < -EPS || (Math.abs(y) <= EPS && z < -EPS)))) {
      x = -x; y = -y; z = -z;
    }
  }
  return [round(x), round(y), round(z)];
}

function axisBucket(v: [number, number, number], undirected = false): string {
  const names = ['x', 'y', 'z'];
  const abs = v.map(Math.abs);
  const max = Math.max(...abs);
  if (max < 0.5) return 'free';
  const i = abs.indexOf(max);
  if (max > 0.96) return undirected ? names[i] : `${names[i]}${v[i] >= 0 ? 'p' : 'n'}`;
  return `${names[i]}${undirected ? '' : v[i] >= 0 ? 'p' : 'n'}s`;
}

function relBucket(rel: [number, number, number]): string {
  const tag = (v: number) => (v <= 0.08 ? '0' : v >= 0.92 ? '1' : v < 0.42 ? 'l' : v > 0.58 ? 'h' : 'm');
  return `${tag(rel[0])}${tag(rel[1])}${tag(rel[2])}`;
}

function relCoord(point: [number, number, number], min: [number, number, number], max: [number, number, number]): [number, number, number] {
  const norm = (p: number, lo: number, hi: number) => {
    const span = hi - lo;
    return span <= EPS ? 0.5 : round(Math.max(0, Math.min(1, (p - lo) / span)));
  };
  return [norm(point[0], min[0], max[0]), norm(point[1], min[1], max[1]), norm(point[2], min[2], max[2])];
}

function readBounds(shape: Shape3D): { min: [number, number, number]; max: [number, number, number] } {
  const [min, max] = shape.boundingBox.bounds;
  return { min: [min[0], min[1], min[2]], max: [max[0], max[1], max[2]] };
}

function safeGeomType(entity: { geomType: string }): string {
  try { return String(entity.geomType || 'OTHER').toLowerCase(); } catch { return 'other'; }
}

function describeFace(face: Face, index: number, bodyId: string, min: [number, number, number], max: [number, number, number]): TopologyDescriptor {
  const cVec = face.center;
  const center: [number, number, number] = [round(cVec.x), round(cVec.y), round(cVec.z)];
  cVec.delete();
  let direction: [number, number, number] = [0, 0, 0];
  try {
    const nVec = face.normalAt();
    direction = normaliseVec([nVec.x, nVec.y, nVec.z], false);
    nVec.delete();
  } catch { /* non-smooth face */ }
  const [fMin, fMax] = face.boundingBox.bounds;
  const size = round(Math.hypot(fMax[0] - fMin[0], fMax[1] - fMin[1], fMax[2] - fMin[2]));
  const geomType = safeGeomType(face);
  const relCenter = relCoord(center, min, max);
  return { id: '', bodyId, kind: 'face', originFeature: bodyId, geomType, relCenter, center, direction, size, index, meshId: face.hashCode };
}

function describeEdge(edge: Edge, index: number, bodyId: string, min: [number, number, number], max: [number, number, number]): TopologyDescriptor {
  const mid = edge.pointAt(0.5);
  const center: [number, number, number] = [round(mid.x), round(mid.y), round(mid.z)];
  mid.delete();
  let direction: [number, number, number] = [0, 0, 0];
  try {
    const tVec = edge.tangentAt(0.5);
    direction = normaliseVec([tVec.x, tVec.y, tVec.z], true);
    tVec.delete();
  } catch { /* degenerate edge */ }
  let size = 0;
  try { size = round(edge.length); } catch { size = 0; }
  const geomType = safeGeomType(edge);
  const relCenter = relCoord(center, min, max);
  return { id: '', bodyId, kind: 'edge', originFeature: bodyId, geomType, relCenter, center, direction, size, index, meshId: edge.hashCode };
}

/**
 * Assign deterministic, human-readable persistent ids to all descriptors of a shape.
 * Order-independent: identical semantic buckets are disambiguated by sorting on
 * (relCenter.x, relCenter.y, relCenter.z, size, direction) rather than raw B-Rep index.
 */
function assignPersistentIds(bodyId: string, kind: TopologyKind, items: TopologyDescriptor[], previous?: TopologyDescriptor[]): TopologyDescriptor[] {
  const claimed = new Set<string>();
  const matched = new Map<number, TopologyDescriptor>();

  if (previous?.length) {
    // Score every (prev, current) pair; greedily match best consistent pairs first.
    const pairs: { prev: TopologyDescriptor; curr: TopologyDescriptor; score: number }[] = [];
    for (const prev of previous) {
      for (const curr of items) {
        const score = similarityScore(prev, curr);
        if (score >= 0.65) pairs.push({ prev, curr, score });
      }
    }
    pairs.sort((a, b) => b.score - a.score);
    const usedPrev = new Set<string>();
    for (const pair of pairs) {
      if (usedPrev.has(pair.prev.id) || matched.has(pair.curr.index)) continue;
      usedPrev.add(pair.prev.id);
      matched.set(pair.curr.index, pair.prev);
    }
  }

  // Inherit persistent id + originFeature for matched entities.
  const unmatched: TopologyDescriptor[] = [];
  for (const item of items) {
    const prev = matched.get(item.index);
    if (prev && !claimed.has(prev.id)) {
      item.id = prev.id;
      item.originFeature = prev.originFeature;
      claimed.add(item.id);
    } else {
      unmatched.push(item);
    }
  }

  // Group remaining entities by semantic signature and sort geometrically for stable numbering.
  const buckets = new Map<string, TopologyDescriptor[]>();
  for (const item of unmatched) {
    const base = `${bodyId}:${kind}:${item.geomType}_${axisBucket(item.direction, kind === 'edge')}_${relBucket(item.relCenter)}`;
    const list = buckets.get(base) ?? [];
    list.push(item);
    buckets.set(base, list);
  }
  for (const [base, group] of buckets) {
    group.sort((a, b) =>
      a.relCenter[2] - b.relCenter[2] ||
      a.relCenter[1] - b.relCenter[1] ||
      a.relCenter[0] - b.relCenter[0] ||
      a.size - b.size ||
      a.direction[0] - b.direction[0] ||
      a.direction[1] - b.direction[1] ||
      a.direction[2] - b.direction[2]
    );
    for (let i = 0; i < group.length; i++) {
      let candidate = group.length === 1 && !claimed.has(base) ? base : `${base}.${i + 1}`;
      let suffix = i + 1;
      while (claimed.has(candidate)) { suffix++; candidate = `${base}.${suffix}`; }
      group[i].id = candidate;
      claimed.add(candidate);
    }
  }
  return items;
}

/** Similarity in [0, 1] between a historical descriptor and a newly built topological entity. */
export function similarityScore(target: Pick<TopologyDescriptor, 'kind' | 'geomType' | 'relCenter' | 'direction'>, candidate: TopologyDescriptor): number {
  if (target.kind !== candidate.kind) return 0;
  const geomMatch = target.geomType === candidate.geomType ? 1 : 0;
  const dx = target.relCenter[0] - candidate.relCenter[0];
  const dy = target.relCenter[1] - candidate.relCenter[1];
  const dz = target.relCenter[2] - candidate.relCenter[2];
  const relDist = Math.hypot(dx, dy, dz);
  const posScore = Math.max(0, 1 - relDist / 0.6);

  const tLen = Math.hypot(...target.direction);
  const cLen = Math.hypot(...candidate.direction);
  let dirScore = 0.5;
  if (tLen > EPS && cLen > EPS) {
    const dot = target.direction[0] * candidate.direction[0] + target.direction[1] * candidate.direction[1] + target.direction[2] * candidate.direction[2];
    const aligned = target.kind === 'edge' ? Math.abs(dot) : (dot + 1) / 2;
    dirScore = Math.max(0, Math.min(1, aligned));
  }
  return geomMatch * 0.35 + posScore * 0.4 + dirScore * 0.25;
}

/** Build persistent topology descriptors for a shape, propagating stable identities from parent shapes when present. */
export function buildTopology(bodyId: string, shape: Shape3D, parentTopologies: TopologyTable[] = []): TopologyTable {
  const { min, max } = readBounds(shape);
  const prevFaces = parentTopologies.flatMap(t => t.faces);
  const prevEdges = parentTopologies.flatMap(t => t.edges);

  const rawFaces = shape.faces;
  const faces: TopologyDescriptor[] = [];
  try {
    for (let i = 0; i < rawFaces.length; i++) faces.push(describeFace(rawFaces[i], i, bodyId, min, max));
  } finally {
    for (const face of rawFaces) face.delete();
  }

  const rawEdges = shape.edges;
  const edges: TopologyDescriptor[] = [];
  try {
    for (let i = 0; i < rawEdges.length; i++) edges.push(describeEdge(rawEdges[i], i, bodyId, min, max));
  } finally {
    for (const edge of rawEdges) edge.delete();
  }

  assignPersistentIds(bodyId, 'face', faces, prevFaces);
  assignPersistentIds(bodyId, 'edge', edges, prevEdges);
  return { faces, edges };
}

/**
 * Resolve persistent edge references (by exact id or semantic tag fallback) against a shape's current topology.
 * Caller owns the returned `Edge` instances (must delete or pass them to `EdgeFinder.inList`, which deletes them).
 */
export function resolveEdges(shape: Shape3D, table: TopologyTable, refs: string[], fallbackHints?: Record<string, TopologyRef>): { edges: Edge[]; matchedIds: string[]; missing: string[] } {
  const allEdges = shape.edges;
  const selectedIndices = new Set<number>();
  const matchedIds: string[] = [];
  const missing: string[] = [];
  try {
    for (const ref of refs) {
      let desc = table.edges.find(e => e.id === ref && !selectedIndices.has(e.index));
      if (!desc) {
        // Fallback 1: match by semantic suffix after `<origin>:edge:` when feature id changed or was renamed.
        const parsed = parseTopologyRef(ref);
        if (parsed?.kind === 'edge') {
          const baseTag = parsed.tag.replace(/\.\d+$/, '');
          const candidates = table.edges.filter(e => !selectedIndices.has(e.index) && e.id.split(':')[2]?.replace(/\.\d+$/, '') === baseTag);
          if (candidates.length === 1) desc = candidates[0];
        }
      }
      if (!desc && fallbackHints?.[ref]) {
        // Fallback 2: geometric fingerprint rebinding using saved descriptor hint.
        const hint = fallbackHints[ref];
        if (hint.kind === 'edge' && hint.geomType && hint.relCenter && hint.direction) {
          let best: TopologyDescriptor | undefined;
          let bestScore = 0.65;
          for (const candidate of table.edges) {
            if (selectedIndices.has(candidate.index)) continue;
            const score = similarityScore({ kind: 'edge', geomType: hint.geomType, relCenter: hint.relCenter, direction: hint.direction }, candidate);
            if (score > bestScore) { bestScore = score; best = candidate; }
          }
          desc = best;
        }
      }
      if (!desc || desc.index < 0 || desc.index >= allEdges.length) { missing.push(ref); continue; }
      selectedIndices.add(desc.index);
      matchedIds.push(desc.id);
    }
    const kept: Edge[] = [];
    for (let i = 0; i < allEdges.length; i++) {
      if (selectedIndices.has(i)) kept.push(allEdges[i]);
      else allEdges[i].delete();
    }
    return { edges: kept, matchedIds, missing };
  } catch (error) {
    for (const edge of allEdges) edge.delete();
    throw error;
  }
}

/**
 * Resolve persistent face references (by exact id, semantic tag, or geometric hint fallback) against a shape's current topology.
 * Caller owns the returned `Face` instances (must delete or pass them to `FaceFinder.inList`).
 */
export function resolveFaces(shape: Shape3D, table: TopologyTable, refs: string[], fallbackHints?: Record<string, TopologyRef>): { faces: Face[]; matchedIds: string[]; missing: string[] } {
  const allFaces = shape.faces;
  const selectedIndices = new Set<number>();
  const matchedIds: string[] = [];
  const missing: string[] = [];
  try {
    for (const ref of refs) {
      let desc = table.faces.find(f => f.id === ref && !selectedIndices.has(f.index));
      if (!desc) {
        const parsed = parseTopologyRef(ref);
        if (parsed?.kind === 'face') {
          const baseTag = parsed.tag.replace(/\.\d+$/, '');
          const candidates = table.faces.filter(f => !selectedIndices.has(f.index) && f.id.split(':')[2]?.replace(/\.\d+$/, '') === baseTag);
          if (candidates.length === 1) desc = candidates[0];
        }
      }
      if (!desc && fallbackHints?.[ref]) {
        const hint = fallbackHints[ref];
        if (hint.kind === 'face' && hint.geomType && hint.relCenter && hint.direction) {
          let best: TopologyDescriptor | undefined;
          let bestScore = 0.65;
          for (const candidate of table.faces) {
            if (selectedIndices.has(candidate.index)) continue;
            const score = similarityScore({ kind: 'face', geomType: hint.geomType, relCenter: hint.relCenter, direction: hint.direction }, candidate);
            if (score > bestScore) { bestScore = score; best = candidate; }
          }
          desc = best;
        }
      }
      if (!desc || desc.index < 0 || desc.index >= allFaces.length) { missing.push(ref); continue; }
      selectedIndices.add(desc.index);
      matchedIds.push(desc.id);
    }
    const kept: Face[] = [];
    for (let i = 0; i < allFaces.length; i++) {
      if (selectedIndices.has(i)) kept.push(allFaces[i]);
      else allFaces[i].delete();
    }
    return { faces: kept, matchedIds, missing };
  } catch (error) {
    for (const face of allFaces) face.delete();
    throw error;
  }
}
