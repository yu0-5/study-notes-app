# StudyNotes 离线验收清单

本页列出当前版本的复现步骤。旧版生成草稿和资料问答的历史记录可在 [整理前的版本](https://github.com/yu0-5/study-notes-app/blob/2836a2354d529932fba94c9c2eaff301c0a9658a/docs/acceptance.md) 查阅。多模态样本和真实服务的验证范围见 [专项记录](multimodal.md)。

## 自动检查

在项目根目录按顺序运行。以下命令使用本地代码、固定样本和模拟服务。

```powershell
npm.cmd run check
npm.cmd run eval:retrieval
npm.cmd run check:demo
npm.cmd run check:ols
```

| 命令 | 通过条件 |
| --- | --- |
| `check` | ESLint、Vitest、两份流解析脚本、TypeScript 与生产构建全部通过。Vitest 已包含模拟集成测试。 |
| `eval:retrieval` | 所有固定样本命中预期片段或正确返回空结果，模型调用数为零。 |
| `check:demo` | 内置讲义经过研读图和工具执行，最终得到报告和完成事件。 |
| `check:ols` | 基于最新构建产物启动隔离的 Express 和无头浏览器。核对扫描页、公式、表格、打断续讲、保存恢复和出处定位。输出中的视觉与 DeepSeek 调用数均为零。 |

浏览器检查依赖已安装的 Edge，或通过 `BROWSER_PATH` 指向已有的 Chromium 系浏览器。代码改动后先重新构建。单独运行 `check:ols` 会读取已有的 `dist/`。

## 手动演示

使用独立浏览器配置或空白测试存档，避免删除个人资料。默认后端端口为 3001，先确认端口没有被其他服务占用。运行 `npm.cmd run demo`，打开终端显示的网址。笔记 AI 整理、随堂测验和 AI 拟题需要真实服务，本流程跳过这些操作。

| 操作 | 应观察到的结果 |
| --- | --- |
| 点击首页“离线演示” | 打开会计原理讲义，页面显示演示提示。 |
| 输入学习目标并发送 | 能看到研读进度、报告和原文引用，个人笔记保持原样。 |
| 从引用查看原文，切换到“我的笔记” | 当前主资料保持不变。编辑、预览和导出均使用当前正文。导出不清除未保存标记。 |
| 打开“互动课堂”，开始后读完第一段，在下一段打断并提问 | 主讲暂停，答疑完成后从被打断的主讲段恢复。 |
| 保存后等待成功提示，再刷新 | 同一标签页恢复资料和已保存的笔记。提交完成前读到旧存档属于可能的中间状态。 |
| 导入临时 Markdown 文件并按标题搜索，随后清空搜索词 | 列表恢复，过滤操作不改变当前选中资料。 |
| 删除临时资料，先取消，再确认并保存 | 取消时保留原资料。确认并保存后刷新，临时资料和对应笔记不再出现。 |

如需单独核对 HTTP 事件流，在演示服务运行时另开终端执行 `npm.cmd run check:demo:http`。确认返回的模型标记为 `demo-offline`。

## 回归用例入口

| 要排查的现象 | 对应测试 |
| --- | --- |
| 资料搜索、旧分组兼容、禁用状态 | [资料库测试](../src/components/DocumentLibrary.test.tsx) |
| 切换资料后讲解串到其他资料 | [研读主流程](../src/test/App.learning.test.tsx)、[研读任务](../src/hooks/useAgentRun.test.tsx) |
| PDF 刷新后报告或引用丢失 | [报告恢复](../src/test/App.reportRestore.test.tsx) |
| 保存冲突、原件回滚、笔记超长和跨资料跳转 | [工作区测试](../src/hooks/useWorkspace.test.tsx)、[存档兼容](../src/services/workspaceStorage.test.ts) |
| 笔记导出改变存档或丢失未保存内容 | [导出交互](../src/test/App.noteExport.test.tsx)、[下载与文件名](../src/utils/noteExport.test.ts) |
| 打断时旧音频回调仍推进课堂 | [播放时序](../src/features/lesson/useLesson.test.ts)、[课堂路由](../server/routes/lessons.test.ts) |
| 事件错序或断流误报成功 | [客户端事件校验](../src/services/agentApi.test.ts)、[研读路由](../server/routes/agentRuns.test.ts) |

这些检查覆盖可重复的操作、状态和协议。真实模型的答案质量、扫描识别准确率和真人语音设备表现需要另外评估。
