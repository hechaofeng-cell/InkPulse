# 功能需求与技术架构规格文档（PRD & Architecture Spec）

> **项目名称**：InkPulse（macOS WPS AI 改写与翻译助手）  
> **版本**：v1.0.0  
> **适用平台**：macOS（WPS Office 文字 / 演示 PPT / PDF 及任意系统应用）  
> **技术栈**：Node.js >= 18（零第三方运行时依赖）· Vanilla JS / HTML / CSS · C (`launchd` Socket Bridge) · Swift (`Cocoa` / `WKWebView`)

---

## 1. 项目背景与目标

### 1.1 痛点分析

在 macOS 上使用 WPS 撰写论文、工作汇报、中英双语 PPT 或阅读英文 PDF 文献时，传统使用 AI 的流程存在四个典型痛点：

1. **心流割裂**：需要频繁在 WPS 与浏览器/聊天客户端之间「复制 → 切窗 → 粘贴提示词 → 等生成 → 复制 → 切回 WPS → 覆盖粘贴」，还要手动检查修改点是否破坏了原本排版。
2. **模型绑定与隐私受限**：商业内置 AI 通常绑定固定模型与订阅计划，无法自由接入自己的 API Key、私有部署网关或本地 Ollama 模型。
3. **WPS PDF 缺乏官方加载项入口**：WPS 官方 JS 加载项生态目前仅对文字（`wps`）、演示（`wpp`）、表格（`et`）开放，暂不支持 `type="pdf"`。
4. **常驻后台占用内存**：普通本地辅助工具往往开机自启并长期驻留内存，在未打开 WPS 时白白消耗系统资源。

### 1.2 核心目标

构建一套 **BYOK（Bring Your Own Key）、零外部依赖、零常驻内存、原生无缝嵌入** 的 macOS WPS 写作与翻译辅助闭环：

- 在 **WPS 文字** 与 **WPS PPT** 中通过右键菜单或顶部功能区直接触发，流式预览差异并一键安全写回文档；
- 在 **WPS PDF** 及任意 macOS App 中通过全局快捷键弹出原生轻量悬浮窗，实现同样一致的划词翻译与改写体验；
- 使用系统原生 `launchd` Socket 激活机制实现「不开机自启、按需毫秒唤醒、退出自动释放内存」。

---

## 2. 目标用户与典型场景

| 用户画像 | 高频场景 | 核心诉求 |
| :--- | :--- | :--- |
| **高校学生 / 科研人员** | 学术论文润色、中英摘要互译、阅读英文 PDF 论文划词翻译 | 保留专业术语与段落结构、学术风格可控、PDF 划词不污染浏览器标签页 |
| **职场 / 公文写作者** | 报告润色、语法纠错、精简提炼、调整为正式书面语、配合审阅修订 | 改前有直观 Diff 对比、支持 WPS 修订模式写入与 `⌘+Z` 随时撤销 |
| **双语汇报制作者** | 制作中英双语 PPT、快速提炼文本框要点 | 单击选中整个文本框或表格单元格即可改写/翻译，并支持「双语插入下方」 |
| **自托管 / 隐私敏感用户** | 接入企业内部兼容网关、DeepSeek/千问等自定义 Key 或本地 Ollama | 密钥仅本机存储、零遥测、可控模型与自定义 HTTP 请求头 |

---

## 3. 功能需求清单（Functional Requirements）

### FR-01：WPS 文字（`wps`）原生改写与翻译闭环

- **触发入口**：
  - 顶部 Ribbon 功能区新增「**AI 改写**」选项卡，分为 4 组：快速改写（智能润色 / 语法纠错 / 精简提炼）、AI 翻译（智能互译 / 中译英 / 英译中）、风格与指令（正式专业 / 学术表达 / 丰富扩写 / 自定义指令）、模型设置（接口与密钥）。
  - 在三类右键上下文菜单中自动注入快捷入口（一级菜单直达「AI 一键润色」「AI 智能翻译」，二级子菜单「AI 改写与翻译」覆盖全部模式与设置）：
    - 正文选区（`ContextMenuText`）
    - 表格单元格（`ContextMenuTextTable`）
    - 列表项（`ContextMenuList`）
- **智能选区读取与上下文感知**：
  - 选中文本时精准捕获起止偏移量（`start` / `end`）；
  - 当光标未框选任何文字（折叠选区 `start === end`）时，自动回退抓取光标所在的**当前段落**；
  - 自动抓取选区前后各最多 **140 字符**作为只读周边上下文（`contextBefore` / `contextAfter`），辅助模型保持语义衔接且禁止模型输出上下文。
