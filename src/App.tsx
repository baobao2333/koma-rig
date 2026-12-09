import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Sparkles,
  Download,
  Layers,
  KeyRound,
  Crosshair,
  Video,
  RotateCcw,
  Loader2,
  Plus,
  MousePointer2,
  Eye,
  Wind,
  Activity,
  Grid3X3,
} from 'lucide-react';
import type {
  AvatarLandmarks,
  AvatarModel,
  ExpressionId,
  MotionId,
  RigParams,
  RigPart,
  StageBackground,
  ViewerSettings,
} from './types/rig';
import {
  DEFAULT_RIG_PARAMS,
  EXPRESSION_PRESETS,
  MOTION_PRESETS,
} from './engine/presets';
import { SAKURA_PRESET_MODEL } from './engine/defaultPreset';
import { Live2DStage } from './components/Live2DStage';
import { PartsLayerRail } from './components/PartsLayerRail';
import { ParamSidebar } from './components/ParamSidebar';
import { CreatorModal } from './components/CreatorModal';
import { ApiSettingsModal } from './components/ApiSettingsModal';
import {
  type HealthResponse,
  checkApiHealth,
  regeneratePartApi,
} from './services/api';
import { exportRigBundleZip, exportRigLayersPsd } from './utils/exporter';

const STAGE_SWATCHES: Array<{ id: StageBackground; label: string; color: string; ring: string }> = [
  { id: 'paper', label: '画纸', color: '#F3F0E8', ring: '#CFC8BC' },
  { id: 'grid', label: '透明格', color: '#E2DDD2', ring: '#BFB8AA' },
  { id: 'chroma', label: '绿幕', color: '#00D62B', ring: '#059669' },
  { id: 'ink', label: '墨暗', color: '#181C26', ring: '#334155' },
];

