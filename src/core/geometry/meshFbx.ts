import type { EngineeringDocument } from './document';
import { inspectMesh, type EditableMesh } from './editableMesh';

type Frame = Pick<EngineeringDocument['settings'], 'units' | 'upAxis'>;

/** Self-contained static triangle mesh, right-handed Y-up, in centimetres. */
export function exportMeshFbx(mesh: EditableMesh, frame: Frame): Blob {
  inspectMesh(mesh);
  if (!mesh.faces.length) throw new Error('沒有可匯出的三角面');
  const scale = frame.units === 'in' ? 2.54 : 0.1;
  const positions: number[] = [];
  for (const [x, y, z] of mesh.vertices) {
    const point = frame.upAxis === 'Z' ? [x * scale, z * scale, -y * scale] : [x * scale, y * scale, z * scale];
    for (const value of point) {
      if (!Number.isFinite(value)) throw new Error('網格座標超出可匯出範圍');
      positions.push(value === 0 ? 0 : value);
    }
  }
  const indices = mesh.faces.flatMap(([a, b, c]) => [a, b, -c - 1]);
  return new Blob([`; FBX 7.4.0 project file
FBXHeaderExtension:  {
\tFBXHeaderVersion: 1003
\tFBXVersion: 7400
\tCreator: "AiCAD"
}
GlobalSettings:  {
\tVersion: 1000
\tProperties70:  {
\t\tP: "UpAxis", "int", "Integer", "",1
\t\tP: "UpAxisSign", "int", "Integer", "",1
\t\tP: "FrontAxis", "int", "Integer", "",2
\t\tP: "FrontAxisSign", "int", "Integer", "",1
\t\tP: "CoordAxis", "int", "Integer", "",0
\t\tP: "CoordAxisSign", "int", "Integer", "",1
\t\tP: "OriginalUpAxis", "int", "Integer", "",1
\t\tP: "OriginalUpAxisSign", "int", "Integer", "",1
\t\tP: "UnitScaleFactor", "double", "Number", "",1
\t\tP: "OriginalUnitScaleFactor", "double", "Number", "",1
\t}
}
Documents:  {
\tCount: 1
\tDocument: 1, "", "Scene" {
\t\tRootNode: 0
\t}
}
References:  {
}
Definitions:  {
\tVersion: 100
\tCount: 2
\tObjectType: "Geometry" {
\t\tCount: 1
\t}
\tObjectType: "Model" {
\t\tCount: 1
\t}
}
Objects:  {
\tGeometry: 1001, "Geometry::AiCAD", "Mesh" {
\t\tGeometryVersion: 124
\t\tVertices: *${positions.length} {
\t\t\ta: ${positions.join(',')}
\t\t}
\t\tPolygonVertexIndex: *${indices.length} {
\t\t\ta: ${indices.join(',')}
\t\t}
\t}
\tModel: 1002, "Model::AiCAD", "Mesh" {
\t\tVersion: 232
\t\tProperties70:  {
\t\t\tP: "Lcl Translation", "Lcl Translation", "", "A",0,0,0
\t\t\tP: "Lcl Rotation", "Lcl Rotation", "", "A",0,0,0
\t\t\tP: "Lcl Scaling", "Lcl Scaling", "", "A",1,1,1
\t\t}
\t\tShading: T
\t\tCulling: "CullingOff"
\t}
}
Connections:  {
\tC: "OO",1001,1002
\tC: "OO",1002,0
}
`], { type: 'application/octet-stream' });
}
