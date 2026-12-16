import { confirmAction, promptValue } from './AppDialog';
import { Relations } from './EngineeringRelations';
import { useEffect, useMemo, useRef, useState } from 'react';
import { prepareMeshPreviewInWorker, type MeshPreview } from '../core/geometry/meshPreviewClient';
import { changeFixedAssemblyMate, removeAssemblyHinge, removeAssemblySlide, evaluateAssembly, relativeAssemblySlides, type AssemblyInstance } from '../core/geometry/assembly';
import { importedPreviewInspection, type EngineeringDocument } from '../core/geometry/document';
import { applyAssemblyConfiguration, editAssemblyConfiguration, saveAssemblyConfiguration } from '../core/geometry/assemblyConfigurations';
import { exportMeshObj, hasMeshEdge, hasPackedMeshEdge, inspectMesh, meshPreviewEdges, meshPreviewTriangles, moveMeshSelection, type MeshPoint, type MeshSelection } from '../core/geometry/editableMesh';
import { preparedSubdivision } from '../core/geometry/meshSubdivision';
import type { MeshSubdivisionMethod } from '../core/geometry/meshSubdivision';
import { exportMeshGltf } from '../core/geometry/meshGltf';
import { exportMeshFbx } from '../core/geometry/meshFbx';
import type { AssemblyClearanceReport, AssemblyPair, AssemblyPathReport, GeometryResult } from '../core/geometry/kernel';
import { GeometryViewport } from './GeometryViewport';
import { Button, Field, Segmented } from './primitives';

export type Engineering3DMode = 'solid' | 'assembly' | 'mesh';
const origin = [0, 0, 0] as const;
const noSelection: string[] = [];
const noAssembly: AssemblyInstance[] = [];
const meshPreviewCache = new WeakMap<object, MeshPreview>();
const noSelect = () => {};

function triple(data: FormData, key: string): MeshPoint {
  return [Number(data.get(`${key}X`)), Number(data.get(`${key}Y`)), Number(data.get(`${key}Z`))];
}

function VectorFields({ name, value }: { name: string; value: MeshPoint }) {
  return <div className="engineering-vector-fields">{(['X', 'Y', 'Z'] as const).map((axis, index) =>
    <Field key={axis} label={`${name} ${axis}`}><input type="number" step="any" required name={`${name}${axis}`} defaultValue={value[index]} /></Field>,
  )}</div>;
}

export function useAssemblyEditor(doc: EngineeringDocument, result: GeometryResult | null) {
  const [selection, setSelection] = useState<{ kind: 'instance' | 'part'; id: string }>();
  const [exploded, setExploded] = useState(false);
  const instances = doc.assembly ?? noAssembly;
  const instance = selection?.kind === 'instance' ? instances.find(item => item.id === selection.id) : undefined;
  const bodies = useMemo(() => new Map(result?.bodies.map(body => [body.id, body])), [result]);
  const solved = useMemo(() => evaluateAssembly(instances, exploded), [instances, exploded]);
  const placements = useMemo(() => instances.flatMap(item => {
    const state = solved.instances.get(item.id);
    const body = item.part ? bodies.get(item.part) : undefined;
    return state && !state.suppressed && body ? [{ id: item.id, body, matrix: state.matrix }] : [];
  }), [instances, solved, bodies]);
  const visibleByPart = useMemo(() => {
    const groups = new Map<string, string[]>();
    for (const { id, body } of placements) {
      const group = groups.get(body.id);
      if (group) group.push(id);
      else groups.set(body.id, [id]);
    }
    return groups;
  }, [placements]);
  const selectedPart = selection?.kind === 'part' && visibleByPart.has(selection.id) ? selection.id : undefined;
  const visibleInstance = instance?.part && visibleByPart.get(instance.part)?.includes(instance.id) ? instance : undefined;
  const selected = useMemo(() => selectedPart ? visibleByPart.get(selectedPart) ?? noSelection :
    visibleInstance ? [visibleInstance.id] : noSelection, [selectedPart, visibleByPart, visibleInstance]);
  const setId = (id: string) => setSelection(id ? { kind: 'instance', id } : undefined);
  const togglePart = (id: string) => setSelection(previous =>
    previous?.kind === 'part' && previous.id === id ? undefined : { kind: 'part', id });
  return { instances, instance, bodies, solved, placements, selected, selectedPart, visibleByPart,
    activeBomPart: selectedPart ?? visibleInstance?.part, setId, togglePart, exploded, setExploded };
}