- **格式安全保护与多种写回方式**：
  - 自动识别并剥离选区末尾的段落符 `\r`、软回车 `\x0b`、换页符 `\f` 及表格单元格结束符 `\u0007`，避免替换正文时误删后续段落或破坏表格结构；
  - 写回前校验目标区间文本一致性，防止切窗误改其他内容；
  - 支持 **原地替换**（`⌘ + Enter`）、**以 WPS 修订模式写入**（临时开启 `doc.TrackRevisions = true` 写入后自动恢复原开关状态，便于在审阅中接受/拒绝）、**下方插入新段落**（适合保留原文做双语对照）；
  - 原生兼容 WPS `⌘ + Z` 撤销栈。

### FR-02：WPS 演示（`wpp` / PPT）原生改写与翻译闭环

- **触发入口**：共享顶部「AI 改写」选项卡，并额外注册两类 PPT 专属右键菜单：
  - 文本框内编辑文字（`ContextMenuTextEdit`）
  - 选中整个文本框/形状（`ContextMenuShape`，一级菜单显示「AI 一键润色文本框」「AI 智能翻译文本框」）
- **三类选区精准适配**：
  - 框选文本框内部分文字（`ppSelectionText`）：抓取子选区并将所属文本框前 140 字作为上下文；若光标位于文本框内但未框选文字，则自动回退读取整个文本框内容；
  - 单击选中整个文本框/形状（`ppSelectionShapes`）：直接读取形状完整文本；
  - 选中 PPT 表格单元格（`shape.HasTable`）：自动遍历定位被选中单元格的 `(row, col)`。
- **防失焦写回与双语 PPT**：
  - 快照记录 `slideIndex` 与 `shapeName`，弹窗期间即便焦点切离幻灯片仍能重新定位目标形状；
  - 支持 **原地替换** 与 **双语插入下方**（在原文本后追加 `\r` + 译文/改写结果，保留原文本框样式快速制作中英双语页）。

### FR-03：WPS PDF 与 macOS 全局划词悬浮窗

- **背景适配**：由于 WPS 官方暂未开放 `type="pdf"` 插件类型，系统通过 macOS 原生能力补齐 PDF 与全系统场景。
- **系统服务注册**：自动在 `~/Library/Services/` 生成两条 macOS Quick Actions 工作流，并尝试写入默认快捷键：
  - `WPS AI 划词翻译.workflow`（建议/默认 `⌃⌥T`）
  - `WPS AI 划词润色.workflow`（建议/默认 `⌃⌥R`）
- **取词与降级策略**：
  1. 优先读取通过 stdin / CLI 传入的选中文本；
  2. 其次识别当前前台应用名（自动归类 WPS 为 `WPS (PDF/文档)`），尝试通过 AppleScript 模拟 `⌘ + C` 零复制取词（开启系统「辅助功能」权限时生效），并读取剪贴板 `pbpaste`；
  3. 若剪贴板仍为空，弹窗内自动展开**手动粘贴/输入框**，粘贴文本即可立即处理。
- **原生 Swift 轻量悬浮窗（`wpsai-popup.swift`）**：
  - 基于 `Cocoa` + `WKWebView` 编译为本地单文件二进制，以 `.accessory` 策略运行（不占用 Dock 图标，不污染浏览器标签页）；
  - 窗口自动居中出现在**当前鼠标所在屏幕**，窗口层级设为 `.floating` 且具备 `.moveToActiveSpace` 与 `.fullScreenAuxiliary`（可在全屏应用上方正常弹出）；
  - 重复触发快捷键时自动替换旧浮窗实例，避免满屏多窗；
  - 通过 `WKScriptMessageHandler`（`wpsAiPopup`）向宿主传递复制/关闭指令，实现 `⌘ + Enter` 一键写入 `NSPasteboard` 并自动退出浮窗、`Esc` 立即关闭；
  - 若本机未安装 `swiftc`，自动优雅降级为系统默认浏览器打开。

### FR-04：三视图流式对比与交互工作台

- **三种实时视图**：
  1. **差异对比（Diff）**：内置面向中英文混合文本的分词器（英文词/数字成块、中文与标点按字切分、换行独立）+ 公共前后缀裁剪 + `Uint32Array` 扁平 DP LCS 引擎，高亮红删绿增并统计 `+新增 / -删除` 字数；当 `tokensA * tokensB > 2,500,000` 时自动降级为行级对比，防止超长文本卡顿。
  2. **左右对照（Split）**：左侧原文、右侧译文/改写结果，触发翻译模式时自动切换至此视图。
  3. **直接编辑（Edit）**：可随时切换并在文本框中人工微调任意字句后再执行替换或复制。
