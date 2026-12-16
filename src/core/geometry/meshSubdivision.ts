import { checkSubdivisionFaceBudget, encodeSubdivisionInputSlices, type encodeSubdivisionInput, type EditableMesh, type MeshFace, type MeshPoint, type packSubdivision } from './editableMesh';
import type { prepareMeshPreviewGeometry } from './meshPreviewGeometry';

export type MeshSubdivisionMethod = 'linear' | 'loop';
export type MeshSubdivisionRequest = ReturnType<typeof encodeSubdivisionInput> & { method: MeshSubdivisionMethod };
type PackedSubdivision = ReturnType<typeof packSubdivision> & ReturnType<typeof prepareMeshPreviewGeometry>;
export type MeshSubdivisionReply = PackedSubdivision | { error: string };

const prepared = new WeakMap<EditableMesh, Omit<PackedSubdivision, 'coordinates'>>();
export const preparedSubdivision = (mesh: EditableMesh) => prepared.get(mesh);
const UNPACK_SLICE_MS = 8;

const nextTask = (signal: AbortSignal) => new Promise<void>((resolve, reject) => {
  if (signal.aborted) { reject(signal.reason); return; }
  const timer = setTimeout(() => { signal.removeEventListener('abort', cancel); resolve(); }, 0);
  const cancel = () => { clearTimeout(timer); reject(signal.reason); };
  signal.addEventListener('abort', cancel, { once: true });
});

async function unpackSubdivision({ coordinates, ...preview }: PackedSubdivision, signal: AbortSignal): Promise<EditableMesh> {
  const vertices = new Array<MeshPoint>(coordinates.length / 3);
  const faces = new Array<MeshFace>(preview.triangles.length / 3);
  let started = performance.now();
  for (let i = 0; i < vertices.length + faces.length; i++) {
    if ((i & 1023) === 0 && performance.now() - started >= UNPACK_SLICE_MS) {
      await nextTask(signal);
      started = performance.now();
    }
    if (i < vertices.length) {
      const n = i * 3;
      vertices[i] = Object.freeze([coordinates[n], coordinates[n + 1], coordinates[n + 2]] as const);
    } else {
      const n = (i - vertices.length) * 3;
      faces[i - vertices.length] = Object.freeze([preview.triangles[n], preview.triangles[n + 1], preview.triangles[n + 2]] as const);
    }
  }
  signal.throwIfAborted();
  const mesh = Object.freeze({ vertices: Object.freeze(vertices), faces: Object.freeze(faces) });
  prepared.set(mesh, preview);
  return mesh;
}

export async function subdivideMeshInWorker(mesh: EditableMesh, method: MeshSubdivisionMethod, signal: AbortSignal): Promise<EditableMesh> {
  signal.throwIfAborted();
  checkSubdivisionFaceBudget(mesh.faces.length);
  const steps = encodeSubdivisionInputSlices(mesh);
  let started = performance.now();
  let step = steps.next();
  while (!step.done) {
    if (performance.now() - started >= UNPACK_SLICE_MS) {
      await nextTask(signal);
      started = performance.now();
    }
    step = steps.next();
  }
  signal.throwIfAborted();
  const input = step.value;
  const worker = new Worker(new URL('./meshSubdivision.worker.ts', import.meta.url), { type: 'module' });
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let cancel: (() => void) | undefined;
  let packed: PackedSubdivision;
  try {
    packed = await new Promise<PackedSubdivision>((resolve, reject) => {
      cancel = () => reject(signal.reason);
      signal.addEventListener('abort', cancel, { once: true });
      timeout = setTimeout(() => reject(new Error('網格細分逾時，已保留原網格')), 120000);
      worker.onmessage = ({ data }: MessageEvent<MeshSubdivisionReply>) => {
        if ('error' in data) reject(new Error(data.error));
        else resolve(data);
      };
      worker.onerror = worker.onmessageerror = () => reject(new Error('網格細分失敗，已保留原網格'));
      worker.postMessage({ ...input, method } satisfies MeshSubdivisionRequest, [input.coordinates.buffer, input.triangles.buffer]);
    });
  } finally {
    clearTimeout(timeout);
    if (cancel) signal.removeEventListener('abort', cancel);
    worker.terminate();
  }
  signal.throwIfAborted();
  return unpackSubdivision(packed, signal);
}
