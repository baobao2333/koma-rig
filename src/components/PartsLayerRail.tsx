import React, { useState } from 'react';
import {
  Eye,
  EyeOff,
  Download,
  RefreshCw,
  Layers,
  ChevronUp,
  ChevronDown,
  Loader2,
  Image as ImageIcon,
  SlidersHorizontal,
  AlertTriangle,
} from 'lucide-react';
import type { AvatarModel, RigPart } from '../types/rig';
import { PART_ROLE_META } from '../engine/presets';

interface PartsLayerRailProps {
  model: AvatarModel;
  highlightedPartId: string | null;
  hasApiKey: boolean;
  onTogglePartVisible: (partId: string) => void;
  onMovePartZ: (partId: string, dir: 'up' | 'down') => void;
  onHighlightPart: (partId: string | null) => void;
  onRegeneratePart: (part: RigPart) => Promise<void>;
  onOpenCreator: () => void;
}

export const PartsLayerRail: React.FC<PartsLayerRailProps> = ({
  model,
  highlightedPartId,
  hasApiKey,
  onTogglePartVisible,
  onMovePartZ,
  onHighlightPart,
  onRegeneratePart,
  onOpenCreator,
}) => {
  const [regeneratingId, setRegeneratingId] = useState<string | null>(null);
  const [showSourcePreview, setShowSourcePreview] = useState(false);

  const sortedPartsDesc = [...model.parts].sort((a, b) => b.zIndex - a.zIndex);
  const visibleCount = model.parts.filter((p) => p.visible).length;

  const handleDownloadPart = (part: RigPart) => {
    const a = document.createElement('a');
    a.href = part.imageUrl;
    a.download = `${part.role}_${part.name}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  const handleRegen = async (part: RigPart) => {
    if (regeneratingId) return;
    setRegeneratingId(part.id);
    try {
      await onRegeneratePart(part);
    } finally {
      setRegeneratingId(null);
    }
  };

  return (
    <aside className="w-[268px] shrink-0 h-full bg-[#FAF8F4] border-r border-[#E4DFD5] flex flex-col z-20">
      {/* Rail Header */}
      <div className="px-3.5 py-3 border-b border-[#E4DFD5] bg-white/75 flex items-center justify-between">
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-6 h-6 rounded-md bg-[#254EDB]/10 text-[#254EDB] flex items-center justify-center shrink-0">
            <Layers className="w-3.5 h-3.5" />
          </div>
          <div className="min-w-0">
            <div className="text-[12px] font-semibold text-[#1A1917] leading-tight">
              部件图层栈
            </div>
            <div className="text-[10px] text-[#7A746C] font-mono-num">
              {visibleCount}/{model.parts.length} 可见 · 悬停高亮网格
            </div>
          </div>
        </div>
        <button
          onClick={() => setShowSourcePreview((v) => !v)}
          title="切换原图参考预览"
          className={`p-1.5 rounded-md border text-xs transition cursor-pointer ${
            showSourcePreview
              ? 'border-[#254EDB]/35 bg-[#254EDB]/10 text-[#254EDB]'
              : 'border-[#E4DFD5] bg-white text-[#66615B] hover:text-[#1A1917]'
          }`}
        >
          <ImageIcon className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Collapsible Source Reference Card */}
      {showSourcePreview && (
        <div className="p-3 border-b border-[#E4DFD5] bg-[#F2EFE8]">
          <div className="flex items-center justify-between mb-1.5">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-[#66615B]">
              拆解前原图参考
            </span>
            <button
              onClick={onOpenCreator}
              className="text-[10px] font-medium text-[#254EDB] hover:underline cursor-pointer"
            >
              更换立绘
            </button>
          </div>
          <div className="h-36 rounded-lg border border-[#DDD7CB] checker-thumb-light flex items-center justify-center p-1.5 overflow-hidden">
            <img
              src={model.sourceImageUrl}
              alt={model.name}
              className="max-h-full max-w-full object-contain"
            />
          </div>
        </div>
      )}

      {/* Layer Stack */}
      <div className="flex-1 overflow-y-auto atelier-scroll p-2.5 space-y-1.5">
        {sortedPartsDesc.map((part) => {
          const meta = PART_ROLE_META[part.role];
          const isHighlighted = highlightedPartId === part.id;
          const isRegen = regeneratingId === part.id;

          return (
            <div
              key={part.id}
              onMouseEnter={() => onHighlightPart(part.id)}
              onMouseLeave={() => onHighlightPart(null)}
              className={`group relative flex items-center gap-2.5 rounded-lg border px-2 py-1.5 h-[52px] transition overflow-hidden ${
                isHighlighted
                  ? 'border-[#254EDB]/55 bg-[#EEF2FD] shadow-xs'
                  : 'border-[#E6E1D8] bg-white hover:border-[#CFC8BC]'
              } ${!part.visible ? 'opacity-50 bg-[#F4F1EA]' : ''}`}
            >
              {/* Checkerboard Part Thumbnail */}
              <div className="w-8 h-9 rounded-md checker-thumb-light border border-[#DFD9CE] overflow-hidden shrink-0 flex items-center justify-center">
                <img
                  src={part.imageUrl}
                  alt={part.name}
                  className="w-full h-full object-contain"
                  loading="lazy"
                />
              </div>

              {/* Layer Metadata (single-line safe, never wraps on hover) */}
              <div className="flex-1 min-w-0 pr-6">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span
                    className="w-2 h-2 rounded-xs shrink-0"
                    style={{ backgroundColor: meta?.color || '#254EDB' }}
                  />
                  <span className="text-[12px] font-medium text-[#1A1917] truncate">
                    {part.name}
                  </span>
                  {part.alignmentWarning && (
                    <span
                      title={`对齐异常：${part.alignmentWarning}（悬停点击右侧重绘按钮可校正）`}
                      className="inline-flex items-center text-[#D97706] shrink-0"
                    >
                      <AlertTriangle className="w-3 h-3" />
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-1.5 mt-0.5 text-[10px] text-[#7D776E] whitespace-nowrap overflow-hidden">
                  <span className="font-mono-num shrink-0">Z{part.zIndex}</span>
                  <span className="shrink-0">·</span>
                  <span className="font-mono-num shrink-0">
                    D{part.depth >= 0 ? `+${part.depth.toFixed(1)}` : part.depth.toFixed(1)}
                  </span>
                  <span className="shrink-0">·</span>
                  <span
                    className={`shrink-0 ${
                      part.source === 'nano-banana-3'
                        ? 'text-[#254EDB] font-medium'
                        : 'text-[#8C867D]'
                    }`}
                  >
                    {part.source === 'nano-banana-3'
                      ? 'NB3'
                      : part.source === 'preset'
                      ? '预拆'
                      : '本地'}
                  </span>
                </div>
              </div>

              {/* Floating Hover Action Pill (zero layout shift!) */}
              <div
                className={`absolute right-1.5 top-1/2 -translate-y-1/2 flex items-center gap-0.5 rounded-md px-1 py-0.5 transition ${
                  isHighlighted ? 'bg-[#EEF2FD]/95 shadow-xs backdrop-blur-xs' : 'bg-transparent'
                }`}
              >
                <div className="hidden group-hover:flex items-center gap-0.5">
                  <button
                    title="上移图层"
                    onClick={() => onMovePartZ(part.id, 'up')}
                    className="p-1 rounded hover:bg-white text-[#5D5851] hover:text-[#1A1917] transition cursor-pointer"
                  >
                    <ChevronUp className="w-3.5 h-3.5" />
                  </button>
                  <button
                    title="下移图层"
                    onClick={() => onMovePartZ(part.id, 'down')}
                    className="p-1 rounded hover:bg-white text-[#5D5851] hover:text-[#1A1917] transition cursor-pointer"
                  >
                    <ChevronDown className="w-3.5 h-3.5" />
                  </button>
                  {hasApiKey && (
                    <button
                      title="用 Nano Banana 3 重绘此部件"
                      onClick={() => handleRegen(part)}
                      disabled={Boolean(regeneratingId)}
                      className="p-1 rounded hover:bg-white text-[#5D5851] hover:text-[#254EDB] transition cursor-pointer disabled:opacity-40"
                    >
                      {isRegen ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-[#254EDB]" />
                      ) : (
                        <RefreshCw className="w-3.5 h-3.5" />
                      )}
                    </button>
                  )}
                  <button
                    title="下载单部件透明 PNG"
                    onClick={() => handleDownloadPart(part)}
                    className="p-1 rounded hover:bg-white text-[#5D5851] hover:text-[#1A1917] transition cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                  </button>
                </div>

                <button
                  title={part.visible ? '隐藏图层' : '显示图层'}
                  onClick={() => onTogglePartVisible(part.id)}
                  className="p-1 rounded hover:bg-white text-[#4C4843] hover:text-[#254EDB] transition cursor-pointer"
                >
                  {part.visible ? (
                    <Eye className="w-3.5 h-3.5" />
                  ) : (
                    <EyeOff className="w-3.5 h-3.5 text-[#A59F95]" />
                  )}
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {/* Footer Info Strip */}
      <div className="px-3.5 py-2.5 border-t border-[#E4DFD5] bg-white/70 text-[11px] text-[#7A746C] flex items-center justify-between">
        <span className="inline-flex items-center gap-1.5 truncate">
          <SlidersHorizontal className="w-3 h-3 text-[#254EDB]" />
          <span className="truncate max-w-[150px]" title={model.name}>
            {model.name}
          </span>
        </span>
        <span className="font-mono-num text-[10px] text-[#9A9389]">RGBA</span>
      </div>
    </aside>
  );
};
