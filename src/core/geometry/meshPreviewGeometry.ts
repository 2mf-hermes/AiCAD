import { BufferAttribute, BufferGeometry } from 'three';

export function prepareMeshPreviewGeometry(positions: Float32Array, triangles: Uint32Array, edges: Float32Array) {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(positions, 3));
  geometry.setIndex(new BufferAttribute(triangles, 1));
  geometry.computeVertexNormals();
  const normals = geometry.getAttribute('normal').array as Float32Array<ArrayBuffer>;
  const bounds = () => {
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    const { min, max } = geometry.boundingBox!;
    const { center, radius } = geometry.boundingSphere!;
    return { min: min.toArray(), max: max.toArray(), center: center.toArray(), radius };
  };
  const surface = bounds();
  geometry.setAttribute('position', new BufferAttribute(edges, 3));
  return { normals, surface, wire: bounds() };
}

export type MeshPreviewBounds = ReturnType<typeof prepareMeshPreviewGeometry>['surface'];
