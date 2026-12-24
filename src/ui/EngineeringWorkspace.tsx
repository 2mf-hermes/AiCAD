import { confirmAction, promptValue } from './AppDialog';
import { userMessage } from '../core/userMessage';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Settings } from '../core/settings';
import type { ReferenceAttachment } from '../core/types';
import { createDefaultIntent } from '../core/types';
import { listProjects, loadProject, saveProject, deleteProject, type ProjectDocument, type ProjectMeta } from '../core/projects';
import { createSafeId } from '../core/projectSafety';
import { importGeometryJson } from '../core/geometry/importGeometryJson';
import { emptyEngineeringDocument, validateEngineeringDocument, type DimensionKind, type EngineeringDocument, type GeometryFeature, type HatchPattern, type VectorEntity, type VectorLineType } from '../core/geometry/document';
import { GeometryClient } from '../core/geometry/client';
import type { GeometryResult, StepRoundtripReport } from '../core/geometry/kernel';
import { computeMassGrams, findMaterial } from '../core/geometry/materials';
import { generateEngineeringDocument, refineEngineeringPrompt } from '../core/geometry/ai';
import { geometryProvider } from '../core/geometry/models';
import { exportVectorDxf, exportVectorSvg, vectorNumbers } from '../core/geometry/vector';
import { exportDrawingSheet } from '../core/geometry/sheet';
import { addDrawingSheet, drawingSheetList, removeDrawingSheet, switchDrawingSheet } from '../core/geometry/drawingSheets';
import { drawingSourceForRefresh, mergeRefreshedDrawing } from '../core/geometry/drawing';
import { addManufacturingNote, gdtCharacteristics, type ManufacturingNote } from '../core/geometry/manufacturing';
import { arrayVectors, moveVectors, offsetVector, transformVectors } from '../core/geometry/edit';
import {
  computeDimensionGeometry,
  copyEntities,
  createBlockFromSelection,
  createDimensionFromSelection,
  placeDimensionWithoutLabelOverlap,
  createDimensionScheme,
  createHatchFromSelection,
  eraseEntities,
  explodeBlockReferences,
  insertBlockInstance,
  polarArrayEntities,
  rectangularArrayEntities,
  syncAssociativeDimensions,
} from '../core/geometry/cad2d';
import { assertEditableEntities, getDocumentLayers, isEntityLocked } from '../core/geometry/layers';
import { DEFAULT_SNAP_CONFIG, type SnapConfig } from '../core/geometry/snap';
import { executeCad2DCommand, type Cad2DToolId } from '../core/geometry/commands2d';
import { downstreamFeatures, GeometryBuildError, insertFeatureAt, removeFeature, reorderFeature, sliceDocumentAtFeature, toggleFeatureSuppression, upstreamFeatures, type FeatureDiagnostic } from '../core/geometry/featureGraph';
import type { TopologyDescriptor, TopologyRef } from '../core/geometry/topology';
import type { Sketch } from '../core/geometry/sketch';
import { Button, Field, Segmented, Select } from './primitives';
import { ReferencePanel } from './ReferencePanel';
import { SettingsSheet } from './SettingsSheet';
import type { CategoryId } from './SettingsSheet';
import { EngineeringSettings } from './EngineeringSettings';
import { GeometryModels } from './GeometryModels';
import { GeometryViewport, type SelectionMode } from './GeometryViewport';
import { AssemblyEditor, Engineering3DPreview, MeshEditor, useAssemblyEditor, useMeshEditor, type Engineering3DMode } from './Engineering3DEditors';
import { DesignTable } from './EngineeringRelations';
import { importMeshGltf, meshGltfLimit } from '../core/geometry/meshGltf';
import { preparedSubdivision, subdivideMeshInWorker, type MeshSubdivisionMethod } from '../core/geometry/meshSubdivision';
import { VectorViewport } from './VectorViewport';
import { LayerPanel } from './LayerPanel';
import { EngineeringToolbar, EngineeringToolButton as ToolButton } from './EngineeringToolbar';
import './engineering.css';

interface FailedFeatureState {
  featureId?: string;
  featureName?: string;
  message: string;
  diagnostics: FeatureDiagnostic[];
}

function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Downloads can outlive the click task, especially in the native WebView host.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function createSampleConstrainedSketch(sketchId: string, widthParam: string, heightParam: string): Sketch {
  return {
    id: sketchId,
    name: '約束矩形草圖',
    plane: 'XY',
    offset: 0,
    points: [
      { id: 'p0', x: 0, y: 0 },
      { id: 'p1', x: 80, y: 0 },
      { id: 'p2', x: 80, y: 40 },
      { id: 'p3', x: 0, y: 40 },
    ],
    curves: [
      { id: 'c0', type: 'line', points: ['p0', 'p1'] },
      { id: 'c1', type: 'line', points: ['p1', 'p2'] },
      { id: 'c2', type: 'line', points: ['p2', 'p3'] },
      { id: 'c3', type: 'line', points: ['p3', 'p0'] },
    ],
    constraints: [
      { id: 'kfix', type: 'fix', targets: ['p0'] },
      { id: 'k0', type: 'horizontal', targets: ['c0'] },
      { id: 'k1', type: 'vertical', targets: ['c1'] },
      { id: 'k2', type: 'horizontal', targets: ['c2'] },
      { id: 'k3', type: 'vertical', targets: ['c3'] },
      { id: 'k4', type: 'distance', targets: ['p0', 'p1'], value: widthParam },
      { id: 'k5', type: 'distance', targets: ['p1', 'p2'], value: heightParam },
    ],
  };
}

function formatTopoLabel(desc: TopologyDescriptor): string {
  const kindLabel = desc.kind === 'face' ? '面' : '邊';
  const [rx, ry, rz] = desc.relCenter.map(v => v.toFixed(2));
  return `${kindLabel} · ${desc.geomType} (${rx}, ${ry}, ${rz})`;
}

function createRepresentativePartDocument(base: EngineeringDocument): EngineeringDocument {
  return {
    ...base,
    mode: '3d',
    name: '精密外殼代表零件',
    parameters: {
      ...base.parameters,
      bodyW: 80,
      bodyD: 50,
      bodyH: 24,
      wallT: 3,
      draftDeg: 2,
      mountHoleD: 6,
    },
    features: [
      { id: 'part_base', name: '外殼底座', type: 'box', params: { width: 'bodyW', height: 'bodyD', depth: 'bodyH' }, inputs: [] },
      { id: 'part_draft', name: '脫模拔模', type: 'draft', inputs: ['part_base'], axis: 'Z', params: { angle: 'draftDeg' } },
      { id: 'part_shell', name: '頂面抽殼', type: 'shell', inputs: ['part_draft'], direction: 'inward', params: { thickness: 'wallT' } },
      {
        id: 'part_cbore',
        name: '底孔沉頭孔',
        type: 'hole',
        inputs: ['part_shell'],
        holeType: 'counterbore',
        axis: 'Z',
        params: { x: 0, y: 0, z: 3, diameter: 'mountHoleD', depth: 6, counterboreDiameter: 11, counterboreDepth: 1.5 },
      },
      { id: 'part_boss', name: '鎖附凸柱', type: 'cylinder', params: { radius: 4, height: 10, x: 16, y: 0, z: 3 }, inputs: [] },
      {
        id: 'part_array',
        name: '凸柱環形陣列',
        type: 'circularArray',
        inputs: ['part_boss'],
        axis: 'Z',
        params: { count: 4, angle: 360, cx: 0, cy: 0, cz: 0 },
      },
      {
        id: 'part_tap',
        name: 'M4 攻牙孔',
        type: 'hole',
        inputs: ['part_array'],
        holeType: 'tapped',
        axis: 'Z',
        threadSpec: 'M4',
        params: { x: 16, y: 0, z: 13, diameter: 3.3, depth: 8, threadPitch: 0.7, threadDepth: 6 },
      },
    ],
  };
}

