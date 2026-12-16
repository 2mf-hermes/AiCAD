import { promptValue } from './AppDialog';
import { useEffect, useMemo, useRef, useState } from 'react';
import { shouldIncludeEntity, vectorBounds, vectorElement } from '../core/geometry/vector';
import type { DimensionAnchor, DimensionKind, EngineeringDocument, VectorEntity } from '../core/geometry/document';
import {
  alignEntities,
  copyEntities,
  extendEntityAtPoint,
  matchEntityProperties,
  mirrorEntitiesAcrossLine,
  syncAssociativeDimensions,
  trimEntityAtPoint,
} from '../core/geometry/cad2d';
import { moveVectors } from '../core/geometry/edit';
import { isEntityLocked, isEntityVisible } from '../core/geometry/layers';
import { applyOrthoConstraint, DEFAULT_SNAP_CONFIG, findSnapPoint, type SnapConfig, type SnapResult } from '../core/geometry/snap';
import type { Cad2DToolId } from '../core/geometry/commands2d';

export interface VectorViewportProps {
  document: EngineeringDocument;
  selected: string[];
  activeTool: Cad2DToolId;
  activeLayer: string;
  osnap: SnapConfig;
  ortho: boolean;
  zoomRequest?: number;
  onSelect: (id: string, additive: boolean) => void;
  onCommitDoc: (next: EngineeringDocument, message?: string, selectIds?: string[]) => void;
  onError: (message: string) => void;
  onToolDone?: () => void;
}

interface DraftPoint {
  x: number;
  y: number;
  snap?: SnapResult | null;
}

function makeId(prefix: string): string {
  return `${prefix}_${typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? crypto.randomUUID().slice(0, 8) : Math.random().toString(36).slice(2, 10)}`;
}

function snapAnchorFromDraft(pt: DraftPoint): DimensionAnchor {
  if (pt.snap?.entityId && pt.snap.pointKey) {
    return { entityId: pt.snap.entityId, pointKey: pt.snap.pointKey, x: pt.x, y: pt.y };
  }
  return { x: pt.x, y: pt.y };
}

function snapKindLabel(kind: SnapResult['kind']): string {
  const map: Record<SnapResult['kind'], string> = {
    endpoint: '端點',
    midpoint: '中點',
    center: '圓心',
    quadrant: '象限點',
    intersection: '交點',
    perpendicular: '垂足',
    nearest: '最近點',
    grid: '格點',
  };
  return map[kind];
}