function AssemblyClearance({ doc, editor, measure, measurePath }: {
  doc: EngineeringDocument; editor: ReturnType<typeof useAssemblyEditor>;
  measure: (pair: AssemblyPair) => Promise<AssemblyClearanceReport>;
  measurePath: (pair: AssemblyPair, slideId: string, minimum: number) => Promise<AssemblyPathReport>;
}) {
  const [pair, setPair] = useState<AssemblyPair>(['', '']);
  const [pending, setPending] = useState(false);
  const [slideId, setSlideId] = useState('');
  const [threshold, setThreshold] = useState({ units: doc.settings.units, value: '' });
  const [outcome, setOutcome] = useState<{ doc: EngineeringDocument; report?: AssemblyClearanceReport; path?: AssemblyPathReport; failed?: boolean }>();
  const options = editor.instances.flatMap((item, index) => item.part && editor.bodies.has(item.part) && !editor.solved.instances.get(item.id)?.suppressed
    ? [{ id: item.id, label: `${index + 1} · ${doc.features.find(feature => feature.id === item.part)?.name ?? item.part}` }] : []);
  const valid = pair[0] !== pair[1] && pair.every(id => options.some(option => option.id === id));
  const slides = valid ? relativeAssemblySlides(editor.instances, pair, true) : [];
  const activeSlide = slides.find(item => item.id === slideId) ?? slides[0];
  const travelUnit = activeSlide?.hinge ? "°" : doc.settings.units;
  const current = valid && outcome?.doc === doc ? outcome : undefined;
  const units = doc.settings.units;
  const minimumInput = threshold.units === units ? threshold.value : '';
  const minimum = Number(minimumInput);
  const validMinimum = Number.isFinite(minimum) && minimum >= 0;
  const format = (value: number) => value > 0 && Number(value.toFixed(doc.settings.precision)) === 0
    ? value.toExponential(2) : value.toFixed(doc.settings.precision);
  const run = async (slide?: string) => {
    if (!valid || !validMinimum || pending) return;
    setOutcome(undefined);
    setPending(true);
    try { setOutcome(slide ? { doc, path: await measurePath(pair, slide, minimum) } : { doc, report: await measure(pair) }); }
    catch { setOutcome({ doc, failed: true }); }
    finally { setPending(false); }
  };
  return <form className="engineering-section" onSubmit={event => { event.preventDefault(); void run(); }}>
    <h3>干涉與間隙</h3>
    {[0, 1].map(index => <Field key={index} label={index === 0 ? '檢查實例 A' : '檢查實例 B'}>
      <select disabled={pending || options.length < 2} value={options.some(option => option.id === pair[index]) ? pair[index] : ''} onChange={event => {
        const id = event.target.value;
        setPair(index === 0 ? [id, pair[1]] : [pair[0], id]);
        setOutcome(undefined);
      }}>
        <option value="">未選取</option>
        {options.map(option => <option key={option.id} value={option.id} disabled={option.id === pair[1 - index]}>{option.label}</option>)}
      </select>
    </Field>)}
    <Field label={`安全間隙（${units}，選填）`}><input name="minimumClearance" type="number" min="0" step="any" disabled={pending} value={minimumInput} onChange={event => {
      setThreshold({ units, value: event.target.value });
      setOutcome(undefined);
    }} /></Field>
    <Button type="submit" size="sm" disabled={!valid || !validMinimum || pending}>{pending ? '檢查中…' : '檢查裝配位置'}</Button>
    {activeSlide && <>
      <Field label="檢查運動軸"><select value={activeSlide.id} disabled={pending} onChange={event => { setSlideId(event.target.value); setOutcome(undefined); }}>
        {slides.map(item => <option key={item.id} value={item.id}>{editor.instances.indexOf(item) + 1} · {item.part ? doc.features.find(feature => feature.id === item.part)?.name ?? item.part : '群組'}</option>)}
      </select></Field>
      <Button type="button" size="sm" disabled={!validMinimum || pending} onClick={event => { if (event.currentTarget.closest('form')?.reportValidity()) void run(activeSlide.id); }}>檢查運動路徑</Button>
    </>}
    <div role="status" aria-label="靜態檢查結果">
      {options.length < 2 ? <p>至少需要兩個未抑制的有效實例。</p> : editor.exploded && <p>量測位置：未爆炸裝配</p>}
      {current?.failed && <p>檢查失敗，請確認實體及運動軸有效。</p>}
      {current?.report && <>
        <p>{({ interference: '實體干涉', contact: '接觸（無體積干涉）', separated: '分離' })[current.report.status]}</p>
        <p>交集體積：{format(current.report.overlapVolume)} {units}³</p>
        <p>最短間隙：{format(current.report.clearance)} {units}</p>
        {minimum > 0 && <p>{current.report.status === 'separated' && current.report.clearance >= minimum ? '達到安全間隙' : '低於安全間隙'}：{minimum} {units}</p>}
      </>}
    </div>
    <div role="status" aria-label="路徑檢查結果">
      {current?.path && <>
        <p>{({ interference: '路徑檢出實體干涉', contact: '路徑檢出接觸', clear: minimum > 0 ? '全程達到安全間隙' : '所選運動全程分離', unresolved: '部分區段未確認', 'below-clearance': '路徑檢出低於安全間隙' })[current.path.status]}</p>
        {minimum > 0 && <p>安全間隙：{minimum} {units}</p>}
        <p>行程：{current.path.range.map(format).join(' 至 ')} {travelUnit} · {current.path.checks} 次量測</p>
        {'travel' in current.path && <p>檢出位置：{format(current.path.travel)} {travelUnit} · {current.path.status === 'below-clearance' ? `間隙 ${format(current.path.measurement.clearance)} ${units}` : `交集 ${format(current.path.measurement.overlapVolume)} ${units}³`}</p>}
      </>}
    </div>
  </form>;
}

