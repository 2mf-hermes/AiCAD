import { confirmAction } from './ui/AppDialog';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { EngineeringWorkspace } from './ui/EngineeringWorkspace';
import { generate, inpaint, type RunProgress } from './core/pipeline/orchestrator';
import { DraftCache, generationKey, type DraftIssue, type PreparedGeneration } from './core/pipeline/draftCache';
import type { DraftSvg } from './core/pipeline/draft';
import { RunFailureDialog } from './ui/RunFailureDialog';
import { ReuseDraftDialog } from './ui/ReuseDraftDialog';
import { AnnotationEditDialog } from './ui/AnnotationEditDialog';
import { isTimeout, TimeoutError } from './core/net/transport';
import { userFacingReason } from './core/net/friendly';
import { deleteProject, listProjects, loadProject, saveProject, type ProjectMeta } from './core/projects';
import { ProviderError, type ProviderConfig, type ProviderId } from './core/providers/types';
import {
  createDefaultSettings,
  loadSettings,
  saveSettings,
  type Settings,
} from './core/settings';
import { createDefaultIntent, type Artboard, type DrawingIntent, type MaskRegion } from './core/types';
import { createDefaultCadWorkspace, syncManagedCadLayers, type CadDimensionEntity } from './core/cad';
import { dimensionGeometry } from './core/dimension';
import { createSafeId } from './core/projectSafety';
import { shouldOverlayLabels } from './core/textOverlay';
import {
  annotationBandHeight,
  annotationLayerId,
  annotationOverlayActive,
  annotationPrimitives,
  annotationRows,
  isAnnotationLayerId,
} from './core/annotationOverlay';
import { annotationPositionsFor } from './core/annotationPlacementMap';
import { sheetLayout } from './core/sheetLayout';
import { sheetFurniture, sheetViewHeight } from './core/sheetFurniture';
import { buildSheetSvg } from './core/sheetSvg';
import { rasterizeSheetSvg } from './core/sheetRaster';
import { cadSuitability, sheetToDxf } from './core/cadExport';
import { hasMeasurementRows } from './core/prompt/builder';
import { resolveRunTimeoutSec } from './core/runTimeout';
import { I18nProvider, useT } from './i18n';
import { DrawingCanvas } from './ui/DrawingCanvas';
import {
  IconClose,
  IconDimension,
  IconExport,
  IconCad,
  IconFolder,
  IconGenerate,
  IconHistory,
  IconMask,
  IconNew,
  IconSave,
  IconSettings,
  IconZoomFit,
} from './ui/icons';
import { IntentPanel } from './ui/IntentPanel';
import { DraftPanel } from './ui/DraftPanel';
import { Button, Dot, Field, Section, Select } from './ui/primitives';
import { SettingsSheet, type CategoryId } from './ui/SettingsSheet';
import { UpdatePromptDialog } from './ui/UpdatePromptDialog';
import { canAutoUpdate, updateBackend, type UpdateInfo } from './core/update';
import { ProjectSheet } from './ui/ProjectSheet';
import { CadToolbar } from './ui/CadToolbar';
import './ui/shell.css';
import './ui/cad-toolbar.css';
import './ui/utility-dialog.css';

type RunState =
  | { kind: 'idle' }
  | { kind: 'busy'; progress: RunProgress; startedAt: number; limitSec: number }
  | { kind: 'error'; message: string; hint?: string };

/* ============================================================================
   設定的載入是非同步的（值來自 %APPDATA% 的原生設定檔，透過宿主橋接讀取），
   所以這裡刻意分成兩層：

   App          持有 settings 與 hydrated 旗標，並提供 I18nProvider
   Workspace    真正的畫面；useT() 必須在 Provider 內側才取得到字典

   hydrated 旗標不是裝飾：若在讀檔完成前就讓「設定變更 → 寫檔」的 effect 跑起來，
   首次掛載時的預設值會立刻把使用者的設定檔覆蓋掉 —— 那正是「每次開啟都被重置」
   的第二種寫法。所以寫入 effect 一律等 hydrated 為真才動作。
   ========================================================================== */