- **流式交互体验**：
  - 通过 SSE（Server-Sent Events）实时流式刷新内容，支持 `thinking` 事件识别推理型大模型（`reasoning_content`）的思考阶段；
  - 支持生成中随时点击「**停止**」中止上游请求（`AbortController` 联动断开）；
  - 支持弹窗内一键切换预设模式、输入自定义要求回车即重新生成、一键「**复制结果**」及翻译模式下的「**复制双语**」。

### FR-05：预设模式与自定义指令系统

- **内置 9 种预设**（分为改写类 6 种 + 翻译类 3 种）：
  - **改写类**：`polish`（智能润色）、`fix`（语法纠错）、`concise`（精简提炼）、`formal`（正式专业）、`academic`（学术表达）、`expand`（丰富扩写）。
  - **翻译类**：`translate`（智能互译：自动识别中↔英）、`zh2en`（中译英）、`en2zh`（英译中）。
- **自定义指令**：支持临时输入任意自然语言要求（如「译为日文」「改成 3 条 PPT 要点」「语气更委婉」）。
- **配置平滑升级**：`sanitizePresets` 自动检测历史配置文件，将新版本新增的内置预设无缝合并到旧配置中，不丢失用户已有配置。

### FR-06：自定义大模型接入与智能诊断

- **通用协议兼容**：兼容所有 OpenAI Chat Completions 协议服务商与私有网关，内置 7 家常用服务商一键填入模板（DeepSeek、商汤日日新 SenseNova、通义千问 DashScope、OpenAI、Kimi Moonshot、智谱 GLM、本地 Ollama）。
- **智能 URL 规范化（`normalizeChatEndpoint` / `normalizeModelsEndpoint`）**：
  - 根域名（如 `https://api.deepseek.com`）自动补全为 `/v1/chat/completions`；
  - 含版本路径（如 `/v1`、`/api/paas/v4`、`/compatible-mode/v1`）自动补全为 `.../chat/completions`；
  - 已含完整 `/chat/completions` 或 `/completions` 保持不变；
  - 支持在 URL 末尾追加 `#raw` 强制按字面地址请求，不自动拼接任何路径。
- **拉取模型与连接诊断**：
  - 一键调用 `GET /models` 拉取模型列表，自动过滤/置顶文本对话模型并渲染可点击模型标签；
  - 「测试连接」在遇到 `429 / 404 / 400` 时自动反向探测 `/models`：若鉴权通过，明确提示用户「URL 和 API Key 认证已通过，但当前模型限流或不可用」并列出其他可用模型供一键切换；
  - 支持自定义额外 HTTP 请求头（JSON 格式，适配企业鉴权网关）；
  - 对瞬时断连（`UND_ERR_SOCKET` / `ECONNRESET` / `EPIPE` / `ETIMEDOUT` / `EAI_AGAIN`）自动退避重试 1 次，并给出代理/VPN 排查建议；
  - 同时兼容上游流式 SSE 响应与忽略 `stream: true` 返回普通 `application/json` 的网关。

### FR-07：按需唤醒与自动退出生命周期

- **开机 0 进程常驻**：通过 `~/Library/LaunchAgents/com.wpsai.rewriter.plist` 注册 macOS `launchd` Socket 监听器（`RunAtLoad = false`、`KeepAlive = false`），系统仅监听 `127.0.0.1:38890` 端口。
- **毫秒级按需拉起**：仅当 WPS 加载插件或用户触发划词浮窗访问 `127.0.0.1:38890` 时，`launchd` 唤醒轻量 C 桥接程序 `server/launchd-bridge`，通过 `launch_activate_socket("Listeners")` 获取监听 FD，关闭 `FD_CLOEXEC` 并设置 `O_NONBLOCK` 后以 `execv` 无缝移交 Node.js 服务（环境变量 `WPS_AI_LISTEN_FD`、`WPS_AI_ON_DEMAND=1`）。
- **空闲自动回收**：按需模式下后台定时（每 15 秒）检查活跃请求数、最近活动时间与宿主进程（`pgrep -x wpsoffice` 与 `pgrep -x wpsai-popup`）；当两者均已退出且空闲超过 30 秒时，服务优雅关闭并释放全部内存。

### FR-08：一键安装、隐私容错与干净卸载

