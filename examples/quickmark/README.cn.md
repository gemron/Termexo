# QuickMark · 个人 AI 研发团队全流程示例

一个零依赖的极简离线 Markdown 导出工具，用于完整演练 **Termexo 桌面端 + Termexo Server + Termexo Fleet** 的全部核心能力：

1. **GitHub 交付导入**：将 [issue-42-snapshot.json](./issue-42-snapshot.json) 导入「交付」，逐条核对主贴（长代码块在手机端横向撑破）与追加评论 `#1842`（图片文件名带空格及 Windows 反斜杠裂图）。
2. **多 Agent 分屏与预览**：左侧 Claude Code 修复样式与路径转义，右侧 Codex CLI 补全测试与代码审查，通过文件树直接预览代码和导出页面。
3. **全局 AI 工作中心（`Ctrl+Shift+K`）**：跨项目处理等待输入与待验收事项，一键跳回原分屏和代码行。
4. **项目记忆与工作现场**：将「导出完全离线、保留原图文件名仅做 URL 编码、默认发 Beta」保存为带出处的项目记忆，并保存/恢复分屏现场。
5. **Termexo Server 手机主机队列**：保存 `node --test export.test.mjs` 为常用操作，离开电脑后从手机提交检查、断线后查看退出码与日志。
6. **Termexo Fleet 多机验收与单独重试**：多节点核对同一干净 Git 提交，Windows 节点失败后修复并仅重试失败节点，全通过后人工验收。
7. **交付草稿**：在「交付」一键读取当前 Git HEAD，生成本地验证报告、`v0.4.1-beta.1` 发布说明和逐条回应主贴与评论 `#1842` 的回复草稿。
8. **工作流模板与历史对照**：导入/导出 [workflow.cn.json](./workflow.cn.json)（英文版 [workflow.en.json](./workflow.en.json)），在 Fleet 查看历史一次通过率、耗时和实付对照。

## 本地运行

需要 Node.js 22 以上，无外部依赖、无联网请求：

```sh
node export.mjs
node --test export.test.mjs
```
