import type { EngineeringDocument, GeometryFeature } from './document';

export interface FeatureDiagnostic {
  featureId: string;
  featureName: string;
  status: 'ok' | 'suppressed' | 'error';
  message?: string;
}

/** Error thrown during feature tree evaluation with exact failing feature attribution. */
export class GeometryBuildError extends Error {
  readonly featureId: string;
  readonly featureName: string;
  readonly diagnostics: FeatureDiagnostic[];

  constructor(featureId: string, featureName: string, message: string, diagnostics: FeatureDiagnostic[]) {
    super(`[${featureId}] ${message}`);
    this.name = 'GeometryBuildError';
    this.featureId = featureId;
    this.featureName = featureName;
    this.diagnostics = diagnostics;
  }
}

/** Return direct and transitive downstream feature ids that depend on `featureId`. */
export function downstreamFeatures(features: GeometryFeature[], featureId: string): string[] {
  const affected = new Set<string>();
  let changed = true;
  while (changed) {
    changed = false;
    for (const f of features) {
      if (affected.has(f.id)) continue;
      if (f.inputs.includes(featureId) || f.inputs.some(id => affected.has(id))) {
        affected.add(f.id);
        changed = true;
      }
    }
  }
  return features.filter(f => affected.has(f.id)).map(f => f.id);
}

/** Return direct and transitive upstream feature ids required by `featureId`. */
export function upstreamFeatures(features: GeometryFeature[], featureId: string): string[] {
  const byId = new Map(features.map(f => [f.id, f]));
  const needed = new Set<string>();
  const visit = (id: string) => {
    const f = byId.get(id);
    if (!f) return;
    for (const inp of f.inputs) {
      if (needed.has(inp)) continue;
      needed.add(inp);
      visit(inp);
    }
  };
  visit(featureId);
  return features.filter(f => needed.has(f.id)).map(f => f.id);
}

/** Toggle suppression on `featureId`. Suppressing cascades to downstream dependents; unsuppressing cascades to upstream prerequisites. */
export function toggleFeatureSuppression(doc: EngineeringDocument, featureId: string, suppress?: boolean): { document: EngineeringDocument; affected: string[] } {
  const target = doc.features.find(f => f.id === featureId);
  if (!target) throw new Error(`Unknown feature: ${featureId}`);
  const nextState = suppress ?? !Boolean(target.suppressed);
  const cascade = nextState ? downstreamFeatures(doc.features, featureId) : upstreamFeatures(doc.features, featureId);
  const candidateSet = new Set([featureId, ...cascade]);
  const affected = doc.features
    .filter(f => candidateSet.has(f.id) && Boolean(f.suppressed) !== nextState)
    .map(f => f.id);
  const affectedSet = new Set(affected);
  const features = doc.features.map(f => affectedSet.has(f.id) ? { ...f, suppressed: nextState } : f);
  return { document: { ...doc, features }, affected };
}

/** Delete `featureId` along with any downstream features that consume it, or fail if `cascade` is false and dependents exist. */
export function removeFeature(doc: EngineeringDocument, featureId: string, cascade = true): { document: EngineeringDocument; removed: string[] } {
  const dependents = downstreamFeatures(doc.features, featureId);
  if (dependents.length && !cascade) {
    throw new Error(`Feature ${featureId} is required by: ${dependents.join(', ')}`);
  }
  const removed = [featureId, ...dependents];
  const removedSet = new Set(removed);
  return { document: { ...doc, features: doc.features.filter(f => !removedSet.has(f.id)) }, removed };
}

/** Move `featureId` to `targetIndex` while verifying all feature dependencies remain strictly ordered before their consumers. */
export function reorderFeature(doc: EngineeringDocument, featureId: string, targetIndex: number): EngineeringDocument {
  const currentIndex = doc.features.findIndex(f => f.id === featureId);
  if (currentIndex < 0) throw new Error(`Unknown feature: ${featureId}`);
  const clamped = Math.max(0, Math.min(doc.features.length - 1, targetIndex));
  if (clamped === currentIndex) return doc;

  const features = [...doc.features];
  const [moved] = features.splice(currentIndex, 1);
  features.splice(clamped, 0, moved);

  const seen = new Set<string>();
  for (const f of features) {
    for (const inp of f.inputs) {
      if (!seen.has(inp)) {
        throw new Error(`Cannot reorder ${featureId}: feature ${f.id} requires ${inp} to come earlier`);
      }
    }
    seen.add(f.id);
  }
  return { ...doc, features };
}

/** Check whether a feature tree's dependency order and suppression states are mutually consistent. */
export function validateFeatureGraph(features: GeometryFeature[]): { valid: boolean; issues: string[] } {
  const issues: string[] = [];
  const byId = new Map<string, GeometryFeature>();
  for (const f of features) {
    for (const inp of f.inputs) {
      const upstream = byId.get(inp);
      if (!upstream) {
        issues.push(`Feature ${f.id} references missing or later feature ${inp}`);
      } else if (!f.suppressed && upstream.suppressed) {
        issues.push(`Active feature ${f.id} depends on suppressed feature ${inp}`);
      }
    }
    byId.set(f.id, f);
  }
  return { valid: issues.length === 0, issues };
}

/**
 * Return a shallow document view rolled back to `rollbackFeatureId` (inclusive),
 * allowing history inspection / editing without discarding downstream features.
 */
export function sliceDocumentAtFeature(doc: EngineeringDocument, rollbackFeatureId: string | null | undefined): EngineeringDocument {
  if (!rollbackFeatureId) return doc;
  const index = doc.features.findIndex(f => f.id === rollbackFeatureId);
  if (index < 0 || index === doc.features.length - 1) return doc;
  return { ...doc, features: doc.features.slice(0, index + 1) };
}

/** Insert `feature` immediately after `afterFeatureId` (or append when omitted/not found). */
export function insertFeatureAt(doc: EngineeringDocument, feature: GeometryFeature, afterFeatureId?: string | null): EngineeringDocument {
  if (!afterFeatureId) return { ...doc, features: [...doc.features, feature] };
  const index = doc.features.findIndex(f => f.id === afterFeatureId);
  if (index < 0) return { ...doc, features: [...doc.features, feature] };
  const features = [...doc.features.slice(0, index + 1), feature, ...doc.features.slice(index + 1)];
  return { ...doc, features };
}

/** Return feature IDs matching a case-insensitive query against id, name, or type. */
export function filterFeatures(features: GeometryFeature[], query: string): GeometryFeature[] {
  const q = query.trim().toLowerCase();
  if (!q) return features;
  return features.filter(f => f.id.toLowerCase().includes(q) || f.name.toLowerCase().includes(q) || f.type.toLowerCase().includes(q));
}