export function EngineeringWorkspace({ settings, onSettings, onLegacy, settingsCategory, onSettingsCategory }: { settings: Settings; onSettings: (s: Settings) => void; onLegacy: (id?: string) => void; settingsCategory: CategoryId | null; onSettingsCategory: (category: CategoryId | null) => void }) {
  const [doc, setDoc] = useState(() => emptyEngineeringDocument('3d'));
  const [undo, setUndo] = useState<EngineeringDocument[]>([]); const [redo, setRedo] = useState<EngineeringDocument[]>([]);
  const [prompt, setPrompt] = useState(''); const [command, setCommand] = useState('');
  const [refs, setRefs] = useState<ReferenceAttachment[]>([]); const [selected, setSelected] = useState<string[]>([]);
  const [selectionMode, setSelectionMode] = useState<SelectionMode>('body');
  const [selectedTopology, setSelectedTopology] = useState<string[]>([]);
  const [failedFeature, setFailedFeature] = useState<FailedFeatureState | null>(null);
  const [result, setResult] = useState<GeometryResult | null>(null); const [status, setStatus] = useState('輸入需求，或先新增幾何特徵');
  const [busy, setBusy] = useState(false); const [error, setError] = useState(''); const [settingsOpen, setSettingsOpen] = useState(false);
  const [execution, setExecution] = useState<{ title: string; entries: string[]; active: boolean } | null>(null);
  useEffect(() => { if (settingsCategory) setSettingsOpen(true); }, [settingsCategory]);
  const [projects, setProjects] = useState<ProjectMeta[] | null>(null); const [view, setView] = useState('iso');
  const [dirty, setDirty] = useState(false); const [savedProject, setSavedProject] = useState<ProjectDocument | null>(null);
  const [copyName, setCopyName] = useState<string | null>(null);
  const [offset, setOffset] = useState({ x: 10, y: 0, count: 2 });
  const [offsetDistance, setOffsetDistance] = useState(2);
  const [transform, setTransform] = useState({ x: 0, y: 0, angle: 90 });
  const [activeTool, setActiveTool] = useState<Cad2DToolId>('select');
  const [activeLayer, setActiveLayer] = useState('geometry');
  const [osnap, setOsnap] = useState<SnapConfig>(DEFAULT_SNAP_CONFIG);
  const [ortho, setOrtho] = useState(false);
  const [commandMode, setCommandMode] = useState<'cad' | 'ai'>('ai');
  const [cadCommand, setCadCommand] = useState('');
  const [fitSignal, setFitSignal] = useState(0);
  const [blockName, setBlockName] = useState('PART_BLK');
  const [hatchPattern, setHatchPattern] = useState<HatchPattern>('ansi31');
  const [hatchSpacing, setHatchSpacing] = useState(4);
  const [manufacturingKind, setManufacturingKind] = useState<ManufacturingNote['kind']>('general');
  const [hatchAngle, setHatchAngle] = useState(45);
  const [arrayGrid, setArrayGrid] = useState({ cols: 2, rows: 2, dx: 20, dy: 20 });
  const [polarArray, setPolarArray] = useState({ count: 6, cx: 0, cy: 0, angle: 360 });
  const [dimOffset, setDimOffset] = useState(10);
  const [dimAxis, setDimAxis] = useState<'x' | 'y'>('x');
  const [featureQuery, setFeatureQuery] = useState('');
  const [rollbackFeatureId, setRollbackFeatureId] = useState<string | null>(null);
  const [showCenterOfMass, setShowCenterOfMass] = useState(true);
  const [stepReport, setStepReport] = useState<StepRoundtripReport | null>(null);
  const client = useRef(new GeometryClient()); const controller = useRef<AbortController | null>(null);
  const importInput = useRef<HTMLInputElement>(null);
  const mutationLock = useRef(false);
  const prebuiltDoc = useRef<EngineeringDocument | null>(null);

  useEffect(() => () => { controller.current?.abort(); client.current.dispose(); }, []);
  useEffect(() => {
    setCommandMode(doc.mode === '2d' ? 'cad' : 'ai');
    if (doc.mode !== '2d') setActiveTool('select');
  }, [doc.mode]);
  useEffect(() => {
    if (doc.mode !== '2d') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setActiveTool('select');
        setStatus('已切回選取工具');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [doc.mode]);

  const activeRollbackId = useMemo(
    () => (doc.mode === '3d' && rollbackFeatureId && doc.features.some(f => f.id === rollbackFeatureId) ? rollbackFeatureId : null),
    [doc.mode, doc.features, rollbackFeatureId],
  );

  const effectiveDoc = useMemo(
    () => (doc.mode === '3d' && activeRollbackId ? sliceDocumentAtFeature(doc, activeRollbackId) : doc),
    [doc, activeRollbackId],
  );

  useEffect(() => {
    let live = true;
    setStepReport(null);
    if (prebuiltDoc.current === effectiveDoc) {
      prebuiltDoc.current = null;
      return () => { live = false; };
    }
    if (effectiveDoc.mode === '3d' && effectiveDoc.features.length) {
      void client.current.request(effectiveDoc).then(data => {
        if (!live) return;
        const built = data as GeometryResult;
        setResult(built);
        setFailedFeature(null);
      }).catch(e => {
        if (!live) return;
        if (e instanceof GeometryBuildError) {
          setFailedFeature({ featureId: e.featureId, featureName: e.featureName, message: e.message, diagnostics: e.diagnostics });
        }
        setError(e instanceof Error ? e.message : String(e));
      });
    } else {
      setResult(null);
      setSelectedTopology([]);
    }
    return () => { live = false; };
  }, [effectiveDoc]);

  useEffect(() => {
    const handler = (e: BeforeUnloadEvent) => { if (dirty || busy) { e.preventDefault(); e.returnValue = ''; } };
    const requestClose = async () => {
      if (busy || mutationLock.current) { setStatus('請等待目前操作完成，或先取消生成'); return; }
      if (!dirty || await confirmAction('尚有未儲存的修改，確定關閉 AiCAD？')) void window.__AICAD_HOST_CLOSE_NOW__?.();
    };
    window.__AICAD_REQUEST_CLOSE__ = requestClose;
    window.addEventListener('beforeunload', handler);
    return () => { if (window.__AICAD_REQUEST_CLOSE__ === requestClose) delete window.__AICAD_REQUEST_CLOSE__; window.removeEventListener('beforeunload', handler); };
  }, [dirty, busy]);

  const allTopologyDescriptors = useMemo(() => {
    const map = new Map<string, TopologyDescriptor>();
    for (const body of result?.bodies ?? []) {
      for (const face of body.topology.faces) map.set(face.id, face);
      for (const edge of body.topology.edges) map.set(edge.id, edge);
    }
    return map;
  }, [result]);

  const selectedTopologyDescriptors = useMemo(
    () => selectedTopology.map(id => allTopologyDescriptors.get(id)).filter((d): d is TopologyDescriptor => Boolean(d)),
    [selectedTopology, allTopologyDescriptors],
  );

  const selectedEdges = useMemo(
    () => selectedTopologyDescriptors.filter(d => d.kind === 'edge'),
    [selectedTopologyDescriptors],
  );

  const selectedFaces = useMemo(
    () => selectedTopologyDescriptors.filter(d => d.kind === 'face'),
    [selectedTopologyDescriptors],
  );

  function validateWorkspaceEdit(candidate: EngineeringDocument) {
    const { editableMesh, ...rest } = candidate;
    // Only the exact immutable object returned by our subdivision worker is reusable.
    return candidate.mode === '3d' && editableMesh && preparedSubdivision(editableMesh)
      ? { ...validateEngineeringDocument(rest), editableMesh }
      : validateEngineeringDocument(candidate);
  }

  async function commit(input: EngineeringDocument | File | (() => Promise<EngineeringDocument>), signal?: AbortSignal, nextRollbackId?: string | null) {
    if (mutationLock.current) return false;
    mutationLock.current = true; setBusy(true);
    setError('');
    try {
      const candidate = typeof input === 'function' ? await input() : input;
      signal?.throwIfAborted();
      const next = candidate instanceof File ? await importGeometryJson(candidate, doc.id)
        : validateWorkspaceEdit(candidate.mode === '2d' ? syncAssociativeDimensions(candidate) : candidate);
      signal?.throwIfAborted();
      const targetRollback = nextRollbackId !== undefined ? nextRollbackId : (activeRollbackId && next.features.some(f => f.id === activeRollbackId) ? activeRollbackId : null);
      const buildDoc = next.mode === '3d' && targetRollback ? sliceDocumentAtFeature(next, targetRollback) : next;
      let built: GeometryResult | null = null;
      if (buildDoc.mode === '3d' && buildDoc.features.length) {
        built = await client.current.request(buildDoc, undefined, signal) as GeometryResult;
      }
      if (next.mode === '2d') for (const entity of next.entities) vectorNumbers(entity, next);
      signal?.throwIfAborted();
      prebuiltDoc.current = buildDoc;
      setUndo(old => [...old.slice(-38), doc]);
      setRedo([]);
      setDoc(next);
      if (nextRollbackId !== undefined) setRollbackFeatureId(nextRollbackId);
      else if (rollbackFeatureId && !next.features.some(f => f.id === rollbackFeatureId)) setRollbackFeatureId(null);
      setResult(built);
      setFailedFeature(null);
      setStepReport(null);
      setSelected(old => old.filter(id => [...next.features, ...next.entities].some(item => item.id === id)));
      const validTopoIds = new Set<string>();
      for (const body of built?.bodies ?? []) {
        for (const face of body.topology.faces) validTopoIds.add(face.id);
        for (const edge of body.topology.edges) validTopoIds.add(edge.id);
      }
      setSelectedTopology(old => old.filter(id => validTopoIds.has(id)));
      setDirty(true);
      setStatus('幾何已更新');
      return true;
    } catch (e) {
      if (signal?.aborted) { setStatus('已取消'); throw e; }
      if (e instanceof GeometryBuildError) {
        setFailedFeature({ featureId: e.featureId, featureName: e.featureName, message: e.message, diagnostics: e.diagnostics });
        setError(`特徵重建失敗（已保留上次有效幾何）：${e.message}`);
      } else {
        setError(e instanceof Error ? e.message : '無法更新幾何');
      }
      return false;
    } finally {
      mutationLock.current = false; setBusy(false);
    }
  }

  async function subdivideEditableMesh(method: MeshSubdivisionMethod) {
    const mesh = doc.editableMesh;
    if (!mesh || busy || mutationLock.current) return false;
    const abort = new AbortController();
    controller.current = abort;
    try {
      return await commit(async () => {
        setStatus('正在細分網格…');
        const editableMesh = await subdivideMeshInWorker(mesh, method, abort.signal);
        return { ...doc, editableMesh };
      }, abort.signal);
    } catch (error) {
      if (!abort.signal.aborted) throw error;
      return false;
    } finally {
      if (controller.current === abort) controller.current = null;
    }
  }

  function select(id: string, additive: boolean) {
    setSelected(old => !id ? [] : additive ? old.includes(id) ? old.filter(v => v !== id) : [...old, id] : [id]);
    if (!additive) setSelectedTopology(old => old.length ? [] : old);
  }

  function selectTopo(descriptor: TopologyDescriptor | null, additive: boolean) {
    if (!descriptor) {
      if (!additive) setSelectedTopology(old => old.length ? [] : old);
      return;
    }
    setSelectedTopology(old => additive
      ? (old.includes(descriptor.id) ? old.filter(v => v !== descriptor.id) : [...old, descriptor.id])
      : [descriptor.id]);
    setSelected(old => (old.includes(descriptor.bodyId) ? old : [descriptor.bodyId]));
  }

  async function restoreHistory(direction: 'undo' | 'redo') {
    if (busy || mutationLock.current) return;
    const source = direction === 'undo' ? undo : redo;
    const next = source[source.length - 1];
    if (!next) return;
    mutationLock.current = true; setBusy(true); setError('');
    try {
      const built = await validateReplacement(next, true);
      prebuiltDoc.current = next;
      if (direction === 'undo') { setRedo(old => [...old.slice(-38), doc]); setUndo(old => old.slice(0, -1)); }
      else { setUndo(old => [...old.slice(-38), doc]); setRedo(old => old.slice(0, -1)); }
      setDoc(next); setRollbackFeatureId(null); setStepReport(null); setResult(built); setFailedFeature(null); setSelected([]); setSelectedTopology([]); setDirty(true);
      setStatus(direction === 'undo' ? '已復原' : '已重做');
    } catch { setError('無法重建此歷程，已保留目前設計'); }
    finally { mutationLock.current = false; setBusy(false); }
  }

  async function generate(local = false, refine = false) {
    if (busy || mutationLock.current) return;
    const request = refine ? prompt : command || prompt;
    if (!request.trim()) return;
    const abort = new AbortController(); controller.current = abort; setBusy(true); setError('');
    setExecution({ title: `${doc.mode.toUpperCase()} ${refine ? '提示詞精煉' : local ? '局部修改' : '生成'}`, entries: ['正在準備需求與參考資料'], active: true });
    const report = (message: string) => {
      setStatus(message);
      setExecution(previous => previous ? { ...previous, entries: [...previous.entries, message].slice(-30) } : previous);
    };
    try {
      if (refine) {
        report('正在精煉提示詞');
        const refined = await refineEngineeringPrompt(settings, request, doc, refs, abort.signal);
        abort.signal.throwIfAborted();
        setPrompt(refined);
        report('提示詞已精煉');
      } else {
        const localTargets = local ? [...new Set([...selected, ...selectedTopology])] : undefined;
        const next = await generateEngineeringDocument({
          settings,
          prompt: request,
          current: doc,
          references: refs,
          selected: localTargets,
          selectionContext: local && selectedTopologyDescriptors.length ? selectedTopologyDescriptors : undefined,
          client: client.current,
          signal: abort.signal,
          onStatus: report,
        });
        abort.signal.throwIfAborted();
        report('正在更新工作區');
        const ok = await commit(next, abort.signal);
        report(ok ? '生成完成，已更新工作區' : '更新失敗，保留原有文件');
        if (ok) setCommand('');
      }
    } catch (e) {
      if (!abort.signal.aborted) {
        if (e instanceof GeometryBuildError) {
          setFailedFeature({ featureId: e.featureId, featureName: e.featureName, message: e.message, diagnostics: e.diagnostics });
        }
        setError(e instanceof Error ? e.message : '生成失敗');
        report('生成未完成，原有文件未變更');
      } else {
        report('已取消');
      }
    } finally {
      setExecution(previous => previous ? { ...previous, active: false } : previous);
      setBusy(false); controller.current = null;
    }
  }

  async function save(copy?: string) {
    if (busy || mutationLock.current) return;
    const name = copy?.trim();
    if (copy !== undefined && !name) return;
    const identity = name ? { id: createSafeId('project'), name } : null;
    const next = identity ? { ...doc, ...identity } : doc;
    const nextUndo = identity ? undo.map(item => ({ ...item, ...identity })) : undo;
    mutationLock.current = true; setBusy(true);
    try {
      const project: ProjectDocument = { ...(savedProject ?? { schemaVersion: 1, intent: createDefaultIntent(), history: [], currentId: null, masks: [], showGrid: true }), id: next.id, name: next.name, updatedAt: Date.now(), engineering: next, engineeringHistory: nextUndo };
      await saveProject(project);
      if (identity) {
        setDoc(next); setUndo(nextUndo); setRedo(items => items.map(item => ({ ...item, ...identity })));
        setCopyName(null);
      }
      setSavedProject(project); setDirty(false); setError(''); setStatus(identity ? '專案副本已儲存' : '專案已儲存');
    } catch { setError('無法儲存專案，請檢查可用空間'); }
    finally { mutationLock.current = false; setBusy(false); }
  }

  const confirmDiscard = async () => !busy && !mutationLock.current && (!dirty || await confirmAction('尚有未儲存的修改，確定離開目前專案？'));

  async function validateReplacement(next: EngineeringDocument, history = false): Promise<GeometryResult | null> {
    const validated = history ? validateWorkspaceEdit(next) : validateEngineeringDocument(next);
    if (validated.mode === '3d' && validated.features.length) return await client.current.request(validated) as GeometryResult;
    if (validated.mode === '2d') for (const entity of validated.entities) vectorNumbers(entity, validated);
    return null;
  }

  async function open(id: string) {
    if (!(await confirmDiscard())) return;
    if (mutationLock.current) return;
    mutationLock.current = true; setBusy(true);
    try {
      const project = await loadProject(id);
      if (!project.engineering) { onLegacy(id); return; }
      const built = await validateReplacement(project.engineering);
      prebuiltDoc.current = project.engineering;
      setDoc(project.engineering); setRollbackFeatureId(null); setStepReport(null); setResult(built); setFailedFeature(null);
      setUndo(project.engineeringHistory ?? []); setRedo([]); setSavedProject(project);
      setSelected([]); setSelectedTopology([]); setDirty(false); setProjects(null); setError(''); setStatus('專案已開啟');
    } catch { setError('無法開啟專案，已保留目前設計'); }
    finally { mutationLock.current = false; setBusy(false); }
  }

  function add(type: string) {
    const id = crypto.randomUUID();
    if (doc.mode === '3d') {
      if (type === 'demo-housing') {
        const demoDoc = createRepresentativePartDocument(doc);
        void commit(demoDoc, undefined, null);
        setSelected(['part_tap']);
        return;
      }
      if (type === 'sketch-extrude') {
        const suffix = (doc.sketches?.length ?? 0) + 1;
        const sketchId = `sk_${suffix}_${id.slice(0, 6)}`;
        const wKey = suffix === 1 ? 'sketch_w' : `sketch_w_${suffix}`;
        const hKey = suffix === 1 ? 'sketch_h' : `sketch_h_${suffix}`;
        const dKey = suffix === 1 ? 'sketch_d' : `sketch_d_${suffix}`;
        const sketch = createSampleConstrainedSketch(sketchId, wKey, hKey);
        const feature: GeometryFeature = { id, name: `草圖拉伸 ${suffix}`, type: 'extrude', sketch: sketchId, params: { depth: dKey }, inputs: [] };
        const withSketch: EngineeringDocument = {
          ...doc,
          parameters: { ...doc.parameters, [wKey]: 80, [hKey]: 40, [dKey]: 12 },
          sketches: [...(doc.sketches ?? []), sketch],
        };
        const nextDoc = activeRollbackId ? insertFeatureAt(withSketch, feature, activeRollbackId) : { ...withSketch, features: [...withSketch.features, feature] };
        void commit(nextDoc, undefined, activeRollbackId ? id : null);
        setSelected([id]);
        return;
      }
      const feature: GeometryFeature = type === 'loft'
        ? { id, name: '雙截面放樣', type: 'loft', inputs: [], params: { width1: 36, height1: 24, width2: 20, height2: 14, distance: 26 } }
        : type === 'sweep'
        ? { id, name: '路徑掃掠', type: 'sweep', inputs: [], params: { radius: 4, length: 35, bendLength: 20 } }
        : {
            id,
            name: type === 'box' ? '方體' : type === 'cylinder' ? '圓柱' : '球體',
            type: type as GeometryFeature['type'],
            params: type === 'box' ? { width: 80, height: 40, depth: 12 } : type === 'cylinder' ? { radius: 6, height: 20 } : { radius: 10 },
            inputs: [],
          };
      const nextDoc = activeRollbackId ? insertFeatureAt(doc, feature, activeRollbackId) : { ...doc, features: [...doc.features, feature] };
      void commit(nextDoc, undefined, activeRollbackId ? id : null);
    } else {
      const layer = activeLayer || 'geometry';
      const entity: VectorEntity = type === 'rect' ? { id, type: 'rect', layer, params: { x: 0, y: 0, width: 80, height: 40 } }
        : type === 'circle' ? { id, type: 'circle', layer, params: { x: 20, y: 20, radius: 6 } }
        : type === 'arc' ? { id, type: 'arc', layer, params: { x: 20, y: 20, radius: 15, start: 0, end: 180 } }
        : type === 'spline' ? { id, type: 'spline', layer, params: {}, points: [[0, 0], [20, 25], [50, 5], [75, 25]] }
        : type === 'text' ? { id, type: 'text', layer: 'notes', params: { x: 10, y: 10, size: 5 }, text: 'NOTE' }
        : { id, type: 'line', layer, params: { x1: 0, y1: 0, x2: 80, y2: 40 } };
      void commit({ ...doc, entities: [...doc.entities, entity] });
    }
    setSelected([id]);
  }

  function runCad2DCommit(nextDoc: EngineeringDocument, message = '已更新圖面', selectIds?: string[]) {
    void commit(nextDoc).then(ok => {
      if (!ok) return;
      if (selectIds) setSelected(selectIds);
      setStatus(message);
    });
  }

  function handleCadCommandSubmit() {
    const input = cadCommand.trim();
    if (!input) return;
    setError('');
    try {
      const res = executeCad2DCommand(input, { doc, selectedIds: selected, activeLayer });
      if (!res.handled) {
        setError(res.message || '無法辨識指令');
        return;
      }
      setCadCommand('');
      if (res.undo) { void restoreHistory('undo'); return; }
      if (res.redo) { void restoreHistory('redo'); return; }
      if (res.zoomFit) { setFitSignal(v => v + 1); setStatus(res.message); return; }
      if (res.toggleOsnap !== undefined) {
        setOsnap(prev => ({ ...prev, enabled: res.toggleOsnap === 'toggle' ? !prev.enabled : Boolean(res.toggleOsnap) }));
        setStatus(res.message);
        return;
      }
      if (res.toggleOrtho !== undefined) {
        setOrtho(prev => (res.toggleOrtho === 'toggle' ? !prev : Boolean(res.toggleOrtho)));
        setStatus(res.message);
        return;
      }
      if (res.activateTool) {
        setActiveTool(res.activateTool);
        setStatus(res.message);
      }
      if (res.doc) {
        runCad2DCommit(res.doc, res.message, res.selectIds);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : '指令執行失敗');
    }
  }

  function operation(type: GeometryFeature['type']) {
    const appendOrInsert = (feature: GeometryFeature) => {
      const nextDoc = activeRollbackId ? insertFeatureAt(doc, feature, activeRollbackId) : { ...doc, features: [...doc.features, feature] };
      void commit(nextDoc, undefined, activeRollbackId ? feature.id : null);
      setSelected([feature.id]);
    };

    if ((type === 'fillet' || type === 'chamfer') && selectedEdges.length > 0) {
      const bodyIds = [...new Set(selectedEdges.map(edge => edge.bodyId))];
      if (bodyIds.length !== 1) {
        setError('指定邊操作需選取屬於同一個實體的邊');
        return;
      }
      const id = crypto.randomUUID();
      const targetHints: Record<string, TopologyRef> = {};
      const targets = selectedEdges.map(edge => {
        targetHints[edge.id] = {
          kind: edge.kind,
          id: edge.id,
          originFeature: edge.originFeature,
          geomType: edge.geomType,
          relCenter: edge.relCenter,
          direction: edge.direction,
        };
        return edge.id;
      });
      const feature: GeometryFeature = {
        id,
        name: type === 'fillet' ? `指定邊圓角 (${targets.length})` : `指定邊倒角 (${targets.length})`,
        type,
        inputs: [bodyIds[0]],
        targets,
        targetHints,
        params: { radius: 2 },
      };
      appendOrInsert(feature);
      setSelectedTopology([]);
      return;
    }

    if ((type === 'shell' || type === 'draft') && selectedFaces.length > 0) {
      const bodyIds = [...new Set(selectedFaces.map(face => face.bodyId))];
      if (bodyIds.length !== 1) {
        setError('指定面操作需選取屬於同一個實體的面');
        return;
      }
      const id = crypto.randomUUID();
      const targetHints: Record<string, TopologyRef> = {};
      const targets = selectedFaces.map(face => {
        targetHints[face.id] = {
          kind: face.kind,
          id: face.id,
          originFeature: face.originFeature,
          geomType: face.geomType,
          relCenter: face.relCenter,
          direction: face.direction,
        };
        return face.id;
      });
      const feature: GeometryFeature = type === 'shell'
        ? { id, name: `指定面抽殼 (${targets.length})`, type: 'shell', inputs: [bodyIds[0]], targets, targetHints, direction: 'inward', params: { thickness: 2 } }
        : { id, name: `指定面拔模 (${targets.length})`, type: 'draft', inputs: [bodyIds[0]], targets, targetHints, axis: 'Z', params: { angle: 2 } };
      appendOrInsert(feature);
      setSelectedTopology([]);
      return;
    }

    const inputs = doc.features.filter(f => selected.includes(f.id)).map(f => f.id);
    const required = ['union', 'cut', 'intersect'].includes(type) ? 2 : 1;
    if (inputs.length !== required) { setError(`請選取 ${required} 個特徵`); return; }
    const id = crypto.randomUUID();
    let feature: GeometryFeature;
    if (type === 'shell') {
      feature = { id, name: '抽殼', type, inputs, direction: 'inward', params: { thickness: 2 } };
    } else if (type === 'draft') {
      feature = { id, name: '拔模', type, inputs, axis: 'Z', params: { angle: 2 } };
    } else if (type === 'hole') {
      feature = { id, name: '異型沉頭孔', type, inputs, holeType: 'counterbore', axis: 'Z', params: { x: 0, y: 0, z: 12, diameter: 6, depth: 12, counterboreDiameter: 10, counterboreDepth: 3 } };
    } else if (type === 'rib') {
      feature = { id, name: '加強肋', type, inputs, params: { thickness: 3, length: 30, height: 10, x: 0, y: 0, z: 2 } };
    } else if (type === 'mirror') {
      feature = { id, name: '鏡像', type, inputs, plane: 'YZ', params: { offset: 0 } };
    } else if (type === 'linearArray') {
      feature = { id, name: '線性陣列', type, inputs, params: { countX: 3, spacingX: 25, countY: 1, spacingY: 25 } };
    } else if (type === 'circularArray') {
      feature = { id, name: '環形陣列', type, inputs, axis: 'Z', params: { count: 4, angle: 360, cx: 0, cy: 0, cz: 0 } };
    } else if (type === 'transform') {
      feature = { id, name: '實體變換', type, inputs, params: { tx: 10, ty: 0, tz: 0, rx: 0, ry: 0, rz: 15, scale: 1 } };
    } else {
      feature = { id, name: type, type, inputs, params: type === 'translate' ? { x: 10, y: 0, z: 0 } : ['fillet', 'chamfer'].includes(type) ? { radius: 1 } : {} };
    }
    appendOrInsert(feature);
  }

  async function runStepRoundtrip() {
    if (busy || doc.mode !== '3d' || !effectiveDoc.features.length) return;
    setStepReport(null);
    setBusy(true); setError(''); setStatus('正在執行 STEP 匯出與重匯入驗證…');
    try {
      const report = await client.current.verifyStepRoundtrip(effectiveDoc);
      setStepReport(report);
      setStatus(report.passed ? `STEP 往返驗證通過（體積誤差 ${report.volumeDeltaPct.toFixed(3)}%）` : `STEP 往返驗證發現異常：${report.message}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'STEP 往返驗證失敗');
    } finally {
      setBusy(false);
    }
  }

  function handleSuppressToggle(featureId: string) {
    try {
      const { document: nextDoc, affected } = toggleFeatureSuppression(doc, featureId);
      void commit(nextDoc).then(ok => {
        if (ok) setStatus(`已切換特徵抑制狀態（影響 ${affected.length} 項）`);
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : '無法切換抑制狀態');
    }
  }

  function handleReorderFeature(featureId: string, delta: -1 | 1) {
    const index = doc.features.findIndex(f => f.id === featureId);
    if (index < 0) return;
    const targetIndex = index + delta;
    if (targetIndex < 0 || targetIndex >= doc.features.length) return;
    try {
      const nextDoc = reorderFeature(doc, featureId, targetIndex);
      void commit(nextDoc);
    } catch (e) {
      setError(e instanceof Error ? e.message : '無法調整特徵順序');
    }
  }

  async function handleDeleteSelected3D(featureId: string) {
    try {
      const { document: nextDoc } = removeFeature(doc, featureId, false);
      if (!await confirmAction('確定刪除此特徵？')) return;
      void commit(nextDoc);
    } catch (e) {
      const downstream = downstreamFeatures(doc.features, featureId);
      if (downstream.length > 0) {
        const names = downstream.map(id => doc.features.find(f => f.id === id)?.name ?? id).join('、');
        if (await confirmAction(`此特徵被下游特徵（${names}）依賴。要連同所有下游特徵一併刪除嗎？`)) {
          const { document: nextDoc } = removeFeature(doc, featureId, true);
          void commit(nextDoc);
        } else {
          setError(e instanceof Error ? e.message : '無法刪除仍被依賴的特徵');
        }
      } else {
        setError(e instanceof Error ? e.message : '無法刪除特徵');
      }
    }
  }

  async function exportFile(format: 'step' | 'stl' | 'svg' | 'sheet-svg' | 'pdf' | 'dxf' | 'cut-dxf' | 'json') {
    try {
      const sourceDoc = format === 'step' || format === 'stl' ? effectiveDoc : doc;
      const blob = format === 'pdf' ? await (await import('../core/geometry/pdf')).exportDrawingPdf(doc) : format === 'json' ? new Blob([JSON.stringify(doc, null, 2)], { type: 'application/json' }) : format === 'step' || format === 'stl' ? await client.current.request(sourceDoc, format) as Blob : new Blob([format === 'sheet-svg' ? exportDrawingSheet(doc) : format === 'svg' ? exportVectorSvg(doc) : exportVectorDxf(doc, format === 'cut-dxf')], { type: format === 'svg' || format === 'sheet-svg' ? 'image/svg+xml' : 'application/dxf' });
      download(blob, `${doc.name.replace(/[^\w\u3400-\u9fff.-]/g, '_')}${format === 'cut-dxf' ? '-cut.dxf' : format === 'sheet-svg' ? '-sheet.svg' : '.' + format}`); setStatus('已匯出');
    } catch (e) { setError(e instanceof Error ? e.message : '匯出失敗'); }
  }

  let aiReady = false; try { geometryProvider(settings, doc.mode === '3d' ? 'model3d' : 'drawing2d'); aiReady = true; } catch { /* settings button remains available */ }
  const items = doc.mode === '3d' ? doc.features : doc.entities;
  const [mode3D, setMode3D] = useState<Engineering3DMode>('solid');
  const assemblyEditor = useAssemblyEditor(doc, result);
  const meshEditor = useMeshEditor(doc);
  const alternate3D = doc.mode === '3d' && mode3D !== 'solid' ? mode3D : null;
  const item = items.find(it => selected.includes(it.id));
  const selectedFeature = doc.mode === '3d' && item ? item as GeometryFeature : null;
  const selectedFeatureIndex = selectedFeature ? doc.features.findIndex(f => f.id === selectedFeature.id) : -1;
  const rollbackIndex = activeRollbackId ? doc.features.findIndex(f => f.id === activeRollbackId) : doc.features.length - 1;
  const filteredItems = useMemo(() => {
    const q = featureQuery.trim().toLowerCase();
    if (!q) return items.map((it, index) => ({ it, index }));
    return items
      .map((it, index) => ({ it, index }))
      .filter(({ it }) => ('name' in it ? `${it.name} ${it.type}` : `${it.layer} ${it.type} ${it.blockName ?? ''}`).toLowerCase().includes(q));
  }, [items, featureQuery]);
  const hasLocalSelection = selected.length > 0 || selectedTopology.length > 0;
  const updateItem = (params: Record<string, number | string>) => {
    if (!item) return;
    if (doc.mode === '2d') {
      try { assertEditableEntities(doc, [item.id]); } catch (e) { setError(e instanceof Error ? e.message : '實體所在圖層已鎖定'); return; }
    }
    const next = structuredClone(doc);
    const list = doc.mode === '3d' ? next.features : next.entities;
    const target = list.find(it => it.id === item.id)!;
    target.params = params;
    void commit(next);
  };
  const updateSelectedFeatureFields = (patch: Partial<GeometryFeature>) => {
    if (!selectedFeature) return;
    const next = structuredClone(doc);
    const target = next.features.find(f => f.id === selectedFeature.id);
    if (!target) return;
    Object.assign(target, patch);
    void commit(next);
  };
  const massGrams = result ? computeMassGrams(result.volume, doc.settings.units, doc.settings.density) : 0;
  const matchedMaterial = findMaterial(doc.settings.material);
  const massDisplay = doc.settings.units === 'in'
    ? `${(massGrams / 453.59237).toFixed(doc.settings.precision)} lb (${massGrams.toFixed(1)} g)`
    : massGrams >= 1000
    ? `${(massGrams / 1000).toFixed(doc.settings.precision)} kg (${massGrams.toFixed(1)} g)`
    : `${massGrams.toFixed(doc.settings.precision)} g`;
  const bboxSize = result?.boundingBox
    ? result.boundingBox.max.map((v, i) => v - result.boundingBox!.min[i]) as [number, number, number]
    : null;

  function solidOperationButton(type: 'union' | 'cut' | 'intersect' | 'translate' | 'transform' | 'fillet' | 'chamfer' | 'shell' | 'draft' | 'hole' | 'rib' | 'mirror' | 'linearArray' | 'circularArray') {
    const isEdgeOp = type === 'fillet' || type === 'chamfer';
    const isFaceOp = type === 'shell' || type === 'draft';
    const isBinary = type === 'union' || type === 'cut' || type === 'intersect';
    const canRun = isEdgeOp
      ? (selectedEdges.length > 0 || selected.length === 1)
      : isFaceOp
      ? (selectedFaces.length > 0 || selected.length === 1)
      : selected.length === (isBinary ? 2 : 1);
    const defaultLabels: Record<string, string> = {
      union: '聯集',
      cut: '差集（依樹順序）',
      intersect: '交集',
      translate: '平移',
      transform: '變換 (移/轉/縮)',
      fillet: '全邊圓角',
      chamfer: '全邊倒角',
      shell: '抽殼 (Shell)',
      draft: '拔模 (Draft)',
      hole: '異型孔 (Hole)',
      rib: '加強肋 (Rib)',
      mirror: '鏡像 (Mirror)',
      linearArray: '線性陣列',
      circularArray: '環形陣列',
    };
    const label = isEdgeOp && selectedEdges.length > 0
      ? `${type === 'fillet' ? '指定邊圓角' : '指定邊倒角'} (${selectedEdges.length})`
      : isFaceOp && selectedFaces.length > 0
      ? `${type === 'shell' ? '指定面抽殼' : '指定面拔模'} (${selectedFaces.length})`
      : defaultLabels[type];
    return <ToolButton icon={type === 'translate' ? 'move' : type === 'linearArray' ? 'array' : type === 'circularArray' ? 'circular' : type} key={type} disabled={busy || !!alternate3D || !canRun} onClick={() => operation(type)}>{label}</ToolButton>;
  }

  return <div className="engineering-shell">
    <header className="engineering-header"><strong>AiCAD</strong><span className="engineering-divider"/><input aria-label="專案名稱" disabled={busy} value={doc.name} onChange={e => { setDoc({ ...doc, name: e.target.value }); setDirty(true); }} /><span>{dirty ? '未儲存' : '已就緒'}</span><div className="engineering-header__actions">
      <Button size="sm" disabled={busy} onClick={async () => { if (await confirmDiscard()) { setDoc(emptyEngineeringDocument(doc.mode)); setRollbackFeatureId(null); setStepReport(null); setResult(null); setFailedFeature(null); setUndo([]); setRedo([]); setSavedProject(null); setDirty(false); setSelected([]); setSelectedTopology([]); } }}>新建</Button>
      <Button size="sm" disabled={busy} onClick={() => void listProjects().then(setProjects).catch(() => setError('無法載入專案'))}>開啟</Button><Button size="sm" disabled={busy} onClick={() => void save()}>儲存</Button><Button size="sm" disabled={busy} onClick={async () => { setError(''); setCopyName(doc.name); }}>另存新檔</Button><Button size="sm" disabled={busy} onClick={() => setSettingsOpen(true)}>設定</Button><Button size="sm" disabled={busy} onClick={async () => { if (await confirmDiscard()) onLegacy(); }}>舊圖面</Button>
    </div></header>
    <aside className="engineering-brief"><fieldset disabled={busy} className="engineering-edit-fields">
      <div className="engineering-section"><h2>建立內容</h2><Segmented ariaLabel="生成內容類型" value={doc.mode} options={[{ value: '3d', label: '3D 模型' }, { value: '2d', label: '2D 圖紙' }]} onChange={async mode => { if (mode !== doc.mode && await confirmDiscard()) { setDoc(emptyEngineeringDocument(mode)); setRollbackFeatureId(null); setStepReport(null); setResult(null); setFailedFeature(null); setUndo([]); setRedo([]); setSavedProject(null); setDirty(false); setSelected([]); setSelectedTopology([]); } }} /><Field label="描述你的設計"><textarea rows={5} value={prompt} onChange={e => setPrompt(e.target.value)} placeholder={doc.mode === '3d' ? '80 × 40 × 12 mm 底板，兩個直徑 12 mm 通孔…' : '建立底板正視圖，標註孔位與外形尺寸…'} /></Field><div className="geometry-inline"><Button size="sm" disabled={busy || !aiReady || !prompt.trim()} onClick={() => void generate(false, true)}>精煉提示詞</Button><Button size="sm" variant="primary" disabled={busy || !aiReady || !prompt.trim()} onClick={() => void generate()}>生成{doc.mode === '3d' ? '模型' : '圖紙'}</Button></div>{!aiReady && <p className="field__hint">在設定中啟用文字供應商，再選擇下方模型。</p>}</div>
      <ReferencePanel value={refs} onChange={setRefs} />
      <details className="engineering-section" open><summary>{doc.mode === '3d' ? '建模設定' : '製圖設定'}</summary><EngineeringSettings value={doc.settings} mode={doc.mode} onChange={value => void commit({ ...doc, settings: value })} /></details>
      <details className="engineering-section"><summary>AI 模型分工</summary><GeometryModels settings={settings} onChange={onSettings} /></details>
    </fieldset></aside>
    <main className="engineering-main"><EngineeringToolbar key={doc.mode} mode={doc.mode}
      tabs={doc.mode === '3d' ? [
        { id: 'common', label: '常用' }, { id: 'features', label: '特徵' },
        { id: 'arrange', label: '排列與變換' }, { id: 'view', label: '檢視' }, { id: 'export', label: '匯出' },
      ] : [
        { id: 'common', label: '常用' }, { id: 'draw', label: '繪製' }, { id: 'modify', label: '修改' },
        { id: 'annotate', label: '標註與圖塊' }, { id: 'view', label: '檢視' }, { id: 'export', label: '匯出' },
      ]}
      history={<>
        <ToolButton icon="undo" disabled={!undo.length || busy} onClick={() => restoreHistory('undo')}>復原</ToolButton>
        <ToolButton icon="redo" disabled={!redo.length || busy} onClick={() => restoreHistory('redo')}>重做</ToolButton>
      </>}
      groups={[
        ...(doc.mode === '3d' ? [
          { id: 'create', label: '建立形體', tabs: ['common', 'features'], content: <>
            {([
              ['sketch-extrude', '草圖拉伸', 'extrude'], ['box', '方體', 'box'],
              ['cylinder', '圓柱', 'cylinder'], ['sphere', '球體', 'sphere'],
              ['loft', '放樣', 'loft'], ['sweep', '掃掠', 'sweep'],
            ] as const).map(([type, label, icon]) => <ToolButton key={type} icon={icon} disabled={busy || !!alternate3D} onClick={() => add(type)}>{label}</ToolButton>)}
          </> },
          { id: 'detail', label: '修飾特徵', tabs: ['common', 'features'], content: <>{(['fillet', 'chamfer', 'hole', 'shell', 'draft', 'rib'] as const).map(solidOperationButton)}</> },
          { id: 'boolean', label: '組合實體', tabs: ['features'], content: <>{(['union', 'cut', 'intersect'] as const).map(solidOperationButton)}</> },
          { id: 'arrange', label: '排列與變換', tabs: ['arrange'], content: <>{(['translate', 'transform', 'mirror', 'linearArray', 'circularArray'] as const).map(solidOperationButton)}</> },
          { id: 'selection', label: '選取篩選', tabs: ['common', 'view'], content: <>
            {(['body', 'face', 'edge'] as const).map((mode, i) => <ToolButton key={mode} icon={mode === 'body' ? 'select' : mode} active={selectionMode === mode} disabled={busy || !!alternate3D} onClick={() => setSelectionMode(mode)}>{['選實體', '選面', '選邊'][i]}</ToolButton>)}
          </> },
          { id: 'view', label: '標準視圖', tabs: ['view'], content: <>
            {(['iso', 'front', 'top', 'right'] as const).map((direction, i) => <ToolButton key={direction} icon={direction === 'iso' ? 'box' : direction} disabled={busy} onClick={() => setView(direction)}>{['等角', '正視', '俯視', '右視'][i]}</ToolButton>)}
          </> },
          { id: 'validate', label: '檢查與範例', tabs: ['features', 'export'], content: <>
            <ToolButton icon="check" disabled={busy || !!alternate3D || !result?.bodies.length} onClick={() => void runStepRoundtrip()}>STEP 驗證</ToolButton>
            <ToolButton icon="box" disabled={busy || !!alternate3D} onClick={() => add('demo-housing')}>代表零件</ToolButton>
          </> },
        ] : [
          { id: 'draw', label: '繪製', tabs: ['common', 'draw'], content: <>
            {([
              ['select', '選取', 'select'], ['line', '直線', 'line'], ['rect', '矩形', 'rect'],
              ['circle', '圓', 'circle'], ['arc', '圓弧', 'arc'], ['spline', '樣條', 'spline'], ['text', '文字', 'text'],
            ] as const).map(([tool, label, icon]) => <ToolButton key={tool} icon={icon} active={activeTool === tool} disabled={busy} onClick={() => { setActiveTool(tool); setStatus(`目前工具：${label}`); }}>{label}</ToolButton>)}
          </> },
          { id: 'modify', label: '修改', tabs: ['common', 'modify'], content: <>
            {([
              ['move', '移動', 'move'], ['copy', '複製', 'copy'], ['trim', '修剪', 'trim'], ['extend', '延伸', 'extend'],
              ['mirror', '鏡像', 'mirror'], ['align', '對齊', 'align'], ['matchprop', '性質複製', 'match'],
            ] as const).map(([tool, label, icon]) => <ToolButton key={tool} icon={icon} active={activeTool === tool} disabled={busy} onClick={() => { setActiveTool(tool); setStatus(`互動工具：${label}`); }}>{label}</ToolButton>)}
            <ToolButton icon="erase" disabled={busy || !selected.length} onClick={() => {
              try { runCad2DCommit(eraseEntities(doc, selected), `已刪除 ${selected.length} 個實體`, []); }
              catch (e) { setError(e instanceof Error ? e.message : '刪除失敗'); }
            }}>刪除</ToolButton>
          </> },
          { id: 'dimension', label: '尺寸標註', tabs: ['annotate'], content: <>
            {([
              ['dim-linear', '線性尺寸', 'dimension'], ['dim-aligned', '對齊尺寸', 'dimension'],
              ['dim-radius', '半徑尺寸', 'radius'], ['dim-diameter', '直徑尺寸', 'circle'],
              ['dim-angular', '角度尺寸', 'angle'], ['dim-ordinate', '座標尺寸', 'ortho'],
            ] as const).map(([tool, label, icon]) => <ToolButton key={tool} icon={icon} active={activeTool === tool} disabled={busy} onClick={() => { setActiveTool(tool); setStatus(`標註工具：${label}（點擊幾何鎖點）`); }}>{label}</ToolButton>)}
          </> },
          { id: 'blocks', label: '填充與圖塊', tabs: ['annotate'], content: <>              <ToolButton icon="hatch"
                disabled={busy || !selected.length}
                onClick={async () => {
                  try {
                    const next = createHatchFromSelection(doc, selected, hatchPattern, hatchSpacing, hatchAngle);
                    const added = next.entities[next.entities.length - 1];
                    runCad2DCommit(next, '已建立剖面線填充', added ? [added.id] : undefined);
                  } catch (e) { setError(e instanceof Error ? e.message : '建立剖面線失敗'); }
                }}
              >
                剖面線 (H)
              </ToolButton>
              <ToolButton icon="block"
                disabled={busy || !selected.length}
                onClick={async () => {
                  try {
                    const name = blockName.trim() || `BLK_${(doc.blocks?.length ?? 0) + 1}`;
                    const next = createBlockFromSelection(doc, selected, name);
                    runCad2DCommit(next, `已建立圖塊 ${name}`);
                  } catch (e) { setError(e instanceof Error ? e.message : '建立圖塊失敗'); }
                }}
              >
                建圖塊 (B)
              </ToolButton>
              <ToolButton icon="explode"
                disabled={busy || !selected.some(id => doc.entities.find(e => e.id === id)?.type === 'blockRef')}
                onClick={async () => {
                  try {
                    runCad2DCommit(explodeBlockReferences(doc, selected), '已炸開圖塊參考', []);
                  } catch (e) { setError(e instanceof Error ? e.message : '炸開失敗'); }
                }}
              >
                炸開 (X)
              </ToolButton>
</> },
          { id: 'precision', label: '精準輔助', tabs: ['common', 'draw', 'view'], content: <>
            <ToolButton icon="snap" active={osnap.enabled} disabled={busy} onClick={() => setOsnap(prev => ({ ...prev, enabled: !prev.enabled }))} title="物件鎖點（端點／中點／圓心／象限／交點／垂點）">物件鎖點</ToolButton>
            <ToolButton icon="ortho" active={ortho} disabled={busy} onClick={() => setOrtho(v => !v)} title="正交模式（限制水平／垂直）">正交</ToolButton>
            <ToolButton icon="fit" disabled={busy} onClick={() => setFitSignal(v => v + 1)}>全圖</ToolButton>
          </> },
        ]),
        { id: 'drawing', label: doc.mode === '3d' ? '工程圖' : '關聯圖紙', tabs: doc.mode === '3d' ? ['export'] : doc.drawingSource ? ['export'] : [], content: <>      {doc.mode === '3d' && <ToolButton icon="projection" disabled={busy || !result?.bodies.length} onClick={async () => { if (mutationLock.current || busy) return; mutationLock.current = true; setBusy(true); setError(''); void client.current.request(effectiveDoc, 'projection').then(next => { mutationLock.current = false; return commit({ ...next as EngineeringDocument, id: doc.id }, undefined, null); }).catch(e => { setError(e.message); }).finally(() => { mutationLock.current = false; setBusy(false); }); }}>投影 2D</ToolButton>}
      {doc.mode === '2d' && doc.drawingSource && <ToolButton icon="refresh" disabled={busy} onClick={async () => {
        if (mutationLock.current || busy) return;
        mutationLock.current = true; setBusy(true); setError('');
        void Promise.resolve().then(() => client.current.request(drawingSourceForRefresh(doc), 'projection')).then(async projected => {
          const refreshed = mergeRefreshedDrawing(doc, projected as EngineeringDocument);
          mutationLock.current = false;
          await commit(refreshed.document);
          setStatus(refreshed.orphaned.length ? `已更新圖紙；${refreshed.orphaned.length} 個尺寸的來源已消失，請重新指定` : '已依來源模型更新圖紙與關聯尺寸');
        }).catch(e => setError(e.message)).finally(() => { mutationLock.current = false; setBusy(false); });
      }}>更新關聯圖紙</ToolButton>}
</> },
        { id: 'export', label: '檔案輸出', tabs: ['export'], content: <>{(doc.mode === '3d' ? ['step', 'stl', 'json'] : ['svg', 'sheet-svg', 'pdf', 'dxf', 'cut-dxf', 'json']).map(format => <ToolButton icon="export" key={format} disabled={busy || (format === 'json' ? !items.length && !doc.assembly?.length && !doc.editableMesh : (format === 'step' || format === 'stl') ? !!alternate3D || !result?.bodies.length : !items.length)} onClick={() => void exportFile(format as Parameters<typeof exportFile>[0])}>{format === 'cut-dxf' ? '切割 DXF · 1:1' : format === 'sheet-svg' ? '圖紙 SVG' : format.toUpperCase()}</ToolButton>)}
</> },
      ]}
    />
    {doc.mode === '2d' && <div className="engineering-tools" aria-label="圖紙管理">
      <Select ariaLabel="目前圖紙" disabled={busy} value={doc.drawingSheets?.activeId ?? doc.id} options={drawingSheetList(doc).map(sheet => ({ value: sheet.id, label: sheet.name }))} onChange={id => { setSelected([]); void commit(switchDrawingSheet(doc, id)); }} />
      <Button size="sm" disabled={busy || drawingSheetList(doc).length >= 10} onClick={async () => { const name = await promptValue('新圖紙名稱（複製目前圖紙）', `Sheet ${drawingSheetList(doc).length + 1}`); if (name !== null) { try { void commit(addDrawingSheet(doc, name)); } catch (e) { setError((e as Error).message); } } }}>新增圖紙</Button>
      <Button size="sm" disabled={busy || !doc.drawingSheets?.stored.length} onClick={async () => { if (await confirmAction('刪除目前圖紙？可透過復原還原。')) { setSelected([]); void commit(removeDrawingSheet(doc)); } }}>刪除圖紙</Button>
    </div>}
    {doc.mode === '3d' && <div className="engineering-tools"><Segmented ariaLabel="3D 編輯模式" value={mode3D} options={[{ value: 'solid', label: '實體' }, { value: 'assembly', label: '裝配' }, { value: 'mesh', label: '網格' }]} onChange={setMode3D} /></div>}
    <div className="engineering-stage">
      {execution && <section className="engineering-execution" aria-label="執行進度">
        <header><strong>{execution.title}</strong>{execution.active ? <Button size="sm" onClick={() => controller.current?.abort()}>取消</Button> : <Button size="sm" onClick={() => setExecution(null)}>關閉</Button>}</header>
        {execution.active && <p role="status">處理中，等待目前階段完成…</p>}
        <ol role="log" aria-live="polite">{execution.entries.map((entry, index) => <li key={index}>{entry}</li>)}</ol>
      </section>}
      {doc.mode === '3d' ? (
        alternate3D ? <Engineering3DPreview mode={alternate3D} assembly={assemblyEditor} mesh={meshEditor} doc={doc} view={view} /> : <GeometryViewport result={result} selected={selected} selectedTopology={selectedTopology} selectionMode={selectionMode} onSelect={select} onSelectTopology={selectTopo} upAxis={doc.settings.upAxis} appearance={doc.settings.appearance} showCenterOfMass={showCenterOfMass} view={view} />
      ) : (
        <VectorViewport
          document={doc}
          selected={selected}
          activeTool={activeTool}
          activeLayer={activeLayer}
          osnap={osnap}
          ortho={ortho}
          zoomRequest={fitSignal}
          onSelect={select}
          onCommitDoc={runCad2DCommit}
          onError={setError}
          onToolDone={() => setActiveTool('select')}
        />
      )}
      {!items.length && doc.mode === '3d' && !alternate3D && <div className="engineering-empty"><h1>從設計意圖到精準實體</h1><p>輸入需求由 AI 建立，或使用上方工具開始。</p></div>}
    </div>
      <form
        className="engineering-command"
        onSubmit={e => {
          e.preventDefault();
          if (doc.mode === '2d' && commandMode === 'cad') {
            handleCadCommandSubmit();
          } else {
            void generate(hasLocalSelection);
          }
        }}
      >
        {doc.mode === '2d' && (
          <Segmented
            ariaLabel="指令列模式"
            value={commandMode}
            options={[{ value: 'cad', label: 'CAD' }, { value: 'ai', label: 'AI' }]}
            onChange={setCommandMode}
          />
        )}
        {doc.mode === '2d' && commandMode === 'cad' ? (
          <>
            <input
              aria-label="CAD 快捷指令列"
              value={cadCommand}
              onChange={e => setCadCommand(e.target.value)}
              placeholder="CAD 指令：L 0,0 80,0 · REC 0,0 80 40 · C 40,20 10 · TR/EX/O/M/CO/RO/MI/AR/AL/MA/B/I/X/H/DIM…"
            />
            <Button size="sm" type="submit" disabled={busy || !cadCommand.trim()}>執行</Button>
          </>
        ) : (
          <>
            <input aria-label="AI 修改指令" value={command} onChange={e => setCommand(e.target.value)} placeholder={selectedTopology.length ? `針對已選取的 ${selectedTopology.length} 個面/邊局部修改…` : selected.length ? `修改選取的 ${selected.length} 個項目…` : '修改整份設計…'} />
            <Button size="sm" type="submit" disabled={busy || !aiReady || !command.trim()}>{hasLocalSelection ? '局部修改' : '全面修改'}</Button>
            {busy && controller.current && <Button size="sm" onClick={() => controller.current?.abort()}>取消</Button>}
          </>
        )}
      </form>
      <footer className="engineering-status" role="status">{error || status}<span>{doc.mode.toUpperCase()} · {doc.settings.units} · {items.length} 項目{activeRollbackId ? ` · 回溯至 #${rollbackIndex + 1}/${doc.features.length}` : ''}{doc.mode === '2d' ? ` · 圖層 ${activeLayer} · 工具 ${activeTool.toUpperCase()}${osnap.enabled ? ' · OSNAP' : ''}${ortho ? ' · ORTHO' : ''}` : ''}{selectedTopology.length ? ` · 已選拓撲 ${selectedTopology.length}` : ''}{result ? ` · 體積 ${result.volume.toFixed(doc.settings.precision)} ${doc.settings.units}³ · 質量 ${massDisplay}` : ''}</span></footer>
    </main>
    <aside className="engineering-inspector"><fieldset disabled={busy} className="engineering-edit-fields">
      {(Object.keys(doc.parameters).length > 0 || doc.designTable?.length || alternate3D === 'assembly') ? <DesignTable key={doc.id} doc={doc} commit={commit} /> : null}
      {alternate3D === 'assembly' ? <AssemblyEditor editor={assemblyEditor} doc={doc} analysisDoc={effectiveDoc} commit={commit} measure={pair => client.current.measureAssemblyClearance(effectiveDoc, pair)} measurePath={(pair, slideId, minimum) => client.current.measureAssemblyPath(effectiveDoc, pair, slideId, minimum)} /> : alternate3D === 'mesh' ? <MeshEditor editor={meshEditor} doc={doc} commit={commit} onError={setError} download={download} subdivide={subdivideEditableMesh} importMesh={file => commit(async () => {
        if (file.size > meshGltfLimit) throw new Error('網格檔案超過 32 MiB');
        return { ...doc, editableMesh: await importMeshGltf(await file.arrayBuffer(), doc.settings) };
      })} /> : <><h2>{doc.mode === '3d' ? '特徵樹' : '圖層與實體'}</h2>
      <div className="engineering-tree-search">
        <input
          aria-label="搜尋特徵或實體"
          value={featureQuery}
          onChange={e => setFeatureQuery(e.target.value)}
          placeholder={doc.mode === '3d' ? '搜尋特徵名稱或類型…' : '搜尋圖層或實體…'}
        />
      </div>
      {doc.mode === '3d' && doc.features.length > 1 && (
        <div className="engineering-rollback" aria-label="特徵歷史回溯">
          <div className="engineering-rollback__head">
            <span>歷史回溯：{activeRollbackId ? `#${rollbackIndex + 1} / ${doc.features.length}` : `最新 (${doc.features.length})`}</span>
            {activeRollbackId && <Button size="sm" onClick={() => setRollbackFeatureId(null)}>回到最新</Button>}
          </div>
          <input
            type="range"
            aria-label="回溯滑桿"
            min={1}
            max={doc.features.length}
            value={Math.max(1, rollbackIndex + 1)}
            onChange={e => {
              const idx = Number(e.target.value) - 1;
              if (idx >= doc.features.length - 1) setRollbackFeatureId(null);
              else if (doc.features[idx]) setRollbackFeatureId(doc.features[idx].id);
            }}
          />
        </div>
      )}
      {failedFeature && <div className="engineering-diagnostic" role="alert">
        <strong>重建失敗{failedFeature.featureName ? `：${failedFeature.featureName}` : ''}（已保留上次有效幾何）</strong>
        <p>{failedFeature.message}</p>
        {failedFeature.diagnostics.filter(d => d.status !== 'ok').map((d, idx) => <p key={`${d.featureId}-${idx}`}>[{d.featureName}] {d.message}</p>)}
        <Button size="sm" onClick={async () => { setFailedFeature(null); setError(''); }}>清除診斷</Button>
      </div>}
      <div className="engineering-tree">{filteredItems.map(({ it, index }) => {
        const isSuppressed = 'suppressed' in it && Boolean(it.suppressed);
        const isFailed = failedFeature?.featureId === it.id;
        const isAfterRollback = doc.mode === '3d' && Boolean(activeRollbackId) && index > rollbackIndex;
        const isRollbackMarker = doc.mode === '3d' && activeRollbackId === it.id;
        const entLocked = doc.mode === '2d' && isEntityLocked(doc, it as VectorEntity);
        const dimComputed = doc.mode === '2d' && (it as VectorEntity).type === 'dimension'
          ? computeDimensionGeometry(it as VectorEntity, doc)
          : null;
        const classes = [
          selected.includes(it.id) ? 'is-selected' : '',
          isSuppressed ? 'is-suppressed' : '',
          isAfterRollback ? 'is-rolled-back' : '',
          isFailed ? 'is-failed' : '',
        ].filter(Boolean).join(' ');
        return <button key={it.id} className={classes} onClick={e => select(it.id, e.ctrlKey || e.metaKey)}>
          <span>{String(index + 1).padStart(2, '0')}</span>
          {'name' in it ? it.name : `${it.layer} / ${it.type}${dimComputed ? ` (${dimComputed.label})` : (it as VectorEntity).blockName ? ` [${(it as VectorEntity).blockName}]` : ''}`}
          {isRollbackMarker && <em className="engineering-tree__badge engineering-tree__badge--rollback">回溯點</em>}
          {isSuppressed && <em className="engineering-tree__badge">已抑制</em>}
          {isFailed && <em className="engineering-tree__badge engineering-tree__badge--error">失敗</em>}
          {entLocked && <em className="engineering-tree__badge">鎖定</em>}
        </button>;
      })}</div>
      {doc.mode === '3d' && result && (
        <details className="engineering-section" open>
          <summary>物理屬性與 STEP 驗證</summary>
          <div className="engineering-metrics">
            <div><span>材質</span><strong>{doc.settings.material} ({doc.settings.density} g/cm³)</strong></div>
            {matchedMaterial && <div><span>機械性質</span><strong>E={matchedMaterial.youngsModulusGPa} GPa · σy={matchedMaterial.yieldStrengthMPa} MPa</strong></div>}
            <div><span>體積</span><strong>{result.volume.toFixed(doc.settings.precision)} {doc.settings.units}³</strong></div>
            <div><span>表面積</span><strong>{(result.surfaceArea ?? 0).toFixed(doc.settings.precision)} {doc.settings.units}²</strong></div>
            <div><span>精確質量</span><strong>{massDisplay}</strong></div>
            {result.centerOfMass && (
              <div>
                <span>重心 CG</span>
                <strong>({result.centerOfMass.map(v => v.toFixed(doc.settings.precision)).join(', ')})</strong>
              </div>
            )}
            {bboxSize && (
              <div>
                <span>包圍盒</span>
                <strong>{bboxSize.map(v => v.toFixed(doc.settings.precision)).join(' × ')} {doc.settings.units}</strong>
              </div>
            )}
            {result.cosmeticThreads && result.cosmeticThreads.length > 0 && (
              <div>
                <span>裝飾螺紋</span>
                <strong>{result.cosmeticThreads.map(t => `${t.spec} (深${t.depth})`).join('、')}</strong>
              </div>
            )}
          </div>
          <div className="engineering-feature-actions">
            <Button size="sm" onClick={() => setShowCenterOfMass(v => !v)}>{showCenterOfMass ? '隱藏重心標記' : '顯示重心標記'}</Button>
            <Button size="sm" disabled={busy || !result.bodies.length} onClick={() => void runStepRoundtrip()}>STEP 往返驗證</Button>
          </div>
          {stepReport && (
            <div className={`engineering-step-report${stepReport.passed ? ' is-valid' : ' is-invalid'}`} role="status">
              <strong>{stepReport.passed ? 'STEP 往返驗證通過' : 'STEP 往返驗證異常'}</strong>
              <div>重匯入實體 {stepReport.importedSolids} 個 · 面 {stepReport.importedFaces} · 邊 {stepReport.importedEdges}</div>
              <div>體積誤差 {stepReport.volumeDeltaPct.toFixed(4)}% · 表面積誤差 {stepReport.areaDeltaPct.toFixed(4)}%</div>
              <div>重心偏移 {stepReport.cgDelta.toFixed(4)} {doc.settings.units}</div>
              <div>{stepReport.message}</div>
            </div>
          )}
        </details>
      )}
      {doc.mode === '2d' && (
        <LayerPanel
          document={doc}
          activeLayer={activeLayer}
          onActiveLayer={setActiveLayer}
          onChangeDoc={(next, msg) => runCad2DCommit(next, msg)}
          onError={setError}
        />
      )}
      {doc.mode === '2d' && (
        <details className="engineering-section">
          <summary>圖塊與剖面線設定</summary>
          <Field label="圖塊名稱">
            <input value={blockName} onChange={e => setBlockName(e.target.value)} placeholder="PART_BLK" />
          </Field>
          <div className="geometry-inline">
            <Button
              size="sm"
              disabled={!selected.length}
              onClick={async () => {
                try {
                  const next = createBlockFromSelection(doc, selected, blockName.trim() || 'BLK_1');
                  runCad2DCommit(next, `已建立圖塊 ${blockName.trim() || 'BLK_1'}`);
                } catch (e) { setError(e instanceof Error ? e.message : '建立圖塊失敗'); }
              }}
            >
              選取轉圖塊
            </Button>
            <Button
              size="sm"
              disabled={!(doc.blocks?.length)}
              onClick={async () => {
                const targetDef = doc.blocks?.find(b => b.name === blockName) ?? doc.blocks?.[0];
                const targetName = targetDef?.name;
                if (!targetName) return;
                try {
                  const next = insertBlockInstance(doc, targetName, offset.x, offset.y, 1, 0, activeLayer);
                  const inserted = next.entities[next.entities.length - 1];
                  runCad2DCommit(next, `已插入圖塊 ${targetName}`, inserted ? [inserted.id] : undefined);
                } catch (e) { setError(e instanceof Error ? e.message : '插入圖塊失敗'); }
              }}
            >
              插入圖塊
            </Button>
            <Button
              size="sm"
              disabled={!selected.some(id => doc.entities.find(e => e.id === id)?.type === 'blockRef')}
              onClick={async () => {
                try {
                  runCad2DCommit(explodeBlockReferences(doc, selected), '已炸開圖塊', []);
                } catch (e) { setError(e instanceof Error ? e.message : '炸開失敗'); }
              }}
            >
              炸開圖塊
            </Button>
          </div>
          {doc.blocks && doc.blocks.length > 0 && (
            <div className="cad-block-chips">
              {doc.blocks.map(blk => (
                <button key={blk.name} type="button" className={`cad-block-chip${blockName === blk.name ? ' is-active' : ''}`} onClick={() => setBlockName(blk.name)}>
                  {blk.name} ({blk.entities.length})
                </button>
              ))}
            </div>
          )}
          <Field label="剖面線樣式">
            <select value={hatchPattern} onChange={e => setHatchPattern(e.target.value as HatchPattern)}>
              <option value="ansi31">ANSI31 斜線</option>
              <option value="cross">交叉網格</option>
              <option value="horizontal">水平線</option>
              <option value="solid">實心填充</option>
            </select>
          </Field>
          <div className="geometry-inline">
            <Field label="間距">
              <input type="number" value={hatchSpacing} min={1} step={1} onChange={e => setHatchSpacing(Math.max(1, Number(e.target.value) || 4))} />
            </Field>
            <Field label="角度(°)">
              <input type="number" value={hatchAngle} step={15} onChange={e => setHatchAngle(Number(e.target.value) || 0)} />
            </Field>
          </div>
          <Button
            size="sm"
            disabled={!selected.length}
            onClick={async () => {
              try {
                const next = createHatchFromSelection(doc, selected, hatchPattern, hatchSpacing, hatchAngle);
                const added = next.entities[next.entities.length - 1];
                runCad2DCommit(next, '已建立剖面線', added ? [added.id] : undefined);
              } catch (e) { setError(e instanceof Error ? e.message : '建立剖面線失敗'); }
            }}
          >
            對選取輪廓建立剖面線
          </Button>
        </details>
      )}
      {doc.mode === '2d' && selected.length === 1 && doc.entities.find(entity => entity.id === selected[0])?.dimension && <form key={JSON.stringify(doc.entities.find(entity => entity.id === selected[0])?.dimension)} className="engineering-section" onSubmit={event => {
        event.preventDefault();
        try {
          assertEditableEntities(doc, selected);
          const fields = new FormData(event.currentTarget);
          const optionalNumber = (key: string) => fields.get(key) === '' ? undefined : Number(fields.get(key));
          runCad2DCommit({ ...doc, entities: doc.entities.map(entity => entity.id === selected[0] && entity.dimension ? { ...entity, dimension: { ...entity.dimension, tolerancePlus: optionalNumber('plus'), toleranceMinus: optionalNumber('minus'), toleranceDisplay: fields.get('display') === 'limits' ? 'limits' as const : 'deviation' as const, fit: String(fields.get('fit') || '') || undefined } } : entity) }, '已更新尺寸公差與配合');
        } catch (error) { setError(error instanceof Error ? error.message : '尺寸更新失敗'); }
      }}>
        <h3>尺寸公差與配合</h3>
        <Field label="公差顯示"><select name="display" defaultValue={doc.entities.find(entity => entity.id === selected[0])!.dimension!.toleranceDisplay ?? 'deviation'}><option value="deviation">偏差值</option><option value="limits">極限尺寸</option></select></Field>
        <Field label="上公差 (+)"><input name="plus" type="number" min={0} step="any" defaultValue={doc.entities.find(entity => entity.id === selected[0])!.dimension!.tolerancePlus ?? ''}/></Field>
        <Field label="下公差 (−)"><input name="minus" type="number" min={0} step="any" defaultValue={doc.entities.find(entity => entity.id === selected[0])!.dimension!.toleranceMinus ?? ''}/></Field>
        <Field label="配合代號"><input name="fit" maxLength={30} placeholder="H7/g6" defaultValue={doc.entities.find(entity => entity.id === selected[0])!.dimension!.fit ?? ''}/></Field>
        <Button type="submit" size="sm">套用尺寸公差</Button>
      </form>}
      {item && <div className="engineering-section"><h3>參數</h3>
        {Object.entries(item.params).map(([key, value]) => <Field key={`${item.id}-${key}-${value}`} label={key}><input defaultValue={String(value)} onBlur={e => { if (e.target.value !== String(value)) updateItem({ ...item.params, [key]: Number.isFinite(Number(e.target.value)) && e.target.value.trim() ? Number(e.target.value) : e.target.value }); }} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }} /></Field>)}
        {selectedFeature?.type === 'hole' && (
          <>
            <Field label="孔型">
              <select value={selectedFeature.holeType ?? 'simple'} onChange={e => updateSelectedFeatureFields({ holeType: e.target.value as GeometryFeature['holeType'] })}>
                <option value="simple">一般鑽孔 (simple)</option>
                <option value="counterbore">沉頭孔 (counterbore)</option>
                <option value="countersink">鍃孔 (countersink)</option>
                <option value="tapped">攻牙孔 (tapped)</option>
              </select>
            </Field>
            <Field label="螺紋規格 (選填)">
              <input value={selectedFeature.threadSpec ?? ''} placeholder="例：M4 / M6" onChange={e => updateSelectedFeatureFields({ threadSpec: e.target.value })} />
            </Field>
          </>
        )}
        {selectedFeature?.type === 'shell' && (
          <Field label="抽殼方向">
            <select value={selectedFeature.direction ?? 'inward'} onChange={e => updateSelectedFeatureFields({ direction: e.target.value as 'inward' | 'outward' })}>
              <option value="inward">向內 (inward)</option>
              <option value="outward">向外 (outward)</option>
            </select>
          </Field>
        )}
        {(selectedFeature?.type === 'hole' || selectedFeature?.type === 'draft' || selectedFeature?.type === 'circularArray') && (
          <Field label="軸向 (axis)">
            <select value={selectedFeature.axis ?? 'Z'} onChange={e => updateSelectedFeatureFields({ axis: e.target.value as 'X' | 'Y' | 'Z' })}>
              <option value="Z">Z 軸</option>
              <option value="Y">Y 軸</option>
              <option value="X">X 軸</option>
            </select>
          </Field>
        )}
        {selectedFeature?.type === 'mirror' && (
          <Field label="鏡像平面">
            <select value={selectedFeature.plane ?? 'YZ'} onChange={e => updateSelectedFeatureFields({ plane: e.target.value as 'XY' | 'XZ' | 'YZ' })}>
              <option value="YZ">YZ 平面</option>
              <option value="XZ">XZ 平面</option>
              <option value="XY">XY 平面</option>
            </select>
          </Field>
        )}
        {selectedFeature && (() => {
          const up = upstreamFeatures(doc.features, selectedFeature.id);
          const down = downstreamFeatures(doc.features, selectedFeature.id);
          return <div className="engineering-deps">
          {selectedFeature.sketch && <div>綁定草圖：{selectedFeature.sketch}</div>}
          {selectedFeature.targets?.length ? <div>持久邊目標：{selectedFeature.targets.length} 條邊</div> : null}
          <div>上游依賴：{up.length ? up.map(id => doc.features.find(f => f.id === id)?.name ?? id).join('、') : '無'}</div>
          <div>下游相依：{down.length ? down.map(id => doc.features.find(f => f.id === id)?.name ?? id).join('、') : '無'}</div>
        </div>;
        })()}
        {selectedFeature ? <div className="engineering-feature-actions">
          <Button size="sm" disabled={busy} onClick={() => setRollbackFeatureId(activeRollbackId === selectedFeature.id ? null : selectedFeature.id)}>
            {activeRollbackId === selectedFeature.id ? '取消回溯' : '回溯至此'}
          </Button>
          <Button size="sm" disabled={busy} onClick={() => handleSuppressToggle(selectedFeature.id)}>{selectedFeature.suppressed ? '恢復特徵' : '抑制特徵'}</Button>
          <Button size="sm" disabled={busy || selectedFeatureIndex <= 0} onClick={() => handleReorderFeature(selectedFeature.id, -1)}>上移</Button>
          <Button size="sm" disabled={busy || selectedFeatureIndex < 0 || selectedFeatureIndex >= doc.features.length - 1} onClick={() => handleReorderFeature(selectedFeature.id, 1)}>下移</Button>
          <Button size="sm" disabled={busy} onClick={() => handleDeleteSelected3D(selectedFeature.id)}>刪除選取</Button>
        </div> : <Button size="sm" disabled={busy} onClick={async () => { try { runCad2DCommit(eraseEntities(doc, selected), `已刪除 ${selected.length} 個實體`, []); } catch (e) { setError(e instanceof Error ? e.message : '無法刪除（可能位於鎖定圖層）'); } }}>刪除選取</Button>}
      </div>}
      {doc.mode === '3d' && result && result.bodies.length > 0 && <details className="engineering-section" open={selectionMode !== 'body' || selectedTopology.length > 0}>
        <summary>面與邊拓撲（{result.bodies.reduce((sum, b) => sum + b.topology.faces.length, 0)} 面 / {result.bodies.reduce((sum, b) => sum + b.topology.edges.length, 0)} 邊）</summary>
        {selectedTopologyDescriptors.length > 0 && <div className="engineering-selection-pills">
          {selectedTopologyDescriptors.map(desc => <span className="engineering-pill" key={desc.id}>{formatTopoLabel(desc)}</span>)}
          <Button size="sm" onClick={() => setSelectedTopology([])}>清除選取</Button>
        </div>}
        <div className="engineering-topo-list">
          {result.bodies.flatMap(body => (selectionMode === 'face' ? body.topology.faces : body.topology.edges)).map(desc => (
            <button
              key={desc.id}
              type="button"
              className={`engineering-topo-item${selectedTopology.includes(desc.id) ? ' is-selected' : ''}`}
              onClick={e => selectTopo(desc, e.ctrlKey || e.metaKey || e.shiftKey || true)}
            >
              <span>{formatTopoLabel(desc)}</span>
              <span>{desc.size.toFixed(1)}</span>
            </button>
          ))}
        </div>
      </details>}
      {doc.mode === '2d' && selected.length > 0 && (
        <div className="engineering-section">
          <h3>選取實體操作</h3>
          {(['x', 'y', 'count'] as const).map(key => (
            <Field key={key} label={key === 'count' ? '線性陣列份數' : `${key.toUpperCase()} 位移（${doc.settings.units}）`}>
              <input type="number" value={offset[key]} onChange={e => setOffset({ ...offset, [key]: Number(e.target.value) })} />
            </Field>
          ))}
          <div className="geometry-inline">
            <Button size="sm" onClick={async () => { try { runCad2DCommit(moveVectors(doc, selected, offset.x, offset.y), `已移動 ${selected.length} 個實體`); } catch (e) { setError((e as Error).message); } }}>移動</Button>
            <Button size="sm" onClick={async () => { try { runCad2DCommit(copyEntities(doc, selected, offset.x, offset.y), `已複製 ${selected.length} 個實體`); } catch (e) { setError((e as Error).message); } }}>複製</Button>
            <Button size="sm" onClick={async () => { try { runCad2DCommit(arrayVectors(doc, selected, offset.count, offset.x, offset.y), '已建立線性陣列'); } catch (e) { setError((e as Error).message); } }}>線性陣列</Button>
          </div>
          <Field label="選取實體圖層">
            <select
              value={doc.entities.find(entity => selected.includes(entity.id))?.layer ?? 'geometry'}
              onChange={e => {
                const layer = e.target.value;
                try {
                  assertEditableEntities(doc, selected);
                  runCad2DCommit({ ...doc, entities: doc.entities.map(entity => selected.includes(entity.id) ? { ...entity, layer } : entity) }, `已變更圖層為 ${layer}`);
                } catch (err) { setError(err instanceof Error ? err.message : '無法變更圖層'); }
              }}
            >
              {getDocumentLayers(doc).map(l => <option key={l.name} value={l.name}>{l.name}{l.locked ? ' (鎖定)' : ''}</option>)}
            </select>
          </Field>
          <Field label="快速建立關聯尺寸">
            <div className="geometry-inline">
              <select aria-label="整組尺寸軸向" value={dimAxis} onChange={e => setDimAxis(e.target.value as 'x' | 'y')}><option value="x">X 軸</option><option value="y">Y 軸</option></select>
              <input type="number" aria-label="尺寸偏移距離" value={dimOffset} onChange={e => setDimOffset(Number(e.target.value) || 10)} style={{ width: '4.5rem' }} />
              {([
                ['linear', '線性'],
                ['aligned', '對齊'],
                ['diameter', '直徑'],
                ['radius', '半徑'],
                ['angular', '角度'],
                ['ordinate', '座標'],
              ] as Array<[DimensionKind, string]>).map(([kind, label]) => (
                <Button
                  key={kind}
                  size="sm"
                  onClick={async () => {
                    try {
                      const dim = placeDimensionWithoutLabelOverlap(doc, createDimensionFromSelection(doc, selected, kind, dimOffset, dimAxis));
                      runCad2DCommit({ ...doc, entities: [...doc.entities, dim] }, `已建立${label}關聯尺寸`, [dim.id]);
                    } catch (err) { setError(err instanceof Error ? err.message : '無法建立尺寸'); }
                  }}
                >
                  {label}
                </Button>
              ))}
              {([['baseline', '並列尺寸'], ['chain', '連續尺寸'], ['ordinate', '座標尺寸組']] as const).map(([scheme, label]) => <Button key={scheme} size="sm" onClick={async () => {
                try {
                  const dimensions = createDimensionScheme(doc, selected, scheme, dimAxis, dimOffset);
                  runCad2DCommit({ ...doc, entities: [...doc.entities, ...dimensions] }, `已建立${label}`, dimensions.map(d => d.id));
                } catch (err) { setError(err instanceof Error ? err.message : '無法建立尺寸組'); }
              }}>{label}</Button>)}
            </div>
          </Field>
          <Field label="實體線型覆蓋（ByLayer 或指定）">
            <select
              value={doc.entities.find(entity => selected.includes(entity.id))?.lineType ?? ''}
              onChange={e => {
                const lineType = (e.target.value || undefined) as VectorLineType | undefined;
                try {
                  assertEditableEntities(doc, selected);
                  runCad2DCommit({ ...doc, entities: doc.entities.map(entity => selected.includes(entity.id) ? { ...entity, lineType } : entity) }, '已更新實體線型');
                } catch (err) { setError(err instanceof Error ? err.message : '更新失敗'); }
              }}
            >
              <option value="">依圖層 (ByLayer)</option>
              <option value="continuous">實線</option>
              <option value="hidden">隱藏線</option>
              <option value="dashed">虛線</option>
              <option value="center">中心線</option>
            </select>
          </Field>
        </div>
      )}
      {doc.mode === '2d' && selected.length > 0 && <div className="engineering-section"><Field label={`輪廓偏移距離（${doc.settings.units}）`}><input type="number" value={offsetDistance} onChange={e => setOffsetDistance(Number(e.target.value))} /></Field><p>正值向直線左側偏移，或擴大圓與矩形。</p><Button size="sm" onClick={async () => { try { assertEditableEntities(doc, selected); const copies = doc.entities.filter(entity => selected.includes(entity.id)).map(entity => ({ ...offsetVector(entity, doc, offsetDistance), id: crypto.randomUUID() })); runCad2DCommit({ ...doc, entities: [...doc.entities, ...copies] }, '已建立偏移副本'); } catch (e) { setError(e instanceof Error ? e.message : '偏移失敗'); } }}>建立偏移副本</Button></div>}
      {doc.mode === '2d' && selected.length > 0 && (
        <details className="engineering-section">
          <summary>矩形／環形陣列</summary>
          <div className="geometry-inline">
            <Field label="欄"><input type="number" min={1} value={arrayGrid.cols} onChange={e => setArrayGrid({ ...arrayGrid, cols: Number(e.target.value) || 1 })} /></Field>
            <Field label="列"><input type="number" min={1} value={arrayGrid.rows} onChange={e => setArrayGrid({ ...arrayGrid, rows: Number(e.target.value) || 1 })} /></Field>
          </div>
          <div className="geometry-inline">
            <Field label="X間距"><input type="number" value={arrayGrid.dx} onChange={e => setArrayGrid({ ...arrayGrid, dx: Number(e.target.value) })} /></Field>
            <Field label="Y間距"><input type="number" value={arrayGrid.dy} onChange={e => setArrayGrid({ ...arrayGrid, dy: Number(e.target.value) })} /></Field>
          </div>
          <Button size="sm" onClick={async () => { try { runCad2DCommit(rectangularArrayEntities(doc, selected, arrayGrid.cols, arrayGrid.rows, arrayGrid.dx, arrayGrid.dy), '已建立矩形陣列'); } catch (e) { setError(e instanceof Error ? e.message : '陣列失敗'); } }}>建立矩形陣列</Button>
          <div className="geometry-inline">
            <Field label="份數"><input type="number" min={2} value={polarArray.count} onChange={e => setPolarArray({ ...polarArray, count: Number(e.target.value) || 2 })} /></Field>
            <Field label="角度"><input type="number" value={polarArray.angle} onChange={e => setPolarArray({ ...polarArray, angle: Number(e.target.value) })} /></Field>
          </div>
          <div className="geometry-inline">
            <Field label="中心X"><input type="number" value={polarArray.cx} onChange={e => setPolarArray({ ...polarArray, cx: Number(e.target.value) })} /></Field>
            <Field label="中心Y"><input type="number" value={polarArray.cy} onChange={e => setPolarArray({ ...polarArray, cy: Number(e.target.value) })} /></Field>
          </div>
          <Button size="sm" onClick={async () => { try { runCad2DCommit(polarArrayEntities(doc, selected, polarArray.cx, polarArray.cy, polarArray.count, polarArray.angle), '已建立環形陣列'); } catch (e) { setError(e instanceof Error ? e.message : '環形陣列失敗'); } }}>建立環形陣列</Button>
        </details>
      )}
      {doc.mode === '2d' && selected.length > 0 && <details className="engineering-section"><summary>旋轉與鏡射</summary>{(['x', 'y', 'angle'] as const).map(key => <Field key={key} label={key === 'angle' ? '逆時針角度（°）' : `基準 ${key.toUpperCase()}（${doc.settings.units}）`}><input type="number" value={transform[key]} onChange={e => setTransform({ ...transform, [key]: Number(e.target.value) })} /></Field>)}<p>旋轉矩形會轉為四條直線。</p>{(['rotate', 'mirrorX', 'mirrorY'] as const).map((op, index) => <Button key={op} size="sm" onClick={async () => { try { runCad2DCommit(transformVectors(doc, selected, op, transform.x, transform.y, transform.angle), '已完成變換'); } catch (e) { setError(e instanceof Error ? e.message : '轉換失敗'); } }}>{['旋轉', '沿水平基準鏡射', '沿垂直基準鏡射'][index]}</Button>)}</details>}
      {doc.mode === '2d' && <details className="engineering-section"><summary>製造註記</summary>
        <form onSubmit={e => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          try {
            const next = addManufacturingNote(doc, { id: crypto.randomUUID(), kind: String(data.get('kind')) as ManufacturingNote['kind'], value: String(data.get('value')), datum: String(data.get('datum') || '').trim(), characteristic: String(data.get('characteristic')) as ManufacturingNote['characteristic'], modifier: (String(data.get('modifier') || '') || undefined) as ManufacturingNote['modifier'], x: Number(data.get('x')), y: Number(data.get('y')), targetX: Number(data.get('tx')), targetY: Number(data.get('ty')) });
            void commit(next);
          } catch (error) { setError(error instanceof Error ? error.message : '註記建立失敗'); }
        }}>
          <Field label="製造註記類型"><select name="kind" value={manufacturingKind} onChange={e => setManufacturingKind(e.target.value as ManufacturingNote['kind'])}><option value="general">技術要求</option><option value="datum">基準</option><option value="gdt">幾何公差 GD&T</option><option value="roughness">表面粗糙度 Ra</option><option value="weld">焊接</option><option value="hole">孔註記</option></select></Field>
          {manufacturingKind === 'gdt' && <>
            <Field label="幾何公差特性"><select name="characteristic">{Object.entries(gdtCharacteristics).map(([key, value]) => <option key={key} value={key}>{value.symbol} {value.label}</option>)}</select></Field>
            <Field label="幾何公差材料條件"><select name="modifier"><option value="">不指定</option><option value="MMC">最大實體 MMC</option><option value="LMC">最小實體 LMC</option></select></Field>
          </>}
          <Field label="註記內容"><input name="value" required maxLength={200}/></Field><Field label="基準參照"><input name="datum" maxLength={20}/></Field>
          {(['x', 'y', 'tx', 'ty'] as const).map(key => <Field key={key} label={`${key.startsWith('t') ? '引線目標' : '註記'} ${key.endsWith('x') ? 'X' : 'Y'}`}><input name={key} type="number" defaultValue={key === 'y' ? -10 : 0}/></Field>)}
          <Button type="submit" size="sm">加入製造註記</Button>
        </form>
      </details>}
      {doc.mode === '2d' && <details className="engineering-section"><summary>修訂紀錄（{doc.revisions?.length ?? 0}/6）</summary>
        {(doc.revisions ?? []).map((row, index) => <form className="engineering-section" key={JSON.stringify([index, row])} aria-label={`編輯修訂 ${row.revision}`} onSubmit={event => {
          event.preventDefault(); const data = new FormData(event.currentTarget);
          const replacement = { revision: String(data.get('revision')).trim(), date: String(data.get('date')), description: String(data.get('description')).trim(), approvedBy: String(data.get('approvedBy')).trim() };
          void commit({ ...doc, revisions: doc.revisions!.map((item, i) => i === index ? replacement : item) });
        }}>
          <Field label="修訂版次"><input name="revision" required maxLength={12} defaultValue={row.revision}/></Field>
          <Field label="修訂日期"><input name="date" type="date" required defaultValue={row.date}/></Field>
          <Field label="修訂說明"><input name="description" required maxLength={80} defaultValue={row.description}/></Field>
          <Field label="簽核人"><input name="approvedBy" maxLength={20} defaultValue={row.approvedBy}/></Field>
          <Button type="submit" size="sm" disabled={busy}>儲存修訂 {row.revision}</Button>
          <Button type="button" size="sm" disabled={busy} onClick={() => void commit({ ...doc, revisions: doc.revisions!.filter((_, i) => i !== index) })}>刪除修訂 {row.revision}</Button>
        </form>)}
        <form onSubmit={e => { e.preventDefault(); const form = e.currentTarget; const data = new FormData(form); void commit({ ...doc, revisions: [...(doc.revisions ?? []), { revision: String(data.get('revision')).trim(), date: String(data.get('date')), description: String(data.get('description')).trim(), approvedBy: String(data.get('approvedBy')).trim() }] }); }}>
          <Field label="修訂版次"><input name="revision" required maxLength={12}/></Field><Field label="修訂日期"><input name="date" type="date" required/></Field><Field label="修訂說明"><input name="description" required maxLength={80}/></Field><Field label="簽核人"><input name="approvedBy" maxLength={20}/></Field><Button type="submit" size="sm" disabled={(doc.revisions?.length ?? 0) >= 6}>加入修訂紀錄</Button>
        </form>
      </details>}
      {doc.drawingSource && <details className="engineering-section"><summary>製造圖紙視圖</summary>
        <Field label="切線顯示"><Select ariaLabel="切線顯示" value={doc.settings.tangentEdges ?? 'solid'} options={[{ value: 'solid', label: '細實線' }, { value: 'dashed', label: '虛線' }, { value: 'hidden', label: '隱藏' }]} onChange={value => void commit({ ...doc, settings: { ...doc.settings, tangentEdges: value as 'solid' | 'dashed' | 'hidden' } })}/></Field>
        {(['front', 'top', 'right', 'isometric', 'auxiliary'] as const).map((view, index) => <Field key={view} label={`${['主視圖', '俯視圖', '右視圖', '等角視圖', '輔助視圖'][index]}倍率`}><input type="number" min={0.01} max={100} step={0.1} defaultValue={doc.drawingViews?.scales?.[view] ?? 1} onBlur={e => void commit({ ...doc, drawingViews: { ...doc.drawingViews, scales: { ...doc.drawingViews?.scales, [view]: Number(e.target.value) } } })}/></Field>)}
        <label><input type="checkbox" checked={!!doc.drawingViews?.isometric} onChange={e => void commit({ ...doc, drawingViews: { ...doc.drawingViews, isometric: e.target.checked } })}/>等角視圖</label>
        <label><input type="checkbox" checked={!!doc.drawingViews?.auxiliary} onChange={e => void commit({ ...doc, drawingViews: { ...doc.drawingViews, auxiliary: e.target.checked ? { direction: [1, -1, 0] } : undefined } })}/>輔助視圖</label>
        {doc.drawingViews?.auxiliary && ([0, 1, 2] as const).map(index => <Field key={index} label={`輔助投影方向 ${['X', 'Y', 'Z'][index]}`}><input type="number" defaultValue={doc.drawingViews!.auxiliary!.direction[index]} onBlur={e => { const direction = [...doc.drawingViews!.auxiliary!.direction] as [number, number, number]; direction[index] = Number(e.target.value); void commit({ ...doc, drawingViews: { ...doc.drawingViews, auxiliary: { direction } } }); }}/></Field>)}
        <label><input type="checkbox" checked={!!doc.drawingViews?.section} onChange={e => void commit({ ...doc, drawingViews: { ...doc.drawingViews, section: e.target.checked ? { fraction: 0.5 } : undefined } })}/>剖視 A-A</label>
        {doc.drawingViews?.section && <>
          <Field label="剖視類型"><select value={doc.drawingViews.section.kind ?? 'full'} onChange={e => void commit({ ...doc, drawingViews: { ...doc.drawingViews, section: { ...doc.drawingViews!.section!, kind: e.target.value as 'full' | 'half' | 'stepped' | 'rotated' } } })}><option value="full">全剖</option><option value="half">半剖</option><option value="stepped">階梯剖</option><option value="rotated">旋轉剖</option></select></Field>
          {doc.drawingViews.section.kind === 'rotated' && <Field label="剖切平面旋轉角度（°）"><input type="number" min={-180} max={180} defaultValue={doc.drawingViews.section.rotationAngle ?? 90} onBlur={e => void commit({ ...doc, drawingViews: { ...doc.drawingViews, section: { ...doc.drawingViews!.section!, rotationAngle: Number(e.target.value) } } })}/></Field>}
          {doc.drawingViews.section.kind === 'stepped' && (['stepPosition', 'secondFraction'] as const).map(key => <Field key={key} label={key === 'stepPosition' ? '轉折寬度比例 (0–1)' : '第二段剖切深度比例 (0–1)'}><input type="number" min={0.01} max={0.99} step={0.05} defaultValue={doc.drawingViews!.section![key] ?? (key === 'stepPosition' ? 0.5 : 0.75)} onBlur={e => void commit({ ...doc, drawingViews: { ...doc.drawingViews, section: { ...doc.drawingViews!.section!, [key]: Number(e.target.value) } } })}/></Field>)}
          <Field label="剖切深度比例 (0–1)"><input type="number" min={0.01} max={0.99} step={0.05} defaultValue={doc.drawingViews.section.fraction} onBlur={e => void commit({ ...doc, drawingViews: { ...doc.drawingViews, section: { ...doc.drawingViews!.section!, fraction: Number(e.target.value) } } })}/></Field>
          <Field label="剖面線角度（°）"><input type="number" min={-180} max={180} defaultValue={doc.drawingViews.section.hatchAngle ?? 45} onBlur={e => void commit({ ...doc, drawingViews: { ...doc.drawingViews, section: { ...doc.drawingViews!.section!, hatchAngle: Number(e.target.value) } } })}/></Field>
          <Field label={`剖面線間距（${doc.settings.units}）`}><input type="number" min={0.001} max={1000} step={0.1} defaultValue={doc.drawingViews.section.hatchSpacing ?? (doc.settings.units === 'in' ? 0.1 : 2.5)} onBlur={e => void commit({ ...doc, drawingViews: { ...doc.drawingViews, section: { ...doc.drawingViews!.section!, hatchSpacing: Number(e.target.value) } } })}/></Field>
        </>}
        <label><input type="checkbox" checked={!!doc.drawingViews?.detail} onChange={e => void commit({ ...doc, drawingViews: { ...doc.drawingViews, detail: e.target.checked ? { x: 10, y: 10, radius: 8, scale: 2 } : undefined } })}/>局部詳圖 B</label>
        {doc.drawingViews?.detail && (['x', 'y', 'radius', 'scale'] as const).map(key => <Field key={key} label={`詳圖 ${key}`}><input type="number" defaultValue={doc.drawingViews!.detail![key]} onBlur={e => void commit({ ...doc, drawingViews: { ...doc.drawingViews, detail: { ...doc.drawingViews!.detail!, [key]: Number(e.target.value) } } })}/></Field>)}
        <p>設定後按「更新關聯圖紙」重新投影。</p>
      </details>}
      <details className="engineering-section"><summary>共用參數</summary>{Object.entries(doc.parameters).map(([key, value]) => <Field label={key} key={`${key}-${value}`}><input defaultValue={String(value)} onBlur={e => void commit({ ...doc, parameters: { ...doc.parameters, [key]: e.target.value } })} /></Field>)}</details></>}
      <div className="engineering-section"><Button size="sm" onClick={() => importInput.current?.click()}>匯入幾何 JSON</Button><input hidden type="file" accept=".json" ref={importInput} onChange={e => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (!file || file.size >= 5000000) return;
        void commit(file, undefined, null);
      }} /></div>
    </fieldset></aside>
    {copyName !== null && <div className="engineering-modal-backdrop"><form className="engineering-modal" role="dialog" aria-modal="true" aria-labelledby="engineering-save-as-title" onSubmit={event => { event.preventDefault(); void save(copyName); }} onKeyDown={event => { if (event.key === 'Escape' && !busy) setCopyName(null); }}>
      <h2 id="engineering-save-as-title">另存新檔</h2>
      <input className="input" aria-label="副本名稱" autoFocus value={copyName} disabled={busy} onChange={event => setCopyName(event.target.value)} />
      {error && <p role="alert">{userMessage(error)}</p>}
      <div className="geometry-inline"><Button type="button" disabled={busy} onClick={() => setCopyName(null)}>取消</Button><Button type="submit" variant="primary" disabled={busy || !copyName.trim()}>儲存副本</Button></div>
    </form></div>}
    {settingsOpen && <SettingsSheet settings={settings} onChange={onSettings} initialCategory={settingsCategory ?? undefined} onClose={() => { setSettingsOpen(false); onSettingsCategory(null); }} />}
    {projects && <div className="engineering-modal-backdrop"><section className="engineering-modal" role="dialog" aria-modal="true" aria-label="專案清單"><h2>開啟專案</h2>{projects.length === 0 && <p>尚無已儲存專案</p>}{projects.map(project => <div className="geometry-inline" key={project.id}><Button onClick={() => void open(project.id)}>{project.name}</Button><Button size="sm" onClick={async () => { if (await confirmAction(`刪除「${project.name}」？`)) void deleteProject(project.id).then(() => listProjects().then(setProjects)); }}>刪除</Button></div>)}<Button onClick={() => setProjects(null)}>關閉</Button></section></div>}
  </div>;
}
