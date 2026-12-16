import type { EngineeringDocument } from './document';
import type { AssemblyClearanceReport, AssemblyPair, AssemblyPathReport, GeometryResult, StepRoundtripReport } from './kernel';
import { GeometryBuildError } from './featureGraph';

export type GeometryRequestFormat = 'step' | 'stl' | 'projection' | 'step-roundtrip' | 'assembly-clearance' | 'assembly-path';
export type GeometryRequestResponse = GeometryResult | Blob | EngineeringDocument | StepRoundtripReport | AssemblyClearanceReport | AssemblyPathReport;

export class GeometryClient {
  private worker: Worker | null = null;
  private sequence = 0;
  private pending = new Map<number, { resolve: (value: GeometryRequestResponse) => void; reject: (error: Error) => void; cleanup: () => void }>();

  private ensureWorker(): Worker {
    if (!this.worker) {
      this.worker = new Worker(new URL('./geometry.worker.ts', import.meta.url), { type: 'module' });
      this.worker.onmessage = ({ data }) => {
        const pending = this.pending.get(data.id);
        if (!pending) return;
        this.pending.delete(data.id);
        pending.cleanup();
        if (data.error) {
          if (data.featureId && Array.isArray(data.diagnostics)) {
            pending.reject(new GeometryBuildError(data.featureId, data.featureName ?? data.featureId, String(data.error).replace(/^\[[^\]]+\]\s*/, ''), data.diagnostics));
          } else {
            pending.reject(new Error(data.error));
          }
        } else {
          pending.resolve(data.data);
        }
      };
      this.worker.onerror = () => this.dispose(new Error('Geometry worker failed to load'));
    }
    return this.worker;
  }

  request(document: EngineeringDocument, format?: GeometryRequestFormat, signal?: AbortSignal, pair?: AssemblyPair, slideId?: string, minimumClearance?: number): Promise<GeometryRequestResponse> {
    if (signal?.aborted) return Promise.reject(new DOMException('Cancelled', 'AbortError'));
    return new Promise((resolve, reject) => {
      const id = ++this.sequence;
      const cancel = () => this.dispose(new DOMException('Cancelled', 'AbortError'));
      const timeout = setTimeout(() => this.dispose(new Error('Geometry computation timed out')), 120000);
      this.pending.set(id, { resolve, reject, cleanup: () => { clearTimeout(timeout); signal?.removeEventListener('abort', cancel); } });
      signal?.addEventListener('abort', cancel, { once: true });
      try {
        this.ensureWorker().postMessage({ id, document, format, pair, slideId, minimumClearance });
      } catch (error) {
        this.dispose(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  verifyStepRoundtrip(document: EngineeringDocument, signal?: AbortSignal): Promise<StepRoundtripReport> {
    return this.request(document, 'step-roundtrip', signal) as Promise<StepRoundtripReport>;
  }

  measureAssemblyClearance(document: EngineeringDocument, pair: AssemblyPair): Promise<AssemblyClearanceReport> {
    return this.request(document, 'assembly-clearance', undefined, pair) as Promise<AssemblyClearanceReport>;
  }

  measureAssemblyPath(document: EngineeringDocument, pair: AssemblyPair, slideId: string, minimumClearance?: number): Promise<AssemblyPathReport> {
    return this.request(document, 'assembly-path', undefined, pair, slideId, minimumClearance) as Promise<AssemblyPathReport>;
  }

  dispose(error = new Error('Geometry worker disposed')): void {
    this.worker?.terminate();
    this.worker = null;
    for (const pending of this.pending.values()) {
      pending.cleanup();
      pending.reject(error);
    }
    this.pending.clear();
  }
}
