import { Euler, Matrix4, Quaternion, Vector3 } from 'three';

type XYZ = readonly [number, number, number];
export interface GeometryMate {
  target: string;
  kind: 'coincident' | 'distance' | 'concentric' | 'angle';
  origin: XYZ;
  axis: XYZ;
  targetOrigin: XYZ;
  targetAxis: XYZ;
  value: number;
}
export type Coupling = { driver: string; offset: number } & (
  | { kind: 'gear'; ratio: number }
  | { kind: 'screw'; lead: number }
  | { kind: 'cam'; lift: number; phase: number }
  | { kind: 'path'; points: XYZ[] }
);
export interface AssemblyInstance {
  coupling?: Coupling;
  mate?: GeometryMate;
  id: string;
  parent?: string;
  part?: string;
  position: XYZ;
  /** Local XYZ Euler angles in degrees. */
  rotation?: XYZ;
  suppressed?: boolean;
  slide?: { axis: XYZ; min: number; max: number; value: number };
  /** Local-axis revolute joint, degrees about a local pivot. */
  hinge?: { axis: XYZ; pivot: XYZ; min: number; max: number; value: number };
  explode?: XYZ;
  /** If set, position and rotation are relative to this sibling instead of the parent. */
  fixedTo?: string;
}

const vector = (v: XYZ) => {
  if (!Array.isArray(v) || v.length !== 3 || !Array.from(v).every(Number.isFinite)) throw new Error('Invalid assembly vector');
  return new Vector3(...v);
};

function localPose(instance: AssemblyInstance) {
  const position = vector(instance.position);
  const degrees = instance.rotation === undefined ? [0, 0, 0] as const : instance.rotation;
  vector(degrees);
  const [x, y, z] = degrees.map(value => value * Math.PI / 180);
  const rotation = new Quaternion().setFromRotationMatrix(new Matrix4().makeRotationX(x)
    .multiply(new Matrix4().makeRotationY(y)).multiply(new Matrix4().makeRotationZ(z)));
  return { position, rotation };
}

function fixedAnchor(instance: AssemblyInstance, definitions: ReadonlyMap<string, AssemblyInstance>) {
  const anchor = definitions.get(instance.fixedTo!);
  if (!instance.part || !anchor?.part || anchor === instance || instance.parent !== anchor.parent ||
      anchor.fixedTo !== undefined || instance.mate || anchor.mate || instance.coupling || anchor.coupling || instance.slide || anchor.slide || instance.hinge || anchor.hinge) throw new Error('Invalid fixed assembly mate');
  return anchor;
}

export function removeAssemblyHinge(instances: readonly AssemblyInstance[], id: string) {
  return bakeConstraint(instances, id, 'hinge');
}

export function releaseCoupling(instances: readonly AssemblyInstance[], id: string) {
  const item = instances.find(i => i.id === id);
  if (!item?.coupling) throw new Error('Missing coupling');
  if (item.coupling.kind === 'path') return bakeConstraint(instances, id, 'coupling');
  const value = evaluateAssembly(instances).driven.get(id)!;
  const { coupling: _, ...rest } = item;
  const updated = item.hinge ? { ...rest, hinge: { ...item.hinge, value } } : { ...rest, slide: { ...item.slide!, value } };
  return instances.map(i => i === item ? updated : i);
}

export function removeGeometryMate(instances: readonly AssemblyInstance[], id: string) {
  return bakeConstraint(instances, id, 'mate');
}

function bakeConstraint(instances: readonly AssemblyInstance[], id: string, key: 'hinge' | 'mate' | 'coupling') {
  const solved = evaluateAssembly(instances);
  const instance = instances.find(item => item.id === id);
  if (!instance?.[key]) throw new Error(`Missing assembly ${key}`);
  const matrix = solved.instances.get(id)!.matrix.clone();
  if (instance.parent) matrix.premultiply(solved.instances.get(instance.parent)!.matrix.clone().invert());
  const position = new Vector3();
  const rotation = new Quaternion();
  matrix.decompose(position, rotation, new Vector3());
  const angles = new Euler().setFromQuaternion(rotation, 'XYZ');
  const { [key]: _constraint, ...rest } = instance;
  const result = instances.map(item => item === instance ? { ...rest, position: position.toArray() as XYZ,
    rotation: [angles.x, angles.y, angles.z].map(value => value * 180 / Math.PI) as unknown as XYZ } : item);
  evaluateAssembly(result);
  return result;
}