- **安装脚本（`npm run install-mac`）**：
  - 自动写入国区（`com.kingsoft.wpsoffice.mac`）及国际版（`com.kingsoft.wpsoffice.mac.global`，如存在）WPS 的 `publish.xml`，仅替换自身 `name="WpsAiRewriter"` 条目，完整保留用户其他加载项；
  - 若触发 macOS TCC 沙盒隐私拦截，保留其余已完成的浮窗与按需触发器配置，并给出访达 `⌘+Shift+G` 手动拷贝根目录 `publish.xml` 的清晰指引（退出码 `2`）；
  - 自动编译 `wpsai-popup`（Swift）与 `launchd-bridge`（C），注册系统 Services 与 LaunchAgent，并执行 `/api/health` 自检；
  - 支持 `--no-socket` 参数跳过按需触发器改用手动 `npm start`。
- **卸载脚本（`npm run uninstall-mac`）**：移除 LaunchAgent、系统 Quick Actions 服务及 `publish.xml` 中自身条目；默认保留 `~/.wps-ai-rewriter/config.json`，传入 `--purge-config` 时一并清理。

---

## 4. 非功能需求（Non-Functional Requirements）

| 类别 | 需求指标与实现机制 |
| :--- | :--- |
| **零依赖与体积** | 运行时零第三方 npm 依赖（`dependencies` 为空），仅依赖 Node.js >= 18 内置模块与系统原生工具链（`clang` / `swiftc`） |
| **资源占用** | 平时 0 进程、0 MB 内存；唤醒后仅运行单 Node 进程，宿主退出后 30 秒自动退出 |
| **安全与隐私** | 本地服务默认仅绑定 `127.0.0.1`；静态文件服务做 `path.resolve` 路径穿越拦截；配置文件目录 `0700`、文件 `0600`；`GET /api/config` 永不返回明文 `apiKey`（仅返回 `hasApiKey` 与首尾 4 位脱敏 `maskedApiKey`）；JSON 请求体限制 2 MB；划词临时会话 10 分钟 TTL 且最多保留 50 条 |
| **鲁棒性** | 瞬时网络错误自动重试、非流式 JSON 自动降级、长文本 Diff 防 O(N×M) 爆炸降级行级对比、WPS 选区漂移前校验 |
| **可测试性** | 完整覆盖 URL 规范化、配置权限与脱敏、Diff 引擎、WPS/WPP 桥接、静态资源与 XML 校验、HTTP/SSE 代理与自动退出守护 |

---

## 5. 系统架构与核心数据流

### 5.1 总体架构图

```mermaid
flowchart LR
  subgraph Host["触发端（macOS）"]
    WPS["WPS 文字 / PPT\n(Ribbon + 右键菜单 + JS 桥接)"]
    PDF["WPS PDF / 任意 App\n(全局快捷键 + Automator Services)"]
    Popup["原生 Swift 悬浮窗\n(WKWebView · wpsai-popup)"]
    PDF -->|"quick-trigger.sh"| Popup
  end

  subgraph OnDemand["按需唤醒层（macOS launchd）"]
    Socket["launchd Socket 监听\n127.0.0.1:38890\nRunAtLoad=false"]
    Bridge["C 桥接器\nlaunchd-bridge"]
    Socket -->|"按需激活"| Bridge
  end

  subgraph Server["本地代理服务（Node.js >= 18）"]
    HTTP["HTTP / 静态资源服务\nserver/index.js"]
    Store["本地配置存储\n~/.wps-ai-rewriter/config.json\n(权限 0600)"]
    Proxy["LLM SSE 流式代理\nserver/llm-proxy.js"]
    Watcher["进程与空闲守卫\n退出后 30s 自动回收"]
    HTTP <--> Store
    HTTP --> Proxy
    HTTP --- Watcher
  end

  LLM["任意 OpenAI 兼容大模型 API\n(DeepSeek / OpenAI / 千问 / 商汤 / Ollama 等)"]

  WPS <-->|"HTTP / SSE"| Socket
  Popup <-->|"HTTP / SSE"| Socket
  Bridge -->|"execv 移交 LISTEN_FD"| HTTP
  Proxy <-->|"HTTPS / SSE (支持重试与 429 诊断)"| LLM
```

### 5.2 核心交互时序（改写 / 翻译闭环）

