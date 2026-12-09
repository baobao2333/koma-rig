import { execFile, spawn } from 'node:child_process';
import { constants, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import {
  assertTransparentPngBytes,
  decodeInputImage,
  DEFAULT_IMAGEGEN_MODEL,
  ImageGenRequestError,
  type GenerateCharacterRequest,
  type ImageGenConnectionResult,
} from './codexImageGenHttp.js';

const execFileAsync = promisify(execFile);
const MISSING = ['ENOENT', 'ENOTDIR'];
const INACCESSIBLE = [...MISSING, 'EACCES', 'EPERM'];
const NO_BINARY = '未找到可执行的 Codex CLI。请安装 Codex CLI 或在服务端设置 CODEX_BIN。';
const NO_AUTH = '未检测到本机 Codex OAuth 登录，请在服务端运行 codex login 后重试。';
const THREAD_ID = /^[a-zA-Z0-9_-]+$/;
const IMAGE_MIMES: Record<string, string> = { '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg' };
let activeRuns = 0;

function errorCode(err: unknown): string | undefined {
  return (err as NodeJS.ErrnoException | undefined)?.code;
}

export async function resolveCodexBinary(): Promise<string | undefined> {
  const candidates = [
    process.env.CODEX_BIN?.trim(),
    ...(process.env.PATH || '').split(path.delimiter).filter(Boolean).map((dir) => path.join(dir, 'codex')),
    '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex',
    '/opt/homebrew/bin/codex',
    '/usr/local/bin/codex',
    path.join(os.homedir(), '.local', 'bin', 'codex'),
  ];
  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      const resolved = path.resolve(candidate);
      await fs.access(resolved, constants.X_OK);
      if ((await fs.stat(resolved)).isFile()) return resolved;
    } catch (err) {
      if (!INACCESSIBLE.includes(errorCode(err) ?? '')) throw err;
    }
  }
  return undefined;
}

export function getCodexHome(): string {
  return process.env.CODEX_HOME?.trim() || path.join(os.homedir(), '.codex');
}

async function hasCodexAuth(home: string): Promise<boolean> {
  try {
    const info = await fs.stat(path.join(home, 'auth.json'));
    return info.isFile() && info.size > 0;
  } catch (err) {
    if (!INACCESSIBLE.includes(errorCode(err) ?? '')) throw err;
    return false;
  }
}

interface CodexCliStatus {
  available: boolean;
  ready: boolean;
  binaryPath?: string;
  version?: string;
  authPresent: boolean;
  reason?: string;
}

export async function inspectCodexCliStatus(): Promise<CodexCliStatus> {
  const [binaryPath, authPresent] = await Promise.all([resolveCodexBinary(), hasCodexAuth(getCodexHome())]);
  if (!binaryPath) return { available: false, ready: false, authPresent, reason: NO_BINARY };

  let version: string;
  try {
    const { stdout } = await execFileAsync(binaryPath, ['--version'], { timeout: 8_000 });
    version = stdout.trim().split('\n')[0];
  } catch (err) {
    if (!(err instanceof Error)) throw err;
    // Do not expose stderr, which can contain host-local configuration.
    return { available: false, ready: false, binaryPath, authPresent, reason: 'Codex CLI 版本检查失败，请确认服务端可运行 codex --version。' };
  }
  return { available: true, ready: authPresent, binaryPath, version, authPresent, reason: authPresent ? undefined : NO_AUTH };
}

function normalizeCliModel(model?: string): string | undefined {
  const trimmed = model?.trim();
  if (trimmed && (trimmed.startsWith('-') || !/^[a-zA-Z0-9._:/-]{1,120}$/.test(trimmed))) {
    throw new ImageGenRequestError('无效的 Codex CLI 模型 ID，请使用字母、数字或 . _ : / -，且不能以 - 开头。', 400);
  }
  return trimmed || undefined;
}

export async function validateCodexCliConfig(cliModel?: string): Promise<void> {
  normalizeCliModel(cliModel);
  if (!await resolveCodexBinary()) throw new ImageGenRequestError(NO_BINARY, 400);
  if (!await hasCodexAuth(getCodexHome())) throw new ImageGenRequestError(NO_AUTH, 401);
}

type CliImageRequest = Omit<GenerateCharacterRequest, 'prompt'> & {
  prompt: string;
  inputImage?: string;
  cliModel?: string;
  signal?: AbortSignal;
};

interface CliRunLog {
  threadId?: string;
  diagnostics: string[];
}

interface CodexEvent {
  type: string;
  thread_id?: string;
  message?: string;
  error?: { message?: string };
  item?: { type?: string; text?: string; message?: string };
}

