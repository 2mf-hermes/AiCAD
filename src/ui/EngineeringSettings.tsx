import type { EngineeringSettings as Values, GeometryMode } from '../core/geometry/document';
import {
  defaultAppearanceSettings,
  ENGINEERING_MATERIALS,
  findMaterial,
  materialToAppearance,
  type AppearanceSettings,
  type CustomMetadata,
} from '../core/geometry/materials';
import { Field, Select } from './primitives';

export function EngineeringSettings({ value, mode, onChange }: { value: Values; mode: GeometryMode; onChange: (value: Values) => void }) {
  const set = <K extends keyof Values>(key: K, val: Values[K]) => onChange({ ...value, [key]: val });
  const numeric = (key: 'precision' | 'tolerance' | 'meshTolerance' | 'density' | 'scale', label: string, min: number, max: number, step = 1) => (
    <Field label={label}>
      <input
        type="number"
        min={min}
        max={max}
        step={step}
        value={value[key]}
        onChange={e => {
          const n = Number(e.target.value);
          if (Number.isFinite(n) && n >= min && n <= max) set(key, n);
        }}
      />
    </Field>
  );

  const appearance: AppearanceSettings = { ...defaultAppearanceSettings, ...(value.appearance ?? {}) };
  const metadata: CustomMetadata = { ...(value.metadata ?? {}) };
  const matchedMaterial = findMaterial(value.material);

  const setAppearance = <K extends keyof AppearanceSettings>(key: K, val: AppearanceSettings[K]) => {
    set('appearance', { ...appearance, [key]: val });
  };

  const setMetadata = <K extends keyof CustomMetadata>(key: K, val: CustomMetadata[K]) => {
    set('metadata', { ...metadata, [key]: val });
  };

  return (
    <div className="geometry-fields">
      <Field label="單位">
        <Select
          value={value.units}
          options={[{ value: 'mm', label: 'MMGS · mm' }, { value: 'in', label: 'IPS · inch' }]}
          onChange={v => set('units', v)}
        />
      </Field>
      {numeric('precision', '長度小數位', 0, 6)}
      {mode === '3d' ? (
        <>
          <Field label="角度小數位">
            <input
              type="number"
              min={0}
              max={4}
              step={1}
              value={value.anglePrecision ?? 1}
              onChange={e => {
                const n = Number(e.target.value);
                if (Number.isFinite(n) && n >= 0 && n <= 4) set('anglePrecision', n);
              }}
            />
          </Field>
          <Field label="向上軸">
            <Select value={value.upAxis} options={[{ value: 'Z', label: 'Z 軸向上' }, { value: 'Y', label: 'Y 軸向上' }]} onChange={v => set('upAxis', v)} />
          </Field>
          {numeric('tolerance', '建模公差', 0.0001, 0.1, 0.001)}
          {numeric('meshTolerance', '網格弦高公差', 0.01, 5, 0.01)}
          <Field label="工程材料庫">
            <Select
              value={matchedMaterial?.id ?? 'custom'}
              options={[
                ...ENGINEERING_MATERIALS.map(m => ({ value: m.id, label: `${m.name} (${m.density} g/cm³)` })),
                { value: 'custom', label: '自訂材料' },
              ]}
              onChange={id => {
                const preset = ENGINEERING_MATERIALS.find(m => m.id === id);
                if (!preset) return;
                onChange({
                  ...value,
                  material: preset.name,
                  density: preset.density,
                  appearance: materialToAppearance(preset),
                });
              }}
            />
          </Field>
          <Field label="材質名稱">
            <input value={value.material} onChange={e => set('material', e.target.value)} />
          </Field>
          {numeric('density', '密度（g/cm³）', 0.001, 100, 0.01)}
          <Field label="表面顏色">
            <input type="color" value={appearance.color} onChange={e => setAppearance('color', e.target.value)} />
          </Field>
          <Field label="表面紋理">
            <Select
              value={appearance.textureStyle}
              options={[
                { value: 'none', label: '無紋理 (None)' },
                { value: 'anodized', label: '陽極處理 (Anodized)' },
                { value: 'brushed', label: '拉絲 (Brushed)' },
                { value: 'matte', label: '霧面 (Matte)' },
                { value: 'glossy', label: '亮面 (Glossy)' },
              ]}
              onChange={v => setAppearance('textureStyle', v as AppearanceSettings['textureStyle'])}
            />
          </Field>
          <Field label="金屬度 (0–1)">
            <input
              type="number"
              min={0}
              max={1}
              step={0.05}
              value={appearance.metalness}
              onChange={e => {
                const n = Number(e.target.value);
                if (Number.isFinite(n) && n >= 0 && n <= 1) setAppearance('metalness', n);
              }}
            />
          </Field>
          <Field label="粗糙度 (0–1)">
            <input
              type="number"
              min={0}
              max={1}
              step={0.05}
              value={appearance.roughness}
              onChange={e => {
                const n = Number(e.target.value);
                if (Number.isFinite(n) && n >= 0 && n <= 1) setAppearance('roughness', n);
              }}
            />
          </Field>
          <Field label="不透明度 (0.1–1)">
            <input
              type="number"
              min={0.1}
              max={1}
              step={0.05}
              value={appearance.opacity}
              onChange={e => {
                const n = Number(e.target.value);
                if (Number.isFinite(n) && n >= 0.1 && n <= 1) setAppearance('opacity', n);
              }}
            />
          </Field>
          <Field label="STL 弦高公差">
            <input
              type="number"
              min={0.001}
              max={5}
              step={0.01}
              value={value.stlTolerance ?? value.meshTolerance}
              onChange={e => {
                const n = Number(e.target.value);
                if (Number.isFinite(n) && n >= 0.001 && n <= 5) set('stlTolerance', n);
              }}
            />
          </Field>
          <Field label="STL 角度公差 (°)">
            <input
              type="number"
              min={1}
              max={90}
              step={1}
              value={value.stlAngularTolerance ?? 15}
              onChange={e => {
                const n = Number(e.target.value);
                if (Number.isFinite(n) && n >= 1 && n <= 90) set('stlAngularTolerance', n);
              }}
            />
          </Field>
          <Field label="STL 格式">
            <Select
              value={value.stlBinary === false ? 'ascii' : 'binary'}
              options={[{ value: 'binary', label: 'Binary STL' }, { value: 'ascii', label: 'ASCII STL' }]}
              onChange={v => set('stlBinary', v === 'binary')}
            />
          </Field>
          <Field label="STL 多實體">
            <Select
              value={value.stlMultiBody ?? 'compound'}
              options={[{ value: 'compound', label: '合併輸出 (Compound)' }, { value: 'single', label: '主體單件 (Single)' }]}
              onChange={v => set('stlMultiBody', v as 'compound' | 'single')}
            />
          </Field>
        </>
      ) : (
        <>
          <Field label="製圖標準">
            <Select value={value.standard} options={['ISO', 'JIS', 'ASME', 'CNS'].map(v => ({ value: v, label: v }))} onChange={v => set('standard', v as Values['standard'])} />
          </Field>
          <Field label="投影法">
            <Select value={value.projection} options={[{ value: 'third', label: '第三角法' }, { value: 'first', label: '第一角法' }]} onChange={v => set('projection', v)} />
          </Field>
          <Field label="圖幅">
            <Select value={value.paper} options={['A4', 'A3', 'A2', 'A1', 'A0'].map(v => ({ value: v, label: v }))} onChange={v => set('paper', v as Values['paper'])} />
          </Field>
          {numeric('scale', '圖紙比例係數', 0.01, 100, 0.1)}
          <Field label="一般公差">
            <input value={value.generalTolerance} onChange={e => set('generalTolerance', e.target.value)} />
          </Field>
        </>
      )}
      <Field label="品名">
        <input value={value.title} onChange={e => set('title', e.target.value)} />
      </Field>
      <Field label="料號">
        <input value={value.partNumber} onChange={e => set('partNumber', e.target.value)} />
      </Field>
      <Field label="版次">
        <input value={value.revision} onChange={e => set('revision', e.target.value)} />
      </Field>
      <Field label="表面處理">
        <input value={metadata.surfaceFinish ?? ''} placeholder="例：陽極處理 / 鍍鎳" onChange={e => setMetadata('surfaceFinish', e.target.value)} />
      </Field>
      <Field label="設計者">
        <input value={metadata.designer ?? ''} placeholder="設計工程師" onChange={e => setMetadata('designer', e.target.value)} />
      </Field>
      <Field label="技術註記">
        <input value={metadata.notes ?? ''} placeholder="去毛邊 / 熱處理要求" onChange={e => setMetadata('notes', e.target.value)} />
      </Field>
    </div>
  );
}