```mermaid
sequenceDiagram
  actor User as 用户
  participant Host as WPS 文字 / PPT / Swift 浮窗
  participant Local as 本地服务 (127.0.0.1:38890)
  participant LLM as 自定义大模型 API

  User->>Host: 选中文本并触发润色/翻译
  Host->>Host: 捕获选区快照与前后上下文（保护 \r / \u0007）
  Host->>Local: 打开 dialog.html 并 POST /api/chat
  Note over Local: 若未运行，launchd 自动按需唤醒
  Local->>LLM: POST /chat/completions (stream: true)
  loop SSE 流式输出
    LLM-->>Local: delta / reasoning_content 分片
    Local-->>Host: event: thinking / delta
    Host-->>User: 实时渲染 Diff / 左右双语对照视图
  end
  LLM-->>Local: [DONE]
  Local-->>Host: event: done (含耗时与最终模型名)
  User->>Host: 确认操作（⌘+Enter 替换 / 修订写入 / 双语插入 / 复制）
  Host-->>User: 安全写回原文档或剪贴板
```

---

## 6. 本地 HTTP API 契约

基础地址：`http://127.0.0.1:38890`（可通过环境变量 `WPS_AI_HOST`、`WPS_AI_PORT` 调整）。

| 接口 | 方法 | 说明 | 核心请求参数 / 响应字段 |
| :--- | :--- | :--- | :--- |
| `/api/health` | `GET` | 健康检查与运行模式查询 | 返回 `{ ok, service, version, onDemand, hasApiKey, model }` |
| `/api/config` | `GET` | 读取公开配置（不含明文 Key） | 返回配置字段 + `{ apiKey: "", hasApiKey, maskedApiKey, resolvedEndpoint }` |
| `/api/config` | `POST` / `PUT` | 保存模型与偏好设置 | 传入 `{ apiUrl, apiKey?, clearApiKey?, model, temperature, maxTokens, timeoutMs, systemPrompt, useTrackRevisions, autoRunOnOpen, customHeaders, presets }`；`apiKey` 留空则保留原密钥 |
| `/api/models` | `POST` | 拉取上游可用模型列表 | 可传临时 `{ apiUrl, apiKey, customHeaders }` 覆盖；返回 `{ ok, endpoint, models, textModels }` |
| `/api/test` | `POST` | 测试接口连通性与模型可用性 | 成功返回 `{ ok: true, endpoint, model, reply, elapsedMs }`；429/404/400 时返回 `{ ok: false, error, authVerified, availableModels }` |
| `/api/chat` | `POST` | SSE 流式改写/翻译代理 | 传入 `{ text, instruction, contextBefore?, contextAfter?, model?, temperature?, maxTokens?, systemPrompt? }`；响应 `text/event-stream`，依次推送 `meta`、`thinking`、`delta`、`done` 或 `error` 事件 |
| `/api/quick-session` | `POST` | 创建划词浮窗临时会话（TTL 10m） | 传入 `{ text, mode, sourceApp }`；返回 `{ ok, id, url }` |
| `/api/quick-session/:id` | `GET` | 浮窗拉取划词原文与模式 | 返回 `{ ok, id, text, mode, sourceApp, createdAt }` |

---

## 7. 测试与质量保证

通过 `npm test` 运行内置零依赖测试套件（`tests/run-tests.js`），覆盖 5 大模块共 11 项自动化用例：

1. **URL 规范化与配置存储**：Base URL / 版本路径 / 完整路径 / `#raw`、`/models` 推导、`0600` 文件权限、API Key 脱敏、历史配置自动合并翻译预设。
2. **中英文混合 Diff 引擎**：中英混排准确重建原文与新文、无改动判定。
3. **WPS / WPP 桥接层**：尾部 `\r` 与表格 `\u0007` 保护、选区替换不影响后续段落、光标折叠自动抓当前段落、PPT 部分选区 / 整框 / 表格单元格读写与双语插入。
4. **插件清单与静态资源完整性**：`ribbon.xml` 唯一 ID 与 Writer+PPT 右键菜单校验、`publish.xml` 包含 `wps` + `wpp`、11 枚 PNG 图标存在性检查。
5. **本地服务与 SSE 代理端到端测试**：静态资源、配置持久化、连接测试与 429 智能诊断、`/models` 拉取、SSE 流式转发、非流式 JSON 回退、`/api/quick-session`、401 错误透传及按需自动退出守卫。

---

## 8. 后续规划（Roadmap）

- [ ] 支持 WPS 表格（`et`）单元格内容改写与翻译
- [ ] 支持多套大模型 Profile（按场景快速切换快速模型 / 深度推理模型）
- [ ] 支持设置页可视化增删与排序自定义提示词预设
- [ ] 提供 Windows 版 WPS 安装脚本与适配方案