function appendDiagnostic(log: CliRunLog, text: unknown): void {
  if (typeof text !== 'string' || !text) return;
  const safe = text.replace(/Bearer\s+\S+|\bsk-[\w-]+|\beyJ[\w.-]+/gi, '[redacted]');
  log.diagnostics.push(safe.trim().slice(0, 240));
  if (log.diagnostics.length > 4) log.diagnostics.shift();
}

function runCodexExec(
  codexBin: string, args: string[], prompt: string, home: string, log: CliRunLog, signal?: AbortSignal
): Promise<void> {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn(codexBin, args, {
      shell: false, stdio: ['pipe', 'pipe', 'ignore'], env: { ...process.env, CODEX_HOME: home },
    });
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    let failure: Error | undefined;
    let killTimer: ReturnType<typeof setTimeout> | undefined;

    const terminate = (reason: Error) => {
      if (killTimer) return;
      failure = reason;
      child.kill('SIGTERM');
      killTimer = setTimeout(() => child.kill('SIGKILL'), 3_000);
    };
    const abort = () => terminate(new DOMException('已取消 Codex 生图请求。', 'AbortError'));
    const timeout = setTimeout(() => terminate(new Error('Codex CLI 生图超时，请稍后重试。')),
      Number(process.env.CODEX_IMAGEGEN_TIMEOUT_MS) || 240_000);
    signal?.addEventListener('abort', abort, { once: true });

    lines.on('line', (line) => {
      if (!line.trim()) return;
      let event: CodexEvent;
      try {
        event = JSON.parse(line) as CodexEvent;
      } catch (err) {
        if (!(err instanceof SyntaxError)) throw err;
        appendDiagnostic(log, 'Codex CLI 输出了无效的 JSONL 事件。');
        return;
      }
      if (event?.type === 'thread.started' && typeof event.thread_id === 'string') log.threadId = event.thread_id;
      if (event?.type === 'error' || event?.type === 'thread.error' || event?.type === 'turn.failed') {
        appendDiagnostic(log, event.error?.message || event.message);
      }
      if (event?.item?.type === 'error' || event?.item?.type === 'agent_message') {
        appendDiagnostic(log, event.item.message || event.item.text);
      }
    });
    child.once('error', (err) => { failure ??= new Error(`无法启动 Codex CLI（${errorCode(err) ?? 'spawn error'}）。`); });
    child.stdin.on('error', (err) => { failure ??= new Error(`无法将提示词交给 Codex CLI（${errorCode(err) ?? 'stdin error'}）。`); });
    child.once('close', (code, exitSignal) => {
      clearTimeout(timeout);
      clearTimeout(killTimer);
      signal?.removeEventListener('abort', abort);
      lines.close();
      if (failure) reject(failure);
      else if (code !== 0) reject(new Error(`Codex CLI 生图失败（退出状态 ${code ?? exitSignal}）。`));
      else resolve();
    });
    child.stdin.end(prompt);
  });
}

async function verifiedThreadDirectory(home: string, threadId: string): Promise<string> {
  const realHome = await fs.realpath(home);
  const expected = path.join(realHome, 'generated_images', threadId);
  const actual = await fs.realpath(expected);
  if (actual !== expected) throw new Error('Codex CLI 的线程输出目录越出了受信任的 generated_images 路径。');
  return actual;
}

async function readLatestImage(threadDir: string): Promise<string> {
  let latest: { file: string; mimeType: string; mtimeMs: number } | undefined;
  for (const name of await fs.readdir(threadDir)) {
    const mimeType = IMAGE_MIMES[path.extname(name).toLowerCase()];
    if (!mimeType) continue;
    const file = await fs.realpath(path.join(threadDir, name)).catch((err: unknown) => {
      if (MISSING.includes(errorCode(err) ?? '')) return null; // dangling symlink
      throw err;
    });
    if (!file?.startsWith(threadDir + path.sep)) continue;
    const info = await fs.stat(file);
    if (info.isFile() && info.size > 0 && (!latest || info.mtimeMs > latest.mtimeMs)) {
      latest = { file, mimeType, mtimeMs: info.mtimeMs };
    }
  }
  if (!latest) throw new Error('Codex CLI 未在受信任的线程输出目录返回可用图片。');
  const bytes = await fs.readFile(latest.file);
  assertTransparentPngBytes(bytes, latest.mimeType);
  return `data:${latest.mimeType};base64,${bytes.toString('base64')}`;
}

async function removeTemporaryDirectory(dir: string): Promise<void> {
  try {
    await fs.rm(dir, { recursive: true, force: true });
  } catch (err) {
    console.warn('[codex-imagegen] 临时目录清理失败：', errorCode(err) ?? 'rm error');
  }
}

