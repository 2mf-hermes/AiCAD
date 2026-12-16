import { decodeSubdivisionInput, packSubdivision } from './editableMesh';
import { prepareMeshPreviewGeometry } from './meshPreviewGeometry';
import type { MeshSubdivisionRequest, MeshSubdivisionReply } from './meshSubdivision';

self.onmessage = ({ data }: MessageEvent<MeshSubdivisionRequest>) => {
  let reply: MeshSubdivisionReply;
  try {
    const packed = packSubdivision(decodeSubdivisionInput(data), data.method);
    reply = { ...packed, ...prepareMeshPreviewGeometry(packed.positions, packed.triangles, packed.edges) };
  } catch (error) {
    reply = { error: error instanceof Error ? error.message : String(error) };
  }
  self.postMessage(reply, { transfer: 'error' in reply ? [] : [reply.coordinates.buffer, reply.positions.buffer, reply.triangles.buffer, reply.edges.buffer, reply.wireIndices.buffer, reply.edgeKeys.buffer, reply.normals.buffer] });
};
