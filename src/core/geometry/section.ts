import { makeBox, ProjectionCamera, type Shape3D } from 'replicad';
import { classifiedProjectedEdges } from './projectedEdges';
import type { EngineeringDocument, VectorEntity } from './document';

/** Exact OCCT clipping, with tolerance sampled cut boundaries and even/odd hatching. */
export function sectionEntities(bodies: { id: string; shape: Shape3D }[], source: EngineeringDocument, fraction: number): VectorEntity[] {
  const result: VectorEntity[] = [];
  const yUp = source.settings.upAxis === 'Y';
  const depthAxis = yUp ? 2 : 1;
  const verticalAxis = yUp ? 1 : 2;
  const bounds = bodies.map(body => { const box = body.shape.boundingBox; try { return box.bounds; } finally { box.delete(); } });
  const low = [0, 1, 2].map(axis => Math.min(...bounds.map(box => box[0][axis])));
  const high = [0, 1, 2].map(axis => Math.max(...bounds.map(box => box[1][axis])));
  if (source.drawingViews?.section?.kind === 'rotated') {
    const angle = source.drawingViews.section.rotationAngle ?? 90;
    if (!Number.isFinite(angle) || Math.abs(angle) > 180) throw new Error('Invalid section rotation angle');
    const centre: [number, number, number] = [0, 1, 2].map(axis => (low[axis] + high[axis]) / 2) as [number, number, number];
    const rotated: { id: string; shape: Shape3D }[] = [];
    try {
      for (const body of bodies) rotated.push({ id: body.id, shape: body.shape.clone().rotate(-angle, centre, yUp ? [0, 1, 0] : [0, 0, 1]) });
      const entities = sectionEntities(rotated, { ...source, drawingViews: { ...source.drawingViews, section: { ...source.drawingViews.section, kind: 'full' } } }, fraction);
      const label = entities.find(entity => entity.id === 'section.label');
      if (label) label.text = `ROTATED SECTION A-A (${angle}°)`;
      return entities;
    } finally { for (const body of rotated) body.shape.delete(); }
  }
  const stepped = source.drawingViews?.section?.kind === 'stepped';
  const stepX = low[0] + (high[0] - low[0]) * (source.drawingViews?.section?.stepPosition ?? 0.5);
  const half = source.drawingViews?.section?.kind === 'half';
  const middle = (low[0] + high[0]) / 2;
  const offsetY = (high[verticalAxis] - low[verticalAxis]) * 2 + (source.settings.units === 'in' ? 2 : 50);
  const spacing = source.drawingViews?.section?.hatchSpacing ?? (source.settings.units === 'in' ? 0.1 : 2.5);
  if (!Number.isFinite(spacing) || spacing <= 0) throw new Error('Invalid section hatch spacing');
  for (const [bodyIndex, body] of bodies.entries()) {
    for (let piece = 0; piece < (stepped ? 2 : 1); piece++) {
    const pieceFraction = stepped && piece === 1 ? source.drawingViews?.section?.secondFraction ?? 0.75 : fraction;
    const cut = low[depthAxis] + (high[depthAxis] - low[depthAxis]) * pieceFraction;
    const from: [number, number, number] = [low[0] - 1, low[1] - 1, low[2] - 1];
    const to: [number, number, number] = [high[0] + 1, high[1] + 1, high[2] + 1];
    to[depthAxis] = cut;
    if (half) to[0] = middle;
    if (stepped) { if (piece === 0) to[0] = stepX; else from[0] = stepX; }
    const tool = makeBox(from, to);
    let clipped: Shape3D | undefined;
    const segments: number[][] = [];
    try {
      clipped = body.shape.intersect(tool);
      const faces = clipped.faces;
      try { for (const face of faces) {
          const box = face.boundingBox;
          let isCut: boolean;
          try { const [a, b] = box.bounds; isCut = Math.abs(a[depthAxis] - cut) < source.settings.tolerance * 2 && Math.abs(b[depthAxis] - cut) < source.settings.tolerance * 2; } finally { box.delete(); }
          if (!isCut) continue;
          const edges = face.edges;
          try { for (const edge of edges) {
              const count = edge.geomType === 'LINE' ? 1 : Math.min(512, Math.max(24, Math.ceil(edge.length / Math.max(source.settings.tolerance * 20, spacing / 8))));
              let previous: number[] | undefined;
              for (let i = 0; i <= count; i++) {
                const point = edge.pointAt(i / count);
                let current: number[];
                try { const xyz = [point.x, point.y, point.z]; current = [xyz[0] - low[0], xyz[verticalAxis] - low[verticalAxis] + offsetY]; } finally { point.delete(); }
                if (previous) {
                  if (segments.length >= 1800) throw new Error('Section exceeds vector budget; simplify model');
                  segments.push([...previous, ...current]);
                }
                previous = current;
              }
          } } finally { for (const edge of edges) edge.delete(); }
      } } finally { for (const face of faces) face.delete(); }
      let index = 0;
      const addLine = (p: number[], layer: string) => {
        if (result.length >= 1800) throw new Error('Section exceeds vector budget; simplify model');
        result.push({ id: `${body.id}.section.${layer}.${stepped ? `step${piece}.` : ''}${index++}`, type: 'line', layer, params: { x1: p[0], y1: p[1], x2: p[2], y2: p[3] } });
      };
      for (const segment of segments) {
        if (stepped && Math.abs(segment[0] - (stepX - low[0])) < source.settings.tolerance && Math.abs(segment[2] - (stepX - low[0])) < source.settings.tolerance) continue;
        addLine(segment, 'geometry');
      }
      if (half) {
        const camera = new ProjectionCamera([0, 0, 0], yUp ? [0, 0, 1] : [0, -1, 0], [1, 0, 0]);
        try {
          const projected = classifiedProjectedEdges(body.shape, camera);
          try {
            for (const category of ['visible', 'tangent'] as const) for (const edge of projected[category]) {
              const count = edge.geomType === 'LINE' ? 1 : Math.min(512, Math.max(24, Math.ceil(edge.length / Math.max(source.settings.tolerance * 20, spacing / 8))));
              let previous: number[] | undefined;
              for (let i = 0; i <= count; i++) {
                const point = edge.pointAt(i / count);
                let current: number[];
                try { current = [point.x, point.y]; } finally { point.delete(); }
                if (previous && (previous[0] >= middle || current[0] >= middle)) {
                  let a = previous, b = current;
                  const intersect = () => {
                    const t = (middle - a[0]) / (b[0] - a[0]);
                    return [middle, a[1] + t * (b[1] - a[1])];
                  };
                  if (a[0] < middle) a = intersect();
                  if (b[0] < middle) b = intersect();
                  if (Math.hypot(b[0] - a[0], b[1] - a[1]) > source.settings.tolerance) addLine([a[0] - low[0], a[1] - low[verticalAxis] + offsetY, b[0] - low[0], b[1] - low[verticalAxis] + offsetY], category === 'tangent' ? 'tangent' : 'geometry');
                }
                previous = current;
              }
            }
          } finally { for (const edge of [...projected.visible, ...projected.hidden, ...projected.tangent]) edge.delete(); }
        } finally { camera.delete(); }
      }
      // Rotate into hatch coordinates; even/odd intersections preserve internal voids.
      const angle = ((source.drawingViews?.section?.hatchAngle ?? 45) + (bodyIndex % 2 ? 90 : 0)) * Math.PI / 180;
      const dx = Math.cos(angle), dy = Math.sin(angle);
      const hatchSegments = segments.map(p => [-dy * p[0] + dx * p[1], dx * p[0] + dy * p[1], -dy * p[2] + dx * p[3], dx * p[2] + dy * p[3]]);
      const us = hatchSegments.flatMap(p => [p[0], p[2]]);
      if ((Math.max(...us) - Math.min(...us)) / spacing > 1800) throw new Error('Section hatch spacing exceeds vector budget; increase spacing');
      for (let u = Math.ceil(Math.min(...us) / spacing) * spacing; u < Math.max(...us); u += spacing) {
        const hits = hatchSegments.flatMap(p => {
          const a = p[0], b = p[2];
          if (!((a <= u && b > u) || (b <= u && a > u))) return [];
          return [p[1] + (u - a) / (b - a) * (p[3] - p[1])];
        }).sort((a, b) => a - b);
        for (let i = 1; i < hits.length; i += 2) addLine([-dy * u + dx * hits[i - 1], dx * u + dy * hits[i - 1], -dy * u + dx * hits[i], dx * u + dy * hits[i]], 'section');
        if (result.length > 1800) throw new Error('Section exceeds vector budget; simplify model');
      }
    } finally { clipped?.delete(); tool.delete(); }
    }
  }
  if (half) result.push({ id: 'section.section.center', type: 'line', layer: 'center', params: { x1: middle - low[0], y1: offsetY - spacing, x2: middle - low[0], y2: offsetY + high[verticalAxis] - low[verticalAxis] + spacing } });
  result.push({ id: 'section.label', type: 'text', layer: 'annotations', text: half ? 'HALF SECTION A-A' : stepped ? 'STEPPED SECTION A-A' : 'SECTION A-A', params: { x: 0, y: offsetY - spacing * 2, height: spacing } });
  return result;
}
