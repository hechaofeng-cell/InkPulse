# InkPulse

> **落笔即脉动** — 为 **macOS 版 WPS 文字（docx）**、**WPS 演示（PPT / pptx）** 与 **WPS PDF / 任意应用** 打造的自带大模型（BYOK）改写与翻译助手：划词即弹轻量流式对比窗，确认后一键原地替换、修订写入或双语插入，**开机 0 进程常驻**。

[![Platform: macOS](https://img.shields.io/badge/Platform-macOS-111827?logo=apple)](https://github.com/hechaofeng-cell/InkPulse)
[![Node.js >= 18](https://img.shields.io/badge/Node.js-%3E%3D18-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![npm dependencies: Zero](https://img.shields.io/badge/Dependencies-Zero-0ea5e9)](./package.json)
[![License: MIT](https://img.shields.io/badge/License-MIT-f59e0b)](./LICENSE)

---

[开发随记 · 按下 ⌥ 空格以后，我想看到什么？](docs/notes/2027-01-01-inkpulse.md)　·　[查看最新更新和升级步骤](CHANGELOG.md#未发布)

## 为什么做这个项目？

在 macOS 上用 WPS 写论文、改汇报、做双语 PPT 或读英文 PDF 时，常规 AI 工作流往往很割裂：

- **频繁切窗复制粘贴**：在 WPS 和浏览器之间反复切换，写完还要肉眼核对改了哪里；
- **模型被绑定**：商业内置 AI 无法自带 API Key，也无法自由切换 DeepSeek、千问、OpenAI、企业网关或本地 Ollama；
- **WPS PDF 没有插件入口**：WPS 官方 JS 加载项暂不支持 `type="pdf"`；
- **常驻后台吃内存**：不少本地小工具开机自启、长期驻留。

**InkPulse** 用一套**零第三方 npm 依赖**的轻量方案解决上述问题：原生嵌入 WPS 文字与 PPT，用 Swift 原生悬浮窗补齐 WPS PDF 及全系统划词，并借助 macOS `launchd` Socket 激活实现「**用时秒醒、关完即走**」。

> 完整的功能需求清单（FR-01 ~ FR-09）、非功能指标与 API 契约详见：[功能需求与技术架构规格文档 (`docs/REQUIREMENTS.md`)](./docs/REQUIREMENTS.md)

---

## 核心能力一览

### InkPulse 随身助手

**找回浮窗**　按 ⌘ 空格搜索 InkPulse，或点击 WPS → InkPulse → 全局浮窗。独立应用运行时，点 Mac 菜单栏的 InkPulse 可以找回窗口。按 Esc 或点减号可收为小球。读取当前文档请选「文档窗口」。

[打开本机工作台](http://127.0.0.1:38890/pulse.html)。浏览器可以体验写作、翻译、识图、朗读、问答和生图。通过 macOS「服务」打开的原生浮窗另有置顶、记忆窗口大小与位置、迷你悬浮球和辅助功能写回。WPS 文档操作请从「InkPulse」工具栏进入。可在设置中选择浅色、深色或跟随系统。

- **写作与翻译**。点击预设处理选区，或直接在底部输入要求。选中「帮我写」可从零起草。原文可编辑，生成后可查看差异。翻译窗口宽度达到 780 像素时自动并排显示。切换工具会保留本窗口的指令和结果。
- **问答与全文操作**。在 WPS 文字或演示中读取全文，再点击「总结要点」、指定翻译方向或输入问题。仅提取可读取的正文、幻灯片文字和表格。全文结果仅可复制，输入受模型上下文和 35 万字符上限约束。请勿向未经许可的服务发送文档。
- **朗读**。独立浮窗中打开「朗读」，无选区时可以按 ⌘V 粘贴或直接输入，再点「开始朗读」。已有原文或结果时，可从顶部下拉菜单切到「粘贴输入」。可读原文、译文或结果，支持前后段、循环和后台朗读。关闭整个浮窗会停止朗读。在全局窗口中按 Esc 收起为可拖动的小球，单击恢复。
- **排版**。仅在 WPS 文字中提供。选择论文或公文样式，预览选中段落或全文，确认后修改字体、段落间距及缩进。标题识别使用段落长度与编号规则，跳过表格、嵌入图片和含域段落。模板是起点，最终格式应按单位要求核对。
- **生图**。选择支持 Images API 的已保存接口，在设置中指定图片模型（默认 `gpt-image-2`）。工具使用该账号的地址和凭据，调用同一服务下的 `/images/generations`，需要返回 Base64 PNG/JPEG。点击生成可能产生费用，取消等待无法保证服务商停止计费。
- **历史记录**。默认只在当前窗口保留最近 30 条文字结果。手动开启后，原文和结果明文保存在当前 WebView 的本地存储。处理敏感文件时请关闭。图标来自 [Lucide](addon/vendor/lucide/LICENSE)。

### 三大场景能力矩阵

| 使用场景 | 接入方式 | 触发方式 | 选区 / 取词能力 | 写回与输出动作 |
| :--- | :--- | :--- | :--- | :--- |
| **WPS 文字 (`wps`)** | WPS 原生 JS 加载项 | 顶部「InkPulse」选项卡 + 正文/表格/列表右键菜单 | 选中文字；光标未框选时**自动抓取当前段落**；自动附带前后 140 字上下文 | `⌘+Enter` 原地替换 · **WPS 修订模式写入** · 双语插入下方 · 完整兼容 `⌘+Z` 撤销 |
| **WPS 演示 (`wpp`)** | WPS 原生 JS 加载项 | 顶部「InkPulse」选项卡 + 文本框编辑/形状右键菜单 | 框选部分文字 · **单击选中整个文本框** · PPT 表格单元格 | 原地替换 · **双语插入下方**（一键制作中英双语 PPT） |
| **WPS PDF / 任意 App** | macOS 系统服务 + 原生 Swift `WKWebView` 浮窗 | 全局快捷键（推荐 `⌃⌥T` 翻译 / `⌃⌥R` 润色） | 自动取词（辅助功能）或读取剪贴板，空内容时自动展开粘贴框 | `⌘+Enter` 执行主操作（复制或替换） · 一键复制双语 · `Esc` 收起 |

### 多 API 保存与切换

在「接口与密钥 → 我的 API」中，原有配置会显示为「默认接口」。点击「新增接口」，填写名称、地址、模型和密钥，再点击「保存并启用」。每个接口独立保存文本和视觉配置、密钥及请求头。温度、超时、提示词等高级偏好由各接口共用。

- 要修改默认接口，从列表选中对应名称并保存。删除前需先启用另一个接口。
- 保存两组以上接口后，可在改写、翻译或识图窗口的下拉框中临时切换。仅影响该窗口后续请求，切换本身不会发送文档或图片。
- 配置保存在本机 `~/.wps-ai-rewriter/config.json`，文件权限为 `0600`。请勿共享这个含密钥的文件。

[打开三套 UI 交互预览](addon/ui-preview.html)（示例数据，独立于正式配置）。

### AI 识图

1. 在「InkPulse → 接口与密钥 → AI 识图」配置支持 OpenAI Chat Completions 图片输入的模型。留空会沿用文本模型。只填模型 ID 会沿用文本接口和凭据。使用独立 API URL 时请填写视觉模型 ID 和对应密钥，独立接口不继承文本请求头。
2. 点击「InkPulse → AI 识图」，选择图片、拖入文件、按 ⌘V 粘贴或点击「区域截图」。支持 PNG、JPEG、WebP，单张最大 8 MB。窗口遮挡目标时可先用 ⇧⌃⌘4 截图到剪贴板。
3. 选择图文、文字、公式、表格、翻译或解析。核对窗口底部的服务地址和模型，点击「开始识别」才会发送图片。截图临时文件在读取后删除。使用外部模型前请确认图片适合分享。
4. 校对后复制结果，或在 WPS 文字光标处、选区末尾插入。演示中需要先选中有文字的文本框或文字，才能插入下方。表格模式输出制表符分隔的文本。公式由本地 [MathJax 3.2.2](addon/vendor/mathjax/LICENSE) 排版。图文模式插入时保留可编辑正文，公式以图片嵌入。公式模式下点击「复制可编辑公式」或在预览页按 ⌘C，再到 WPS 文字的 DOCX 正文按 ⌘V，即可点进公式修改。需要修改或复制 LaTeX 时，点击「编辑源码」。可编辑公式目前仅在 Mac 版 WPS 文字中验证。识图窗口允许切回 WPS 继续编辑，同一文档内按点击插入时的位置写入。全局识图窗口可切换置顶。

仅此功能需要本机 Pandoc 3（可用 `brew install pandoc` 安装）和已打开文字文档的 Mac 版 WPS。InkPulse 使用本地 Pandoc 生成含 Office Math（OMML）的临时 DOCX，交给 WPS 在后台复制公式后关闭并清理文件。直接插入也会更新剪贴板。全局浮窗需要 WPS 加载项在线，若提示未连接，请在 WPS 文字里打开「InkPulse → 文档窗口」并保持打开。其他编辑器对 WPS 剪贴板格式的支持可能不同。


全局截图可从 macOS「服务 → WPS AI 截图识别」启动，默认尝试绑定 ⌃⌥O。若快捷键未生效，在「系统设置 → 键盘 → 键盘快捷键 → 服务」手动绑定。若截图被拒绝，请根据系统提示授予屏幕录制权限，或改用粘贴。升级请执行 `npm run install-mac` 并完全退出、重开 WPS。

### 选中文字朗读或翻译

在 WPS 文字或演示中选中文字，打开「InkPulse」选项卡或右键菜单，选择「AI 朗读」或「智能互译」。朗读不会改动文档。翻译完成后，也可以点击对照窗口中的「AI 朗读」，切换原文和译文。

- 朗读仅使用本机语音，默认按段识别中英文并选用 Siri 音色，支持暂停、继续、停止和调整语速。若 WPS 限制自动播放，请点击「播放」。
- Siri 朗读需要本机 Swift 工具链和系统可用的 Siri 音色。若当前音色不可用，可手动选择系统普通话或美式英语。朗读不会调用云端接口，翻译和改写仍使用「接口与密钥」中的配置。
- 更新后保存文档并完全退出 WPS（⌘Q），再打开即可刷新工具栏。

### 更多特性

- **三视图流式工作台**：
  - **差异对比（Diff）**：专为中英文混排优化的 LCS Diff 引擎（红删绿增 + 变更字数统计，超长文本自动降级行级对比防卡顿）；
  - **左右对照（Split）**：宽窗口翻译时自动切换为双语左右对照；
  - **直接编辑（Edit）**：生成后可在弹窗里直接微调字句，再确认写回。
- **内置预设 + 自定义指令**：
  - **改写与写作**：重写、续写、仿写、公文、口语化、帮我写、智能润色、语法纠错、精简提炼、正式专业、学术表达、丰富扩写；
  - **翻译（3）**：智能互译（中↔英自动识别）、中译英、英译中；
  - **自定义指令**：输入任意自然语言要求（如「改成 3 条 PPT 要点」「译为日文」），回车即生成。
- **文档排版与防串写安全保护**：自动识别并保留 WPS 选区末尾的段落符 `\r` 与表格单元格结束符 `\u0007`；写回前严格校验原文档、幻灯片 ID、形状 ID 与原文内容是否变化，切窗、切页或选区漂移时立即中止写回，防止覆盖错误内容。
- **生成完整性保护与续写**：实时检查模型 `finish_reason`（如 `length` 超出最大 Token）与流式 `[DONE]` 结束标记；遇到截断或断流时明确提示「结果不完整」并阻止误写回，提供一键「继续生成」「重新生成」。
- **划词剪贴板变更校验**：PDF / 全局划词触发时会校验 macOS `NSPasteboard.changeCount`，若未捕获到新选区（如未划词或未开启辅助功能），不会自动发送旧剪贴板内容，而是先展示预览等待确认。
- **长文本防卡顿 Diff**：Diff 引擎采用「词级 LCS → 行级 LCS → O(N+M) 线性对比」三级策略，对 DP 矩阵施加约 4 MB 硬上限，并结合 80ms 流式节流与按视图按需计算，数千行文本依然流畅。
- **任意 OpenAI 兼容模型**：
  - 内置 **DeepSeek、商汤日日新、通义千问、OpenAI、Kimi、智谱 GLM、本地 Ollama** 7 套快捷模板；
  - 支持 Base URL 自动补全、完整路径及 `#raw` 字面量地址，支持自定义 HTTP 请求头；
  - 支持一键「**拉取模型列表**」、瞬时断连自动重试、流式/非流式 JSON 双兼容，以及 429 限流智能诊断（自动验证 Key 并推荐可用模型）。
- **不开机自启，按需唤醒自动退出**：
  - 基于 macOS `launchd` Socket 激活（`RunAtLoad=false`、`KeepAlive=false`），平时 **0 进程常驻**；
  - 仅在打开 WPS 或触发划词浮窗时按需唤醒；当 WPS 与浮窗均退出且空闲约 30 秒后自动停止并释放内存。

---

## 工作原理与架构

```mermaid
flowchart LR
  subgraph Client["触发层（macOS）"]
    W["WPS 文字 / PPT\n(Ribbon + 右键菜单)"]
    P["WPS PDF / 任意 App\n(全局快捷键 → Swift WKWebView 浮窗)"]
  end

  subgraph Wake["按需唤醒（launchd）"]
    L["Socket 监听 127.0.0.1:38890\nRunAtLoad=false · KeepAlive=false"]
    B["C 桥接器\nserver/launchd-bridge"]
    L --> B
  end

  subgraph Local["本地代理服务（Node.js 零依赖）"]
    S["HTTP + SSE 流式代理\nserver/index.js & llm-proxy.js"]
    C["本机配置 (权限 0600)\n~/.wps-ai-rewriter/config.json"]
    S <--> C
  end

  API["自定义大模型 API\n(OpenAI 兼容协议 / 本地 Ollama)"]

  W <--> L
  P <--> L
  B -->|"移交 LISTEN_FD"| S
  S <-->|"HTTPS / SSE"| API
```

---

## 快速开始（macOS）

### 环境要求

- **操作系统**：macOS（已适配 WPS Office 国区版与国际版）
- **Node.js**：`>= 18.0.0`（运行 `node -v` 确认）
- **可选工具链**：Xcode Command Line Tools（`clang` 用于编译 `launchd` 按需唤醒桥接器；`swiftc` 用于编译原生 `WKWebView` 悬浮窗，未安装时浮窗自动回退至浏览器打开）

### 第 1 步：克隆并一键安装

```bash
git clone https://github.com/hechaofeng-cell/InkPulse.git
cd InkPulse
npm run install-mac
```

安装脚本会自动完成以下 3 件事：
1. 向 WPS 的 `publish.xml` 注册文字（`wps`）与演示（`wpp`）加载项（完整保留你已有的其他加载项）；
2. 编译原生 macOS 悬浮窗（`server/wpsai-popup`）并安装五条系统快捷服务到 `~/Library/Services/`；
3. 编译 `server/launchd-bridge` 并注册按需 Socket 触发器 `com.wpsai.rewriter`（如希望手动运行 `npm start`，可使用 `bash scripts/install-mac.sh --no-socket`）。

> **提示（macOS 隐私保护 / TCC）**：若终端无权限写入 WPS 沙盒容器的 `publish.xml`，脚本会保留已完成的其他安装项。你只需在访达按 **`⌘ + Shift + G`** 前往：
> ```text
> ~/Library/Containers/com.kingsoft.wpsoffice.mac/Data/.kingsoft/wps/jsaddons
> ```
> 将本项目根目录的 [`publish.xml`](./publish.xml)（已包含 `wps` + `wpp` 两条配置）复制覆盖进去即可。

### 第 2 步：完全退出并重启 WPS

在 Dock 栏右键 WPS 图标选择 **「退出」**（或按 **`⌘ + Q`**），重新打开 WPS 文字或 WPS PPT，即可看到顶部 **「InkPulse」** 选项卡与右键菜单。

### 第 3 步：填写你的大模型接口与密钥

点击 WPS 顶部 **「InkPulse → 接口与密钥」**（或直接打开 `http://127.0.0.1:38890/settings.html`）：

1. 选择常用服务商模板，或手动填写任意 OpenAI 兼容的 **API URL**（支持 Base URL、完整路径或在末尾加 `#raw` 强制字面地址）；
2. 填入 **API Key**（本地 Ollama 等免鉴权接口可留空）；
3. 点击 **「拉取模型」** 自动列出可用模型，点击 **「测试连接」** 验证后保存即可。

### 第 4 步：为 WPS PDF 划词浮窗绑定全局快捷键（只需设一次）

1. 打开 macOS **系统设置 → 键盘 → 键盘快捷键 → 服务 → 通用**；
2. 找到以下服务并双击右侧设置顺手的快捷键：
   - **InkPulse 随身助手** → 推荐 `⌥ 空格`
   - **WPS AI 划词朗读** → 推荐 `⌃⌥S`
   - **WPS AI 截图识别** → 推荐 `⌃⌥O`
   - **WPS AI 划词翻译** → 推荐 `⌃⌥T`（Control + Option + T）
   - **WPS AI 划词润色** → 推荐 `⌃⌥R`（Control + Option + R）
3. *(可选，实现 PDF 零复制一步到位)* 在 **系统设置 → 隐私与安全性 → 辅助功能** 中授权后，划选 PDF 文字直接按快捷键会自动复制并弹窗；未授权时先按 `⌘ + C` 再按快捷键同样立即弹窗。

---

## 日常使用速查

| 场景 | 触发方式 | 确认与快捷键 |
| :--- | :--- | :--- |
| **WPS 文字（docx）** | 选中文本（或光标放段内）→ 右键或点顶部「InkPulse」 | `⌘ + Enter` 原地替换 · 勾选「以 WPS 修订模式写入」 · 点「插入下方」 · `Esc` 关闭 |
| **WPS PPT（pptx）** | 框选文字 / 单击整个文本框 / 表格单元格 → 右键或点顶部「InkPulse」 | `⌘ + Enter` 原地替换 · 点「双语插入下方」生成中英双语页 |
| **WPS PDF / 任意 App** | 划选文字 → 按绑定的全局快捷键（如 `⌃⌥T` / `⌃⌥R`） | `⌘ + Enter` 执行主操作 · 点「复制双语」 · `Esc` 收起 |
| **模型与高级设置** | WPS 顶部「接口与密钥」或弹窗右上角 `⚙ 设置` | 支持温度、最大 Token、超时、系统提示词、自定义请求头 |

---

## 隐私与安全

- **仅本机监听 + 会话令牌鉴权**：本地 HTTP 服务只绑定 `127.0.0.1:38890`，禁用通配 CORS（不使用 `*`），严格校验 `Host`、`Origin` 与 `Sec-Fetch-Site`，并附加 `X-Frame-Options: DENY`；每次启动生成 32 字节随机 `X-InkPulse-Token`（注入本地 HTML 页面并写入 `0600` 权限 `.session-token` 供划词脚本读取），阻断跨站网页未授权调用。
- **密钥按服务地址域名绑定**：配置文件保存在 `~/.wps-ai-rewriter/config.json`（目录 `0700`、文件 `0600`）；`/api/chat` 严格仅使用已保存配置，`/api/test`、`/api/models` 切换到不同域名时绝不转发旧地址保存的 API Key 或自定义请求头；`GET /api/config` 对 `apiKey` 及敏感自定义请求头（如 `Authorization`、`X-Org-Token` 等）全部脱敏。
- **零第三方依赖、零遥测**：除请求你主动配置的大模型接口外，不向任何第三方服务器发送数据。

---

## 兼容性与验证说明

| 项目 | 当前状态 | 说明 |
| :--- | :--- | :--- |
| **本地 Node / HTTP / SSE / 安全鉴权** | ✅ 自动化端到端测试通过 | CI 在 Ubuntu（Node 20 / 22）与 `macos-latest`（Node 22）持续运行 14 项测试 |
| **macOS 原生组件编译（C + Swift）** | ✅ 真机与 macOS CI 验证通过 | `clang -Wall -Wextra -Werror` 与 `swiftc` 零告警编译通过 |
| **WPS 文字 / PPT 选区与写回逻辑** | ⚠️ 模拟宿主全覆盖 · 真机持续完善 | 桥接层已通过模拟宿主单元测试（含切文档、切页同名框与控制字符保护）；不同 macOS / WPS 版本的原生格式保留、修订模式与 `⌘+Z` 撤销栈欢迎在 Issue 反馈真机表现 |
| **演示截图 / 录屏** | 🚧 待补充 | 欢迎先通过 `http://127.0.0.1:38890/dialog.html?demo=1&mode=polish&auto=0` 与 `settings.html` 在浏览器中直接体验交互界面 |

---

## 项目结构

```text
InkPulse/
├── addon/                      # WPS 加载项与弹窗前端（原生 HTML/CSS/JS）
│   ├── index.html              # 加载项入口页
│   ├── ribbon.xml              # WPS 文字 + PPT 顶部选项卡与 5 类右键菜单定义
│   ├── pulse.html              # 随身助手，WPS 和全局浮窗共用
│   ├── dialog.html             # 流式 Diff / 左右对照 / 直接编辑对比弹窗
│   ├── settings.html           # 模型接口、密钥、高级参数与连通性诊断页
│   ├── css/app.css             # 弹窗与设置页样式
│   ├── images/                 # 11 枚功能区/右键菜单 PNG 图标
│   └── js/
│       ├── ribbon.js           # Ribbon 回调与弹窗拉起
│       ├── wps-bridge.js       # WPS 文字 & PPT 选区捕获、格式保护与安全写回
│       ├── diff.js             # 中英文混合分词 + Uint32Array LCS Diff 引擎
│       ├── prompts.js          # 9 种内置预设与 7 家服务商快捷模板
│       ├── dialog.js           # 弹窗状态机与 SSE 流式消费
│       ├── settings.js         # 设置表单、模型拉取与连接测试交互
│       └── util.js             # 宿主环境探测、存储封装与浮窗通信桥
├── server/                     # 本地代理与原生 macOS 辅助程序
│   ├── index.js                # 零依赖 HTTP 服务器、划词会话存储与按需退出守卫
│   ├── llm-proxy.js            # OpenAI 兼容 SSE 流式代理、重试与 429 诊断
│   ├── config-store.js         # URL 规范化、0600 安全持久化与旧配置预设迁移
│   ├── launchd-bridge.c        # macOS launchd Socket 按需激活 C 桥接器
│   └── wpsai-popup.swift       # 原生 Cocoa + WKWebView 轻量划词悬浮窗
├── scripts/                    # macOS 安装、卸载、快捷服务与图标生成脚本
│   ├── install-mac.sh          # 一键注册 WPS 插件、编译原生组件与配置 launchd
│   ├── uninstall-mac.sh        # 干净卸载（支持 --purge-config）
│   ├── install-quick-actions.js# 生成/移除 macOS 系统服务 .workflow
│   ├── quick-trigger.sh        # 全局快捷键取词与浮窗唤起脚本
│   └── generate-icons.js       # 生成 addon/images/*.png
├── docs/
│   └── REQUIREMENTS.md         # 完整功能需求（PRD）与技术架构规格文档
├── tests/
│   └── run-tests.js            # 5 大类 11 项单元与端到端自动化测试
├── publish.xml                 # WPS 文字 (wps) + 演示 (wpp) 加载项注册模板
├── CHANGELOG.md                # 版本更新记录
└── LICENSE                     # MIT 许可证
```

---

## 开发、测试与卸载

```bash
# 运行完整自动化测试（5 大模块 14 项用例）
npm test

# 手动前台启动本地服务（调试或不使用 launchd 时）
npm start

# 卸载加载项、按需触发器与 macOS 快捷服务（默认保留你的 API 配置文件）
npm run uninstall-mac

# 卸载并一并删除 ~/.wps-ai-rewriter 配置目录
bash scripts/uninstall-mac.sh --purge-config
```

---

## 常见问题（FAQ）

<details>
<summary><strong>1. 重启 WPS 后没有看到「InkPulse」选项卡或右键菜单？</strong></summary>

1. 请确认是**完全退出** WPS（按 `⌘ + Q` 或 Dock 右键退出），而非仅关闭文档窗口；
2. 检查 `~/Library/Containers/com.kingsoft.wpsoffice.mac/Data/.kingsoft/wps/jsaddons/publish.xml` 中是否包含 `name="WpsAiRewriter"` 的 `type="wps"` 和 `type="wpp"` 两条记录；
3. 访问 `http://127.0.0.1:38890/api/health`，确认返回 `{"ok":true,...}`。
</details>

<details>
<summary><strong>2. 测试连接提示 429 限流或「网络连接被远端重置」怎么办？</strong></summary>

- **429 限流**：设置页会自动探测 `/models`，若提示「认证已通过」，可直接点击下方推荐的其他可用模型切换重试；
- **网络连接被重置（`ECONNRESET` / `UND_ERR_SOCKET`）**：若本机开启了代理/VPN，建议将国内模型服务商域名加入直连规则后再试。
</details>

<details>
<summary><strong>3. WPS PDF 按下全局快捷键没有反应？</strong></summary>

1. 确认已在 **系统设置 → 键盘 → 键盘快捷键 → 服务 → 通用** 中勾选并绑定了「WPS AI 划词翻译」和「WPS AI 划词润色」；
2. 若希望划词后无需手动 `⌘ + C`，需在 **系统设置 → 隐私与安全性 → 辅助功能** 中授权相应终端/服务组件；未授权时先按 `⌘ + C` 再按快捷键同样可用。
</details>

<details>
<summary><strong>4. 如何查看本地服务运行日志？</strong></summary>

按需唤醒模式下的标准输出与错误日志位于 `~/.wps-ai-rewriter/server.log` 和 `~/.wps-ai-rewriter/server.err.log`。
</details>

---

## 许可证

本项目基于 [MIT License](./LICENSE) 开源。
