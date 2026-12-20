---
name: studynotes-tutor-dev
description: Develop or verify StudyNotes' LangGraph tutor, including lesson state, synchronized whiteboard, voice interruption, comprehension checks, and course recovery. Use for classroom implementation, integration, or regression testing in study-notes-app.
---

# StudyNotes 互动导师开发与验收

## 进入工作包

- 先核对当前任务、git status、项目 README 和相关测试。用户指定的《StudyNotes-LangGraph互动导师开发手册》提供目标设计和工作包。把其中的目标接口与仓库里已经存在的接口区分开来。
- 按当前工作包推进。A 管课程契约和教学图，B 管讲义与板书，C 管实时语音和插话，D 管账号和课程恢复，E 管完整验收。遇到不同业务领域的请求时使用对应领域的流程。
- 现有研读的 PDF 阅读、资料检索、原文引用校验和模型适配可复用。课堂对话、板书和课末检查使用同一份已经校验的教学步骤。优先在课堂入口接入，旧研读工作流纳入回归。

## 守住课堂状态

- LangGraph 保存教学步骤和等待输入的位置。浏览器管理麦克风、实际播放位置和即时停播。业务持久化管理课程归属、资料版本、作答与历史。明确每次变更属于哪个状态域。
- 学生有效插话时，先在浏览器停播、清掉旧音频队列并冻结已显示的白板。根据最后确认的播放句段和当前题目答疑。回合版本变更后，迟到的音频、字幕、图元和播放完成事件均以新版本为准。
- 课末理解检查只由**最后一个有效教学句段实际播完**触发。文字模式接受明确的读完事件。检查前还要确认没有正在处理的插话。同一次到达只发一次问题，跳过或未作答保留对应记录。
- 对恢复节点，区分有风险的副作用和可重复的计算。按课程与 actionId 去重，核对回合归属。引用回到同一资料版本，板书由验证过的结构化步骤渲染。

## 按改动选验收

桌面课堂或浏览器交互可配合 `build-web-apps:frontend-testing-debugging`。React 渲染或性能变更可以配合 `build-web-apps:react-best-practices`。这两个技能可用时调用，其他工作包按实际需求选择工具。

涉及课堂事件、媒体、作答或恢复时，读 [课堂验证清单](references/lesson-verification.md)，只跑受影响的用例与必要回归。用受控模型和媒体替身复现顺序问题，再用真实设备记录实际播放、停播和恢复。替身覆盖业务状态，目标电脑验证麦克风、外放和网络体验。

交付说明包含改动文件、实际命令、已验证场景与剩余问题。区分替身运行与真机运行；遇到凭据、供应商或硬件不可用时，记录具体阻塞，并完成可独立验证的部分。
