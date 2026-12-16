import { useState } from 'react';
import type { EngineeringDocument, VectorLayer, VectorLineType } from '../core/geometry/document';
import { fallbackLayer, getDocumentLayers, resolveLayer, upsertLayer } from '../core/geometry/layers';
import { Button } from './primitives';

const LINE_TYPES: Array<{ value: VectorLineType; label: string }> = [
  { value: 'continuous', label: '實線' },
  { value: 'hidden', label: '隱藏線' },
  { value: 'center', label: '中心線' },
  { value: 'dashed', label: '虛線' },
];

export function LayerPanel({
  document: doc,
  activeLayer,
  onActiveLayer,
  onChangeDoc,
  onError,
}: {
  document: EngineeringDocument;
  activeLayer: string;
  onActiveLayer: (name: string) => void;
  onChangeDoc: (next: EngineeringDocument, message?: string) => void;
  onError: (msg: string) => void;
}) {
  const [newName, setNewName] = useState('');
  const layers = getDocumentLayers(doc);

  function mutateLayer(name: string, patch: Partial<Omit<VectorLayer, 'name'>>) {
    try {
      const current = resolveLayer(doc, name);
      const next = upsertLayer(doc, { ...current, ...patch, name });
      onChangeDoc(next, `已更新圖層「${name}」`);
    } catch (e) {
      onError(e instanceof Error ? e.message : '更新圖層失敗');
    }
  }

  function createLayer() {
    const trimmed = newName.trim();
    if (!trimmed) return;
    try {
      const next = upsertLayer(doc, fallbackLayer(trimmed));
      onChangeDoc(next, `已新增圖層「${trimmed}」`);
      onActiveLayer(trimmed);
      setNewName('');
    } catch (e) {
      onError(e instanceof Error ? e.message : '新增圖層失敗');
    }
  }

  return (
    <details className="engineering-section" open>
      <summary>圖層管理（{layers.length}）</summary>
      <div className="layer-list">
        {layers.map(layer => {
          const isActive = activeLayer === layer.name;
          return (
            <div key={layer.name} className={`layer-row${isActive ? ' is-active' : ''}`} data-layer-row={layer.name}>
              <div className="layer-row__top">
                <button
                  type="button"
                  className="layer-row__name"
                  onClick={() => onActiveLayer(layer.name)}
                  title="設為目前繪圖圖層"
                >
                  <span className="layer-swatch" style={{ background: layer.color }} />
                  <strong>{layer.name}</strong>
                  {isActive && <em>目前</em>}
                </button>
                <div className="layer-row__toggles">
                  <button
                    type="button"
                    className={`layer-toggle${layer.visible ? ' is-on' : ''}`}
                    aria-label={`${layer.name} 可見`}
                    title={layer.visible ? '隱藏圖層' : '顯示圖層'}
                    onClick={() => mutateLayer(layer.name, { visible: !layer.visible })}
                  >
                    {layer.visible ? '顯' : '隱'}
                  </button>
                  <button
                    type="button"
                    className={`layer-toggle${layer.locked ? ' is-warn' : ''}`}
                    aria-label={`${layer.name} 鎖定`}
                    title={layer.locked ? '解除鎖定' : '鎖定圖層'}
                    onClick={() => mutateLayer(layer.name, { locked: !layer.locked })}
                  >
                    {layer.locked ? '鎖' : '解'}
                  </button>
                  <button
                    type="button"
                    className={`layer-toggle${layer.printable ? ' is-on' : ''}`}
                    aria-label={`${layer.name} 列印`}
                    title={layer.printable ? '停用列印/輸出' : '啟用列印/輸出'}
                    onClick={() => mutateLayer(layer.name, { printable: !layer.printable })}
                  >
                    {layer.printable ? '印' : '禁'}
                  </button>
                </div>
              </div>
              <div className="layer-row__props">
                <input
                  type="color"
                  aria-label={`${layer.name} 顏色`}
                  value={layer.color}
                  onChange={e => mutateLayer(layer.name, { color: e.target.value })}
                />
                <select
                  aria-label={`${layer.name} 線型`}
                  value={layer.lineType}
                  onChange={e => mutateLayer(layer.name, { lineType: e.target.value as VectorLineType })}
                >
                  {LINE_TYPES.map(t => (
                    <option key={t.value} value={t.value}>{t.label}</option>
                  ))}
                </select>
                <input
                  type="number"
                  aria-label={`${layer.name} 線寬`}
                  step="0.05"
                  min="0.05"
                  max="2.5"
                  value={layer.lineWeight}
                  onChange={e => {
                    const v = Number(e.target.value);
                    if (Number.isFinite(v) && v > 0) mutateLayer(layer.name, { lineWeight: v });
                  }}
                />
              </div>
            </div>
          );
        })}
      </div>
      <div className="geometry-inline">
        <input
          aria-label="新圖層名稱"
          placeholder="新增圖層名稱…"
          value={newName}
          onChange={e => setNewName(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') createLayer(); }}
        />
        <Button size="sm" onClick={createLayer}>新增</Button>
      </div>
    </details>
  );
}
