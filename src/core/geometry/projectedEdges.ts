import { cast, getOC, type Edge, type ProjectionCamera, type Shape3D } from 'replicad';

/** Keep OCCT tangent classifications separate from sharp edges and silhouettes. */
export function classifiedProjectedEdges(shape: Shape3D, camera: ProjectionCamera): { visible: Edge[]; hidden: Edge[]; tangent: Edge[] } {
  const oc = getOC();
  const algo = new oc.HLRBRep_Algo();
  let projector: InstanceType<typeof oc.HLRAlgo_Projector> | undefined;
  let converter: InstanceType<typeof oc.HLRBRep_HLRToShape> | undefined;
  const result: { visible: Edge[]; hidden: Edge[]; tangent: Edge[] } = { visible: [], hidden: [], tangent: [] };
  const collect = (compound: ReturnType<InstanceType<typeof oc.HLRBRep_HLRToShape>['VCompound']>, target: Edge[]) => {
    if (compound.IsNull()) { compound.delete(); return; }
    const wrapped = cast(compound);
    try {
      const edges = wrapped.edges;
      target.push(...edges);
      for (const edge of edges) oc.BRepLib.BuildCurves3d(edge.wrapped);
    } finally { wrapped.delete(); }
  };
  try {
    projector = new oc.HLRAlgo_Projector(camera.wrapped);
    algo.Add(shape.wrapped, 0);
    algo.Projector(projector);
    algo.Update();
    algo.Hide();
    converter = new oc.HLRBRep_HLRToShape(algo);
    collect(converter.VCompound(), result.visible);
    collect(converter.OutLineVCompound(), result.visible);
    collect(converter.HCompound(), result.hidden);
    collect(converter.OutLineHCompound(), result.hidden);
    collect(converter.Rg1LineVCompound(), result.tangent);
    return result;
  } catch (error) {
    for (const edge of [...result.visible, ...result.hidden, ...result.tangent]) edge.delete();
    throw error;
  } finally { converter?.delete(); projector?.delete(); algo.delete(); }
}