function AssemblyConfigurations({ doc, commit }: { doc: EngineeringDocument; commit: (next: EngineeringDocument) => Promise<boolean> }) {
  const [name, setName] = useState('');
  const [selected, setSelected] = useState('');
  const [error, setError] = useState('');
  const latestDocument = useRef(doc);
  latestDocument.current = doc;
  const configs = doc.assemblyConfigurations ?? [];
  const exists = configs.some(config => config.name === selected);
  const run = async (next: () => EngineeringDocument) => {
    if (latestDocument.current !== doc) { setError('專案內容已變更，請重新選擇組態後再試。'); return false; }
    setError('');
    try { return await commit(next()); }
    catch { setError('無法變更組態，請確認名稱、零件與配合有效。'); return false; }
  };
  return <form className="engineering-section" aria-label="裝配組態" onSubmit={async event => {
    event.preventDefault();
    if (await run(() => saveAssemblyConfiguration(doc, name))) { setSelected(name.trim()); setName(''); }
  }}>
    <h3>裝配組態</h3>
    <Field label="新組態名稱"><input value={name} maxLength={80} onChange={event => setName(event.target.value)} /></Field>
    <Button size="sm" type="submit" disabled={!name.trim() || configs.length >= 20 || configs.some(config => config.name === name.trim())}>保存目前組態</Button>
    <Field label="已存組態"><select value={exists ? selected : ''} onChange={event => setSelected(event.target.value)}>
      <option value="">選擇組態</option>{configs.map(config => <option key={config.name} value={config.name}>{config.name}</option>)}
    </select></Field>
    <div className="engineering-actions">
      <Button size="sm" type="button" disabled={!exists} onClick={() => void run(() => applyAssemblyConfiguration(doc, selected))}>套用組態</Button>
      <Button size="sm" type="button" disabled={!exists} onClick={async () => { if (await confirmAction('以目前裝配狀態更新所選組態？原有組態內容將被替換。')) await run(() => editAssemblyConfiguration(doc, selected, selected, true)); }}>更新組態</Button>
      <Button size="sm" type="button" disabled={!exists} onClick={async () => { const next = await promptValue('輸入組態名稱', selected); if (next !== null && await run(() => editAssemblyConfiguration(doc, selected, next))) setSelected(next.trim()); }}>重新命名</Button>
      <Button size="sm" type="button" disabled={!exists} onClick={async () => { if (await confirmAction('刪除所選組態？目前裝配不會變動，可透過復原還原。')) await run(() => ({ ...doc, assemblyConfigurations: configs.filter(config => config.name !== selected) })); }}>刪除組態</Button>
    </div>
    {error && <p role="alert">{error}</p>}
  </form>;
}

