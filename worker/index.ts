import {
  type ApiProviderMode,
  type ProviderConfig,
  formatUpstreamError,
  resolveEffectiveModels,
  testProviderConnection,
  generateCharacterWithNanoBanana3,
  isolateCharacterBackground,
  detectCharacterLandmarks,
  decomposeCharacterPipeline,
  regenerateSinglePartByRole,
} from '../server/nanoBanana.js';

interface Fetcher {
  fetch(input: Request | string, init?: RequestInit): Promise<Response>;
}

export interface WorkerEnv {
  ASSETS: Fetcher;
  API_PROVIDER?: string;
  API_BASE_URL?: string;
  RELAY_API_KEY?: string;
  OPENROUTER_API_KEY?: string;
  GEMINI_API_KEY?: string;
  IMAGE_MODEL?: string;
  LAYER_MODEL?: string;
  VISION_MODEL?: string;
}

interface WorkerExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
}

const VALID_PROVIDERS: ApiProviderMode[] = ['relay', 'google'];

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers':
    'Content-Type, x-api-provider, x-api-key, x-gemini-api-key, x-api-base-url, x-image-model, x-layer-model, x-vision-model',
};

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...CORS_HEADERS,
    },
  });
}

function resolveProviderConfig(
  request: Request,
  env: WorkerEnv,
  body?: Record<string, any> | null
): ProviderConfig {
  const bodyOverride = (body && typeof body === 'object' && body._overrideConfig) || null;

  const rawProvider =
    bodyOverride?.provider ||
    request.headers.get('x-api-provider')?.trim() ||
    env.API_PROVIDER?.trim() ||
    'relay';

  const provider: ApiProviderMode = VALID_PROVIDERS.includes(rawProvider as ApiProviderMode)
    ? (rawProvider as ApiProviderMode)
    : 'relay';

  const headerKey =
    bodyOverride?.apiKey?.trim() ||
    request.headers.get('x-api-key')?.trim() ||
    request.headers.get('x-gemini-api-key')?.trim() ||
    '';

  const envKey =
    provider === 'google'
      ? (env.GEMINI_API_KEY || '').trim()
      : (env.RELAY_API_KEY || env.OPENROUTER_API_KEY || '').trim();

  const baseUrl =
    bodyOverride?.baseUrl?.trim() ||
    request.headers.get('x-api-base-url')?.trim() ||
    env.API_BASE_URL?.trim() ||
    undefined;

  const imageModel =
    bodyOverride?.imageModel?.trim() ||
    request.headers.get('x-image-model')?.trim() ||
    env.IMAGE_MODEL?.trim() ||
    undefined;

  const layerModel =
    bodyOverride?.layerModel?.trim() ||
    request.headers.get('x-layer-model')?.trim() ||
    env.LAYER_MODEL?.trim() ||
    undefined;

  const visionModel =
    bodyOverride?.visionModel?.trim() ||
    request.headers.get('x-vision-model')?.trim() ||
    env.VISION_MODEL?.trim() ||
    undefined;

  return {
    provider,
    apiKey: headerKey || envKey,
    baseUrl,
    imageModel,
    layerModel,
    visionModel,
  };
}

function validateConfig(cfg: ProviderConfig): string | null {
  if (!cfg.apiKey) {
    return '未配置 API Key。请点击右上角「API 设置」填写第三方中转 / OpenRouter 或 Google 官方 API Key。';
  }
  return null;
}

async function readJsonBody(request: Request): Promise<Record<string, any>> {
  try {
    return (await request.json()) as Record<string, any>;
  } catch {
    return {};
  }
}

