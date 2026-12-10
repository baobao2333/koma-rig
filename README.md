<div align="center">

# KomaRig

**AI 2D 插画自动拆件与实时绑骨工作台**  
*AI-Powered 2D Character Layer Decomposition, Real-Time Rigging & Physics Workbench*

[![Live Demo](https://img.shields.io/badge/Live_Demo-koma.vibeshell.ai-F38020?logo=cloudflare&logoColor=white)](https://koma.vibeshell.ai)
[![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=white)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-7-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Vite](https://img.shields.io/badge/Vite-8-646CFF?logo=vite&logoColor=white)](https://vite.dev/)
[![Tailwind CSS](https://img.shields.io/badge/Tailwind_CSS-4-06B6D4?logo=tailwindcss&logoColor=white)](https://tailwindcss.com/)
[![Gemini](https://img.shields.io/badge/Model-Gemini_Nano_Banana_3-4285F4?logo=googlegemini&logoColor=white)](https://ai.google.dev/)
[![License: MIT](https://img.shields.io/badge/License-MIT-22C55E.svg)](./LICENSE)

**在线体验（Live Demo）**：[https://koma.vibeshell.ai](https://koma.vibeshell.ai) ｜ **实时演示视频（Demo Video）**：[观看「哥特双马尾少女」完整演示 (MP4)](https://file.vibeshell.ai/f/15/5lL9WRS.mp4)

<br />

![KomaRig Main Studio](./docs/screenshots/hero-studio.png)

</div>

---

## 简介

**KomaRig**（名称源自日语动画术语「コマ *koma*」与骨骼绑定 *Rig*）是一款面向二次元立绘与虚拟形象创作者的开源 Web 工作台。

上传一张静态 2D 角色插画，或用 **codex-imagegen** 生成透明底立绘。codex-imagegen 也负责可选的透明抠图前处理；随后 **Gemini Nano Banana 3** 负责锚点识别、RGBA 图层拆件、闭眼 / 张嘴差分与单部件重绘。拆好的图层由浏览器中的实时网格变形与弹簧物理引擎驱动，可一键导出结构化绑骨资产包。

> **免 API Key 即可体验**：内置由 Nano Banana 3 精细拆解的 12 层透明 RGBA 示例模型 **「哥特双马尾少女」** 以及本地轮廓快速拆件引擎，打开即可体验三轴头部追踪、双马尾弹簧物理、表情/口型差分与网格锚点校准。

---

## 核心特性

* **AI 角色生成与智能拆件**
  * 支持本地上传 / 拖拽 / 剪贴板粘贴（`Ctrl+V` / `⌘V`）人物立绘，或通过 codex-imagegen 直接生成透明底角色。
  * 提供两种拆件模式：
    1. **Nano Banana 3 自动拆件（12 层完整 Live2D，推荐）**：并行调用 `nano-banana-3-layer-decomposition` 拆分全身结构与 1:1 头部精细五官 + 闭眼/张嘴差分，并自动校验像素对齐。
    2. **本地轮廓快速拆件（免 API Key）**：纯前端快速识别角色轮廓与颈部位置并绑定基础物理摆动。
* **实时 2.5D 网格变形与物理驱动舞台**
  * 头部三轴转动（`AngleX / AngleY / AngleZ`）、视线追踪、自动眨眼、自然呼吸、鼠标拖拽跟随与点击跳跃回弹。
  * 弹簧摆动物理引擎（双马尾/长发惯性、微风扰动、躯干重心与晃动）。
  * 内置 **通常 / 傲娇 / 害羞 / 眨眼 / 惊讶 / 晚安** 等表情预设与 **点头 / 歪头 / 说话 / 微风 / 跳跃** 动作预设。
  * 4 种专业画板背景一键切换：**暖画纸**、**透明棋盘格**、**OBS 绿幕**、**墨暗舞台**。
* **可视化锚点校准与图层管理**
  * 实时显示每个部件的变形网格（Mesh Wireframe），支持悬停图层高亮对应网格。
  * 交互式拖拽校准双眼、头部中心、嘴部、颈部枢纽、左右发根与胸部物理点。
  * 支持单部件显隐控制、深度/层级查看，以及调用 AI 对单个部件进行定向重绘修复。
* **本地历史记录与标准资产包导入 / 导出**
  * 内置浏览器 IndexedDB 持久化历史记录，上传的原图与拆解/导入的角色会自动保存，**刷新页面后自动恢复**，支持一键切换、搜索、行内重命名与删除。
  * 支持导出单角色 `.zip` 资产包（`rig.model.json` + `source.png` + 全部透明 RGBA PNG 部件）、**兼容 Krita / Photoshop 的多图层 `.psd`**（保留图层顺序、透明通道与中文图层名）以及一键打包 **导出全部历史备份**（`komarig_history_*.zip`）。
  * 支持通过顶部「导入」按钮或直接拖拽 `.zip` 资产包 / 批量历史备份包快速导入并自动入库。

---

## 界面预览 & 演示视频

> **演示视频（1280×800 · 30fps）**：[点击观看「哥特双马尾少女」实时追踪、表情、物理与网格演示](https://file.vibeshell.ai/f/15/5lL9WRS.mp4)

<table>
  <tr>
    <td width="50%">
      <img src="./docs/screenshots/mesh-calibration.png" alt="网格变形与锚点校准" />
      <p align="center"><b>实时网格变形与可视化锚点校准</b></p>
    </td>
    <td width="50%">
      <img src="./docs/screenshots/ink-stage.png" alt="墨暗舞台与表情预设" />
      <p align="center"><b>墨暗舞台背景 · 害羞表情与参数检视器</b></p>
    </td>
  </tr>
  <tr>
    <td colspan="2">
      <img src="./docs/screenshots/ai-creator.png" alt="AI 角色生成与拆件工坊" />
      <p align="center"><b>AI 角色生成 & 三模式自动拆件工坊</b></p>
    </td>
  </tr>
</table>

---

## 快速开始

### 环境要求

* Node.js `>= 24`
* npm `>= 10`

### 1. 克隆并安装依赖

```bash
git clone https://github.com/haskaomni/koma-rig.git
cd koma-rig
npm install
```

### 2. 配置双引擎（可选）

右上角 **「API 设置」** 分为两个独立标签页，可分别测试并保存渠道：

| 标签页 | 负责的步骤 | 如何配置 |
| --- | --- | --- |
| 生图与前处理（codex-imagegen） | 透明立绘生成、透明抠图 | 本地 Node.js 默认用 Codex CLI：安装支持 `image_generation` 的 Codex CLI 并在运行 KomaRig 的主机执行 `codex login`，无需额外 API Key。也可切换到 HTTP，填写 Base URL、Key 和支持透明输出的模型。 |
| 后处理拆件（Nano Banana 3） | 锚点识别、拆件、表情差分、单部件重绘 | 使用 VibeShell / OpenRouter 等第三方中转，或 Google 官方 Gemini API；两套 Key 独立存储。不启用 AI 拆件时无需配置。 |

已有的中转和 Google 配置会自动读取，并在下次保存时写入 v5。未单独保存生图配置时，前端继续使用服务端的生图默认值。

HTTP 生图可选 OpenAI 原生透明模型 `gpt-image-1.5` 或支持透明输出的中转 `codex-imagegen`。如果上游模型拒绝透明背景（例如官方 `gpt-image-2` HTTP 接口），请换用本机 CLI 或支持透明输出的模型。生图连接测试只检查 CLI 状态或 HTTP `/models` 鉴权，不消耗生图额度。

也可以通过 `.env` 设置服务端默认值（见 [`.env.example`](./.env.example)）：

```bash
cp .env.example .env
```

- **生图**：`IMAGEGEN_MODE`（`codex-cli` / `http`）、`IMAGEGEN_BASE_URL`（默认 `https://api.openai.com/v1`）、`IMAGEGEN_API_KEY`（或 `OPENAI_API_KEY`）、`IMAGEGEN_MODEL`（默认 `codex-imagegen`）。服务端生图 Key 仅用于服务端配置的 Base URL。
- **本机 CLI**：可用 `CODEX_BIN`、`CODEX_HOME`、`CODEX_MODEL` 覆盖路径与默认模型；`CODEX_IMAGEGEN_MAX_CONCURRENCY`、`CODEX_IMAGEGEN_TIMEOUT_MS` 控制并发数（默认 2）和单次超时（默认 240 秒）。
- **后处理**：`API_PROVIDER`（`relay` / `google`）、`API_BASE_URL`、`RELAY_API_KEY`（或 `OPENROUTER_API_KEY`）、`GEMINI_API_KEY`、`LAYER_MODEL`（多图层拆解专用模型，VibeShell 默认 `google/nano-banana-3-layer-decomposition`）、`IMAGE_MODEL`、`VISION_MODEL`。

### 3. 启动开发服务器

```bash
npm run dev
```

启动后访问前端开发地址（默认 `http://localhost:5173`），Vite 将 `/api` 请求代理到 `http://127.0.0.1:3001`。请继续使用 `localhost` 打开开发前端，以便读取并迁移该来源下保存的旧版配置。

### 4. 构建与生产运行（Node.js）

```bash
npm run build
npm start
```

生产模式下，Express 托管 `dist/` 与 `/api/*`，默认只监听 `127.0.0.1`。可用 `HOST` 和 `PORT`（或 `--port 9000`）调整监听地址。CLI 默认拒绝非回环连接，浏览器请求还必须来自回环来源且不能是跨站请求；只有可信部署才应开启 `ALLOW_REMOTE_CODEX_CLI=true`。不要把接入本机 OAuth 的接口通过回环反向代理暴露给不受信任的用户；公开部署请用 HTTP 生图。

### 5. 一键部署到 Cloudflare Workers

本项目已内置 **Cloudflare Workers + Static Assets** 适配层（[`worker/index.ts`](./worker/index.ts) + [`wrangler.jsonc`](./wrangler.jsonc)）：
* 静态资源与预设模型由 Cloudflare 边缘 CDN 直接托管，零冷启动、不消耗 Worker 调用额度；
* `/api/*` 接口（含 `/api/decompose` 的 SSE 流式推送）复用 HTTP 生图与 Nano Banana 3 后处理模块；Workers 默认且只支持 HTTP 生图，无法调用本机 Codex CLI；
* 默认采用 **BYOK（自带密钥）模式**，用户可在「API 设置」分别填写两个引擎的 Key。

```bash
# 登录 Cloudflare（或设置 CLOUDFLARE_API_TOKEN 与 CLOUDFLARE_ACCOUNT_ID）
npx wrangler login

# 构建前端并部署到 Cloudflare Workers
npm run deploy:cf

# （可选）分别配置服务端生图与后处理密钥：
npx wrangler secret put IMAGEGEN_API_KEY
npx wrangler secret put RELAY_API_KEY # 或 GEMINI_API_KEY
```

---

## 导入与导出资产包格式

### VTube Studio

在右上角选择 **「导出 → VTube Studio 运行包」**。将 ZIP 中的整个模型文件夹解压到 `VTube Studio_Data/StreamingAssets/Live2DModels/` 下，在 VTube Studio 首次加载时选择 **Auto-Setup**，由 VTS 生成本机的 `.vtube.json`。[VTube Studio 导入说明](https://github.com/DenchiSoft/VTubeStudio/wiki/Loading-your-own-Models)

运行包包含 `.moc3`、`.model3.json`、透明 PNG 纹理图集、`.cdi3.json` 和按需生成的 `.physics3.json`。导出器根据可见图层、部件类型和锚点自动绑定。独立眼睛和嘴部图层支持眨眼及口型，只有身体的模型会生成身体三轴和呼吸参数。需要精修网格、变形或物理时，可选择 **「导出 → Cubism 编辑素材」** 获取分组 PSD 和预设。

已有 KomaRig 资产包也可在项目根目录直接转换。输入支持资产 ZIP、`rig.model.json` 或包含该清单的目录，末尾的模型 ID 可省略。

```sh
npm run layers-to-vts -- avatar_parts.zip Avatar_VTS.zip Avatar
npm run layers-to-cubism -- avatar_parts.zip Avatar_editor.zip Avatar
```

### KomaRig 资产备份

选择 **「导出 → KomaRig 资产包」** 生成 `<角色名>_parts.zip`。点击 **「导入」** 或将文件拖到历史记录抽屉即可恢复角色，也支持历史记录批量备份包 `komarig_history_*.zip`。

```text
<avatar_name>_parts.zip
├── rig.model.json          # KomaRig 绑骨描述文件（schema: komarig/v1）
├── source.png              # 原始透明底角色立绘
└── parts/
    ├── 14_twin_tail_l.png  # 按 zIndex 编号排序的透明 RGBA 部件层
    ├── 15_twin_tail_r.png
    ├── 25_body.png
    ├── 40_head_base.png
    └── ...
```

`rig.model.json` 包含画布尺寸、面部与物理锚点坐标（`landmarks`），以及每个部件的 `zIndex`、`depth`、`pivot`、`followHead`、`physicsWeight`、`meshCols` / `meshRows` 等元数据，方便二次开发或导入其他 2D 渲染管线。

---

## 项目结构

```text
koma-rig/
├── docs/screenshots/          # README 展示截图
├── public/presets/gothic/     # 内置「哥特双马尾少女」12 层 Nano Banana 3 精细预拆件素材
├── server/
│   ├── index.ts               # Node.js Express API 服务（本地开发与自托管）
│   └── nanoBanana.ts          # Gemini 官方 SDK 与 VibeShell / OpenAI 兼容中转适配层
├── worker/
│   └── index.ts               # Cloudflare Workers 边缘 API 入口（含 SSE 流式拆件）
├── wrangler.jsonc             # Cloudflare Workers + Static Assets 部署配置
├── src/
│   ├── components/
│   │   ├── Live2DStage.tsx    # 交互式 WebGL 绑骨舞台与锚点拖拽校准
│   │   ├── PartsLayerRail.tsx # 左侧部件图层栈（显隐、高亮、单件重绘）
│   │   ├── ParamSidebar.tsx   # 右侧骨骼/表情/物理参数检视器
│   │   ├── HistoryDrawer.tsx  # 本地历史记录抽屉与批量导入/导出管理
│   │   ├── CreatorModal.tsx   # AI 立绘生成与三模式拆件向导
│   │   └── ApiSettingsModal.tsx # 多渠道 API 配置与连通性测试弹窗
│   ├── engine/
│   │   ├── live2dRenderer.ts  # 实时 2.5D WebGL 网格细分变形渲染器
│   │   ├── physics.ts         # 头发/躯干弹簧物理与呼吸、眨眼驱动
│   │   ├── localDecomposer.ts # 本地免 API Key 轮廓快速拆件引擎
│   │   ├── presets.ts         # 表情、动作与提示词预设
│   │   └── defaultPreset.ts   # 内置「哥特双马尾少女」演示模型配置
│   ├── services/
│   │   ├── api.ts             # 前端 API 客户端与本地多渠道配置管理
│   │   └── historyStorage.ts  # IndexedDB 角色历史与上传原图持久化引擎
│   ├── types/rig.ts           # 核心类型定义
│   └── utils/
│       ├── rigArchive.ts      # 单角色 & 历史备份 ZIP/JSON 导入导出器
│       ├── cubismBuilder.ts   # 分组 PSD、物理预设和编辑素材包
│       ├── vts/               # atlas 排图、rig 绑定、moc3 二进制写入与 package 运行包生成
│       └── exporter.ts        # 浏览器图层解码、纹理编码和文件下载
├── scripts/layers-to-cubism.ts # 编辑素材与 VTS 运行包共用的命令行入口
├── tests/vts.test.ts          # 运行包回读测试（node --import tsx --test tests/vts.test.ts）
├── .env.example
├── index.html
├── package.json
└── vite.config.ts
```

---

## 技术栈

* **前端**：React 19 · TypeScript · Vite 8 · Tailwind CSS 4 · Lucide Icons · JSZip
* **渲染与物理**：HTML5 Canvas 2D 网格三角剖分变形 + 弹簧阻尼物理引擎
* **后端**：Express 5 · Server-Sent Events (SSE) · `@google/genai`

---

## 开源协议与声明

* 本项目基于 [MIT License](./LICENSE) 开源。
* *Live2D* 为 Live2D Inc. 的注册商标。KomaRig 是一个独立的开源 2D 拆件与类 Live2D 实时绑骨工作台，与 Live2D Inc. 无任何关联。
