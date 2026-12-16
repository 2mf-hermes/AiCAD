export type MeshPoint = readonly [number, number, number];
export type MeshFace = readonly [number, number, number];
export interface EditableMesh {
  vertices: readonly MeshPoint[];
  faces: readonly MeshFace[];
}
export type MeshSelection = { kind: 'vertex'; index: number } | { kind: 'face'; index: number } | { kind: 'edge'; vertices: readonly [number, number] };

const vertexLimit = 250_000;
const faceLimit = 500_000;
const edgeKey = (a: number, b: number) => Math.min(a, b) * vertexLimit + Math.max(a, b);
const validIndex = (i: number, length: number) => Number.isInteger(i) && i >= 0 && i < length;
type MeshEdge = { a: number; b: number; count: number; winding: number };

export function inspectMesh(mesh: EditableMesh) {
  if (!mesh || !Array.isArray(mesh.vertices) || !Array.isArray(mesh.faces)) throw new Error('Invalid editable mesh');
  const vertexCount = mesh.vertices.length;
  if (vertexCount > vertexLimit || mesh.faces.length > faceLimit) throw new Error('Mesh exceeds editing budget');
  const validCoordinate = (v: number) => Number.isFinite(v) && Math.abs(v) <= 1e7;
  for (const p of mesh.vertices) {
    if (!Array.isArray(p) || p.length !== 3 || !validCoordinate(p[0]) || !validCoordinate(p[1]) || !validCoordinate(p[2])) throw new Error('Invalid mesh coordinates');
  }
  const edges = new Map<number, MeshEdge>();
  const faces = new Set<number>();
  let boundaryEdges = 0;
  const addEdge = (from: number, to: number) => {
    const key = edgeKey(from, to);
    const winding = from < to ? 1 : -1;
    const entry = edges.get(key);
    if (!entry) {
      edges.set(key, { a: Math.min(from, to), b: Math.max(from, to), count: 1, winding });
      boundaryEdges++;
    } else {
      if (entry.count !== 1 || entry.winding === winding) throw new Error('Non-manifold or inconsistently wound mesh edge');
      entry.count = 2;
      entry.winding = 0;
      boundaryEdges--;
    }
  };
  for (const face of mesh.faces) {
    if (!Array.isArray(face) || face.length !== 3) throw new Error('Invalid mesh face');
    const i = face[0], j = face[1], k = face[2];
    if (!validIndex(i, vertexCount) || !validIndex(j, vertexCount) || !validIndex(k, vertexCount) || i === j || j === k || k === i) throw new Error('Invalid mesh face');
    const low = Math.min(i, j, k), high = Math.max(i, j, k), mid = i + j + k - low - high;
    // Rank the unordered triple: C(high,3) + C(mid,2) + low. Intermediate integers fit in 53 bits.
    const faceKey = (high * (high - 1) / 2) * (high - 2) / 3 + mid * (mid - 1) / 2 + low;
    if (faces.has(faceKey)) throw new Error('Duplicate mesh face');
    faces.add(faceKey);
    const a = mesh.vertices[i], b = mesh.vertices[j], c = mesh.vertices[k];
    const x = b[0] - a[0], y = b[1] - a[1], z = b[2] - a[2];
    const u = c[0] - a[0], v = c[1] - a[1], w = c[2] - a[2];
    if (Math.hypot(y * w - z * v, z * u - x * w, x * v - y * u) < 1e-12) throw new Error('Degenerate mesh face');
    addEdge(i, j);
    addEdge(j, k);
    addEdge(k, i);
  }
  return { edges, boundaryEdges };
}

export function meshPreviewEdges(mesh: EditableMesh, inspection: ReturnType<typeof inspectMesh>): Float32Array {
  const positions = new Float32Array(inspection.edges.size * 6);
  let offset = 0;
  for (const { a, b } of inspection.edges.values()) {
    positions.set(mesh.vertices[a], offset);
    positions.set(mesh.vertices[b], offset + 3);
    offset += 6;
  }
  return positions;
}

export function meshPreviewTriangles(mesh: EditableMesh) {
  const positions = new Float32Array(mesh.vertices.length * 3);
  const triangles = new Uint32Array(mesh.faces.length * 3);
  mesh.vertices.forEach((point, i) => positions.set(point, i * 3));
  mesh.faces.forEach((face, i) => triangles.set(face, i * 3));
  return { positions, triangles };
}