/** Remove a slide without moving its body or descendants in world space. */
export function removeAssemblySlide(instances: readonly AssemblyInstance[], id: string) {
  evaluateAssembly(instances);
  const instance = instances.find(item => item.id === id);
  if (!instance?.slide) throw new Error('Missing assembly slide');
  const { position, rotation } = localPose(instance);
  position.addScaledVector(vector(instance.slide.axis).normalize().applyQuaternion(rotation), instance.slide.value);
  const { slide: _slide, ...rest } = instance;
  const result = instances.map(item => item === instance ? { ...rest, position: position.toArray() as XYZ } : item);
  evaluateAssembly(result);
  return result;
}

export function changeFixedAssemblyMate(instances: readonly AssemblyInstance[], id: string, fixedTo?: string) {
  const definitions = new Map(instances.map(item => [item.id, item]));
  const instance = definitions.get(id);
  if (!instance) throw new Error('Missing assembly instance');
  const previousAnchor = instance.fixedTo === undefined ? undefined : fixedAnchor(instance, definitions);
  const { fixedTo: _previous, ...rest } = instance;
  const next = fixedTo === undefined ? rest : { ...rest, fixedTo };
  const nextAnchor = fixedTo === undefined ? undefined : fixedAnchor(next, definitions);
  const { position, rotation } = localPose(instance);
  if (previousAnchor) {
    const anchor = localPose(previousAnchor);
    position.applyQuaternion(anchor.rotation).add(anchor.position);
    rotation.premultiply(anchor.rotation);
  }
  if (nextAnchor) {
    const anchor = localPose(nextAnchor);
    const inverse = anchor.rotation.invert();
    position.sub(anchor.position).applyQuaternion(inverse);
    rotation.premultiply(inverse);
  }
  const m = new Matrix4().makeRotationFromQuaternion(rotation.normalize()).elements;
  const cosY = Math.hypot(m[0], m[4]);
  const deg = 180 / Math.PI;
  const angles: XYZ = [
    (cosY > 1e-12 ? Math.atan2(-m[9], m[10]) : Math.atan2(m[6], m[5])) * deg,
    Math.atan2(m[8], cosY) * deg,
    (cosY > 1e-12 ? Math.atan2(-m[4], m[0]) : 0) * deg,
  ];
  const edited: AssemblyInstance = { ...next, position: position.toArray(), rotation: angles };
  const result = instances.map(item => item.id === id ? edited : item);
  evaluateAssembly(result);
  return result;
}

/** A slide must drive exactly one member to change their relative pose. */
export function relativeMotionTerms(instances: readonly AssemblyInstance[], pair: readonly [string, string]) {
  const byId = new Map(instances.map(item => [item.id, item]));
  const ancestors = (id: string) => {
    const ids = new Set<string>();
    let item = byId.get(id);
    while (item && !ids.has(item.id)) {
      ids.add(item.id);
      item = item.parent === undefined ? undefined : byId.get(item.parent);
    }
    return ids;
  };
  const [a, b] = pair.map(ancestors);
  const terms: { body: string; joint: AssemblyInstance; driver: AssemblyInstance; rate: number }[] = [];
  for (const id of new Set([...a, ...b])) {
    if (a.has(id) && b.has(id)) continue;
    const joint = byId.get(id)!;
    if (joint.mate) return [];
    let driver = joint;
    let rate = 1;
    const seen = new Set<string>();
    while (driver.coupling) {
      if (seen.has(driver.id)) return [];
      seen.add(driver.id);
      const c = driver.coupling;
      // Absolute derivative bounds. Polyline travel is measured in arc length.
      rate *= c.kind === 'gear' ? Math.abs(c.ratio) : c.kind === 'screw' ? Math.abs(c.lead) / 360
        : c.kind === 'cam' ? c.lift * Math.PI / 360 : 1;
      const next = byId.get(c.driver);
      if (!next) return [];
      driver = next;
    }
    if (driver.slide || driver.hinge) terms.push({ body: a.has(id) ? pair[0] : pair[1], joint, driver, rate });
  }
  return terms;
}

export function relativeAssemblySlides(instances: readonly AssemblyInstance[], pair: readonly [string, string], includeRotation = false) {
  const drivers = new Set(relativeMotionTerms(instances, pair).map(term => term.driver));
  return instances.filter(item => drivers.has(item) && ((item.slide && item.slide.max > item.slide.min) || (includeRotation && item.hinge && item.hinge.max > item.hinge.min)));
}

