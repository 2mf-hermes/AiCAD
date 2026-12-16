import { Mesh, Vector3 } from 'three';
import type { EngineeringDocument } from './document';
import { inspectMesh, type EditableMesh, type MeshFace, type MeshPoint } from './editableMesh';

type Frame = Pick<EngineeringDocument['settings'], 'units' | 'upAxis'>;
export const meshGltfLimit = 32 * 1024 * 1024;
const jsonChunk = 0x4e4f534a;
const binaryChunk = 0x004e4942;
const magic = 0x46546c67;
const metres = (frame: Frame) => frame.units === 'in' ? 0.0254 : 0.001;

export function exportMeshGltf(mesh: EditableMesh, frame: Frame, format: 'glb' | 'gltf'): Blob {
  inspectMesh(mesh);
  if (!mesh.faces.length) throw new Error('沒有可匯出的三角面');
  const positionBytes = mesh.vertices.length * 12;
  const binary = new ArrayBuffer(positionBytes + mesh.faces.length * 12);
  const view = new DataView(binary);
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  const scale = metres(frame);
  const rounded = mesh.vertices.map(([x, y, z], i): MeshPoint => {
    const p: MeshPoint = frame.upAxis === 'Z' ? [x * scale, z * scale, -y * scale] : [x * scale, y * scale, z * scale];
    const rounded = (v: number) => {
      const n = Math.fround(v);
      return n === 0 ? 0 : n;
    };
    const stored: MeshPoint = [rounded(p[0]), rounded(p[1]), rounded(p[2])];
    stored.forEach((n, axis) => {
      view.setFloat32(i * 12 + axis * 4, n, true);
      min[axis] = Math.min(min[axis], n); max[axis] = Math.max(max[axis], n);
    });
    return [stored[0] / scale, stored[1] / scale, stored[2] / scale];
  });
  // Float32 can collapse distinct CAD vertices; do not emit such meshes silently.
  inspectMesh({ vertices: rounded, faces: mesh.faces });
  mesh.faces.forEach((face, i) => face.forEach((v, axis) => view.setUint32(positionBytes + i * 12 + axis * 4, v, true)));
  const buffer: { byteLength: number; uri?: string } = { byteLength: binary.byteLength };
  const model = {
    asset: { version: '2.0', generator: 'AiCAD' }, scene: 0,
    scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    buffers: [buffer],
    bufferViews: [{ buffer: 0, byteLength: positionBytes, target: 34962 }, { buffer: 0, byteOffset: positionBytes, byteLength: binary.byteLength - positionBytes, target: 34963 }],
    accessors: [{ bufferView: 0, componentType: 5126, count: mesh.vertices.length, type: 'VEC3', min, max },
      { bufferView: 1, componentType: 5125, count: mesh.faces.length * 3, type: 'SCALAR' }],
  };
  if (format === 'gltf') {
    const bytes = new Uint8Array(binary);
    const parts: string[] = [];
    for (let i = 0; i < bytes.length; i += 0x6000) parts.push(btoa(String.fromCharCode(...bytes.subarray(i, i + 0x6000))));
    buffer.uri = `data:application/octet-stream;base64,${parts.join('')}`;
    return new Blob([JSON.stringify(model)], { type: 'model/gltf+json' });
  }
  const json = new TextEncoder().encode(JSON.stringify(model));
  const padded = Math.ceil(json.length / 4) * 4;
  const header = new ArrayBuffer(20 + padded + 8);
  const h = new DataView(header);
  [magic, 2, header.byteLength + binary.byteLength, padded, jsonChunk].forEach((v, i) => h.setUint32(i * 4, v, true));
  const bytes = new Uint8Array(header);
  bytes.fill(32, 20, 20 + padded); bytes.set(json, 20);
  h.setUint32(20 + padded, binary.byteLength, true); h.setUint32(24 + padded, binaryChunk, true);
  return new Blob([header, binary], { type: 'model/gltf-binary' });
}