export default {
  async fetch(
    request: Request,
    env: WorkerEnv,
    ctx: WorkerExecutionContext
  ): Promise<Response> {
    const url = new URL(request.url);

    // Serve static frontend assets for any non-API request
    if (!url.pathname.startsWith('/api/')) {
      return env.ASSETS.fetch(request);
    }

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    // GET /api/health
    if (url.pathname === '/api/health' && request.method === 'GET') {
      const cfg = resolveProviderConfig(request, env);
      const resolved = resolveEffectiveModels(cfg);
      const hasServerKey = Boolean(
        env.RELAY_API_KEY?.trim() ||
          env.OPENROUTER_API_KEY?.trim() ||
          env.GEMINI_API_KEY?.trim()
      );
      return jsonResponse({
        ok: true,
        runtime: 'cloudflare-workers',
        provider: cfg.provider,
        model: resolved.imageModel,
        layerModel: resolved.layerModel,
        visionModel: resolved.visionModel,
        hasServerKey,
        hasKey: Boolean(cfg.apiKey),
      });
    }

    // POST /api/test-connection
    if (url.pathname === '/api/test-connection' && request.method === 'POST') {
      const body = await readJsonBody(request);
      const cfg = resolveProviderConfig(request, env, body);
      const errMsg = validateConfig(cfg);
      if (errMsg) return jsonResponse({ ok: false, error: errMsg }, 400);

      try {
        const result = await testProviderConnection(cfg);
        return jsonResponse(result);
      } catch (err: any) {
        console.error('[CF /api/test-connection]', err);
        return jsonResponse(
          {
            ok: false,
            error: formatUpstreamError(
              err,
              '连接测试失败，请检查 Base URL、API Key 与模型名称。'
            ),
          },
          500
        );
      }
    }

    // POST /api/generate-character
    if (url.pathname === '/api/generate-character' && request.method === 'POST') {
      const body = await readJsonBody(request);
      const cfg = resolveProviderConfig(request, env, body);
      const errMsg = validateConfig(cfg);
      if (errMsg) return jsonResponse({ error: errMsg }, 401);

      const { prompt, aspectRatio, imageSize } = body;
      if (!prompt || typeof prompt !== 'string' || !prompt.trim()) {
        return jsonResponse({ error: '请输入角色描述提示词。' }, 400);
      }

      try {
        const result = await generateCharacterWithNanoBanana3(cfg, {
          prompt: prompt.trim(),
          aspectRatio: aspectRatio || '3:4',
          imageSize: imageSize || '1K',
        });
        return jsonResponse(result);
      } catch (err: any) {
        console.error('[CF /api/generate-character]', err);
        return jsonResponse(
          {
            error: formatUpstreamError(
              err,
              '生成角色失败，请检查 API 配置、额度或网络连通性。'
            ),
          },
          500
        );
      }
    }

    // POST /api/remove-background
    if (url.pathname === '/api/remove-background' && request.method === 'POST') {
      const body = await readJsonBody(request);
      const cfg = resolveProviderConfig(request, env, body);
      const errMsg = validateConfig(cfg);
      if (errMsg) return jsonResponse({ error: errMsg }, 401);

      const { imageUrl, imageSize } = body;
      if (!imageUrl || typeof imageUrl !== 'string') {
        return jsonResponse({ error: '缺少图片数据。' }, 400);
      }

      try {
        const transparentImageUrl = await isolateCharacterBackground(
          cfg,
          imageUrl,
          imageSize || '1K'
        );
        return jsonResponse({ imageUrl: transparentImageUrl });
      } catch (err: any) {
        console.error('[CF /api/remove-background]', err);
        return jsonResponse({ error: err?.message || '透明抠图失败。' }, 500);
      }
    }

    // POST /api/detect-landmarks
    if (url.pathname === '/api/detect-landmarks' && request.method === 'POST') {
      const body = await readJsonBody(request);
      const cfg = resolveProviderConfig(request, env, body);
      const errMsg = validateConfig(cfg);
      if (errMsg) return jsonResponse({ error: errMsg }, 401);

      const { imageUrl } = body;
      if (!imageUrl) {
        return jsonResponse({ error: '缺少图片数据。' }, 400);
      }

      try {
        const result = await detectCharacterLandmarks(cfg, imageUrl);
        return jsonResponse(result);
      } catch (err: any) {
        console.error('[CF /api/detect-landmarks]', err);
        return jsonResponse({ error: err?.message || '锚点检测失败。' }, 500);
      }
    }

    // POST /api/decompose (SSE streaming)
    if (url.pathname === '/api/decompose' && request.method === 'POST') {
      const body = await readJsonBody(request);
      const cfg = resolveProviderConfig(request, env, body);
      const errMsg = validateConfig(cfg);
      if (errMsg) return jsonResponse({ error: errMsg }, 401);

      const {
        imageUrl,
        mode = 'native-layered',
        imageSize = '1K',
        removeBgFirst = false,
        aspectRatio,
        precomputedLandmarks,
        precomputedHasTwinTails,
        headRoi,
      } = body;
      if (!imageUrl || typeof imageUrl !== 'string') {
        return jsonResponse({ error: '缺少源角色图片。' }, 400);
      }

      const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
      const writer = writable.getWriter();
      const encoder = new TextEncoder();

      const sendEvent = async (payload: Record<string, unknown>) => {
        try {
          await writer.write(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
        } catch {
          // client disconnected
        }
      };

      const keepaliveTimer = setInterval(() => {
        void writer.write(encoder.encode(': keepalive\n\n')).catch(() => {});
      }, 15_000);

      const pipelineTask = (async () => {
        try {
          let workingImage = imageUrl;
          if (removeBgFirst) {
            await sendEvent({
              step: 0,
              totalSteps: mode === 'native-layered' ? 6 : 12,
              stage: 'remove_bg',
              message: '正在使用 Nano Banana 3 原生 Alpha 透明抠图预处理立绘...',
            });
            workingImage = await isolateCharacterBackground(cfg, imageUrl, imageSize);
            await sendEvent({
              step: 0,
              totalSteps: mode === 'native-layered' ? 6 : 12,
              stage: 'clean_source',
              message: '透明背景预处理完成',
              cleanSourceUrl: workingImage,
            });
          }

          const result = await decomposeCharacterPipeline(
            cfg,
            workingImage,
            {
              mode,
              imageSize,
              aspectRatio,
              precomputedLandmarks,
              precomputedHasTwinTails,
              headRoi,
            },
            (ev) => {
              void sendEvent(ev as unknown as Record<string, unknown>);
            }
          );

          await sendEvent({
            stage: 'complete',
            done: true,
            parts: result.parts,
            landmarks: result.landmarks,
            cleanSourceUrl: result.cleanSourceUrl,
            partRoiBoxes: result.partRoiBoxes,
          });
        } catch (err: any) {
          console.error('[CF /api/decompose]', err);
          await sendEvent({
            stage: 'error',
            error: formatUpstreamError(err, 'Nano Banana 3 拆件过程中出现错误。'),
          });
        } finally {
          clearInterval(keepaliveTimer);
          try {
            await writer.close();
          } catch {
            // already closed
          }
        }
      })();

      ctx.waitUntil(pipelineTask);

      return new Response(readable, {
        status: 200,
        headers: {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          ...CORS_HEADERS,
        },
      });
    }

    // POST /api/regenerate-part
    if (url.pathname === '/api/regenerate-part' && request.method === 'POST') {
      const body = await readJsonBody(request);
      const cfg = resolveProviderConfig(request, env, body);
      const errMsg = validateConfig(cfg);
      if (errMsg) return jsonResponse({ error: errMsg }, 401);

      const {
        sourceImageUrl,
        role,
        landmarks,
        customInstruction,
        imageSize = '1K',
        aspectRatio,
      } = body;
      if (!sourceImageUrl || !role || !landmarks) {
        return jsonResponse({ error: '缺少重绘部件所需参数。' }, 400);
      }

      try {
        const part = await regenerateSinglePartByRole(
          cfg,
          sourceImageUrl,
          role,
          landmarks,
          customInstruction,
          imageSize,
          aspectRatio
        );
        return jsonResponse({ part });
      } catch (err: any) {
        console.error('[CF /api/regenerate-part]', err);
        return jsonResponse(
          { error: formatUpstreamError(err, '单部件重绘失败。') },
          500
        );
      }
    }

    return jsonResponse({ error: 'Not Found' }, 404);
  },
};
