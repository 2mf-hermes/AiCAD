import initOpenCascade from 'replicad-opencascadejs';
import wasmUrl from 'replicad-opencascadejs/wasm?url';
import { setOC } from 'replicad';
import { buildGeometry, verifyStepRoundtrip, type AssemblyPair } from './kernel';
import type { GeometryRequestFormat } from './client';
import type { EngineeringDocument } from './document';
import { GeometryBuildError } from './featureGraph';

const ready = initOpenCascade({ locateFile: () => wasmUrl }).then(setOC);
let queue = Promise.resolve();

self.onmessage = (event: MessageEvent<{ id: number; document: EngineeringDocument; format?: GeometryRequestFormat; pair?: AssemblyPair; slideId?: string; minimumClearance?: number }>) => {
  const request = event.data;
  queue = queue.then(async () => {
    try {
      await ready;
      const built = buildGeometry(request.document);
      try {
        let data: unknown;
        if (request.format === 'projection') {
          data = built.project();
        } else if (request.format === 'step') {
          data = built.step();
        } else if (request.format === 'stl') {
          data = built.stl();
        } else if (request.format === 'assembly-clearance') {
          if (!request.pair) throw new Error('Assembly clearance requires two instances');
          data = built.assemblyClearance(request.pair);
        } else if (request.format === 'assembly-path') {
          if (!request.pair || !request.slideId) throw new Error('Assembly path requires two instances and a slide');
          data = built.assemblyPath(request.pair, request.slideId, request.minimumClearance);
        } else if (request.format === 'step-roundtrip') {
          const blob = built.step();
          data = await verifyStepRoundtrip(blob, built.result, request.document.settings.units);
        } else {
          data = built.result;
        }
        self.postMessage({ id: request.id, data });
      } finally {
        built.dispose();
      }
    } catch (error) {
      if (error instanceof GeometryBuildError) {
        self.postMessage({ id: request.id, error: error.message, featureId: error.featureId, featureName: error.featureName, diagnostics: error.diagnostics });
      } else {
        self.postMessage({ id: request.id, error: error instanceof Error ? error.message : String(error) });
      }
    }
  });
};