/** Inspect resource references and size before giving local data to Three.js. */
function preflight(data: ArrayBuffer) {
  const invalid = () => new Error('不是有效的自包含 GLB／glTF 2.0');
  const unsupported = () => new Error('僅支援自包含、未壓縮的靜態三角網格（不含貼圖或動畫）');
  if (data.byteLength > meshGltfLimit) throw new Error('網格檔案超過 32 MiB');
  const header = new DataView(data);
  const binary = data.byteLength >= 4 && header.getUint32(0, true) === magic;
  let json = new Uint8Array(data);
  let binLength = 0;
  if (binary) {
    if (data.byteLength < 28 || header.getUint32(4, true) !== 2 || header.getUint32(8, true) !== data.byteLength || header.getUint32(16, true) !== jsonChunk) throw invalid();
    const length = header.getUint32(12, true);
    const end = 20 + length;
    if (length % 4 || end + 8 > data.byteLength || header.getUint32(end + 4, true) !== binaryChunk) throw invalid();
    binLength = header.getUint32(end, true);
    if (binLength % 4 || end + 8 + binLength !== data.byteLength) throw invalid();
    json = new Uint8Array(data, 20, length);
  }
  const text = new TextDecoder('utf-8', { fatal: true }).decode(json);
  const model = JSON.parse(text);
  if (model?.asset?.version !== '2.0' || !Array.isArray(model.meshes) || !Array.isArray(model.nodes) || !Array.isArray(model.scenes)) throw invalid();
  if (['extensionsUsed', 'extensionsRequired', 'images', 'textures', 'animations', 'skins'].some(key => model[key] !== undefined && (!Array.isArray(model[key]) || model[key].length))) throw unsupported();
  if (!Array.isArray(model.buffers) || !model.buffers.length || !Array.isArray(model.accessors) || !Array.isArray(model.bufferViews)) throw invalid();
  if (model.nodes.length > 4096 || model.meshes.length > 4096 || model.scenes.length !== 1 || (model.scene ?? 0) !== 0) throw unsupported();
  for (const [i, b] of model.buffers.entries()) {
    if (!Number.isSafeInteger(b?.byteLength) || b.byteLength < 1 || b.byteLength > meshGltfLimit) throw invalid();
    if (b.uri === undefined && binary && i === 0 && binLength - b.byteLength >= 0 && binLength - b.byteLength <= 3) continue;
    if (typeof b.uri !== 'string' || !/^data:application\/(?:octet-stream|gltf-buffer);base64,[A-Za-z0-9+/]+={0,2}$/.test(b.uri)) throw unsupported();
    const payload = b.uri.slice(b.uri.indexOf(',') + 1);
    if (payload.length % 4 || payload.length * 3 / 4 - (payload.endsWith('==') ? 2 : payload.endsWith('=') ? 1 : 0) !== b.byteLength) throw invalid();
  }
  for (const a of model.accessors) {
    if (!Number.isSafeInteger(a?.count) || a.count < 1 || a.count > 1_500_000 || a.sparse !== undefined || !model.bufferViews[a.bufferView]) throw unsupported();
  }
  let vertices = 0, indices = 0;
  const seen = new Set<number>();
  const visit = (index: number, depth: number) => {
    if (!Number.isInteger(index) || seen.has(index) || depth > 64) throw invalid();
    seen.add(index);
    const n = model.nodes[index];
    if (!n || n.skin !== undefined || n.extensions !== undefined || (n.children !== undefined && !Array.isArray(n.children))) throw unsupported();
    if (n.mesh !== undefined) {
      const mesh = model.meshes[n.mesh];
      if (!mesh || !Array.isArray(mesh.primitives) || !mesh.primitives.length) throw invalid();
      for (const p of mesh.primitives) {
        const pos = model.accessors[p?.attributes?.POSITION];
        const idx = p?.indices === undefined ? undefined : model.accessors[p.indices];
        if (!pos || (p.mode ?? 4) !== 4 || p.targets !== undefined || p.extensions !== undefined || pos.type !== 'VEC3' || pos.componentType !== 5126 || pos.normalized || (p.indices !== undefined && (!idx || idx.type !== 'SCALAR' || ![5121, 5123, 5125].includes(idx.componentType) || idx.normalized))) throw unsupported();
        const count = idx?.count ?? pos.count;
        if (count % 3) throw invalid();
        vertices += pos.count; indices += count;
        if (vertices > 250_000 || indices > 1_500_000) throw new Error('網格超過編輯上限');
      }
    }
    for (const child of n.children ?? []) visit(child, depth + 1);
  };
  if (!Array.isArray(model.scenes[0]?.nodes)) throw invalid();
  for (const root of model.scenes[0].nodes) visit(root, 0);
  if (!indices || seen.size !== model.nodes.length) throw unsupported();
  return binary ? data : text;
}

export async function importMeshGltf(data: ArrayBuffer, frame: Frame): Promise<EditableMesh> {
  const source = preflight(data);
  const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js');
  const { scene } = await new GLTFLoader().parseAsync(source, '');
  scene.updateMatrixWorld(true);
  const vertices: MeshPoint[] = [], faces: MeshFace[] = [];
  const scale = metres(frame);
  const v = new Vector3();
  scene.traverse(node => {
    if (!(node instanceof Mesh)) return;
    const { geometry, matrixWorld } = node;
    const positions = geometry.getAttribute('position');
    const index = geometry.getIndex();
    const offset = vertices.length;
    for (let i = 0; i < positions.count; i++) {
      v.fromBufferAttribute(positions, i).applyMatrix4(matrixWorld).divideScalar(scale);
      vertices.push(frame.upAxis === 'Z' ? [v.x, -v.z, v.y] : [v.x, v.y, v.z]);
    }
    const mirrored = matrixWorld.determinant() < 0;
    for (let i = 0; i < (index?.count ?? positions.count); i += 3) {
      const a = index?.getX(i) ?? i, b = index?.getX(i + 1) ?? i + 1, c = index?.getX(i + 2) ?? i + 2;
      if ([a, b, c].some(j => !Number.isInteger(j) || j < 0 || j >= positions.count)) throw new Error('網格索引超出範圍');
      faces.push(mirrored ? [offset + a, offset + c, offset + b] : [offset + a, offset + b, offset + c]);
    }
  });
  if (!faces.length) throw new Error('檔案未含三角面');
  inspectMesh({ vertices, faces });
  return { vertices, faces };
}