export function packSubdivision(mesh: EditableMesh, method: 'linear' | 'loop') {
  const { mesh: output, inspection } = subdivideMeshWithInspection(mesh, method);
  const coordinates = new Float64Array(output.vertices.length * 3);
  output.vertices.forEach((point, i) => coordinates.set(point, i * 3));
  const wireIndices = new Uint32Array(inspection.edges.size * 2);
  let wireOffset = 0;
  for (const { a, b } of inspection.edges.values()) {
    wireIndices[wireOffset++] = a;
    wireIndices[wireOffset++] = b;
  }
  return {
    coordinates,
    ...meshPreviewTriangles(output),
    edges: meshPreviewEdges(output, inspection),
    wireIndices,
    edgeKeys: Float64Array.from(inspection.edges.keys()).sort(),
    boundaryEdges: inspection.boundaryEdges,
  };
}

export function hasMeshEdge(inspection: ReturnType<typeof inspectMesh>, a: number, b: number): boolean {
  return validIndex(a, vertexLimit) && validIndex(b, vertexLimit) && inspection.edges.has(edgeKey(a, b));
}

export function hasPackedMeshEdge(keys: Float64Array, a: number, b: number): boolean {
  if (!validIndex(a, vertexLimit) || !validIndex(b, vertexLimit)) return false;
  const key = edgeKey(a, b);
  let lo = 0, hi = keys.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (keys[mid] < key) lo = mid + 1;
    else hi = mid;
  }
  return keys[lo] === key;
}

export function moveMeshSelection(mesh: EditableMesh, selection: MeshSelection, delta: MeshPoint): EditableMesh {
  const inspection = inspectMesh(mesh);
  const indices = selection.kind === 'vertex' ? [selection.index] : selection.kind === 'face' ? mesh.faces[selection.index]
    : hasMeshEdge(inspection, ...selection.vertices) ? selection.vertices : undefined;
  if (!indices || !indices.every(i => Number.isInteger(i) && i >= 0 && i < mesh.vertices.length)) throw new Error('Invalid mesh selection');
  if (delta.length !== 3 || !delta.every(Number.isFinite)) throw new Error('Invalid mesh displacement');
  const selected = new Set(indices);
  const result = { ...mesh, vertices: mesh.vertices.map((p, i): MeshPoint => selected.has(i) ? [p[0] + delta[0], p[1] + delta[1], p[2] + delta[2]] : p) };
  inspectMesh(result);
  return result;
}

/** Both schemes reuse one new vertex per undirected edge. */
export function subdivideMesh(mesh: EditableMesh, method: 'linear' | 'loop' = 'linear'): EditableMesh {
  return subdivideMeshWithInspection(mesh, method).mesh;
}

export function checkSubdivisionFaceBudget(faceCount: number): void {
  if (faceCount * 4 > faceLimit) throw new Error('Subdivision exceeds editing budget');
}

export function encodeSubdivisionInput(mesh: EditableMesh) {
  const steps = encodeSubdivisionInputSlices(mesh);
  let step = steps.next();
  while (!step.done) step = steps.next();
  return step.value;
}

/** Shared validation and encoding; callers may yield between bounded batches. */
export function* encodeSubdivisionInputSlices(mesh: EditableMesh) {
  if (!Array.isArray(mesh.vertices) || !Array.isArray(mesh.faces)) throw new Error('Invalid editable mesh');
  if (mesh.vertices.length > vertexLimit || mesh.faces.length > faceLimit) throw new Error('Mesh exceeds editing budget');
  const coordinates = new Float64Array(mesh.vertices.length * 3);
  const triangles = new Uint32Array(mesh.faces.length * 3);
  for (let i = 0; i < mesh.vertices.length; i++) {
    const point = mesh.vertices[i];
    if (!Array.isArray(point) || point.length !== 3 || typeof point[0] !== 'number' || typeof point[1] !== 'number' || typeof point[2] !== 'number') throw new Error('Invalid mesh coordinates');
    coordinates.set(point, i * 3);
    if ((i & 1023) === 1023) yield;
  }
  for (let i = 0; i < mesh.faces.length; i++) {
    const face = mesh.faces[i];
    // Reject before conversion, which would truncate fractional indices and wrap large ones.
    if (!Array.isArray(face) || face.length !== 3 || !validIndex(face[0], mesh.vertices.length) || !validIndex(face[1], mesh.vertices.length) || !validIndex(face[2], mesh.vertices.length)) throw new Error('Invalid mesh face');
    triangles.set(face, i * 3);
    if ((i & 1023) === 1023) yield;
  }
  return { coordinates, triangles };
}