function solveMate(m: GeometryMate, anchor: Matrix4, position: Vector3, rotation: Quaternion) {
  const unit = (xyz: XYZ) => {
    const v = vector(xyz);
    if (!Number.isFinite(v.length()) || v.length() < 1e-12) throw new Error('Invalid mate axis');
    return v.normalize();
  };
  if (!['angle', 'distance', 'coincident', 'concentric'].includes(m.kind) || !Number.isFinite(m.value) ||
      (m.kind === 'angle' && (m.value < 0 || m.value > 180)) || ((m.kind === 'coincident' || m.kind === 'concentric') && m.value !== 0)) throw new Error('Invalid mate');
  const normal = unit(m.targetAxis).transformDirection(anchor);
  const axis = unit(m.axis).applyQuaternion(rotation);
  const point = vector(m.origin);
  const target = vector(m.targetOrigin).applyMatrix4(anchor);
  if (m.kind === 'angle') {
    // Preserve azimuth unless parallel, where the anchor frame supplies a stable meridian.
    const tangent = axis.clone().addScaledVector(normal, -axis.dot(normal));
    if (tangent.lengthSq() < 1e-20) {
      const n = unit(m.targetAxis);
      tangent.crossVectors(n, Math.abs(n.x) < .9 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0)).transformDirection(anchor);
    }
    const angle = m.value * Math.PI / 180;
    const desired = tangent.normalize().multiplyScalar(Math.sin(angle)).addScaledVector(normal, Math.cos(angle));
    position.add(point.clone().applyQuaternion(rotation));
    rotation.premultiply(new Quaternion().setFromUnitVectors(axis, desired));
    position.sub(point.applyQuaternion(rotation));
    return m.value === 0 || m.value === 180 ? 4 : 5;
  }
  rotation.premultiply(new Quaternion().setFromUnitVectors(axis, normal));
  const delta = target.clone().sub(position).sub(point.applyQuaternion(rotation));
  const along = delta.dot(normal);
  if (m.kind === 'concentric') {
    position.add(delta.addScaledVector(normal, -along));
    return 2;
  }
  position.addScaledVector(normal, along + (m.kind === 'distance' ? m.value : 0));
  return 3;
}

function pathOffset(points: XYZ[], travel: number) {
  if (!Array.isArray(points) || points.length < 2 || points.length > 256 || travel < 0) throw new Error('Invalid path');
  const vertices = Array.from(points, vector);
  let result: Vector3 | undefined;
  for (let i = 1; i < vertices.length; i++) {
    const length = vertices[i].distanceTo(vertices[i - 1]);
    if (length < 1e-12 || !Number.isFinite(length)) throw new Error('Invalid path segment');
    if (!result && travel <= length) result = vertices[i - 1].clone().lerp(vertices[i], travel / length);
    travel -= length;
  }
  if (!result) throw new Error('Path travel exceeds length');
  return result;
}

