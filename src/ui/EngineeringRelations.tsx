import { useState } from 'react';
import { releaseCoupling, removeGeometryMate, type AssemblyInstance, type Coupling, type GeometryMate } from '../core/geometry/assembly';
import { applyDesignRow, editDesignRow } from '../core/geometry/designTable';
import type { EngineeringDocument } from '../core/geometry/document';
import { Button, Field } from './primitives';
import { confirmAction } from './AppDialog';

type Props = { doc: EngineeringDocument; commit: (next: EngineeringDocument) => Promise<boolean> };
const labels = { coincident: '平面重合', distance: '平面距離', concentric: '同心', angle: '軸向夾角', gear: '齒輪', screw: '螺桿', cam: '凸輪', path: '折線路徑' };
type Kind = keyof typeof labels;
const numberField = (name: string, label: string, value: number) => <Field label={label}><input name={name} type="number" required step="any" defaultValue={value} /></Field>;
const axes = ['X', 'Y', 'Z'];
type Point = AssemblyInstance['position'];
function coordinates(name: string, point: Point) {
  return <div className="engineering-vector-fields">{axes.map((axis, i) => <div key={axis}>{numberField(name + axis, `${name} ${axis}`, point[i])}</div>)}</div>;
}

export function Relations({ doc, commit, item, label }: Props & { item: AssemblyInstance; label: (item: AssemblyInstance) => string }) {
  const items = doc.assembly!;
  const m = item.mate, c = item.coupling;
  const [kind, setKind] = useState<Kind>(m?.kind ?? c?.kind ?? (item.hinge ? 'gear' : item.slide ? 'screw' : 'coincident'));
  const [error, setError] = useState('');
  const options: Kind[] = item.hinge ? ['gear'] : item.slide ? ['screw', 'cam'] : m ? ['coincident', 'distance', 'concentric', 'angle'] : c ? ['path'] : ['coincident', 'distance', 'concentric', 'angle', 'path'];
  const mechanical = ['gear', 'screw', 'cam', 'path'].includes(kind);
  const targets = items.filter(i => i !== item && (mechanical ? kind === 'path' ? i.slide : i.hinge : i.part && i.parent === item.parent));
  function save(data: FormData) {
    const num = (key: string) => Number(data.get(key));
    const point = (key: string) => axes.map(a => num(key + a)) as unknown as Point;
    const target = String(data.get('target'));
    const base = { driver: target, offset: num('offset') };
    const next = { ...item };
    let coupling: Coupling | undefined;
    if (kind === 'gear') coupling = { ...base, kind, ratio: num('ratio') };
    else if (kind === 'screw') coupling = { ...base, kind, lead: num('lead') };
    else if (kind === 'cam') coupling = { ...base, kind, lift: num('lift'), phase: num('phase') };
    else if (kind === 'path') {
      const points = String(data.get('points')).trim().split(/\r?\n/).map(line => line.trim().split(/[,，\s]+/).map(Number));
      if (points.some(p => p.length !== 3 || !p.every(Number.isFinite))) return setError('每行請輸入三個座標，例如 10, 0, 5。');
      coupling = { ...base, kind, points: points as unknown as Point[] };
    } else {
      const mate: GeometryMate = { target, kind, origin: point('本件點'), axis: point('本件軸'), targetOrigin: point('基準點'), targetAxis: point('基準軸'), value: num('value') };
      next.mate = mate;
    }
    if (coupling) next.coupling = coupling;
    setError('');
    void commit({ ...doc, assembly: items.map(i => i === item ? next : i) }).then(ok => {
      if (!ok) setError('未套用。請檢查基準是否互相引用、軸向及從動行程範圍。');
    });
  }
  return <details className="engineering-section" open={Boolean(m || c)}><summary>幾何配合與耦合機構</summary>
    <form onSubmit={e => { e.preventDefault(); save(new FormData(e.currentTarget)); }}>
      <Field label="配合方式"><select value={kind} onChange={e => { setKind(e.target.value as Kind); setError(''); }}>{options.map(k => <option key={k} value={k}>{labels[k]}</option>)}</select></Field>
      {!targets.length ? <p>{kind === 'path' ? '請先為另一實例加入滑動關節。' : mechanical ? '請先為另一實例加入旋轉關節。' : '請先新增同層零件。'}</p> : <div key={kind}>
        <Field label={mechanical ? '驅動實例' : '同層基準'}><select name="target" required defaultValue={m?.target ?? c?.driver ?? ''}><option value="">選擇實例</option>{targets.map(i => <option key={i.id} value={i.id}>{label(i)}</option>)}</select></Field>
        {mechanical ? <>
          {kind === 'gear' && numberField('ratio', '角度比（負值反轉）', c?.kind === kind ? c.ratio : -1)}
          {kind === 'screw' && numberField('lead', `導程（${doc.settings.units}/轉）`, c?.kind === kind ? c.lead : 1)}
          {kind === 'cam' && <>{numberField('lift', '升程', c?.kind === kind ? c.lift : 5)}{numberField('phase', '相位（°）', c?.kind === kind ? c.phase : 0)}</>}
          {kind === 'path' && <Field label="局部路徑（每行 X,Y,Z）"><textarea name="points" required rows={4} maxLength={12000} defaultValue={c?.kind === kind ? c.points.map(p => p.join(', ')).join('\n') : '0,0,0\n10,0,0\n10,10,0'} /></Field>}
          {numberField('offset', kind === 'gear' ? '角度偏移（°）' : `行程偏移（${doc.settings.units}）`, c?.offset ?? 0)}
        </> : <>
          {kind === 'distance' && numberField('value', `有向距離（${doc.settings.units}）`, m?.kind === kind ? m.value : 0)}
          {kind === 'angle' && numberField('value', '夾角（0–180°）', m?.kind === kind ? m.value : 90)}
          {coordinates('本件點', m?.origin ?? [0, 0, 0])}{coordinates('本件軸', m?.axis ?? [0, 0, 1])}
          {kind !== 'angle' && coordinates('基準點', m?.targetOrigin ?? [0, 0, 0])}{coordinates('基準軸', m?.targetAxis ?? [0, 0, 1])}
        </>}
        <Button size="sm" type="submit">套用配合</Button>
      </div>}
      {(m || c) && <Button type="button" size="sm" onClick={() => void commit({ ...doc, assembly: (m ? removeGeometryMate : releaseCoupling)(items, item.id) })}>解除並保留位姿</Button>}
      {error && <p role="alert">{error}</p>}
    </form>
  </details>;
}