export async function runCodexCliImageGen(req: CliImageRequest): Promise<string> {
  const cliModel = normalizeCliModel(req.cliModel);
  req.signal?.throwIfAborted();
  if (activeRuns >= (Number(process.env.CODEX_IMAGEGEN_MAX_CONCURRENCY) || 2)) {
    throw new ImageGenRequestError('本机 Codex CLI 生图任务已满，请稍后重试。', 429);
  }
  activeRuns++;
  const home = path.resolve(getCodexHome());
  const log: CliRunLog = { diagnostics: [] };
  let tmpDir: string | undefined;
  let threadDir: string | undefined;
  try {
    const bin = await resolveCodexBinary();
    if (!bin) throw new ImageGenRequestError(NO_BINARY, 400);
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'koma-codex-img-'));
    let inputFile: string | undefined;
    if (req.inputImage !== undefined) {
      const input = decodeInputImage(req.inputImage);
      inputFile = path.join(tmpDir, `input.${input.ext}`);
      await fs.writeFile(inputFile, input.bytes, { mode: 0o600 });
    }
    const args = [
      'exec', '--ephemeral', '--ignore-user-config', '--json', '--sandbox', 'read-only', '--skip-git-repo-check',
      '-C', tmpDir, '-c', 'approval_policy="never"', '-c', 'model_reasoning_effort="low"',
      '-c', 'features.image_generation=true', ...(cliModel ? ['-m', cliModel] : []),
      ...(inputFile ? ['-i', inputFile] : []), '-',
    ];
    const prompt = [
      `Invoke the built-in image_gen tool directly ONCE to ${inputFile ? 'edit the attached image into' : 'generate'} a transparent-background RGBA PNG.`,
      'Do NOT run shell commands, read skill files, or create scripts.',
      inputFile && !req.aspectRatio
        ? 'Preserve the input canvas aspect ratio and dimensions.'
        : `Target aspect ratio: ${req.aspectRatio ?? '3:4'}; resolution: ${req.imageSize ?? '1K'}.`,
      req.prompt,
      'Reply with only the saved image path.',
    ].join('\n');
    await runCodexExec(bin, args, prompt, home, log, req.signal);
    req.signal?.throwIfAborted();
    if (!log.threadId || !THREAD_ID.test(log.threadId)) {
      throw new Error('Codex CLI 未返回有效的 thread_id，无法定位本次生图结果。');
    }
    threadDir = await verifiedThreadDirectory(home, log.threadId).catch((err: unknown) => {
      if (MISSING.includes(errorCode(err) ?? '')) throw new Error('Codex CLI 没有创建本次线程的图片输出目录。', { cause: err });
      throw err;
    });
    const result = await readLatestImage(threadDir);
    req.signal?.throwIfAborted();
    return result;
  } catch (err) {
    if (!(err instanceof Error) || req.signal?.aborted || log.diagnostics.length === 0) throw err;
    throw new Error(`${err.message} ${log.diagnostics.join(' · ')}`, { cause: err });
  } finally {
    try {
      if (!threadDir && log.threadId && THREAD_ID.test(log.threadId)) {
        threadDir = await verifiedThreadDirectory(home, log.threadId).catch((err: unknown) => {
          if (!MISSING.includes(errorCode(err) ?? '')) console.warn('[codex-imagegen] 跳过清理未验证的线程目录。');
          return undefined;
        });
      }
      await Promise.all([
        tmpDir ? removeTemporaryDirectory(tmpDir) : undefined,
        threadDir ? removeTemporaryDirectory(threadDir) : undefined,
      ]);
    } finally {
      activeRuns--;
    }
  }
}

export async function testCodexCliConnection(cliModel?: string): Promise<ImageGenConnectionResult> {
  const model = normalizeCliModel(cliModel) ?? DEFAULT_IMAGEGEN_MODEL;
  const start = Date.now();
  const status = await inspectCodexCliStatus();
  let ok = status.ready;
  let message = status.reason ?? '本机 Codex CLI 与 OAuth 凭据已就绪（未消耗生图额度）。';
  if (status.ready && status.binaryPath) {
    try {
      const { stdout } = await execFileAsync(status.binaryPath, ['features', 'list', '-c', 'features.image_generation=true'], { timeout: 800 });
      ok = /^image_generation\s+\S+\s+true\s*$/m.test(stdout);
      if (!ok) message = '此 Codex CLI 未报告 image_generation 可用，请升级 Codex CLI 或改用 HTTP 模式。';
    } catch (err) {
      if (!(err instanceof Error)) throw err;
      message = '本机 Codex CLI 与 OAuth 凭据已就绪；无法使用 features list 核验生图能力（未消耗生图额度）。';
    }
  }
  return { ok, mode: 'codex-cli', model, latencyMs: Date.now() - start, message, version: status.version };
}