export default function App() {
  const [model, setModel] = useState<AvatarModel>(SAKURA_PRESET_MODEL);
  const [params, setParams] = useState<RigParams>({ ...DEFAULT_RIG_PARAMS });
  const [liveParams, setLiveParams] = useState<RigParams>({ ...DEFAULT_RIG_PARAMS });
  const [activeExpression, setActiveExpression] = useState<ExpressionId>('normal');
  const [activeMotion, setActiveMotion] = useState<{ id: MotionId; startedAt: number } | null>(null);
  const [fps, setFps] = useState<number>(60);
  const [highlightedPartId, setHighlightedPartId] = useState<string | null>(null);
  const [resetCameraTrigger, setResetCameraTrigger] = useState(0);

  const [settings, setSettings] = useState<ViewerSettings>({
    dragFollow: true,
    autoBlink: true,
    autoBreath: true,
    physicsEnabled: true,
    showMesh: false,
    editLandmarks: false,
    background: 'paper',
  });

  const [creatorOpen, setCreatorOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [apiHealth, setApiHealth] = useState<HealthResponse | null>(null);
  const healthRequest = useRef<AbortController | null>(null);
  const imageGenHealth = apiHealth?.imageGen ?? null;
  const hasImageGenReady = imageGenHealth?.ready ?? false;
  const hasPostProcessKey = apiHealth?.hasKey ?? false;
  const apiStatus = hasImageGenReady
    ? (hasPostProcessKey ? '双引擎就绪' : '生图就绪 · 待配拆件')
    : (hasPostProcessKey ? '拆件就绪 · 待配生图' : 'API 设置');
  const [isExporting, setIsExporting] = useState(false);
  const [isExportingPsd, setIsExportingPsd] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => {
      setToast((curr) => (curr === msg ? null : curr));
    }, 3200);
  }, []);

  const refreshHealth = useCallback(async () => {
    healthRequest.current?.abort();
    const controller = new AbortController();
    healthRequest.current = controller;
    try {
      const health = await checkApiHealth(undefined, controller.signal);
      if (!controller.signal.aborted) setApiHealth(health);
    } catch (err) {
      if (controller.signal.aborted) return;
      setApiHealth(null);
      console.warn('[KomaRig] API 状态检查失败。', err instanceof Error ? err.name : '请求失败');
    }
  }, []);

  useEffect(() => {
    void refreshHealth();
    return () => healthRequest.current?.abort();
  }, [refreshHealth]);

  const openApiSettings = () => {
    setSettingsOpen(true);
    void refreshHealth();
  };

  const handleParamChange = useCallback(<K extends keyof RigParams>(key: K, value: RigParams[K]) => {
    setParams((prev) => ({ ...prev, [key]: value }));
  }, []);

  const handleExpressionClick = useCallback((exprId: ExpressionId) => {
    setActiveExpression(exprId);
    const preset = EXPRESSION_PRESETS.find((e) => e.id === exprId);
    if (!preset) return;
    setParams((prev) => ({
      ...prev,
      angleX: 0,
      angleY: 0,
      angleZ: 0,
      eyeBallX: 0,
      eyeBallY: 0,
      ...preset.overrides,
    }));
  }, []);

  const handleMotionClick = useCallback((motionId: MotionId) => {
    setActiveMotion({ id: motionId, startedAt: performance.now() });
  }, []);

  const handleResetParams = useCallback(() => {
    setActiveExpression('normal');
    setActiveMotion(null);
    setParams({ ...DEFAULT_RIG_PARAMS });
    showToast('所有骨骼参数已归零');
  }, [showToast]);

  const toggleSetting = useCallback(
    (key: 'dragFollow' | 'autoBlink' | 'autoBreath' | 'physicsEnabled' | 'showMesh' | 'editLandmarks') => {
      setSettings((s) => ({ ...s, [key]: !s[key] }));
    },
    []
  );

  const handleTogglePartVisible = useCallback((partId: string) => {
    setModel((m) => ({
      ...m,
      parts: m.parts.map((p) => (p.id === partId ? { ...p, visible: !p.visible } : p)),
    }));
  }, []);

  const handleMovePartZ = useCallback((partId: string, dir: 'up' | 'down') => {
    setModel((m) => ({
      ...m,
      parts: m.parts.map((p) =>
        p.id === partId ? { ...p, zIndex: Math.max(1, p.zIndex + (dir === 'up' ? 3 : -3)) } : p
      ),
    }));
  }, []);

  const handleLandmarksChange = useCallback((nextLandmarks: AvatarLandmarks) => {
    setModel((m) => ({
      ...m,
      landmarks: nextLandmarks,
      parts: m.parts.map((p) => {
        if (p.role === 'twin_tail_l') return { ...p, pivot: nextLandmarks.hairRootL };
        if (p.role === 'twin_tail_r') return { ...p, pivot: nextLandmarks.hairRootR };
        if (p.role === 'head_base' || p.role === 'body') return { ...p, pivot: nextLandmarks.headPivot };
        return p;
      }),
    }));
  }, []);

  const handleRegeneratePart = useCallback(
    async (part: RigPart) => {
      try {
        showToast(`正在调用 Nano Banana 3 重新拆解「${part.name}」...`);
        const res = await regeneratePartApi({
          sourceImageUrl: model.sourceImageUrl,
          role: part.role,
          landmarks: model.landmarks,
        });
        setModel((m) => ({
          ...m,
          parts: m.parts.map((p) =>
            p.id === part.id ? { ...p, imageUrl: res.part.imageUrl, source: 'nano-banana-3' } : p
          ),
        }));
        showToast(`「${part.name}」重绘并热更新完成`);
      } catch (err: any) {
        showToast(err?.message || '重绘部件失败');
      }
    },
    [model.sourceImageUrl, model.landmarks, showToast]
  );

  const handleExportZip = useCallback(async () => {
    if (isExporting) return;
    setIsExporting(true);
    try {
      await exportRigBundleZip(model);
      showToast('已导出透明 PNG 部件包与 rig.model.json');
    } catch {
      showToast('导出失败，请重试');
    } finally {
      setIsExporting(false);
    }
  }, [isExporting, model, showToast]);

  const handleExportPsd = useCallback(async () => {
    if (isExportingPsd) return;
    setIsExportingPsd(true);
    try {
      await exportRigLayersPsd(model);
      showToast(`已导出多图层 PSD（${model.parts.length} 层，兼容 Krita / PS）`);
    } catch (err: any) {
      showToast(err?.message || '导出 PSD 失败，请重试');
    } finally {
      setIsExportingPsd(false);
    }
  }, [isExportingPsd, model, showToast]);

  const handleModelReady = useCallback(
    (newModel: AvatarModel) => {
      setModel(newModel);
      setActiveExpression('normal');
      setActiveMotion(null);
      setParams({ ...DEFAULT_RIG_PARAMS });
      setResetCameraTrigger((n) => n + 1);
      showToast(`已载入「${newModel.name}」（${newModel.parts.length} 个 Live2D 部件）`);
    },
    [showToast]
  );

  const stageToggleButtons = [
    { key: 'dragFollow' as const, label: '追踪', icon: MousePointer2 },
    { key: 'autoBlink' as const, label: '眨眼', icon: Eye },
    { key: 'autoBreath' as const, label: '呼吸', icon: Activity },
    { key: 'physicsEnabled' as const, label: '物理', icon: Wind },
    { key: 'showMesh' as const, label: '网格', icon: Grid3X3 },
    { key: 'editLandmarks' as const, label: '校准', icon: Crosshair },
  ];

  return (
    <div className="w-screen h-screen flex flex-col overflow-hidden bg-[#F4F1EA] text-[#1A1917]">
      {/* TOP FULL-WIDTH ATELIER COMMAND BAR */}
      <header className="shrink-0 bg-white border-b border-[#E4DFD5] px-3 py-2 sm:px-4 sm:py-0 sm:h-[54px] flex flex-col sm:flex-row sm:items-center justify-between gap-2 sm:gap-3 z-30">
        {/* Left: Brand Identity */}
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-[#254EDB] text-white flex items-center justify-center shadow-xs">
              <Sparkles className="w-4 h-4" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-[14px] font-bold tracking-tight text-[#1A1917] leading-none">
                  KomaRig
                </h1>
                <span className="rounded bg-[#254EDB]/10 border border-[#254EDB]/20 px-1.5 py-0.5 font-mono-num text-[9.5px] font-semibold text-[#254EDB]">
                  ATELIER
                </span>
              </div>
              <p className="text-[10.5px] text-[#7A746C] leading-none mt-1">
                AI 插画拆件与实时 2D 绑骨工作台
              </p>
            </div>
          </div>
        </div>

        {/* Center: Segmented Stage Controls & Backdrop Swatches */}
        <div className="hidden lg:flex items-center gap-1.5 xl:gap-2.5">
          <div className="inline-flex items-center rounded-lg border border-[#E2DDD3] bg-[#F6F4EE] p-0.5">
            {stageToggleButtons.map((btn) => {
              const Icon = btn.icon;
              const active = settings[btn.key];
              const isWarmToggle = btn.key === 'editLandmarks' || btn.key === 'showMesh';
              return (
                <button
                  key={btn.key}
                  onClick={() => toggleSetting(btn.key)}
                  className={`inline-flex items-center gap-1 rounded-md px-2 xl:px-2.5 py-1 text-[11.5px] font-medium transition cursor-pointer ${
                    active
                      ? isWarmToggle
                        ? 'bg-[#E85D2A] text-white shadow-xs'
                        : 'bg-[#1A1917] text-white shadow-xs'
                      : 'text-[#5D5851] hover:text-[#1A1917] hover:bg-white/70'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  {btn.label}
                </button>
              );
            })}
          </div>

          {/* Physical Backdrop Swatches */}
          <div
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#E2DDD3] bg-[#F6F4EE] px-2.5 py-1"
            title="切换画板背景"
          >
            <span className="text-[10.5px] text-[#7A746C] mr-0.5">画板</span>
            {STAGE_SWATCHES.map((sw) => {
              const selected = settings.background === sw.id;
              return (
                <button
                  key={sw.id}
                  title={sw.label}
                  onClick={() => setSettings((s) => ({ ...s, background: sw.id }))}
                  className={`w-4 h-4 rounded-full transition cursor-pointer ${
                    selected ? 'ring-2 ring-offset-1 ring-[#254EDB] scale-110' : 'hover:scale-105'
                  }`}
                  style={{
                    backgroundColor: sw.color,
                    border: `1px solid ${sw.ring}`,
                  }}
                />
              );
            })}
          </div>
        </div>

        {/* Right: Telemetry, Settings, Export & Create CTA */}
        <div className="flex items-center justify-end gap-2 sm:shrink-0">
          <div className="hidden xl:flex items-center gap-1.5 rounded-md border border-[#E5E0D6] bg-[#FAF8F4] px-2 py-1 font-mono-num text-[11px] text-[#4C4843]">
            <span className="w-1.5 h-1.5 rounded-full bg-[#1F8A5B]" />
            {fps} FPS
          </div>

          <button
            onClick={openApiSettings}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11.5px] font-medium transition cursor-pointer ${
              hasImageGenReady && hasPostProcessKey
                ? 'border-[#1F8A5B]/30 bg-[#1F8A5B]/8 text-[#166A45] hover:bg-[#1F8A5B]/15'
                : 'border-[#E2DDD3] bg-white text-[#4C4843] hover:border-[#254EDB]/40 hover:text-[#254EDB]'
            }`}
          >
            <KeyRound className="w-3.5 h-3.5" />
            {apiStatus}
          </button>

          <button
            onClick={handleExportPsd}
            aria-label="导出 PSD"
            title="导出多图层 PSD（兼容 Krita / Photoshop）"
            disabled={isExportingPsd}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#E2DDD3] bg-white hover:border-[#1A1917]/30 px-2.5 py-1.5 text-[11.5px] font-medium text-[#2A2825] transition cursor-pointer disabled:opacity-50"
          >
            {isExportingPsd ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Layers className="w-3.5 h-3.5" />
            )}
            <span className="hidden sm:inline">导出 PSD</span>
          </button>

          <button
            onClick={handleExportZip}
            aria-label="导出部件"
            title="导出部件"
            disabled={isExporting}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#E2DDD3] bg-white hover:border-[#1A1917]/30 px-2.5 py-1.5 text-[11.5px] font-medium text-[#2A2825] transition cursor-pointer disabled:opacity-50"
          >
            {isExporting ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Download className="w-3.5 h-3.5" />
            )}
            <span className="hidden sm:inline">导出部件</span>
          </button>

          <button
            onClick={() => setCreatorOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#254EDB] hover:bg-[#1D40BC] px-3.5 py-1.5 text-[12px] font-semibold text-white shadow-xs transition cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            新建 / 拆解角色
          </button>
        </div>
      </header>

      {/* MAIN 3-COLUMN WORKSPACE: Left Parts Rail | Center Drafting Stage + Bottom Dock | Right Parameter Inspector */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        {/* LEFT RAIL: Parts Layers Stack (Cubism/Figma style) */}
        <PartsLayerRail
          model={model}
          highlightedPartId={highlightedPartId}
          hasApiKey={hasPostProcessKey}
          onTogglePartVisible={handleTogglePartVisible}
          onMovePartZ={handleMovePartZ}
          onHighlightPart={setHighlightedPartId}
          onRegeneratePart={handleRegeneratePart}
          onOpenCreator={() => setCreatorOpen(true)}
        />

        {/* CENTER STAGE + BOTTOM FLOATING KINETIC DOCK */}
        <main className="relative flex-1 h-full min-w-0 overflow-hidden">
          <Live2DStage
            model={model}
            manualParams={params}
            settings={settings}
            activeMotion={activeMotion}
            highlightedPartId={highlightedPartId}
            resetCameraTrigger={resetCameraTrigger}
            onFpsUpdate={setFps}
            onEffectiveParamsSample={setLiveParams}
            onLandmarksChange={handleLandmarksChange}
            onMotionComplete={() => setActiveMotion(null)}
          />

          {/* Subtle top-left interaction legend */}
          <div className="pointer-events-none absolute top-4 left-4 z-20">
            <div
              className={`inline-flex items-center gap-2 rounded-md px-2.5 py-1 text-[10.5px] backdrop-blur-sm border ${
                settings.background === 'ink'
                  ? 'bg-black/40 border-white/10 text-zinc-300'
                  : 'bg-white/75 border-[#E2DDD3] text-[#66615B]'
              }`}
            >
              <span>左键拖拽: 视线跟随</span>
              <span className="opacity-40">·</span>
              <span>点击: 跳跃回弹</span>
              <span className="opacity-40">·</span>
              <span>右键平移 / 滚轮缩放</span>
            </div>
          </div>

          {/* BOTTOM FLOATING PERFORMANCE DOCK (Clean balanced 2-row compact dock) */}
          <div className="absolute bottom-3.5 left-1/2 -translate-x-1/2 z-20 max-w-[94%] pointer-events-auto">
            <div className="flex flex-col gap-1.5 rounded-xl border border-[#DFD9CE] bg-white/90 backdrop-blur-xl px-3 py-2 shadow-[0_8px_24px_rgba(26,25,23,0.09)]">
              {/* Row 1: Expressions + View Reset */}
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1">
                  <span className="text-[10px] font-semibold text-[#8C867D] w-7 shrink-0">
                    表情
                  </span>
                  {EXPRESSION_PRESETS.map((expr) => {
                    const active = activeExpression === expr.id;
                    return (
                      <button
                        key={expr.id}
                        onClick={() => handleExpressionClick(expr.id)}
                        className={`rounded-md px-2.5 py-0.5 text-[11px] font-medium transition cursor-pointer ${
                          active
                            ? 'bg-[#254EDB] text-white shadow-xs'
                            : 'bg-[#F4F1EA] text-[#3B3834] hover:bg-[#E8E3D9]'
                        }`}
                      >
                        {expr.label}
                      </button>
                    );
                  })}
                </div>
                <div className="h-4 w-[1px] bg-[#E2DDD3]" />
                <button
                  onClick={() => setResetCameraTrigger((n) => n + 1)}
                  title="重置画布视角"
                  className="inline-flex items-center gap-1 rounded-md border border-[#E2DDD3] bg-[#FAF8F4] hover:bg-[#EFECE4] px-2 py-0.5 text-[10.5px] font-medium text-[#4C4843] transition cursor-pointer shrink-0"
                >
                  <RotateCcw className="w-3 h-3" />
                  复位
                </button>
              </div>

              {/* Row 2: Motions + Phase-2 MoCap Ready */}
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1">
                  <span className="text-[10px] font-semibold text-[#8C867D] w-7 shrink-0">
                    动作
                  </span>
                  {MOTION_PRESETS.map((m) => {
                    const active = activeMotion?.id === m.id;
                    return (
                      <button
                        key={m.id}
                        onClick={() => handleMotionClick(m.id)}
                        className={`rounded-md px-2.5 py-0.5 text-[11px] font-medium transition cursor-pointer ${
                          active
                            ? 'bg-[#E85D2A] text-white shadow-xs'
                            : 'bg-white border border-[#E2DDD3] text-[#3B3834] hover:border-[#E85D2A]/50 hover:text-[#E85D2A]'
                        }`}
                      >
                        {m.label}
                      </button>
                    );
                  })}
                </div>
                <div className="h-4 w-[1px] bg-[#E2DDD3]" />
                <button
                  onClick={() =>
                    showToast('二期摄像头动捕总线 window.__NANO_LIVE2D_BUS__ 已就绪，后续接入 MediaPipe 即可实时驱动！')
                  }
                  className="inline-flex items-center gap-1 rounded-md border border-[#0D9488]/30 bg-[#0D9488]/8 hover:bg-[#0D9488]/15 px-2 py-0.5 text-[10.5px] font-medium text-[#0F766E] transition cursor-pointer shrink-0"
                >
                  <Video className="w-3 h-3" />
                  动捕就绪
                </button>
              </div>
            </div>
          </div>

          {/* Floating Toast (capped width & 2-line clamp, click to dismiss) */}
          {toast && (
            <button
              type="button"
              onClick={() => setToast(null)}
              title="点击关闭提示"
              className="absolute top-14 left-1/2 -translate-x-1/2 z-40 max-w-[460px] rounded-xl border border-[#1A1917]/15 bg-[#1A1917]/95 px-4 py-2 text-left text-xs font-medium text-white shadow-xl flex items-start gap-2 cursor-pointer hover:bg-[#1A1917]"
            >
              <Sparkles className="w-3.5 h-3.5 text-[#FBBF24] shrink-0 mt-0.5" />
              <span className="line-clamp-2 break-words leading-relaxed">{toast}</span>
            </button>
          )}
        </main>

        {/* RIGHT RAIL: Tabbed Hardware Fader Rig Inspector */}
        <ParamSidebar
          params={params}
          liveParams={liveParams}
          onParamChange={handleParamChange}
          onResetParams={handleResetParams}
        />
      </div>

      {/* CREATOR & DECOMPOSER STUDIO MODAL */}
      <CreatorModal
        open={creatorOpen}
        hasImageGenReady={hasImageGenReady}
        hasPostProcessKey={hasPostProcessKey}
        onClose={() => setCreatorOpen(false)}
        onOpenSettings={openApiSettings}
        onModelReady={handleModelReady}
      />

      {/* API SETTINGS MODAL */}
      <ApiSettingsModal
        open={settingsOpen}
        hasServerKey={apiHealth?.hasServerKey ?? false}
        imageGenHealth={imageGenHealth}
        onClose={() => setSettingsOpen(false)}
        onKeySaved={refreshHealth}
      />
    </div>
  );
}