export function DesignTable({ doc, commit }: Props) {
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const row = doc.designTable?.find(r => r.name === name);
  async function run(make: () => EngineeringDocument, selected: string) {
    setError('');
    try { if (await commit(make())) setName(selected); }
    catch { setError('未變更設計。請檢查規格名稱、公式與尺寸範圍。'); }
  }
  return <details className="engineering-section"><summary>參數設計表（{doc.designTable?.length ?? 0}）</summary>
    <Field label="設計規格"><select value={row?.name ?? ''} onChange={e => { setName(e.target.value); setError(''); }}><option value="">新增規格</option>{doc.designTable?.map(r => <option key={r.name}>{r.name}</option>)}</select></Field>
    <form key={JSON.stringify([row, doc.parameters])} onSubmit={e => {
      e.preventDefault();
      const data = new FormData(e.currentTarget);
      const title = String(data.get('title')).trim();
      const values = Object.fromEntries(Object.keys(doc.parameters).map(k => [k, String(data.get(`p:${k}`)).trim()]));
      const assembly = data.has('snapshot') ? doc.assembly ?? [] : row?.assembly;
      void run(() => editDesignRow(doc, row?.name, { name: title, values, assembly }), title);
    }}>
      <Field label="規格名稱"><input name="title" required maxLength={64} defaultValue={row?.name} /></Field>
      {Object.entries(doc.parameters).map(([k, v]) => <Field key={k} label={k}><input required maxLength={200} name={`p:${k}`} defaultValue={row?.values[k] ?? v} /></Field>)}
      {doc.mode === '3d' && <label><input type="checkbox" name="snapshot" />{row?.assembly ? '以目前裝配更新快照' : '一併保存目前裝配'}</label>}
      <div className="geometry-inline"><Button size="sm" type="submit">{row ? '儲存修改' : '新增規格'}</Button>
        {row && <><Button size="sm" variant="primary" type="button" onClick={() => void run(() => applyDesignRow(doc, row.name), row.name)}>套用已存規格</Button>
          <Button size="sm" type="button" onClick={async () => { if (await confirmAction('確定刪除此設計規格？')) await run(() => editDesignRow(doc, row.name), ''); }}>刪除</Button></>}
      </div>
      {error && <p role="alert">{error}</p>}
    </form>
  </details>;
}
