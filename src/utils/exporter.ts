import type { AvatarModel } from '../types/rig';
import { buildMultiLayerPsd, type PsdLayerInput } from './psdBuilder';

export {
  exportRigBundleZip,
  exportHistoryBackupZip,
  importRigFromFile,
  type ImportBundleResult,
} from './rigArchive';

function loadImageElement(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`无法加载图层图片：${url.slice(0, 80)}`));
    img.src = url;
  });
}

function triggerDownload(blob: Blob, filename: string): void {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

function sanitizeFileStem(name: string): string {
  return name.replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]+/g, '_') || 'komarig_avatar';
}

/**
 * Export all decomposed RGBA layers as a multi-layer PSD file (compatible with
 * Krita, Photoshop, Clip Studio Paint, and Live2D Cubism), ordered bottom-to-top
 * by zIndex with Unicode layer names, opacity, and visibility preserved.
 */
export async function exportRigLayersPsd(model: AvatarModel): Promise<void> {
  const sortedParts = [...model.parts].sort((a, b) => a.zIndex - b.zIndex);
  if (sortedParts.length === 0) {
    throw new Error('当前模型没有可导出的图层。');
  }

  const loaded = await Promise.all(
    sortedParts.map(async (part) => ({
      part,
      img: await loadImageElement(part.imageUrl),
    }))
  );

  // Use the highest natural resolution across parts so high-res 2K/4K layers stay sharp.
  const width = Math.max(model.width || 0, ...loaded.map(({ img }) => img.naturalWidth || 0)) || 1024;
  const height = Math.max(model.height || 0, ...loaded.map(({ img }) => img.naturalHeight || 0)) || 1024;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    throw new Error('浏览器 Canvas 2D 上下文初始化失败，无法生成 PSD。');
  }

  const layers: PsdLayerInput[] = loaded.map(({ part, img }) => {
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);
    const { data } = ctx.getImageData(0, 0, width, height);
    return {
      name: `${String(part.zIndex).padStart(2, '0')}_${part.name}`,
      rgba: new Uint8ClampedArray(data),
      opacity: part.opacity,
      hidden: !part.visible,
    };
  });

  const psdBytes = buildMultiLayerPsd({ width, height, layers });
  const blob = new Blob([psdBytes.buffer.slice(psdBytes.byteOffset, psdBytes.byteOffset + psdBytes.byteLength) as ArrayBuffer], {
    type: 'image/vnd.adobe.photoshop',
  });
  triggerDownload(blob, `${sanitizeFileStem(model.name)}_layers.psd`);
}
