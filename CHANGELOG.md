# Changelog · InkPulse

本项目遵循 [Semantic Versioning](https://semver.org/lang/zh-CN/) 规范。

## [1.2.0] - 2026-12-31

### 新增本地朗读

- 在 WPS 文字或演示中选中文字，点击「AI 改写」下的「AI 朗读」，也可以从右键菜单启动。改写和翻译窗口支持切换原文与生成结果。
- 在 Mac 上使用 Siri 普通话、美式英语或英式英语音色。朗读无需 API 密钥，翻译与改写沿用原有接口。若 Siri 音色不可用，可切换系统音色。
- 长文自动分段，播放时预先合成下一段并高亮当前段落。支持暂停、继续、停止与倍速。若 WPS 限制自动播放，点击一次「播放」即可连续收听。

### 升级

更新项目后，保存文档，完全退出 WPS（⌘Q）再打开。使用 Siri 音色需要本机 Swift 工具链和对应语音资源。

## [1.1.0] - 2026-11-29

### Security

- **会话令牌鉴权与来源校验**：移除 `Access-Control-Allow-Origin: *`，校验 `Host`（仅限 loopback）、`Origin` 与 `Sec-Fetch-Site`，增加 `X-Frame-Options: DENY` 和 `frame-ancestors 'none'`；每次启动生成 32 字节随机令牌 `X-InkPulse-Token`（自动注入本地 HTML 页面并写入 `0600` 权限 `.session-token` 供划词脚本使用），`/api/health` 不再暴露模型与配置状态。
- **凭据按服务商域名绑定**：`/api/chat` 严格仅使用已保存配置，不再接受请求体覆盖目标地址或密钥；`/api/test`、`/api/models` 切换不同 Origin 时绝不转发已保存的 `apiKey` 或敏感请求头；`/api/config` 更换服务商域名且未填新密钥时自动清空旧密钥。
- **敏感自定义请求头脱敏**：`GET /api/config` 自动识别并脱敏 `Authorization`、`X-Org-Token`、`X-Api-Key` 等敏感自定义请求头；同源保存时保留原值，跨源时禁止携带。

### Fixed

- **防串写文档/幻灯片写回保护**：Writer 写回前严格校验 `FullName` / `Name` / `Path` 与原区间文本，移除退回当前选区的危险兜底；PPT 绑定 `FullName` / `Name`、`SlideID` / `SlideIndex`、`Shape.Id` / `Name` 并在替换和插入下方前复验原文，避免切文档、切页或同名文本框误覆盖。
- **不完整生成检测与续写**：流式与非流式代理检查 `finish_reason`（`length` / `max_tokens` / `content_filter`）及 `[DONE]` 结束标记；异常截断或断流触发 `event: incomplete` 而非 `done`，界面阻止误写回并提供「继续生成」（支持 `continueFrom` 续写）、「重新生成」与「仍要使用」显式确认。
- **划词剪贴板变更校验**：`scripts/quick-trigger.sh` 通过 `NSPasteboard.changeCount` 校验模拟 `⌘+C` 是否真的更新了剪贴板；未更新时标记 `needsConfirm=true` 与 `auto=0`，先弹出预览确认再发送，防止把旧剪贴板内容误发给大模型。
- **长文本 Diff 内存硬上限与按需渲染**：`addon/js/diff.js` 对 token 级与行级 DP 矩阵统一施加 `MAX_DP_CELLS = 1,000,000`（约 4 MB）硬上限，超限时退化为 O(N+M) 无损线性对比；`dialog.js` 消除同帧重复计算、增加 80ms 流式节流，并仅在「差异对比」视图激活时计算 Diff。

### Added

- **首次使用引导检查清单**：`settings.html` 新增 4 步可检查配置清单（服务健康、接口配置、连通性测试、WPS 重启与 PDF 快捷键/辅助功能）。
- **生成前原文预览**：弹窗在触发生成前直接展示捕获的原文内容、来源与当前模型，方便先确认再生成。
- **macOS 原生 CI 编译检查**：GitHub Actions 新增 `macos-latest` 任务，编译校验 `launchd-bridge.c`、`wpsai-popup.swift`、Shell 语法并运行 macOS 测试。
- **回归测试扩展**：测试套件由 11 项扩充至 14 项，覆盖密钥转发防护、敏感头脱敏、Writer/PPT 切文档与同名框防串写、断流/长度截断检测、2,500 行长文 Diff 性能与剪贴板未更新保护。

## [1.0.0] - 2026-11-29

### Added

- **WPS 文字（`wps`）原生加载项**：顶部「AI 改写」Ribbon 选项卡，以及正文、表格单元格、列表项三类右键菜单；支持选区读取、无选区自动回退当前段落、前后上下文辅助、保护段落尾符 `\r` 与表格标记 `\u0007`、原地替换、**WPS 修订模式写入**与下方双语插入。
- **WPS 演示（`wpp` / PPT）原生加载项**：支持文本框内划词、单击选中整个文本框及 PPT 表格单元格，支持一键替换与下方双语插入，按幻灯片索引与形状名称安全定位写回。
- **WPS PDF 与 macOS 全局划词浮窗**：基于原生 Swift `WKWebView` 悬浮窗（`server/wpsai-popup.swift`）与 macOS 系统服务（Automator Quick Actions），突破 WPS 暂不支持 `type="pdf"` 加载项的限制，在 PDF、预览、浏览器等任意 App 中按快捷键即弹即用。
- **三视图流式对比工作台**：内置中英文混合粒度 LCS Diff 差异对比、左右双语对照与直接编辑视图，支持 SSE 实时流式输出、推理模型思考状态提示、随时中止与微调。
- **9 种内置预设 + 自定义指令**：涵盖智能润色、语法纠错、精简提炼、正式专业、学术表达、丰富扩写与智能互译 / 中译英 / 英译中，支持任意自然语言自定义指令。
- **OpenAI 兼容大模型代理与智能诊断**：内置 7 家常用服务商快捷模板，支持 Base URL 自动规范化与 `#raw` 字面量地址、一键拉取 `/models`、自定义请求头、瞬时断连重试、流式与非流式 JSON 双兼容，以及 429/404/400 自动探测区分鉴权与模型限流。
- **零常驻按需唤醒架构**：基于 macOS `launchd` Socket 激活（C 语言桥接器 `launchd-bridge.c`，`RunAtLoad=false` / `KeepAlive=false`），开机 0 进程常驻，WPS 与浮窗退出空闲 30 秒后自动回收内存。
- **一键安装/卸载与自动化测试**：提供 `install-mac.sh`（含 macOS TCC 容错指引与国区/国际版 WPS 识别）、`uninstall-mac.sh` 以及 5 大模块 11 项自动化测试。
