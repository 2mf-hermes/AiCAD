import type { prepareMeshPreviewGeometry } from './meshPreviewGeometry';

export type MeshPreviewInput = { positions: Float32Array; triangles: Uint32Array; edges: Float32Array };
export type MeshPreview = ReturnType<typeof prepareMeshPreviewGeometry>;

export async function prepareMeshPreviewInWorker(input: MeshPreviewInput, signal: AbortSignal): Promise<MeshPreview> {
  signal.throwIfAborted();
  const worker = new Worker(new URL('./meshPreview.worker.ts', import.meta.url), { type: 'module' });
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let cancel: (() => void) | undefined;
  try {
    return await new Promise<MeshPreview>((resolve, reject) => {
      cancel = () => reject(signal.reason);
      signal.addEventListener('abort', cancel, { once: true });
      timeout = setTimeout(() => reject(new Error('網格預覽準備逾時')), 120000);
      worker.onmessage = ({ data }: MessageEvent<MeshPreview | { error: string }>) => {
        if (signal.aborted) reject(signal.reason);
        else if ('error' in data) reject(new Error(data.error));
        else resolve(data);
      };
      worker.onerror = worker.onmessageerror = () => reject(new Error('網格預覽準備失敗'));
      // Copies are transferred; the viewport and engineering document retain their buffers.
      const positions = input.positions.slice(), triangles = input.triangles.slice(), edges = input.edges.slice();
      worker.postMessage({ positions, triangles, edges } satisfies MeshPreviewInput, [positions.buffer, triangles.buffer, edges.buffer]);
    });
  } finally {
    clearTimeout(timeout);
    if (cancel) signal.removeEventListener('abort', cancel);
    worker.terminate();
  }
}