export function AssemblyEditor({ editor, doc, analysisDoc, commit, measure, measurePath }: {
  editor: ReturnType<typeof useAssemblyEditor>; doc: EngineeringDocument; commit: (next: EngineeringDocument) => Promise<boolean>;
  analysisDoc: EngineeringDocument; measure: (pair: AssemblyPair) => Promise<AssemblyClearanceReport>;
  measurePath: (pair: AssemblyPair, slideId: string, minimum: number) => Promise<AssemblyPathReport>;
}) {
  const { instances, instance, bodies, solved, setId, exploded, setExploded } = editor;
  const partName = (id: string) => doc.features.find(feature => feature.id === id)?.name ?? id;
  const apply = (assembly: AssemblyInstance[]) => commit({ ...doc, assembly });
  const state = instance && solved.instances.get(instance.id);
  const [mateError, setMateError] = useState<{ instance: AssemblyInstance; message: string }>();
  const hasFollowers = instances.some(item => item.fixedTo === instance?.id && item.fixedTo !== undefined);
  const drives = !!instance && instances.some(i => i.coupling?.driver === instance.id);
  const constrained = !!(instance?.mate || instance?.coupling || instance?.fixedTo || hasFollowers);
  const driven = instance && solved.driven.get(instance.id);
  const drivenText = driven?.toFixed(instance?.hinge ? (doc.settings.anglePrecision ?? 1) : doc.settings.precision);
  const anchorLabel = (item: AssemblyInstance) => `${instances.indexOf(item) + 1} · ${item.part ? partName(item.part) : item.id}`;
  const anchors = instance?.part && !instance.slide && !instance.hinge && !instance.mate && !instance.coupling && !hasFollowers ? instances.filter(item =>
    item !== instance && item.part && item.parent === instance.parent && !item.mate && !item.coupling && !item.slide && !item.hinge && item.fixedTo === undefined) : [];
  const changeMate = async (item: AssemblyInstance, anchor?: string) => {
    setMateError(undefined);
    try { await apply(changeFixedAssemblyMate(instances, item.id, anchor)); }
    catch { setMateError({ instance: item, message: '無法變更固定配合：請確認參照與位姿有效。' }); }
  };
  return <>
    <h2>裝配實例</h2>
    <AssemblyConfigurations doc={doc} commit={commit} />
    <form className="engineering-section" onSubmit={async event => {
      event.preventDefault();
      const part = String(new FormData(event.currentTarget).get('part'));
      if (!bodies.has(part)) return;
      const next = { id: crypto.randomUUID(), part, position: origin };
      if (await apply([...instances, next])) setId(next.id);
    }}>
      {bodies.size > 0 ? <><Field label="來源實體"><select name="part">{[...bodies.keys()].map(id => <option key={id} value={id}>{partName(id)}</option>)}</select></Field>
        <Button size="sm" type="submit" disabled={instances.length >= 500}>新增實例</Button></> : <p>無可用來源實體</p>}
    </form>
    <div className="engineering-section">
      <Field label="目前實例"><select value={instance?.id ?? ''} onChange={event => setId(event.target.value)}>
        <option value="">未選取</option>{instances.map((item, index) => <option key={item.id} value={item.id}>{index + 1} · {item.part ? partName(item.part) : item.id}</option>)}
      </select></Field>
      <label><input type="checkbox" checked={exploded} onChange={event => setExploded(event.target.checked)} /> 爆炸視圖</label>
    </div>
    {instance && state && <form key={JSON.stringify([instance, driven, drivenText])} className="engineering-section" onSubmit={event => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      const updated: AssemblyInstance = { ...instance, position: instance.fixedTo ? instance.position : triple(data, '位置'), rotation: instance.fixedTo ? instance.rotation : triple(data, '旋轉'), explode: triple(data, '爆炸位移'), suppressed: data.has('suppressed') };
      if (instance.hinge) updated.hinge = { axis: triple(data, '旋轉軸'), pivot: triple(data, '旋轉中心'), min: Number(data.get('angleMin')), max: Number(data.get('angleMax')), value: driven ?? Number(data.get('angleValue')) };
      if (instance.slide) updated.slide = { ...instance.slide, axis: triple(data, '滑動軸'), min: Number(data.get('min')), max: Number(data.get('max')), value: driven ?? Number(data.get('travel')) };
      void apply(instances.map(item => item.id === instance.id ? updated : item));
    }}>
      {instance.part && !bodies.has(instance.part) && <p role="status">來源實體目前無法顯示</p>}
      {!instance.fixedTo && <><VectorFields name="位置" value={instance.position} />
        <VectorFields name="旋轉" value={instance.rotation ?? origin} /></>}
      {instance.hinge ? <><Button type="button" size="sm" disabled={drives || !!instance.coupling} onClick={() => void apply(removeAssemblyHinge(instances, instance.id))}>解除旋轉並保留位姿</Button><VectorFields name="旋轉軸" value={instance.hinge.axis} /><VectorFields name="旋轉中心" value={instance.hinge.pivot} />
        <div className="engineering-vector-fields">{(['min', 'max', 'value'] as const).map((key, index) => <Field key={key} label={['角度下限（°）', '角度上限（°）', '旋轉角度（°）'][index]}><input type="number" step="any" required name={['angleMin', 'angleMax', 'angleValue'][index]} readOnly={key === 'value' && driven !== undefined} defaultValue={key === 'value' ? drivenText ?? instance.hinge!.value : instance.hinge![key]} /></Field>)}</div>
      </> : <Button type="button" size="sm" disabled={Boolean(constrained || instance.slide)} onClick={() => void apply(instances.map(item => item === instance ? { ...item, hinge: { axis: [0, 0, 1], pivot: [0, 0, 0], min: -90, max: 90, value: 0 } } : item))}>加入旋轉關節</Button>}
      <VectorFields name="爆炸位移" value={instance.explode ?? origin} />
      <p>位置：{doc.settings.units} · 旋轉：°</p>
      <p aria-label="實例世界位置">世界位置：{state.matrix.elements.slice(12, 15).map(value => value.toFixed(doc.settings.precision)).join(', ')}</p>
      <label><input type="checkbox" name="suppressed" defaultChecked={instance.suppressed} /> 抑制實例</label>
      <p>{instance.fixedTo ? '配合相對自由度' : '運動自由度'}：{state.degreesOfFreedom}</p>
      {instance.slide && <><VectorFields name="滑動軸" value={instance.slide.axis} /><Button type="button" size="sm" disabled={drives || !!instance.coupling} onClick={() => void apply(removeAssemblySlide(instances, instance.id))}>解除滑動並保留位置</Button></>}
      {instance.slide ? <div className="engineering-vector-fields">{(['min', 'max', 'travel'] as const).map((key, index) =>
        <Field key={key} label={['行程下限', '行程上限', '滑動行程'][index]}><input type="number" step="any" required name={key} readOnly={key === 'travel' && driven !== undefined} defaultValue={key === 'travel' ? drivenText ?? instance.slide!.value : instance.slide![key]} /></Field>,
      )}</div> : <Button type="button" size="sm" disabled={Boolean(constrained || instance.hinge)} onClick={() => void apply(instances.map(item => item.id === instance.id ? { ...item, slide: { axis: [1, 0, 0], min: 0, max: 10, value: 0 } } : item))}>加入 X 軸滑動</Button>}
      <div className="geometry-inline"><Button type="submit" size="sm" variant="primary">套用實例</Button>
        <Button type="button" size="sm" disabled={hasFollowers || drives || instances.some(item => item.parent === instance.id || item.mate?.target === instance.id)} onClick={() => void apply(instances.filter(item => item.id !== instance.id))}>移除實例</Button></div>
    </form>}
    {instance && (instance.fixedTo || anchors.length > 0) && <form key={instance.id} className="engineering-section" onSubmit={event => {
      event.preventDefault();
      const anchor = new FormData(event.currentTarget).get('fixedTo');
      if (typeof anchor === 'string' && anchor) void changeMate(instance, anchor);
    }}>
      <h3>固定配合</h3>
      {instance.fixedTo ? <><p>基準實例：{anchors.filter(item => item.id === instance.fixedTo).map(anchorLabel).join('')}</p>
        <Button type="button" size="sm" onClick={() => void changeMate(instance)}>解除固定配合</Button></> : <>
        <Field label="固定配合基準"><select name="fixedTo" defaultValue="" required>
          <option value="">選取同層基準實例</option>{anchors.map(item => <option key={item.id} value={item.id}>{anchorLabel(item)}</option>)}
        </select></Field><Button type="submit" size="sm">建立固定配合</Button></>}
      {mateError?.instance === instance && <p role="alert">{mateError.message}</p>}
    </form>}
    {instance?.part && !instance.fixedTo && !hasFollowers && <Relations key={JSON.stringify(instance)} doc={doc} item={instance} commit={commit} label={anchorLabel} />}
    <AssemblyClearance doc={analysisDoc} editor={editor} measure={measure} measurePath={measurePath} />
    <div className="engineering-section"><h3>BOM</h3><ol className="assembly-bom" aria-label="裝配 BOM">
      {solved.bom.map(row => <li key={row.part} value={row.item}>
        <Button size="sm" variant={editor.activeBomPart === row.part ? 'primary' : 'secondary'}
          aria-pressed={editor.selectedPart === row.part}
          aria-current={editor.activeBomPart === row.part ? 'true' : undefined}
          disabled={!editor.visibleByPart.has(row.part)} onClick={() => editor.togglePart(row.part)}>
          {partName(row.part)} × {row.quantity}
        </Button>
      </li>)}
    </ol></div>
  </>;
}