export function decodeSubdivisionInput({ coordinates, triangles }: ReturnType<typeof encodeSubdivisionInput>): EditableMesh {
  if (coordinates.length % 3 || triangles.length % 3) throw new Error('Invalid editable mesh');
  const vertices = new Array<MeshPoint>(coordinates.length / 3);
  const faces = new Array<MeshFace>(triangles.length / 3);
  for (let i = 0, n = 0; i < vertices.length; i++, n += 3) vertices[i] = [coordinates[n], coordinates[n + 1], coordinates[n + 2]];
  for (let i = 0, n = 0; i < faces.length; i++, n += 3) faces[i] = [triangles[n], triangles[n + 1], triangles[n + 2]];
  return { vertices, faces };
}

export function subdivideMeshWithInspection(mesh: EditableMesh, method: 'linear' | 'loop') {
  const { edges } = inspectMesh(mesh);
  checkSubdivisionFaceBudget(mesh.faces.length);
  if (mesh.vertices.length + edges.size > vertexLimit) throw new Error('Subdivision exceeds editing budget');
  const vertices = [...mesh.vertices];
  const opposite = new Map<number, number[]>();
  const blend = (terms: [MeshPoint, number][]): MeshPoint => {
    const result: [number, number, number] = [0, 0, 0];
    for (const [p, weight] of terms) for (let i = 0; i < 3; i++) result[i] += p[i] * weight;
    return result;
  };
  if (method === 'loop') {
    const rings: (number[] | undefined)[] = [];
    for (const [a, b, c] of mesh.faces) {
      for (const [u, v, w] of [[a, b, c], [b, c, a], [c, a, b]]) {
        const key = edgeKey(u, v);
        const existing = opposite.get(key);
        if (existing) existing.push(w);
        else {
          opposite.set(key, [w]);
          (rings[u] ??= []).push(v);
          (rings[v] ??= []).push(u);
        }
      }
    }
    rings.forEach((ring, i) => {
      if (!ring) return;
      const boundary = ring.filter(j => opposite.get(edgeKey(i, j))?.length === 1);
      // The link of a manifold vertex is a single cycle or a single path.
      const pending = [ring[0]];
      const visited = new Set(pending);
      while (pending.length) {
        const j = pending.pop()!;
        for (const k of opposite.get(edgeKey(i, j))!) {
          if (!visited.has(k)) { visited.add(k); pending.push(k); }
        }
      }
      if (visited.size !== ring.length || (boundary.length !== 0 && boundary.length !== 2)) throw new Error('平滑細分需要流形頂點');
      const n = ring.length;
      const beta = (5 / 8 - (3 / 8 + Math.cos(2 * Math.PI / n) / 4) ** 2) / n;
      vertices[i] = boundary.length
        ? blend([[mesh.vertices[i], 3 / 4], ...boundary.map((j): [MeshPoint, number] => [mesh.vertices[j], 1 / 8])])
        : blend([[mesh.vertices[i], 1 - n * beta], ...ring.map((j): [MeshPoint, number] => [mesh.vertices[j], beta])]);
    });
  }
  const midpoints = new Map<number, number>();
  const midpoint = (a: number, b: number) => {
    const key = edgeKey(a, b);
    const known = midpoints.get(key);
    if (known !== undefined) return known;
    const adjacent = opposite.get(key);
    const p = mesh.vertices[a], q = mesh.vertices[b];
    const point = adjacent?.length === 2
      ? blend([[p, 3 / 8], [q, 3 / 8], [mesh.vertices[adjacent[0]], 1 / 8], [mesh.vertices[adjacent[1]], 1 / 8]])
      : blend([[p, 1 / 2], [q, 1 / 2]]);
    const index = vertices.push(point) - 1;
    midpoints.set(key, index);
    return index;
  };
  const faces: MeshFace[] = [];
  for (const [a, b, c] of mesh.faces) {
    const ab = midpoint(a, b), bc = midpoint(b, c), ca = midpoint(c, a);
    faces.push([a, ab, ca], [ab, b, bc], [ca, bc, c], [ab, bc, ca]);
  }
  const result = { vertices, faces };
  return { mesh: result, inspection: inspectMesh(result) };
}

export function exportMeshObj(mesh: EditableMesh): string {
  inspectMesh(mesh);
  return [...mesh.vertices.map(point => `v ${point.join(' ')}`), ...mesh.faces.map(face => `f ${face.map(i => i + 1).join(' ')}`)].join('\n') + '\n';
}