export function evaluateAssembly(instances: readonly AssemblyInstance[], exploded = false) {
  const driven = new Map<string, number>();
  const local = new Map<string, Matrix4>();
  const definitions = new Map(instances.map(instance => [instance.id, instance]));
  if (definitions.size !== instances.length || definitions.has('')) throw new Error('Invalid assembly instance IDs');
  const active = new Set<string>();
  const solved = new Map<string, { matrix: Matrix4; suppressed: boolean; degreesOfFreedom: number }>();
  const visit = (id: string): { matrix: Matrix4; suppressed: boolean; degreesOfFreedom: number } => {
    const cached = solved.get(id);
    if (cached) return cached;
    if (active.has(id)) throw new Error('Assembly hierarchy has a cycle');
    const instance = definitions.get(id);
    if (!instance) throw new Error(`Missing assembly instance: ${id}`);
    active.add(id);
    const parent = instance.parent === undefined ? undefined : visit(instance.parent);
    const { position, rotation } = localPose(instance);
    if (instance.fixedTo !== undefined) {
      const anchor = localPose(fixedAnchor(instance, definitions));
      position.applyQuaternion(anchor.rotation).add(anchor.position);
      rotation.premultiply(anchor.rotation);
    }
    let degreesOfFreedom = 0;
    if (instance.coupling !== undefined) {
      const c = instance.coupling;
      const driver = definitions.get(c?.driver);
      if (!driver || !Number.isFinite(c.offset) || instance.mate || instance.fixedTo !== undefined ||
          (c.kind === 'path' ? !driver.slide || instance.slide || instance.hinge : !driver.hinge)) throw new Error('Invalid coupling');
      visit(driver.id);
      const input = driven.get(driver.id) ?? (driver.hinge ?? driver.slide)!.value;
      let output: number;
      if (c.kind === 'gear' && instance.hinge && Number.isFinite(c.ratio) && c.ratio !== 0) output = input * c.ratio;
      else if (c.kind === 'screw' && instance.slide && Number.isFinite(c.lead) && c.lead !== 0) output = input / 360 * c.lead;
      else if (c.kind === 'cam' && instance.slide && c.lift > 0 && Number.isFinite(c.lift) && Number.isFinite(c.phase)) output = c.lift * (1 - Math.cos((input - c.phase) * Math.PI / 180)) / 2;
      else if (c.kind === 'path') {
        output = input;
        position.add(pathOffset(c.points, input + c.offset).applyQuaternion(rotation));
      } else throw new Error('Incompatible coupling');
      driven.set(id, output + c.offset);
    }
    if (instance.mate !== undefined) {
      const m = instance.mate;
      const anchor = definitions.get(m?.target);
      if (!instance.part || !anchor?.part || instance.parent !== anchor.parent || instance.hinge || instance.slide || instance.fixedTo !== undefined) throw new Error('Invalid geometry mate');
      visit(anchor.id);
      degreesOfFreedom = solveMate(m, local.get(anchor.id)!, position, rotation);
    }
    if (instance.slide) {
      const { min, max, axis } = instance.slide;
      const value = driven.get(id) ?? instance.slide.value;
      if (!Number.isFinite(instance.slide.value)) throw new Error('Invalid slide');
      const direction = vector(axis);
      if (![min, max, value].every(Number.isFinite) || min > max || value < min || value > max || direction.length() < 1e-12 || !Number.isFinite(direction.length())) {
        throw new Error(`Invalid slide or out-of-range travel: ${id}`);
      }
      position.addScaledVector(direction.normalize().applyQuaternion(rotation), value);
      degreesOfFreedom = max > min ? 1 : 0;
    }
    if (instance.hinge) {
      if (instance.slide) throw new Error('Conflicting assembly joints');
      const { min, max, axis, pivot } = instance.hinge;
      const value = driven.get(id) ?? instance.hinge.value;
      if (!Number.isFinite(instance.hinge.value)) throw new Error('Invalid hinge');
      const direction = vector(axis);
      const center = vector(pivot);
      if (![min, max, value].every(Number.isFinite) || min > max || value < min || value > max || !Number.isFinite(max - min) || direction.length() < 1e-12 || !Number.isFinite(direction.length())) throw new Error('Invalid assembly hinge');
      const turn = new Quaternion().setFromAxisAngle(direction.normalize(), value * Math.PI / 180);
      position.add(center.clone().sub(center.clone().applyQuaternion(turn)).applyQuaternion(rotation));
      rotation.multiply(turn);
      degreesOfFreedom = max > min ? 1 : 0;
    }
    local.set(id, new Matrix4().compose(position, rotation, new Vector3(1, 1, 1)));
    if (instance.explode !== undefined) {
      const offset = vector(instance.explode);
      if (exploded) position.add(offset);
    }
    const matrix = new Matrix4().compose(position, rotation, new Vector3(1, 1, 1));
    if (parent) matrix.premultiply(parent.matrix);
    if (!matrix.elements.every(Number.isFinite)) throw new Error('Assembly transform overflow');
    const suppressed = Boolean(instance.suppressed || parent?.suppressed);
    const result = { matrix, suppressed, degreesOfFreedom: suppressed || instance.coupling ? 0 : degreesOfFreedom };
    active.delete(id);
    solved.set(id, result);
    return result;
  };
  const bom = new Map<string, { item: number; part: string; quantity: number }>();
  for (const instance of instances) {
    const solvedInstance = visit(instance.id);
    if (!instance.part || solvedInstance.suppressed) continue;
    const row = bom.get(instance.part);
    if (row) row.quantity += 1;
    else bom.set(instance.part, { item: bom.size + 1, part: instance.part, quantity: 1 });
  }
  return { instances: solved, driven, bom: [...bom.values()] };
}