export function useMeshEditor(doc: EngineeringDocument) {
  const mesh = doc.editableMesh;
  const [kind, setKind] = useState<MeshSelection['kind']>('vertex');
  const [index, setIndex] = useState(0);
  const [end, setEnd] = useState(1);
  const prepared = mesh && preparedSubdivision(mesh);
  const inspection = useMemo(() => mesh ? prepared ?? importedPreviewInspection(mesh) ?? inspectMesh(mesh) : null, [mesh, prepared]);
  const preview = useMemo(() => mesh && inspection ? ('edgeKeys' in inspection ? inspection : { ...meshPreviewTriangles(mesh), edges: meshPreviewEdges(mesh, inspection) }) : null, [mesh, inspection]);
  const [previewState, setPreviewState] = useState<{ mesh: object; value?: MeshPreview } | null>(null);
  const needsPreview = !!mesh && !prepared && mesh.faces.length >= 10000;
  const previewGeometry = prepared ?? (mesh && meshPreviewCache.get(mesh)) ?? (previewState && previewState.mesh === mesh ? previewState.value : undefined);
  const preparing = needsPreview && !previewGeometry && previewState?.mesh !== mesh;
  useEffect(() => {
    if (!mesh || !preview || !needsPreview || meshPreviewCache.has(mesh)) return;
    const abort = new AbortController();
    void prepareMeshPreviewInWorker({ positions: preview.positions, triangles: preview.triangles, edges: preview.edges }, abort.signal).then(value => {
      if (abort.signal.aborted) return;
      meshPreviewCache.set(mesh, value);
      setPreviewState({ mesh, value });
    }, () => { if (!abort.signal.aborted) setPreviewState({ mesh }); });
    return () => abort.abort();
  }, [mesh, preview, needsPreview]);
  const selection: MeshSelection = kind === 'edge' ? { kind, vertices: [index, end] } : { kind, index };
  const edgeExists = inspection && ('edgeKeys' in inspection ? hasPackedMeshEdge(inspection.edgeKeys, index, end) : hasMeshEdge(inspection, index, end));
  const indices = kind === 'face' ? mesh?.faces[index] : kind === 'edge' ? (edgeExists ? [index, end] : undefined) : [index];
  const highlight = useMemo(() => {
    const points = indices?.map(i => mesh?.vertices[i]);
    return points?.every((p): p is MeshPoint => Boolean(p)) ? points : undefined;
  }, [mesh, kind, index, end, inspection]);
  const result = useMemo(() => {
    if (!preview || preparing) return null;
    return { bodies: [{ id: 'editable-mesh', mesh: { vertices: preview.positions, triangles: preview.triangles, normals: previewGeometry?.normals, faceGroups: [] }, edges: preview.edges, wireIndices: prepared?.wireIndices, previewBounds: previewGeometry, edgeGroups: [], topology: { faces: [], edges: [] } }], centerOfMass: [...origin] as [number, number, number], cosmeticThreads: [] };
  }, [preview, preparing, previewGeometry, prepared]);
  return { mesh, kind, setKind, index, setIndex, end, setEnd, inspection, selection, highlight, result, preparing };
}

