import { prepareMeshPreviewGeometry } from './meshPreviewGeometry';
import type { MeshPreviewInput } from './meshPreviewClient';

self.onmessage = ({ data }: MessageEvent<MeshPreviewInput>) => {
  try {
    const preview = prepareMeshPreviewGeometry(data.positions, data.triangles, data.edges);
    self.postMessage(preview, { transfer: [preview.normals.buffer] });
  } catch {
    self.postMessage({ error: '網格預覽準備失敗' });
  }
};