export default function App() {
  const [settings, setSettings] = useState<Settings>(createDefaultSettings);
  const [hydrated, setHydrated] = useState(false);
  const [legacyWorkspace, setLegacyWorkspace] = useState(false);
  const [legacyProjectId, setLegacyProjectId] = useState<string | null>(null);
  /* 開機自動檢查的結果。與設定頁各自獨立：這邊只負責「啟動時發現有新版」
     就提示一次，不做下載（下載仍在設定 → 更新頁，流程與狀態機都完整）。 */
  const [autoUpdateInfo, setAutoUpdateInfo] = useState<UpdateInfo | null>(null);
  /* 開機更新提示按「前往更新」時，要直接把設定頁開到「更新」分頁。 */
  const [settingsCategory, setSettingsCategory] = useState<CategoryId | null>(null);

  useEffect(() => {
    let alive = true;
    void loadSettings().then((s) => {
      if (!alive) return;
      setSettings(s);
      setHydrated(true);
    });
    return () => {
      alive = false;
    };
  }, []);

  // 設定變更立即持久化：專業工具不該有「儲存」按鈕帶來的資料遺失風險
  useEffect(() => {
    if (!hydrated) return;
    void saveSettings(settings);
  }, [hydrated, settings]);

  /* 開機自動檢查更新（設定 → 更新 → 「自動檢查更新」，預設開啟）。
     這個開關以前沒有任何地方消費，是死設定 —— 現在接上了。
     三個刻意的設計：
     1) 等 hydrated：否則讀到的是預設值，會蓋掉使用者關掉自動檢查的選擇。
     2) 失敗靜默：開機第一秒不該被網路錯誤打斷，手動檢查仍在設定頁。
     3) 只提示、不在這裡下載：下載流程（進度、驗證、安裝）在設定頁，
       兩邊同時下載會讓 Go 端的單一視窗保護複雜化，沒有好處。 */
  useEffect(() => {
    if (!hydrated) return;
    if (!settings.updates.autoCheck) return;
    if (settings.updates.channel === 'none') return;
    if (!canAutoUpdate()) return; // 開發模式（瀏覽器沙箱）沒有 updater
    let alive = true;
    void updateBackend()
      .check(settings.updates.channel)
      .then((info) => {
        if (alive && info) setAutoUpdateInfo(info);
      })
      .catch(() => {
        /* 靜默：開機檢查失敗不顯示錯誤，使用者仍可手動檢查 */
      });
    return () => {
      alive = false;
    };
  }, [hydrated, settings.updates.autoCheck, settings.updates.channel]);

  // 主題套用：system 模式跟隨作業系統並即時響應
  useEffect(() => {
    const root = document.documentElement;
    if (settings.theme !== 'system') {
      root.dataset.theme = settings.theme;
      return;
    }
    const mq = window.matchMedia('(prefers-color-scheme: light)');
    const apply = () => {
      root.dataset.theme = mq.matches ? 'light' : 'dark';
    };
    apply();
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, [settings.theme]);

  return (
    <I18nProvider locale={settings.language}>
      {!legacyWorkspace && hydrated ? <EngineeringWorkspace settings={settings} onSettings={setSettings} onLegacy={(id) => { setLegacyProjectId(id ?? null); setLegacyWorkspace(true); }} settingsCategory={settingsCategory} onSettingsCategory={setSettingsCategory} /> : <Workspace
        onEngineering={() => setLegacyWorkspace(false)}
        initialProjectId={legacyProjectId}
        settings={settings}
        onSettings={setSettings}
        settingsCategory={settingsCategory}
        onSettingsCategory={setSettingsCategory}
      />}
      {autoUpdateInfo && (
        <UpdatePromptDialog
          version={autoUpdateInfo.version}
          onLater={() => setAutoUpdateInfo(null)}
          onGoToUpdate={() => {
            setAutoUpdateInfo(null);
            setSettingsCategory('updates');
          }}
        />
      )}
    </I18nProvider>
  );
}

function Workspace({
  onEngineering,
  initialProjectId,
  settings,
  onSettings,
  settingsCategory,
  onSettingsCategory,
}: {
  onEngineering: () => void;
  initialProjectId?: string | null;
  settings: Settings;
  onSettings: (s: Settings) => void;
  /** 設定頁要開啟的分頁；由 App 層的更新提示指定（updates）。 */
  settingsCategory: CategoryId | null;
  /** 切換設定頁分頁 */
  onSettingsCategory: (category: CategoryId | null) => void;
}) {
  const t = useT();
  const [settingsOpen, setSettingsOpen] = useState(false);
  /* App 層指定分頁時（例如開機更新提示的「前往更新」）自動開啟設定頁。 */
  useEffect(() => {
    if (settingsCategory) setSettingsOpen(true);
  }, [settingsCategory]);
  const [projectsOpen, setProjectsOpen] = useState(false);
  const [projectDialog, setProjectDialog] = useState<null | { kind: 'new' } | { kind: 'save'; value: string; copy?: boolean; closeAfter?: boolean } | { kind: 'delete'; id: string } | { kind: 'close' } | { kind: 'open'; id: string }>(null);
  const [projects, setProjects] = useState<ProjectMeta[]>([]);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [projectName, setProjectName] = useState('');
  const initialIntentRef = useRef(createDefaultIntent());
  const initialCadWorkspaceRef = useRef(createDefaultCadWorkspace());
  const [intent, setIntent] = useState<DrawingIntent>(initialIntentRef.current);
  const [history, setHistory] = useState<Artboard[]>([]);
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [masks, setMasks] = useState<MaskRegion[]>([]);
  const [maskMode, setMaskMode] = useState(false);
  const [zoomBoxMode, setZoomBoxMode] = useState(false);
  const [showGrid, setShowGrid] = useState(true);
  const [cadWorkspace, setCadWorkspace] = useState(initialCadWorkspaceRef.current);
  /* 工具繪圖跟著歷程走：cadWorkspace 只是「目前這一筆」的工作副本。
     切換歷程時先把畫面上這份寫回上一筆，再載入下一筆自己那份。先前它是整個
     程式的全域狀態，所以 A 圖畫的線會黏在 B 圖上（被回報的問題）。 */
  const cadWorkspaceRef = useRef(cadWorkspace);
  cadWorkspaceRef.current = cadWorkspace;
  const historyRef = useRef(history);
  historyRef.current = history;
  /** 目前畫面上這份工具繪圖屬於哪一筆歷程。載入專案／開新檔時由外部指定。 */
  const cadOwnerRef = useRef<string | null>(null);
  const flushCadWorkspace = useCallback((owner: string | null) => {
    if (!owner) return;
    const drawing = cadWorkspaceRef.current;
    setHistory((prev) => prev.map((board) => (board.id === owner ? { ...board, cadWorkspace: drawing } : board)));
  }, []);

  useEffect(() => {
    if (cadOwnerRef.current === currentId) return;
    const previous = cadOwnerRef.current;
    const incoming = currentId ? historyRef.current.find((board) => board.id === currentId) : undefined;
    cadOwnerRef.current = currentId;
    flushCadWorkspace(previous);
    setCadWorkspace(incoming?.cadWorkspace ?? createDefaultCadWorkspace());
  }, [currentId, flushCadWorkspace]);
  const [run, setRun] = useState<RunState>({ kind: 'idle' });
  const abortRef = useRef<AbortController | null>(null);
  const draftCacheRef = useRef(new DraftCache());
  const [generationFailure, setGenerationFailure] = useState<{ key: string; message: string } | null>(null);
  const [failureOpen, setFailureOpen] = useState(false);
  /* 右欄草稿區塊：文字模型這一輪畫出的線稿與精煉後提示詞。 */
  const [draftPreview, setDraftPreview] = useState<DraftSvg | null>(null);
  const [draftPrompt, setDraftPrompt] = useState('');
  /* 這一輪文字階段到底跑了什麼：'model' 有真跑模型、'skipped' 沒有可用文字模型被跳過。
     使用者要能看到「為什麼沒草稿」，否則只會覺得程式直接跳去生圖。 */
  const [draftStage, setDraftStage] = useState<'idle' | 'model' | 'skipped'>('idle');
  /* 沒有草稿時的原因：右欄要靠它把「跳過」與「失敗」分開講清楚。 */
  const [draftIssue, setDraftIssue] = useState<DraftIssue | null>(null);
  /* 第二次生圖前的「沿用或重新精煉」提示。 */
  const [reuseAskOpen, setReuseAskOpen] = useState(false);
  /* 產圖後的「修改標註」對話框。 */
  const [annotationEditOpen, setAnnotationEditOpen] = useState(false);
  const retryKey = useMemo(() => generationKey(intent, settings.canvas), [intent, settings.canvas.width, settings.canvas.height]);

  // Drawing changes invalidate text work; changing an engine or timeout does not.
  useEffect(() => {
    draftCacheRef.current.forget();
    setGenerationFailure(null);
    setFailureOpen(false);
    setReuseAskOpen(false);
  }, [retryKey]);
  const savedSnapshotRef = useRef(JSON.stringify({ intent: initialIntentRef.current, history: [], currentId: null, masks: [], showGrid: true, cadWorkspace: initialCadWorkspaceRef.current }));
  const projectSavingRef = useRef(false);
  const [projectSaving, setProjectSaving] = useState(false);

  const projectSnapshot = useMemo(() => JSON.stringify({ intent, history, currentId, masks, showGrid, cadWorkspace }), [cadWorkspace, currentId, history, intent, masks, showGrid]);
  const hasUnsavedChanges = projectSnapshot !== savedSnapshotRef.current;

  const current = useMemo(
    () => history.find((a) => a.id === currentId) ?? null,
    [history, currentId],
  );

  /** 刪除單筆歷程。刪掉目前檢視的版本時，順移到同位置的下一筆（沒有就退到上一筆）。 */
  const removeHistory = useCallback(
    (id: string) => {
      const index = history.findIndex((a) => a.id === id);
      if (index === -1) return;
      const next = history.filter((a) => a.id !== id);
      setHistory(next);
      if (currentId === id) {
        setCurrentId(next[Math.min(index, next.length - 1)]?.id ?? null);
        setMasks([]);
      }
    },
    [currentId, history],
  );

  useEffect(() => () => abortRef.current?.abort(), []);

  /**
   * 「修改標註」同時改兩份 intent 的同兩個欄位：
   * 目前圖面那一份決定圖上疊什麼，左欄那一份決定下次產圖要帶什麼選項。
   * 只覆蓋 annotation / text，其餘欄位（例如產圖後才改的提示詞）一律保留。
   */
  const patchSheetAnnotations = useCallback(
    (next: DrawingIntent) => {
      const patch = { annotation: next.annotation, text: next.text };
      setHistory((h) => h.map((board) => (board.id === currentId ? { ...board, intent: { ...board.intent, ...patch } } : board)));
      setIntent((value) => ({ ...value, ...patch }));
    },
    [currentId],
  );

  const busy = run.kind === 'busy';
  const ratio = settings.canvas.width / settings.canvas.height;

  const newProject = useCallback(() => {
    if (busy) return;
    setProjectDialog({ kind: 'new' });
  }, [busy]);

  const confirmNewProject = useCallback(() => {
    draftCacheRef.current.forget();
    setGenerationFailure(null);
    setFailureOpen(false);
    const nextIntent = createDefaultIntent();
    setProjectId(null);
    setProjectName('');
    setIntent(nextIntent);
    setHistory([]);
    setCurrentId(null);
    setMasks([]);
    setMaskMode(false);
    setZoomBoxMode(false);
    setShowGrid(true);
    const nextCadWorkspace = createDefaultCadWorkspace();
    cadOwnerRef.current = null;
    setCadWorkspace(nextCadWorkspace);
    savedSnapshotRef.current = JSON.stringify({ intent: nextIntent, history: [], currentId: null, masks: [], showGrid: true, cadWorkspace: nextCadWorkspace });
    setRun({ kind: 'idle' });
    setProjectDialog(null);
  }, []);

  const saveProjectWithName = useCallback(async (name: string, copy = false, closeAfter = false) => {
    const trimmedName = name.trim();
    if (!trimmedName || projectSavingRef.current) return;
    const id = copy || !projectId ? createSafeId('project') : projectId;
    /* 存檔時把「畫面上這份」工具繪圖一起寫進目前這筆歷程，否則剛畫的線
       只活在記憶體裡，下次開檔就不見了。 */
    const historyWithDrawing = currentId
      ? history.map((board) => (board.id === currentId ? { ...board, cadWorkspace: cadWorkspaceRef.current } : board))
      : history;
    projectSavingRef.current = true;
    setProjectSaving(true);
    try {
      await saveProject({ schemaVersion: 1, id, name: trimmedName, updatedAt: Date.now(), intent, history: historyWithDrawing, currentId, masks, showGrid, cadWorkspace });
      setProjectId(id);
      setProjectName(trimmedName);
      if (historyWithDrawing !== history) setHistory(historyWithDrawing);
      savedSnapshotRef.current = JSON.stringify({ intent, history: historyWithDrawing, currentId, masks, showGrid, cadWorkspace });
      setProjectDialog(null);
      setRun({ kind: 'idle' });
      if (closeAfter) await window.__AICAD_HOST_CLOSE_NOW__?.();
    } catch (e) {
      setRun({ kind: 'error', message: t.project.saveFailed(e instanceof Error ? e.message : String(e)) });
    } finally {
      projectSavingRef.current = false;
      setProjectSaving(false);
    }
  }, [cadWorkspace, currentId, history, intent, masks, projectId, projectSnapshot, showGrid, t]);

  const persistProject = useCallback(async () => {
    if (busy) return;
    const name = projectName.trim();
    if (!name) {
      setProjectDialog({ kind: 'save', value: intent.subject.trim() || t.app.untitled });
      return;
    }
    await saveProjectWithName(name);
  }, [busy, intent.subject, projectName, saveProjectWithName, t.app.untitled]);

  useEffect(() => {
    const requestClose = () => {
      if (projectSavingRef.current) return;
      if (hasUnsavedChanges) setProjectDialog({ kind: 'close' });
      else void window.__AICAD_HOST_CLOSE_NOW__?.();
    };
    window.__AICAD_REQUEST_CLOSE__ = requestClose;
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (!hasUnsavedChanges) return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', beforeUnload);
    return () => {
      delete window.__AICAD_REQUEST_CLOSE__;
      window.removeEventListener('beforeunload', beforeUnload);
    };
  }, [hasUnsavedChanges]);

  const showProjects = useCallback(async () => {
    try {
      setProjects(await listProjects());
      setProjectsOpen(true);
    } catch (e) {
      setRun({ kind: 'error', message: t.project.loadFailed(e instanceof Error ? e.message : String(e)) });
    }
  }, [t]);

  const loadingProjectRef = useRef(false);
  const loadSelectedProject = useCallback(async (id: string) => {
    if (loadingProjectRef.current || busy) return;
    loadingProjectRef.current = true;
    try {
      const project = await loadProject(id);
      draftCacheRef.current.forget();
      setGenerationFailure(null);
      setFailureOpen(false);
      setProjectId(project.id);
      setProjectName(project.name);
      setIntent(project.intent);
      setHistory(project.history);
      setCurrentId(project.currentId);
      setMasks(project.masks);
      setShowGrid(project.showGrid);
      /* 目前這筆歷程自己有工具繪圖就用它；舊檔（或還沒畫過）才退回專案層級的那份。 */
      const restoredCad = project.history.find((board) => board.id === project.currentId)?.cadWorkspace
        ?? project.cadWorkspace
        ?? createDefaultCadWorkspace();
      cadOwnerRef.current = project.currentId;
      setCadWorkspace(restoredCad);
      savedSnapshotRef.current = JSON.stringify({ intent: project.intent, history: project.history, currentId: project.currentId, masks: project.masks, showGrid: project.showGrid, cadWorkspace: restoredCad });
      setMaskMode(false);
      setZoomBoxMode(false);
      // 「不儲存」與直接開啟都必須在同一次操作中關閉確認框；不可留下遮罩要求再按取消。
      setProjectDialog(null);
      setProjectsOpen(false);
      setRun({ kind: 'idle' });
    } catch (e) {
      setRun({ kind: 'error', message: t.project.loadFailed(e instanceof Error ? e.message : String(e)) });
    } finally {
      loadingProjectRef.current = false;
    }
  }, [busy, t]);

  const openProject = useCallback(async (id: string) => {
    if (busy) return;
    if (hasUnsavedChanges) {
      setProjectDialog({ kind: 'open', id });
      return;
    }
    await loadSelectedProject(id);
  }, [busy, hasUnsavedChanges, loadSelectedProject]);

  const initialProjectLoaded = useRef(false);
  useEffect(() => {
    if (initialProjectId && !initialProjectLoaded.current) {
      initialProjectLoaded.current = true;
      void loadSelectedProject(initialProjectId);
    }
  }, [initialProjectId, loadSelectedProject]);

  const removeProject = useCallback(async (id: string) => {
    setProjectDialog({ kind: 'delete', id });
  }, []);

  const confirmRemoveProject = useCallback(async (id: string) => {
    try {
      await deleteProject(id);
      setProjects((items) => items.filter((item) => item.id !== id));
      if (id === projectId) {
        const nextIntent = createDefaultIntent();
        setProjectId(null);
        setProjectName('');
        setIntent(nextIntent);
        setHistory([]);
        setCurrentId(null);
        setMasks([]);
        setMaskMode(false);
        setZoomBoxMode(false);
        setShowGrid(true);
        const nextCadWorkspace = createDefaultCadWorkspace();
        cadOwnerRef.current = null;
        setCadWorkspace(nextCadWorkspace);
        savedSnapshotRef.current = JSON.stringify({ intent: nextIntent, history: [], currentId: null, masks: [], showGrid: true, cadWorkspace: nextCadWorkspace });
        setRun({ kind: 'idle' });
      }
      setProjectDialog(null);
    } catch (e) {
      setRun({ kind: 'error', message: t.project.deleteFailed(e instanceof Error ? e.message : String(e)) });
    }
  }, [projectId, t]);

  // 進行中時每秒推進一次，讓狀態列顯示「已等待 N 秒 / 上限 M 秒」。
  // 這是第一道使用者可見的證據：請求還活著、而且逾時上限確實是我設定的值。
  const [elapsedSec, setElapsedSec] = useState(0);
  useEffect(() => {
    if (run.kind !== 'busy') {
      setElapsedSec(0);
      return;
    }
    const startedAt = run.startedAt;
    const tick = () => setElapsedSec(Math.floor((Date.now() - startedAt) / 1000));
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [run.kind, run.kind === 'busy' ? run.startedAt : 0]);

  const enabledImage = useMemo(
    () => settings.providers.filter((provider) => provider.enabled && provider.capabilities.imageGenerate),
    [settings.providers],
  );
  const enabledText = useMemo(
    () => settings.providers.filter((provider) => provider.enabled && provider.capabilities.text),
    [settings.providers],
  );

  // 文字模型與生圖模型可能指向不同供應商；下方狀態列要分別顯示兩邊的就緒來源。
  const activeTextName = settings.activeTextProvider === 'none'
    ? undefined
    : settings.providers.find((provider) => provider.id === settings.activeTextProvider)?.name ?? enabledText[0]?.name;
  const activeImageName = settings.providers.find((provider) => provider.id === settings.activeImageProvider)?.name
    ?? enabledImage[0]?.name;

  const readyLabel = useMemo(() => {
    // 兩邊都設定且不同供應商 → 分開標示，避免使用者誤判實際生效的引擎。
    if (activeTextName && activeImageName && activeTextName !== activeImageName) {
      return `${t.status.readyText(activeTextName)} \u00b7 ${t.status.readyImage(activeImageName)}`;
    }
    if (activeImageName) {
      return activeImageName === activeTextName
        ? t.status.ready(activeImageName)
        : t.status.readyImage(activeImageName);
    }
    if (activeTextName) return t.status.readyText(activeTextName);
    return t.status.noEngine;
  }, [activeTextName, activeImageName, t.status]);

  const execute = useCallback(
    async (task: 'generate' | 'inpaint', reuseText = false) => {
      // Prevent double-clicks from starting overlapping paid requests.
      if (abortRef.current) return;
      const key = generationKey(intent, settings.canvas);
      const reused = task === 'generate' && reuseText ? draftCacheRef.current.peek(key) : undefined;
      if (reuseText && !reused) return;
      setFailureOpen(false);
      if (task === 'generate') {
        setGenerationFailure(null);
        if (!reused) draftCacheRef.current.forget();
        /* 新的一輪：清掉上一輪的草稿顯示，否則使用者會以為這次的草稿是舊的。 */
        if (!reused) {
          setDraftPreview(null);
          setDraftPrompt('');
          setDraftStage('idle');
          setDraftIssue(null);
        }
      }
      const ctrl = new AbortController();
      abortRef.current = ctrl;

      // 這一輪的時間預算取自「當前出圖引擎」的逾時設定 —— 狀態列要能誠實
      // 顯示上限，使用者才知道自己調的秒數確實生效了。
      const limitSec = resolveRunTimeoutSec(settings, task);
      const startedAt = Date.now();
      const deadline = window.setTimeout(() => ctrl.abort(new TimeoutError(limitSec * 1000)), limitSec * 1000);
      setRun({
        kind: 'busy',
        progress: { stage: 'drawing', note: t.status.preparing },
        startedAt,
        limitSec,
      });

      const deps = {
        settings,
        signal: ctrl.signal,
        onPrepared: (prepared: PreparedGeneration) => {
          if (task === 'generate' && abortRef.current === ctrl && !ctrl.signal.aborted) {
            draftCacheRef.current.remember(prepared);
            /* 同一份草稿也放進 state 顯示在右欄：使用者要能「看到」文字模型畫了什麼，
               不能只存在快取裡等到失敗要重用時才被想起。 */
            setDraftPreview(prepared.draft);
            setDraftPrompt(prepared.basePrompt);
            setDraftStage(prepared.textModelUsed ? 'model' : 'skipped');
            setDraftIssue(prepared.draftIssue ?? null);
          }
        },
        onProgress: (progress: RunProgress) =>
          setRun({ kind: 'busy', progress, startedAt, limitSec }),
      };

      try {
        const board =
          task === 'generate'
            ? await generate(intent, deps, { reuse: reused })
            : await inpaint(current as Artboard, masks, deps);

        ctrl.signal.throwIfAborted();
        if (task === 'generate') {
          setGenerationFailure(null);
        }
        setHistory((h) => [board, ...h].slice(0, 40));
        setCurrentId(board.id);
        setMasks([]);
        setMaskMode(false);
        setRun({ kind: 'idle' });
      } catch (e) {
        if (ctrl.signal.aborted && !isTimeout(ctrl.signal.reason)) {
          // 使用者主動取消：回到閒置，不當成錯誤。
          setRun({ kind: 'idle' });
          return;
        }
        // 逾時要說得非常清楚，並直接告訴使用者去哪裡調整 —— 這是先前「等很久
        // 卻什麼都沒發生」最需要的資訊。
        if (task === 'generate') {
          const message = isTimeout(e) || isTimeout(ctrl.signal.reason)
            ? t.status.timedOut(limitSec)
            : userFacingReason(e instanceof Error ? e.message : String(e), t.status.failed);
          setGenerationFailure({ key, message });
          setFailureOpen(true);
        }
        if (isTimeout(e) || isTimeout(ctrl.signal.reason)) {
          setRun({ kind: 'error', message: t.status.timedOut(limitSec) });
          return;
        }
        // 失敗訊息只留「發生什麼、下一步」，不帶來源（網址／主機／端點）。
        if (e instanceof ProviderError) {
          setRun({ kind: 'error', message: userFacingReason(e.message, t.status.failed), hint: e.hint });
        } else {
          setRun({ kind: 'error', message: userFacingReason(e instanceof Error ? e.message : String(e), t.status.failed) });
        }
      } finally {
        window.clearTimeout(deadline);
        if (abortRef.current === ctrl) abortRef.current = null;
      }
    },
    [current, intent, masks, settings, t],
  );

  const addMask = useCallback((r: Omit<MaskRegion, 'id' | 'instruction'>) => {
    setMasks((m) => [...m, { ...r, id: createSafeId('mask'), instruction: '' }]);
  }, []);

  /* 圖框配置：由標註選項推導；生圖提示詞、畫布預覽與匯出共用同一份幾何。 */
  /* 每個標註項目各自一個圖層，名稱由標註項目推導。
     為什麼要分層：尺寸標註與幾何公差是兩種不同性質的內容，
     全部揉成一層只能全開全關，使用者無法只留下他要看的那一項。 */
  const annotationLayerSpecs = useMemo(
    () =>
      current
        ? annotationRows(current.intent).map((row) => ({
            id: annotationLayerId(row.key),
            name: t.intent.annotationLayer(row.key),
          }))
        : [],
    [current, t],
  );
  /* 被使用者關掉的標註圖層：整組不畫。預覽與匯出共用同一份判斷，才不會「預覽沒有、匯出卻有」。 */
  const hiddenAnnotationLayers = useMemo(
    () =>
      new Set(
        cadWorkspace.layers
          .filter((layer) => isAnnotationLayerId(layer.id) && layer.visible === false)
          .map((layer) => layer.id),
      ),
    [cadWorkspace.layers],
  );
  /* 圖層對齊：標註項目增減時，標註圖層跟著增減；已存在的不動使用者調過的可見度與顏色。 */
  useEffect(() => {
    if (!current) return;
    const specs = annotationOverlayActive(current.intent) ? annotationLayerSpecs : [];
    setCadWorkspace((workspace) => syncManagedCadLayers(workspace, specs, isAnnotationLayerId));
  }, [annotationLayerSpecs, current, setCadWorkspace]);

  const sheet = useMemo(() => {
    if (!current) return null;
    /* 標註帶高度取自 annotationBandHeight()：它同時決定「生圖前要保留多高」與
       「生圖後標註疊在哪裡」，兩邊共用同一個值才不會差一截。 */
    const layout = sheetLayout({
      titleBlock: current.intent.annotation.titleBlock,
      measurements: hasMeasurementRows(current.intent),
      scaleBar: current.intent.annotation.scaleBar,
      annotation: annotationBandHeight(current.intent),
    });
    const viewHeight = sheetViewHeight(current.width, current.height);
    const furniture = sheetFurniture({
      layout,
      text: current.intent.text,
      measurements: current.intent.measurements,
      labels: { date: t.intent.sheetDate, scaleBar: t.intent.scaleBar },
      viewHeight,
    });
    return {
      viewHeight,
      furniture,
      layout,
      /* 預覽用的標註圖元與匯出共用同一個函式；生圖模型繪製模式不給，避免同一標註畫兩次。 */
      annotations: annotationOverlayActive(current.intent)
        ? annotationPrimitives({
            intent: current.intent,
            layout,
            viewHeight,
            /* 視圖模型判讀的位置；沒有就退回固定標註帶。 */
            placements: annotationPositionsFor(current, layout, viewHeight),
            /* 使用者關掉的標註圖層整組不畫。 */
            hidden: hiddenAnnotationLayers,
          })
        : [],
    };
  }, [current, hiddenAnnotationLayers, t]);

  /* 尺寸數值的文字圖層：畫布只畫得出一張圖，匯出（PNG／SVG／DXF）要走同一份數值。
     由 dimensionGeometry() 算出數值與位置，這裡只挑出「有字」的尺寸。 */
  const dimensionLabels = useMemo(() => {
    const source = current?.intent;
    if (!source) return [];
    return cadWorkspace.entities
      .filter((entity): entity is CadDimensionEntity => entity.kind === 'dimension')
      .map((entity) => dimensionGeometry(entity, cadWorkspace.entities).text)
      .filter((text) => text.value.trim().length > 0);
  }, [cadWorkspace.entities, current]);

  /** 匯出用：底圖、草稿向量、文字標示、圖框合成一張自足的 SVG。 */
  const composeSheet = useCallback(
    (withImage: boolean) => {
      if (!current || !sheet) return '';
      return buildSheetSvg({
        width: current.width,
        height: current.height,
        imageRef: withImage ? current.imageRef : undefined,
        draftSvg: current.draftSvg,
        labels: shouldOverlayLabels(current.intent) ? current.textLabels : undefined,
        furniture: sheet.furniture,
        layout: sheet.layout,
        /* 應用程式精確疊加模式：生圖完成後由程式把尺寸／公差／幾何公差／引線疊回去。
           生圖模型繪製模式交給模型自己畫，這裡整組不給，避免同一標註出現兩次。 */
        annotation: annotationOverlayActive(current.intent)
          ? {
              intent: current.intent,
              viewHeight: sheet.viewHeight,
              /* 視圖模型看過成品後回報的位置；沒有就退回固定標註帶。 */
              placements: annotationPositionsFor(current, sheet.layout, sheet.viewHeight),
              /* 關掉的標註圖層匯出時也不給，否則螢幕上看不到、DXF 裡卻跑出來。 */
              hidden: hiddenAnnotationLayers,
            }
          : undefined,
        /* 尺寸數值的文字圖層：幾何與畫布共用 dimensionGeometry()，數值才不會「畫布有、匯出沒有」。 */
        dimensionLabels,
        viewHeight: sheet.viewHeight,
        dark: current.intent.lineStyle === 'blueprint',
      });
    },
    [current, dimensionLabels, hiddenAnnotationLayers, sheet],
  );

  const exportPng = useCallback(async () => {
    if (!current) return;
    /* 草稿文字與圖框只疊在畫面上；匯出時要一起光柵化，否則 PNG 會少了它們。 */
    let href = current.imageRef;
    try {
      href = await rasterizeSheetSvg(composeSheet(true), current.width, current.height);
    } catch {
      href = current.imageRef;
    }
    const a = document.createElement('a');
    a.href = href;
    a.download = `aicad-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '')}.png`;
    a.click();
  }, [composeSheet, current]);

  /* 只有草稿是向量且圖面類型適合進 CAD 時才給 DXF；否則按鈕停用，
     免得使用者拿到一張只有圖框的空檔案。 */
  const cadReady = !!current && cadSuitability(current.intent.kind, current.draftSvg) === 'vector';

  const exportCad = useCallback(() => {
    if (!current || !sheet || !cadReady) return;
    const result = sheetToDxf({
      sheetSvg: composeSheet(false),
      cadEntities: cadWorkspace.entities,
      cadLayers: cadWorkspace.layers,
      paperHeight: Math.round((420 * sheet.viewHeight) / 1000),
      viewHeight: sheet.viewHeight,
    });
    const blob = new Blob([result.dxf], { type: 'application/dxf' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `aicad-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '')}.dxf`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 4000);
  }, [cadReady, cadWorkspace, composeSheet, current, sheet]);

  const canGenerate = !busy && intent.subject.trim().length > 0 && enabledImage.length > 0;
  const canInpaint =
    !busy && !!current && masks.length > 0 && masks.every((m) => m.instruction.trim().length > 0);

  // 下拉選項加上群組小標題：引擎清單混著「雲端／本機／不使用」三種性質，
  // 沒有標題時使用者只能靠名稱猜，這是最容易選錯的一個控制項。
  // Select 的分組只認「相鄰」，所以這裡直接按組別接起來，不另外排序。
  const textProviderOptions = useMemo(() => {
    const all = settings.providers.filter((provider) => provider.enabled && provider.capabilities.text);
    const opt = (provider: ProviderConfig) => ({
      value: provider.id as ProviderId | 'none',
      label: t.right.refineWith(provider.name),
      note: provider.enabled ? undefined : t.right.disabledSuffix,
      group: provider.type === 'local' ? t.right.groupLocal : t.right.groupCloud,
    });
    return [
      ...all.filter((provider) => provider.type !== 'local').map(opt),
      ...all.filter((provider) => provider.type === 'local').map(opt),
      {
        value: 'none' as ProviderId | 'none',
        label: t.right.noRefine,
        note: undefined,
        group: t.right.groupOff,
      },
    ];
  }, [settings.providers, t]);

  const imageProviderOptions = useMemo(() => {
    const all = settings.providers.filter((provider) => provider.enabled && provider.capabilities.imageGenerate);
    const opt = (provider: ProviderConfig) => ({
      value: provider.id,
      label: provider.name,
      note: provider.enabled ? undefined : t.right.disabledSuffix,
      group: provider.type === 'local' ? t.right.groupLocal : t.right.groupCloud,
    });
    return [...all.filter((provider) => provider.type !== 'local').map(opt), ...all.filter((provider) => provider.type === 'local').map(opt)];
  }, [settings.providers, t]);

  return (
    <div className="shell">
      <header className="titlebar">
        <div className="titlebar__brand">
          <IconDimension size={15} className="titlebar__mark" />
          <span className="titlebar__name">AiCAD</span>
        </div>
        <span className="titlebar__doc">
          {current
            ? t.app.docTitle(
                history.length - history.indexOf(current),
                current.width,
                current.height,
              )
            : projectName || t.app.untitled}
        </span>
        <div className="titlebar__spacer" />
        <div className="titlebar__actions">
          <button type="button" className="iconbtn" aria-label={t.project.newProject} title={t.project.newProject} disabled={busy} onClick={newProject}>
            <IconNew size={16} />
          </button>
          <button type="button" className="iconbtn" aria-label={t.project.openProject} title={t.project.openProject} disabled={busy} onClick={() => void showProjects()}>
            <IconFolder size={16} />
          </button>
          <button type="button" className="iconbtn" aria-label={t.project.saveProject} title={t.project.saveProject} disabled={busy} onClick={() => void persistProject()}>
            <IconSave size={16} />
          </button>
          <Button size="sm" disabled={busy || projectSaving} onClick={() => setProjectDialog({ kind: 'save', copy: true, value: projectName || intent.subject.trim() || t.app.untitled })}>{t.project.saveAs}</Button>
          <button
            type="button"
            className="iconbtn"
            aria-label={t.app.exportPng}
            title={t.app.exportPng}
            disabled={!current}
            onClick={exportPng}
            style={!current ? { opacity: 0.35 } : undefined}
          >
            <IconExport size={16} />
          </button>
          {/* 只有草稿是向量、且圖面類型適合進 CAD 時才出現，免得匯出一張空檔案。 */}
          {cadReady && (
            <button type="button" className="iconbtn" aria-label={t.app.exportCad} title={t.app.exportCad} onClick={exportCad}>
              <IconCad size={16} />
            </button>
          )}
          <button
            type="button"
            className="iconbtn"
            aria-label={t.app.preferences}
            title={t.app.preferences}
            aria-pressed={settingsOpen}
            onClick={() => {
              onSettingsCategory('general');
              setSettingsOpen(true);
            }}
          >
            <IconSettings size={16} />
          </button>
        </div>
      </header>

      <div className="body">
        {/* ---- 左欄：意圖建構 ---- */}
        <aside className="panel panel--left">
          <div className="panel__head">
            <span className="panel__head-title">{t.left.title}</span>
          </div>
          <div className="panel__scroll">
            <IntentPanel
              intent={intent}
              onChange={setIntent}
              canEditAnnotations={Boolean(current)}
              onEditAnnotations={() => setAnnotationEditOpen(true)}
            />
          </div>
          <div className="panel__foot">
            <Button variant="primary" block disabled={!canGenerate} onClick={() => {
              if (generationFailure?.key === retryKey) setFailureOpen(true);
              /* 已經產生過一次圖：精煉提示詞與草稿都還在，先問要不要沿用。 */
              else if (draftCacheRef.current.peek(retryKey)) setReuseAskOpen(true);
              else void execute('generate');
            }}>
              <IconGenerate size={16} />
              {busy ? t.left.generating : t.left.generate}
            </Button>
            {enabledImage.length === 0 && <p className="field__hint">{t.left.noEngine}</p>}
            {busy && (
              <Button variant="ghost" block onClick={() => abortRef.current?.abort()}>
                {t.common.cancel}
              </Button>
            )}
          </div>
        </aside>

        {/* ---- 中央：畫布 ---- */}
        <main className="stage">
          <CadToolbar value={cadWorkspace} onChange={setCadWorkspace} />
          <div className="stage__toolbar">
            <button
              type="button"
              className="iconbtn"
              aria-label={t.stage.maskMode}
              title={t.stage.maskModeHint}
              aria-pressed={maskMode}
              disabled={!current}
              onClick={() => setMaskMode((v) => !v)}
              style={!current ? { opacity: 0.35 } : undefined}
            >
              <IconMask size={16} />
            </button>
            <button
              type="button"
              className="iconbtn"
              aria-label="框選範圍縮放"
              title="框選範圍縮放"
              aria-pressed={zoomBoxMode}
              disabled={!current}
              onClick={() => {
                setMaskMode(false);
                setZoomBoxMode((value) => !value);
              }}
              style={!current ? { opacity: 0.35 } : undefined}
            >
              <IconDimension size={16} />
            </button>
            <button
              type="button"
              className="iconbtn"
              aria-label={t.stage.grid}
              title={t.stage.grid}
              aria-pressed={showGrid}
              onClick={() => setShowGrid((v) => !v)}
            >
              <IconZoomFit size={16} />
            </button>
            <div className="stage__spacer" />
            <span className="stage__meta num">
              {settings.canvas.width} × {settings.canvas.height}
            </span>
          </div>

          <div className="stage__viewport">
            {busy && (
              <div className="progress">
                <div className="progress__bar" />
              </div>
            )}
            <DrawingCanvas
              artboard={current}
              ratio={ratio}
              masks={masks}
              furniture={sheet?.furniture ?? []}
              furnitureHeight={sheet?.viewHeight ?? 700}
              annotations={sheet?.annotations ?? []}
              showGrid={showGrid}
              maskMode={maskMode}
              zoomBoxMode={zoomBoxMode}
              cadWorkspace={cadWorkspace}
              onCadWorkspaceChange={setCadWorkspace}
              onZoomBoxModeChange={setZoomBoxMode}
              onAddMask={addMask}
            />
          </div>
        </main>

        {/* ---- 右欄：檢視器 ---- */}
        <aside className="panel panel--right">
          <div className="panel__head">
            <span className="panel__head-title">
              {maskMode || masks.length > 0 ? t.right.titleInpaint : t.right.titleEngine}
            </span>
          </div>
          <div className="panel__scroll">
            <Section variant="block" title={t.right.refineEngine}>
              <Select<ProviderId | 'none'>
                ariaLabel={t.right.refineEngine}
                value={settings.activeTextProvider}
                onChange={(activeTextProvider) => onSettings({ ...settings, activeTextProvider })}
                options={textProviderOptions}
              />
              <p className="field__hint">
                {enabledText.length > 0 ? t.right.refineOn : t.right.refineOff}
              </p>
            </Section>
            <Section variant="block" title={t.right.imageEngine}>
              <Select<ProviderId>
                ariaLabel={t.right.imageEngine}
                value={settings.activeImageProvider}
                onChange={(activeImageProvider) => onSettings({ ...settings, activeImageProvider })}
                options={imageProviderOptions}
              />
              <p className="field__hint">{t.right.imageEngineHint}</p>
            </Section>

            {/* 草稿區塊緊接在出圖引擎之後：使用者剛選完引擎，接下來最想知道的就是
                文字模型這一輪準備了什麼草稿與提示詞。 */}
            <DraftPanel
              draft={draftPreview}
              prompt={draftPrompt}
              dark={current?.intent.lineStyle === 'blueprint'}
              busy={run.kind === 'busy' && (run.progress.stage === 'refining' || run.progress.stage === 'drafting')}
              stage={draftStage}
              issue={draftIssue}
            />

            <Section variant="block" title={t.right.masks} aside={<span className="field__hint num">{masks.length}</span>}>
              {masks.length === 0 ? (
                <p className="empty-note">
                  {current ? t.right.maskEmptyReady : t.right.maskEmptyNoImage}
                </p>
              ) : (
                <div className="masklist">
                  {masks.map((m, i) => (
                    <div className="maskcard" key={m.id}>
                      <div className="maskcard__head">
                        <span className="maskcard__id">{t.right.maskLabel(i + 1)}</span>
                        <span className="maskcard__geo num">
                          {Math.round(m.w * 100)}% × {Math.round(m.h * 100)}%
                        </span>
                        <div className="stage__spacer" />
                        <button
                          type="button"
                          className="btn btn--ghost btn--sm"
                          onClick={() => setMasks((v) => v.filter((x) => x.id !== m.id))}
                        >
                          {t.common.remove}
                        </button>
                      </div>
                      <textarea
                        className="textarea"
                        style={{ minHeight: 56 }}
                        value={m.instruction}
                        placeholder={t.right.maskPlaceholder}
                        onChange={(e) =>
                          setMasks((v) =>
                            v.map((x) => (x.id === m.id ? { ...x, instruction: e.target.value } : x)),
                          )
                        }
                      />
                    </div>
                  ))}
                  <Button variant="primary" block disabled={!canInpaint} onClick={() => void execute('inpaint')}>
                    <IconMask size={16} />
                    {t.right.redraw}
                  </Button>
                </div>
              )}
            </Section>

            <Section
              variant="block"
              title={t.right.history}
              aside={
                history.length > 0 ? (
                  <span className="field__hint num">{history.length}</span>
                ) : (
                  <IconHistory size={13} />
                )
              }
            >
              {history.length === 0 ? (
                <p className="empty-note">{t.right.historyEmpty}</p>
              ) : (
                <div className="history">
                  {history.map((a) => (
                    <div className="history__cell" key={a.id}>
                      <button
                        type="button"
                        className="history__item"
                        aria-current={a.id === currentId}
                        title={new Date(a.createdAt).toLocaleTimeString()}
                        onClick={() => {
                          setCurrentId(a.id);
                          setMasks([]);
                        }}
                      >
                        <img src={a.imageRef} alt="" />
                      </button>
                      <button
                        type="button"
                        className="history__del"
                        aria-label={t.right.historyDelete}
                        title={t.right.historyDelete}
                        onClick={() => removeHistory(a.id)}
                      >
                        <IconClose size={12} />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </Section>

            {current && (
              <>
                <Section variant="block" title={t.right.params}>
                  <Field label={t.right.engine}>
                    <input
                      className="input"
                      readOnly
                      value={settings.providers.find((provider) => provider.id === current.providerId)?.name ?? current.providerId}
                    />
                  </Field>
                  <Field label={t.right.model}>
                    <input className="input" readOnly value={current.model} />
                  </Field>
                  <Field label={t.right.resolvedPrompt} hint={t.right.resolvedPromptHint}>
                    <textarea
                      className="textarea selectable"
                      readOnly
                      style={{ minHeight: 110, fontSize: 'var(--fs-caption)' }}
                      value={current.resolvedPrompt}
                    />
                  </Field>
                </Section>
              </>
            )}
          </div>
        </aside>
      </div>

      <footer className="statusbar">
        <span className="statusbar__group">
          <Dot state={busy ? 'busy' : run.kind === 'error' ? 'danger' : enabledImage.length || enabledText.length ? 'ok' : 'warn'} />
          {busy
            ? `${run.progress.note} · ${t.status.elapsed(elapsedSec, run.limitSec)}`
            : run.kind === 'error'
              ? `${run.message}${run.hint ? ` — ${run.hint}` : ''}`
              : readyLabel}
        </span>
        <div className="statusbar__spacer" />
        <span className="statusbar__group num">
          {maskMode ? t.status.maskMode : t.status.viewMode} · {t.status.history(history.length)}
        </span>
      </footer>

      {failureOpen && generationFailure && !busy && (
        <RunFailureDialog
          message={generationFailure.message}
          canReuse={generationFailure.key === retryKey && !!draftCacheRef.current.peek(retryKey)}
          canGenerate={canGenerate}
          onClose={() => setFailureOpen(false)}
          onReuse={() => void execute('generate', true)}
          onRestart={() => void execute('generate')}
        />
      )}
      {reuseAskOpen && !busy && (
        <ReuseDraftDialog
          onClose={() => setReuseAskOpen(false)}
          onReuse={() => { setReuseAskOpen(false); void execute('generate', true); }}
          onRefine={() => { setReuseAskOpen(false); void execute('generate'); }}
        />
      )}
      {/* 修改標註：改的是目前檢視的圖面；圖被刪掉就沒有對象可改，直接收起。 */}
      {annotationEditOpen && current && (
        <AnnotationEditDialog
          intent={current.intent}
          onChange={patchSheetAnnotations}
          onClose={() => setAnnotationEditOpen(false)}
        />
      )}
      {settingsOpen && (
        <SettingsSheet
          settings={settings}
          onChange={onSettings}
          initialCategory={settingsCategory ?? 'general'}
          onClose={() => setSettingsOpen(false)}
        />
      )}
      {projectsOpen && (
        <ProjectSheet projects={projects} busy={busy} onOpen={(id) => void openProject(id)} onDelete={(id) => void removeProject(id)} onClose={() => setProjectsOpen(false)} />
      )}
      <button className="legacy-engineering-return" disabled={busy} onClick={async () => { if (!hasUnsavedChanges || await confirmAction(t.project.closeConfirm)) onEngineering(); }}>3D／2D 工作區</button>
      {projectDialog && (
        <div className="utility-dialog-backdrop" role="presentation" onMouseDown={() => { if (!projectSaving) setProjectDialog(null); }}>
          <section className="utility-dialog" role="dialog" aria-modal="true" aria-labelledby="project-dialog-title" onMouseDown={(event) => event.stopPropagation()}>
            <div className="utility-dialog__content">
              <h2 id="project-dialog-title" className="utility-dialog__title">
                {projectDialog.kind === 'save' ? (projectDialog.copy ? t.project.saveAs : t.project.namePrompt) : projectDialog.kind === 'new' ? t.project.newProject : projectDialog.kind === 'close' || projectDialog.kind === 'open' ? t.project.closeTitle : t.project.deleteConfirm}
              </h2>
              {projectDialog.kind === 'new' && <p className="utility-dialog__message">{t.project.newConfirm}</p>}
              {projectDialog.kind === 'delete' && <p className="utility-dialog__message">{t.project.deleteConfirm}</p>}
              {projectDialog.kind === 'close' && <p className="utility-dialog__message">{t.project.closeConfirm}</p>}
              {projectDialog.kind === 'open' && <p className="utility-dialog__message">{t.project.closeConfirm}</p>}
              {projectDialog.kind === 'save' && (
                <input
                  className="input utility-dialog__input"
                  autoFocus
                  value={projectDialog.value}
                  aria-label={t.project.namePrompt}
                  disabled={projectSaving}
                  onChange={(event) => setProjectDialog({ ...projectDialog, value: event.target.value })}
                  onKeyDown={(event) => {
                    if (event.key === 'Escape') setProjectDialog(null);
                    if (event.key === 'Enter' && !event.nativeEvent.isComposing) void saveProjectWithName(projectDialog.value, projectDialog.copy, projectDialog.closeAfter);
                  }}
                />
              )}
            </div>
            <div className="utility-dialog__actions">
              <Button variant="secondary" disabled={projectSaving} onClick={() => setProjectDialog(null)}>{t.common.cancel}</Button>
              {projectDialog.kind === 'close' && (
                <Button variant="secondary" onClick={() => void window.__AICAD_HOST_CLOSE_NOW__?.()}>{t.project.discardChanges}</Button>
              )}
              {projectDialog.kind === 'open' && (
                <Button variant="secondary" onClick={() => void loadSelectedProject(projectDialog.id)}>{t.project.discardChanges}</Button>
              )}
              <Button
                variant="primary"
                disabled={projectSaving || (projectDialog.kind === 'save' && !projectDialog.value.trim())}
                onClick={() => {
                  if (projectDialog.kind === 'new') confirmNewProject();
                  else if (projectDialog.kind === 'delete') void confirmRemoveProject(projectDialog.id);
                  else if (projectDialog.kind === 'close') {
                    if (!projectName.trim()) setProjectDialog({ kind: 'save', closeAfter: true, value: intent.subject.trim() || t.app.untitled });
                    else void saveProjectWithName(projectName, false, true);
                  } else if (projectDialog.kind === 'open') void loadSelectedProject(projectDialog.id);
                  else void saveProjectWithName(projectDialog.value, projectDialog.copy, projectDialog.closeAfter);
                }}
              >
                {projectDialog.kind === 'save' || projectDialog.kind === 'close' ? t.common.save : projectDialog.kind === 'open' ? t.project.openProject : projectDialog.kind === 'new' ? t.project.newProject : t.common.remove}
              </Button>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