export function MeshEditor({ editor, doc, commit, onError, download, importMesh, subdivide }: {
  editor: ReturnType<typeof useMeshEditor>; doc: EngineeringDocument; commit: (next: EngineeringDocument) => Promise<boolean>;
  onError: (message: string) => void; download: (blob: Blob, name: string) => void;
  importMesh: (file: File) => Promise<boolean>;
  subdivide: (method: MeshSubdivisionMethod) => Promise<boolean>;
}) {
  const { mesh, kind, setKind, index, setIndex, end, setEnd, inspection, highlight, selection } = editor;
  const input = useRef<HTMLInputElement>(null);
  const fileName = doc.name.replace(/[^\w\u3400-\u9fff.-]/g, '_') || 'mesh';
  return <><h2>可編輯網格</h2>
  <div className="engineering-section">
    <Button size="sm" onClick={() => input.current?.click()}>匯入 GLB／glTF</Button>
    <input ref={input} hidden type="file" accept=".glb,.gltf" onChange={async event => {
      const file = event.currentTarget.files?.[0];
      event.currentTarget.value = '';
      if (!file || (mesh && !await confirmAction('以所選檔案替換目前網格？'))) return;
      if (await importMesh(file)) { setKind('vertex'); setIndex(0); setEnd(1); }
    }} />
  </div>{mesh ? <>
    <div className="engineering-section" aria-label="網格統計">{mesh.vertices.length} 點 · {mesh.faces.length} 面 · {inspection?.boundaryEdges} 邊界邊</div>
    <form className="engineering-section" onSubmit={event => {
      event.preventDefault();
      try { void commit({ ...doc, editableMesh: moveMeshSelection(mesh, selection, triple(new FormData(event.currentTarget), '位移')) }); }
      catch (error) { onError(error instanceof Error ? error.message : '無法移動網格'); }
    }}>
      <Segmented ariaLabel="網格選取類型" value={kind} options={[{ value: 'vertex', label: '點' }, { value: 'edge', label: '邊' }, { value: 'face', label: '面' }]} onChange={next => { setKind(next); setIndex(0); setEnd(1); }} />
      <Field label={kind === 'edge' ? '起點索引' : kind === 'vertex' ? '點索引' : '面索引'}><input type="number" min={0} max={(kind === 'face' ? mesh.faces.length : mesh.vertices.length) - 1} value={Number.isNaN(index) ? '' : index} onChange={event => setIndex(event.target.valueAsNumber)} required /></Field>
      {kind === 'edge' && <Field label="終點索引"><input type="number" min={0} max={mesh.vertices.length - 1} value={Number.isNaN(end) ? '' : end} onChange={event => setEnd(event.target.valueAsNumber)} required /></Field>}
      <VectorFields name="位移" value={origin} />
      <p>位移：{doc.settings.units}</p>
      <Button type="submit" size="sm" variant="primary" disabled={!highlight}>移動選取</Button>
    </form>
    <div className="engineering-section geometry-inline engineering-editor-actions">
      {(['linear', 'loop'] as const).map(method => <Button key={method} size="sm" disabled={!mesh.faces.length} onClick={async () => {
        if (await subdivide(method)) { setIndex(0); setEnd(1); }
      }}>{method === 'linear' ? '線性細分' : '平滑細分'}</Button>)}
      <Button size="sm" disabled={!mesh.faces.length} onClick={() => {
        try { download(new Blob([exportMeshObj(mesh)], { type: 'text/plain' }), `${fileName}.obj`); }
        catch (error) { onError(error instanceof Error ? error.message : '無法匯出網格'); }
      }}>匯出 OBJ</Button>
      <Button size="sm" disabled={!mesh.faces.length} onClick={() => {
        try { download(exportMeshFbx(mesh, doc.settings), `${fileName}.fbx`); }
        catch (error) { onError(error instanceof Error ? error.message : '無法匯出網格'); }
      }}>匯出 FBX</Button>
      {(['glb', 'gltf'] as const).map(format => <Button key={format} size="sm" disabled={!mesh.faces.length} onClick={() => {
        try { download(exportMeshGltf(mesh, doc.settings, format), `${fileName}.${format}`); }
        catch (error) { onError(error instanceof Error ? error.message : '無法匯出網格'); }
      }}>{format === 'glb' ? '匯出 GLB' : '匯出 glTF'}</Button>)}
    </div>
  </> : <p>工程文件未含索引網格</p>}</>;
}

export function Engineering3DPreview({ mode, assembly, mesh, doc, view }: {
  mode: Exclude<Engineering3DMode, 'solid'>; assembly: ReturnType<typeof useAssemblyEditor>; mesh: ReturnType<typeof useMeshEditor>; doc: EngineeringDocument; view: string;
}) {
  return <GeometryViewport key={mode} result={mode === 'mesh' ? mesh.result : null}
    preparing={mode === 'mesh' && mesh.preparing}
    placements={mode === 'assembly' ? assembly.placements : undefined}
    meshHighlight={mode === 'mesh' ? mesh.highlight : undefined}
    selected={mode === 'assembly' ? assembly.selected : noSelection}
    onSelect={mode === 'assembly' ? assembly.setId : noSelect}
    onTriangle={mode === 'mesh' ? index => { mesh.setKind('face'); mesh.setIndex(index); } : undefined}
    upAxis={doc.settings.upAxis} appearance={doc.settings.appearance} view={view}
    label={mode === 'assembly' ? '裝配視窗' : '網格視窗'} />;
}
