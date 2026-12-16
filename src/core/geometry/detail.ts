import type { EngineeringDocument, VectorEntity } from './document';

/** Circular detail region, clipped before scale; source view remains intact. */
export function detailEntities(doc: EngineeringDocument, detail: { x: number; y: number; radius: number; scale: number }): VectorEntity[] {
  const out: VectorEntity[] = [];
  const originX = detail.radius * detail.scale;
  const originY = -detail.radius * detail.scale - 30;
  let targetLayer = 'detail';
  const line = (id: string, a: number[], b: number[]) => {
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const ax = a[0] - detail.x, ay = a[1] - detail.y;
    const aa = dx * dx + dy * dy;
    if (aa < 1e-20) return;
    const bb = 2 * (ax * dx + ay * dy), cc = ax * ax + ay * ay - detail.radius ** 2;
    const discriminant = bb * bb - 4 * aa * cc;
    if (discriminant < 0) return;
    const first = Math.max(0, (-bb - Math.sqrt(discriminant)) / (2 * aa));
    const last = Math.min(1, (-bb + Math.sqrt(discriminant)) / (2 * aa));
    if (last <= first) return;
    const x = (t: number) => originX + (ax + dx * t) * detail.scale;
    const y = (t: number) => originY + (ay + dy * t) * detail.scale;
    out.push({ id: `detail.${id}`, type: 'line', layer: targetLayer, params: { x1: x(first), y1: y(first), x2: x(last), y2: y(last) } });
  };
  for (const entity of doc.entities.filter(entity => (entity.id.includes('.front.visible.') && entity.layer === 'geometry') || (entity.id.includes('.front.tangent.') && entity.layer === 'tangent'))) {
    targetLayer = entity.layer === 'tangent' ? 'tangent' : 'detail';
    const p = entity.params as Record<string, number>;
    if (entity.type === 'line') line(entity.id, [p.x1, p.y1], [p.x2, p.y2]);
    if (entity.type === 'spline' && entity.params.linear === 1) {
      for (let i = 1; i < (entity.points?.length ?? 0); i++) line(`${entity.id}.${i}`, entity.points![i - 1], entity.points![i]);
    }
    if (entity.type === 'circle' || entity.type === 'arc') {
      const distance = Math.hypot(p.x - detail.x, p.y - detail.y);
      if (distance + p.radius <= detail.radius) out.push({ ...entity, id: `detail.${entity.id}`, layer: targetLayer, params: { ...entity.params, x: originX + (p.x - detail.x) * detail.scale, y: originY + (p.y - detail.y) * detail.scale, radius: p.radius * detail.scale } });
      else {
        const start = entity.type === 'arc' ? p.startAngle * Math.PI / 180 : 0;
        const sweep = entity.type === 'arc' ? ((p.endAngle - p.startAngle + 360) % 360) * Math.PI / 180 : 2 * Math.PI;
        const count = Math.min(512, Math.max(48, Math.ceil(sweep * p.radius / Math.max(doc.settings.tolerance * 20, 0.1))));
        for (let i = 0; i < count; i++) {
          const at = (t: number) => [p.x + p.radius * Math.cos(t), p.y + p.radius * Math.sin(t)];
          line(`${entity.id}.${i}`, at(start + i * sweep / count), at(start + (i + 1) * sweep / count));
        }
      }
    }
  }
  out.push({ id: 'detail.boundary', type: 'circle', layer: 'annotations', params: { x: originX, y: originY, radius: detail.radius * detail.scale } });
  out.push({ id: 'detail.label', type: 'text', layer: 'annotations', text: `DETAIL B (${detail.scale}:1)`, params: { x: 0, y: originY - detail.radius * detail.scale - 5, height: 3 } });
  return out;
}
