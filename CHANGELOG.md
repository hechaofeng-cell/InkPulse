# Changelog · InkPulse

本项目遵循 [Semantic Versioning](https://semver.org/lang/zh-CN/) 规范。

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