export function VectorViewport({
  document: doc,
  selected,
  activeTool,
  activeLayer,
  osnap = DEFAULT_SNAP_CONFIG,
  ortho = false,
  zoomRequest = 0,
  onSelect,
  onCommitDoc,
  onError,
  onToolDone,
}: VectorViewportProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const drag = useRef<{ x: number; y: number } | null>(null);
  const moved = useRef(false);

  const [draftPoints, setDraftPoints] = useState<DraftPoint[]>([]);
  const [cursorWorld, setCursorWorld] = useState<{ x: number; y: number } | null>(null);
  const [cursorScreen, setCursorScreen] = useState<{ x: number; y: number } | null>(null);
  const [snapHit, setSnapHit] = useState<SnapResult | null>(null);
  const [matchSourceId, setMatchSourceId] = useState<string | null>(null);

  // R17 Dynamic HUD input (length / angle or radius)
  const [hudField, setHudField] = useState<'primary' | 'secondary'>('primary');
  const [hudPrimary, setHudPrimary] = useState('');
  const [hudSecondary, setHudSecondary] = useState('');
  const [hudEditing, setHudEditing] = useState(false);

  useEffect(() => {
    setDraftPoints([]);
    setMatchSourceId(null);
    setHudPrimary('');
    setHudSecondary('');
    setHudEditing(false);
  }, [activeTool, doc.id]);

  useEffect(() => {
    if (zoomRequest > 0) {
      setZoom(1);
      setPan({ x: 0, y: 0 });
    }
  }, [zoomRequest]);

  const [bx, by, bw, bh] = useMemo(() => vectorBounds(doc), [doc]);
  const pad = Math.max(12, Math.max(bw, bh) * 0.14);
  const x = bx - pad;
  const y = by - pad;
  const w = Math.max(40, bw + pad * 2);
  const h = Math.max(40, bh + pad * 2);
  const vb = [x + w * (1 - 1 / zoom) / 2 + pan.x, y + h * (1 - 1 / zoom) / 2 + pan.y, w / zoom, h / zoom];
  const worldScale = Math.max(vb[2], vb[3]) / 600;
  const snapTolerance = Math.max(2.5, Math.max(vb[2], vb[3]) * 0.025);

  const visibleEntities = useMemo(
    () => doc.entities.filter(entity => shouldIncludeEntity(doc, entity, { forOutput: false })),
    [doc],
  );

  function clientToWorld(clientX: number, clientY: number): { x: number; y: number } | null {
    const svg = svgRef.current;
    if (!svg) return null;
    const matrix = svg.getScreenCTM();
    if (!matrix) return null;
    const pt = new DOMPoint(clientX, clientY).matrixTransform(matrix.inverse());
    return { x: pt.x, y: pt.y };
  }

  function resolvePointerWorld(raw: { x: number; y: number }): { pt: { x: number; y: number }; hit: SnapResult | null } {
    const anchor = draftPoints.length ? draftPoints[draftPoints.length - 1] : undefined;
    const base = ortho && anchor ? applyOrthoConstraint(raw, anchor) : raw;
    const hit = findSnapPoint(doc, base, { ...osnap, ortho, tolerance: snapTolerance }, anchor);
    if (hit) return { pt: { x: hit.x, y: hit.y }, hit };
    return { pt: base, hit: null };
  }

  function commitSpline(points: DraftPoint[]) {
    if (points.length < 2) return;
    const ent: VectorEntity = {
      id: makeId('spline'),
      type: 'spline',
      layer: activeLayer,
      params: {},
      points: points.map(p => [Number(p.x.toFixed(3)), Number(p.y.toFixed(3))]),
    };
    onCommitDoc({ ...doc, entities: [...doc.entities, ent] }, `已繪製樣條曲線 (${points.length} 點)`, [ent.id]);
    setDraftPoints([]);
    setHudEditing(false);
    setHudPrimary('');
    setHudSecondary('');
  }

  async function commitPointAction(nextPt: DraftPoint) {
    const tool = activeTool;
    if (tool === 'line') {
      if (draftPoints.length === 0) {
        setDraftPoints([nextPt]);
      } else {
        const p1 = draftPoints[0];
        const ent: VectorEntity = {
          id: makeId('line'),
          type: 'line',
          layer: activeLayer,
          params: {
            x1: Number(p1.x.toFixed(3)),
            y1: Number(p1.y.toFixed(3)),
            x2: Number(nextPt.x.toFixed(3)),
            y2: Number(nextPt.y.toFixed(3)),
          },
        };
        onCommitDoc({ ...doc, entities: [...doc.entities, ent] }, `已繪製直線 ${ent.id}`, [ent.id]);
        setDraftPoints([]);
      }
      return;
    }

    if (tool === 'rect') {
      if (draftPoints.length === 0) {
        setDraftPoints([nextPt]);
      } else {
        const p1 = draftPoints[0];
        const rx = Math.min(p1.x, nextPt.x);
        const ry = Math.min(p1.y, nextPt.y);
        const rw = Math.max(0.5, Math.abs(nextPt.x - p1.x));
        const rh = Math.max(0.5, Math.abs(nextPt.y - p1.y));
        const ent: VectorEntity = {
          id: makeId('rect'),
          type: 'rect',
          layer: activeLayer,
          params: {
            x: Number(rx.toFixed(3)),
            y: Number(ry.toFixed(3)),
            width: Number(rw.toFixed(3)),
            height: Number(rh.toFixed(3)),
          },
        };
        onCommitDoc({ ...doc, entities: [...doc.entities, ent] }, `已繪製矩形 ${ent.id}`, [ent.id]);
        setDraftPoints([]);
      }
      return;
    }

    if (tool === 'circle') {
      if (draftPoints.length === 0) {
        setDraftPoints([nextPt]);
      } else {
        const c = draftPoints[0];
        const r = Math.max(0.5, Math.hypot(nextPt.x - c.x, nextPt.y - c.y));
        const ent: VectorEntity = {
          id: makeId('circle'),
          type: 'circle',
          layer: activeLayer,
          params: { x: Number(c.x.toFixed(3)), y: Number(c.y.toFixed(3)), radius: Number(r.toFixed(3)) },
        };
        onCommitDoc({ ...doc, entities: [...doc.entities, ent] }, `已繪製圓 ${ent.id} (R=${r.toFixed(1)})`, [ent.id]);
        setDraftPoints([]);
      }
      return;
    }

    if (tool === 'arc') {
      if (draftPoints.length < 2) {
        setDraftPoints([...draftPoints, nextPt]);
      } else {
        const [c, startPt] = draftPoints;
        const r = Math.max(0.5, Math.hypot(startPt.x - c.x, startPt.y - c.y));
        const startAngle = (Math.atan2(startPt.y - c.y, startPt.x - c.x) * 180) / Math.PI;
        const endAngle = (Math.atan2(nextPt.y - c.y, nextPt.x - c.x) * 180) / Math.PI;
        const ent: VectorEntity = {
          id: makeId('arc'),
          type: 'arc',
          layer: activeLayer,
          params: {
            x: Number(c.x.toFixed(3)),
            y: Number(c.y.toFixed(3)),
            radius: Number(r.toFixed(3)),
            startAngle: Number(startAngle.toFixed(2)),
            endAngle: Number(endAngle.toFixed(2)),
          },
        };
        onCommitDoc({ ...doc, entities: [...doc.entities, ent] }, `已繪製圓弧 ${ent.id}`, [ent.id]);
        setDraftPoints([]);
      }
      return;
    }

    if (tool === 'spline') {
      setDraftPoints([...draftPoints, nextPt]);
      return;
    }

    if (tool === 'text') {
      const label = await promptValue('輸入註記文字內容：', 'NOTE');
      if (label && label.trim()) {
        const ent: VectorEntity = {
          id: makeId('text'),
          type: 'text',
          layer: activeLayer === 'geometry' ? 'notes' : activeLayer,
          params: { x: Number(nextPt.x.toFixed(3)), y: Number(nextPt.y.toFixed(3)), height: 3.5 },
          text: label.trim(),
        };
        onCommitDoc({ ...doc, entities: [...doc.entities, ent] }, `已加入註記文字`, [ent.id]);
      }
      return;
    }

    if (tool === 'move' || tool === 'copy') {
      if (!selected.length) {
        onError('請先選取要移動或複製的實體');
        return;
      }
      if (draftPoints.length === 0) {
        setDraftPoints([nextPt]);
      } else {
        const base = draftPoints[0];
        const dx = nextPt.x - base.x;
        const dy = nextPt.y - base.y;
        try {
          const next = tool === 'move' ? moveVectors(doc, selected, dx, dy) : copyEntities(doc, selected, dx, dy);
          onCommitDoc(next, `${tool === 'move' ? '已移動' : '已複製'}所選實體 (${dx.toFixed(1)}, ${dy.toFixed(1)})`);
          setDraftPoints([]);
          onToolDone?.();
        } catch (err) {
          onError(err instanceof Error ? err.message : '操作失敗');
          setDraftPoints([]);
        }
      }
      return;
    }

    if (tool === 'mirror') {
      if (!selected.length) {
        onError('請先選取要鏡射的實體');
        return;
      }
      if (draftPoints.length === 0) {
        setDraftPoints([nextPt]);
      } else {
        const p1 = draftPoints[0];
        try {
          const next = mirrorEntitiesAcrossLine(doc, selected, p1.x, p1.y, nextPt.x, nextPt.y, true);
          onCommitDoc(next, '已完成自訂軸線鏡射');
          setDraftPoints([]);
          onToolDone?.();
        } catch (err) {
          onError(err instanceof Error ? err.message : '鏡射失敗');
          setDraftPoints([]);
        }
      }
      return;
    }

    if (tool === 'align') {
      if (!selected.length) {
        onError('請先選取要對齊的實體');
        return;
      }
      const nextList = [...draftPoints, nextPt];
      if (nextList.length < 4) {
        setDraftPoints(nextList);
      } else {
        const [s1, d1, s2, d2] = nextList;
        try {
          const next = alignEntities(doc, selected, s1, s2, d1, d2, false);
          onCommitDoc(next, '已完成兩點對齊');
          setDraftPoints([]);
          onToolDone?.();
        } catch (err) {
          onError(err instanceof Error ? err.message : '對齊失敗');
          setDraftPoints([]);
        }
      }
      return;
    }

    if (tool.startsWith('dim-')) {
      const kindMap: Record<string, DimensionKind> = {
        'dim-linear': 'linear',
        'dim-aligned': 'aligned',
        'dim-radius': 'radius',
        'dim-diameter': 'diameter',
        'dim-angular': 'angular',
        'dim-ordinate': 'ordinate',
      };
      const kind = kindMap[tool] ?? 'aligned';
      if (kind === 'ordinate') {
        const ent: VectorEntity = {
          id: makeId('dim'),
          type: 'dimension',
          layer: 'dimensions',
          params: { offset: 10 },
          dimension: {
            kind: 'ordinate',
            anchors: [{ x: 0, y: 0 }, snapAnchorFromDraft(nextPt)],
            offset: 10,
            axis: 'x',
          },
        };
        onCommitDoc(syncAssociativeDimensions({ ...doc, entities: [...doc.entities, ent] }), `已建立座標尺寸`, [ent.id]);
        setDraftPoints([]);
        return;
      }
      if (kind === 'radius' || kind === 'diameter') {
        const targetId = nextPt.snap?.entityId;
        const target = targetId ? doc.entities.find(e => e.id === targetId && (e.type === 'circle' || e.type === 'arc')) : null;
        if (!target) {
          onError('請點選圓或圓弧以建立半徑／直徑尺寸');
          return;
        }
        const ent: VectorEntity = {
          id: makeId('dim'),
          type: 'dimension',
          layer: 'dimensions',
          params: { offset: 10 },
          dimension: {
            kind,
            anchors: [{ entityId: target.id, pointKey: 'center', x: nextPt.x, y: nextPt.y }],
            offset: 10,
          },
        };
        onCommitDoc(syncAssociativeDimensions({ ...doc, entities: [...doc.entities, ent] }), `已建立${kind === 'radius' ? '半徑' : '直徑'}關聯尺寸`, [ent.id]);
        setDraftPoints([]);
        return;
      }
      if (kind === 'angular') {
        const nextList = [...draftPoints, nextPt];
        if (nextList.length < 3) {
          setDraftPoints(nextList);
        } else {
          const ent: VectorEntity = {
            id: makeId('dim'),
            type: 'dimension',
            layer: 'dimensions',
            params: { offset: 12 },
            dimension: {
              kind: 'angular',
              anchors: nextList.map(snapAnchorFromDraft),
              offset: 12,
            },
          };
          onCommitDoc(syncAssociativeDimensions({ ...doc, entities: [...doc.entities, ent] }), '已建立角度關聯尺寸', [ent.id]);
          setDraftPoints([]);
        }
        return;
      }
      if (draftPoints.length === 0) {
        setDraftPoints([nextPt]);
      } else {
        const ent: VectorEntity = {
          id: makeId('dim'),
          type: 'dimension',
          layer: 'dimensions',
          params: { offset: 10 },
          dimension: {
            kind,
            anchors: [snapAnchorFromDraft(draftPoints[0]), snapAnchorFromDraft(nextPt)],
            offset: 10,
          },
        };
        onCommitDoc(syncAssociativeDimensions({ ...doc, entities: [...doc.entities, ent] }), `已建立${kind === 'linear' ? '線性' : '對齊'}關聯尺寸`, [ent.id]);
        setDraftPoints([]);
      }
    }
  }

  // Handle direct numeric entry on Dynamic HUD (Enter commits distance/angle or width/height)
  function commitHudNumeric() {
    if (!draftPoints.length) return;
    const base = draftPoints[draftPoints.length - 1];
    const pVal = Number(hudPrimary);
    const sVal = Number(hudSecondary);
    if (activeTool === 'rect') {
      const rw = Number.isFinite(pVal) && pVal > 0 ? pVal : Math.abs((cursorWorld?.x ?? base.x + 20) - base.x);
      const rh = Number.isFinite(sVal) && sVal > 0 ? sVal : Math.abs((cursorWorld?.y ?? base.y + 10) - base.y);
      commitPointAction({ x: base.x + rw, y: base.y + rh });
    } else if (activeTool === 'circle') {
      const r = Number.isFinite(pVal) && pVal > 0 ? pVal : 10;
      commitPointAction({ x: base.x + r, y: base.y });
    } else if (Number.isFinite(pVal) && pVal > 0) {
      const fallbackAngle = cursorWorld ? (Math.atan2(cursorWorld.y - base.y, cursorWorld.x - base.x) * 180) / Math.PI : 0;
      const deg = hudSecondary.trim() && Number.isFinite(sVal) ? sVal : fallbackAngle;
      const rad = (deg * Math.PI) / 180;
      commitPointAction({ x: base.x + Math.cos(rad) * pVal, y: base.y + Math.sin(rad) * pVal });
    }
    setHudPrimary('');
    setHudSecondary('');
    setHudEditing(false);
  }

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) return;
      if (e.key === 'Escape') {
        setDraftPoints([]);
        setMatchSourceId(null);
        setHudEditing(false);
        setHudPrimary('');
        setHudSecondary('');
        onToolDone?.();
        return;
      }
      if (e.key === 'Enter' && activeTool === 'spline' && draftPoints.length >= 2) {
        e.preventDefault();
        commitSpline(draftPoints);
        return;
      }
      if (!draftPoints.length) return;
      if (e.key === 'Tab') {
        e.preventDefault();
        setHudEditing(true);
        setHudField(prev => (prev === 'primary' ? 'secondary' : 'primary'));
        return;
      }
      if (e.key === 'Enter' && hudEditing) {
        e.preventDefault();
        commitHudNumeric();
        return;
      }
      if (e.key === 'Backspace' && hudEditing) {
        e.preventDefault();
        if (hudField === 'primary') setHudPrimary(v => v.slice(0, -1));
        else setHudSecondary(v => v.slice(0, -1));
        return;
      }
      if (/^[0-9.-]$/.test(e.key)) {
        e.preventDefault();
        setHudEditing(true);
        if (hudField === 'primary') setHudPrimary(v => v + e.key);
        else setHudSecondary(v => v + e.key);
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  function handleEntityClick(entity: VectorEntity, e: React.MouseEvent) {
    if (moved.current || e.shiftKey) return;
    if (activeTool === 'trim' || activeTool === 'extend') {
      e.stopPropagation();
      const raw = clientToWorld(e.clientX, e.clientY);
      if (!raw) return;
      try {
        const next = activeTool === 'trim'
          ? trimEntityAtPoint(doc, entity.id, raw)
          : extendEntityAtPoint(doc, entity.id, raw);
        onCommitDoc(next, `${activeTool === 'trim' ? '已修剪' : '已延伸'} ${entity.id}`);
      } catch (err) {
        onError(err instanceof Error ? err.message : '操作失敗');
      }
      return;
    }
    if (activeTool === 'matchprop') {
      e.stopPropagation();
      if (!matchSourceId) {
        setMatchSourceId(entity.id);
      } else if (matchSourceId !== entity.id) {
        try {
          const next = matchEntityProperties(doc, matchSourceId, [entity.id]);
          onCommitDoc(next, `已將 ${matchSourceId} 屬性複製至 ${entity.id}`);
        } catch (err) {
          onError(err instanceof Error ? err.message : '性質複製失敗');
        }
      }
      return;
    }
    if (activeTool === 'select') {
      e.stopPropagation();
      if (!isEntityVisible(doc, entity)) return;
      onSelect(entity.id, e.ctrlKey || e.metaKey);
      return;
    }
    // In drawing / dimension / point-pick tools, clicking on an entity falls through to canvas point pick (with OSNAP!)
  }

  function handleCanvasClick(e: React.MouseEvent<SVGSVGElement>) {
    if (moved.current || e.shiftKey) return;
    if (activeTool === 'select') {
      onSelect('', false);
      return;
    }
    if (activeTool === 'trim' || activeTool === 'extend' || activeTool === 'matchprop') return;
    const raw = clientToWorld(e.clientX, e.clientY);
    if (!raw) return;
    const { pt, hit } = resolvePointerWorld(raw);
    commitPointAction({ x: pt.x, y: pt.y, snap: hit });
  }

  const livePreview = useMemo(() => {
    if (!draftPoints.length || !cursorWorld) return null;
    const p1 = draftPoints[0];
    const p2 = cursorWorld;
    const strokeW = Math.max(0.35, worldScale * 1.1);
    if (activeTool === 'line' || activeTool === 'move' || activeTool === 'copy' || activeTool === 'mirror' || activeTool === 'dim-linear' || activeTool === 'dim-aligned') {
      return <line x1={p1.x} y1={p1.y} x2={p2.x} y2={p2.y} stroke="#38bdf8" strokeWidth={strokeW} strokeDasharray={`${strokeW * 4} ${strokeW * 3}`} pointerEvents="none" />;
    }
    if (activeTool === 'rect') {
      return <rect x={Math.min(p1.x, p2.x)} y={Math.min(p1.y, p2.y)} width={Math.abs(p2.x - p1.x)} height={Math.abs(p2.y - p1.y)} stroke="#38bdf8" strokeWidth={strokeW} strokeDasharray={`${strokeW * 4} ${strokeW * 3}`} fill="rgba(56,189,248,0.08)" pointerEvents="none" />;
    }
    if (activeTool === 'circle') {
      const r = Math.hypot(p2.x - p1.x, p2.y - p1.y);
      return <circle cx={p1.x} cy={p1.y} r={r} stroke="#38bdf8" strokeWidth={strokeW} strokeDasharray={`${strokeW * 4} ${strokeW * 3}`} fill="none" pointerEvents="none" />;
    }
    if (activeTool === 'spline') {
      const pts = [...draftPoints, p2].map(p => `${p.x},${p.y}`).join(' ');
      return <polyline points={pts} stroke="#38bdf8" strokeWidth={strokeW} strokeDasharray={`${strokeW * 4} ${strokeW * 3}`} fill="none" pointerEvents="none" />;
    }
    return null;
  }, [activeTool, cursorWorld, draftPoints, worldScale]);

  const liveMetrics = useMemo(() => {
    if (!cursorWorld) return null;
    const anchor = draftPoints.length ? draftPoints[draftPoints.length - 1] : null;
    if (!anchor) return { x: cursorWorld.x, y: cursorWorld.y, dist: null as number | null, angle: null as number | null, dx: null as number | null, dy: null as number | null };
    const dx = cursorWorld.x - anchor.x;
    const dy = cursorWorld.y - anchor.y;
    return {
      x: cursorWorld.x,
      y: cursorWorld.y,
      dist: Math.hypot(dx, dy),
      angle: (Math.atan2(dy, dx) * 180) / Math.PI,
      dx: Math.abs(dx),
      dy: Math.abs(dy),
    };
  }, [cursorWorld, draftPoints]);

  const showDynamicHud = cursorScreen && cursorWorld && (activeTool !== 'select' || snapHit);

  return (
    <div className="vector-stage">
      <svg
        ref={svgRef}
        className={`geometry-vector tool-${activeTool}`}
        aria-label="2D 向量圖面"
        viewBox={vb.join(' ')}
        onWheel={e => setZoom(old => Math.min(20, Math.max(0.2, old * (e.deltaY < 0 ? 1.15 : 1 / 1.15))))}
        onDoubleClick={() => {
          if (activeTool === 'spline' && draftPoints.length >= 2) {
            commitSpline(draftPoints);
          } else if (activeTool === 'select') {
            setZoom(1);
            setPan({ x: 0, y: 0 });
          }
        }}
        onPointerDown={e => {
          moved.current = false;
          if (e.button === 1 || e.shiftKey) {
            e.preventDefault();
            drag.current = { x: e.clientX, y: e.clientY };
            e.currentTarget.setPointerCapture(e.pointerId);
          }
        }}
        onPointerMove={e => {
          const rect = e.currentTarget.getBoundingClientRect();
          setCursorScreen({ x: e.clientX - rect.left, y: e.clientY - rect.top });
          if (drag.current) {
            const matrix = e.currentTarget.getScreenCTM();
            if (!matrix) return;
            const inverse = matrix.inverse();
            const previous = new DOMPoint(drag.current.x, drag.current.y).matrixTransform(inverse);
            const current = new DOMPoint(e.clientX, e.clientY).matrixTransform(inverse);
            setPan(old => ({ x: old.x - current.x + previous.x, y: old.y - current.y + previous.y }));
            drag.current = { x: e.clientX, y: e.clientY };
            moved.current = true;
            return;
          }
          const raw = clientToWorld(e.clientX, e.clientY);
          if (!raw) return;
          const { pt, hit } = resolvePointerWorld(raw);
          setCursorWorld(pt);
          setSnapHit(hit);
        }}
        onPointerLeave={() => {
          setCursorWorld(null);
          setCursorScreen(null);
          setSnapHit(null);
        }}
        onPointerUp={() => { drag.current = null; }}
        onPointerCancel={() => { drag.current = null; }}
        onClick={handleCanvasClick}
      >
        {visibleEntities.map(entity => {
          const locked = isEntityLocked(doc, entity);
          const isSel = selected.includes(entity.id);
          const isMatchSrc = matchSourceId === entity.id;
          const markup = vectorElement(entity, doc, { forOutput: false });
          return (
            <g
              key={entity.id}
              data-entity-id={entity.id}
              data-layer={entity.layer}
              data-locked={locked ? 'true' : undefined}
              className={[isSel ? 'is-selected' : '', locked ? 'is-locked' : '', isMatchSrc ? 'is-match-source' : ''].filter(Boolean).join(' ')}
              onClick={e => handleEntityClick(entity, e)}
            >
              <g dangerouslySetInnerHTML={{ __html: markup }} />
              {entity.type !== 'text' && entity.type !== 'hatch' && (
                <g
                  stroke="transparent"
                  strokeWidth={10}
                  style={{ pointerEvents: 'stroke' }}
                  dangerouslySetInnerHTML={{ __html: markup.replace(/\/>/g, ' vector-effect="non-scaling-stroke"/>') }}
                />
              )}
            </g>
          );
        })}

        {livePreview}

        {snapHit && (
          <g className="osnap-marker" pointerEvents="none">
            {snapHit.kind === 'endpoint' || snapHit.kind === 'quadrant' ? (
              <rect
                x={snapHit.x - worldScale * 4}
                y={snapHit.y - worldScale * 4}
                width={worldScale * 8}
                height={worldScale * 8}
                fill="none"
                stroke="#f59e0b"
                strokeWidth={worldScale * 1.4}
              />
            ) : snapHit.kind === 'midpoint' ? (
              <polygon
                points={`${snapHit.x},${snapHit.y - worldScale * 4.5} ${snapHit.x - worldScale * 4},${snapHit.y + worldScale * 3.5} ${snapHit.x + worldScale * 4},${snapHit.y + worldScale * 3.5}`}
                fill="none"
                stroke="#10b981"
                strokeWidth={worldScale * 1.4}
              />
            ) : (
              <circle
                cx={snapHit.x}
                cy={snapHit.y}
                r={worldScale * 4}
                fill="none"
                stroke="#22d3ee"
                strokeWidth={worldScale * 1.4}
              />
            )}
          </g>
        )}
      </svg>

      {showDynamicHud && cursorScreen && liveMetrics && (
        <div
          className="dynamic-hud"
          style={{
            left: Math.min(cursorScreen.x + 16, 720),
            top: Math.max(8, cursorScreen.y - 44),
          }}
        >
          {snapHit && <span className="dynamic-hud__snap">{snapKindLabel(snapHit.kind)}</span>}
          {draftPoints.length > 0 && liveMetrics.dist !== null ? (
            <div className="dynamic-hud__fields">
              <span className={hudEditing && hudField === 'primary' ? 'is-active' : ''}>
                {activeTool === 'rect' ? 'W' : activeTool === 'circle' ? 'R' : 'L'}:{' '}
                {hudEditing && hudPrimary ? hudPrimary : (activeTool === 'rect' ? liveMetrics.dx! : liveMetrics.dist).toFixed(1)}
              </span>
              {activeTool !== 'circle' && (
                <span className={hudEditing && hudField === 'secondary' ? 'is-active' : ''}>
                  {activeTool === 'rect' ? 'H' : '∠'}:{' '}
                  {hudEditing && hudSecondary ? hudSecondary : (activeTool === 'rect' ? liveMetrics.dy! : liveMetrics.angle!).toFixed(1)}
                  {activeTool === 'rect' ? '' : '°'}
                </span>
              )}
              <span className="dynamic-hud__hint">直接鍵入數值 · Tab 切換 · Enter 確認</span>
            </div>
          ) : (
            <span className="dynamic-hud__coords">
              X {liveMetrics.x.toFixed(1)} · Y {liveMetrics.y.toFixed(1)} {doc.settings.units}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
