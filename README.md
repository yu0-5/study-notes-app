# AI 资料研读工作台

StudyNotes 使用 React、TypeScript 和 Express。上传讲义后可选择“快速解答”核对原文，也可以打开“互动讲解”，跟随板书学习、插话提问并在课后练习。两种方式共用资料范围，笔记始终归入当前主资料。

账号模式提供首页、资料、学习历史三个入口。首页可继续上次未完成的课堂。“学习历史”可筛选课堂、研读和笔记。浏览器本地模式没有服务端历史与跨资料知识库。

这是参考 AskSia 公开学习流程的独立实现，不声称复现其私有架构。正常模式使用真实 DeepSeek API，失败明确报错；`npm run demo` 提供明确标识的离线 Agent 演示，不伪装成真实模型回答。

[本地启动](#本地启动) / [账号、数据库与迁移](docs/accounts.md) / [知识库与资料问答](docs/knowledge.md) / [代码结构与功能入口](#代码结构) / [离线验收清单](docs/acceptance.md)

## 选择保存方式

| 需要的功能 | 启动方式 | 数据存放位置 |
| --- | --- | --- |
| 登录、同步、知识库、查看报告和恢复课堂 | `npm run dev:cloud` | 专用 PostgreSQL 数据库和后端 PDF 目录 |
| 沿用浏览器存档 | 未设置 `DATABASE_URL` 时运行 `npm run dev:all` | 当前浏览器的 localStorage 和 IndexedDB |
| 免密钥演示研读与课堂 | `npm run demo` | 强制使用浏览器存档，跳过账号服务 |

**需要沿用旧资料时，首次登录请先迁移。** 在原浏览器中打开与旧存档完全相同的地址，注册后进入“账号 → 从本机迁移”。迁移会保留原存档。账号一旦写入过工作区就无法再执行此操作。详见[迁移步骤和限制](docs/accounts.md#迁移浏览器存档)。

## 知识库与资料问答

1. 运行 `npm run db:generate` 和 `npm run dev:cloud`，登录账号并同步资料。从首页或资料页点击“检索原文”，选择全部或部分资料，输入问题并点击“检索”。只索引资料正文，不读取私人笔记。扫描版 PDF 请先确认识别文字并同步。
2. 普通检索在后端结合 BM25 和本地稀疏向量排序，无需模型密钥。点击“查看原文”核对文本行号或 PDF 页码。配置向量服务后，可另点“语义增强”，此时会向该服务发送问题和检索范围内尚需编码的原文。
3. 点击“讲解这段”可跳到原文并带入问题，PDF 会限定到命中的物理页。开课前可以编辑目标。开课使用所选资料范围，不限于检索片段。
4. 勾选 1 至 6 个片段，点击“根据所选片段回答”。正常模式会将问题和勾选的原文发给问答模型，可能产生费用。核对引文后，选择笔记所属资料并点“加入笔记”。

在 PowerShell 中设置 `$env:DEMO_MODE = '1'` 后执行 `npm.cmd run dev:cloud`，可体验账号知识库的离线摘录，外部向量服务关闭。`npm run demo` 使用浏览器存档，页面没有知识库入口。配置、数据流和使用限制见[知识库说明](docs/knowledge.md)。

## 功能与流程

- 浏览器内导入严格 UTF-8 TXT / Markdown，单文件不超过 1 MiB，拒绝空文件、异常编码与 NUL 内容。账号模式会将资料正文同步到后端，PDF 还会上传原件。
- PDF.js 在本地提取 PDF 文字，保留空白页和原文件页序。单文件最多 64 MiB、300 页，提取文字上限为 100 万个 UTF-16 代码单元。需要密码的文件请先解密。
- 原版视图可缩放、翻页或输入页码。切换到“文字”后可选中段落加入笔记。扫描页可以按需识别或手动录入。复杂表格、公式和多栏排版的提取顺序可能与原版不同。
- 导入后进入阅读工作区，左侧资料库可收起。解答和讲解页顶部的“本次研读”可选择当前资料之外的参考材料。
- 一次最多 5 份、合计 50,000 个 Unicode 码点；目标最多 4,000 码点。发送时选定文本快照提交给后端，初轮模型只得到目录与目标，通过工具读取需要的片段。
- 工具为 `list_documents`、`get_document_outline`、`read_section`、`search_documents`、`read_passage`、`read_page_blocks`、`get_formula`、`get_table`、`inspect_page_region`、`submit_report`，全部只读或提交内存报告。整体导学先查看章节目录，局部答疑按需搜索。模型不执行任意代码，不自动修改个人笔记。
- 后端用 SHA-256 校验资料版本，稳定分段并保留原文范围。研读 Agent 的 `search_documents` 工具仍使用关键词与中文双字匹配，模型可以根据返回结果调整查询。账号知识库有独立的索引和排序流程。
- Markdown 识别 ATX 标题层级与围栏代码；短代码块整体保留，超长或未闭合代码标记 `partialCode`。TXT 以全文章节导航，不把井号识别为标题。Setext 标题暂不支持。
- 目录和章节正文分别分页，返回 `nextCursor`；章节读取仅包含自身正文，不自动包含子章节。目录不登记已读证据，只有实际返回的正文可引用。章节 ID 绑定资料身份和版本。
- 研读工具按正文和章节标题匹配，不把文件标题当作所有片段的相关依据。同分按资料及原文顺序返回，关键词检索可能漏掉同义表达。
- 报告引用只能来自本次真正读取过的原文。读取工具按段返回编号，模型选择编号，服务端从当前任务的证据表还原连续原文。服务端和浏览器都会核对资料版本与精确引文。点击引用可核对原文。文本引用显示行号，PDF 引用会跳转至原文件对应页。跨资料查看后可返回主资料。通用知识单独标记 AI 补充。来源存在不证明结论语义完全正确。
- 执行步骤实时推送，工具调用参数支持跨流分片聚合，完整校验后才执行；最终结构化报告经校验后整体展示，不是逐字流式展示最终报告。
- 按主资料隔离草稿与任务结果，默认最近 10 个任务可展开。最近两份成功报告可作为下一问历史，合计最多 12,000 码点并标记省略。账号模式下还可在“学习历史”回看已完成的报告。
- 支持停止、失败重试与任务身份隔离。重试新建任务并沿用原目标和资料快照，不是断点续传；不会清空下一问草稿。
- 选择原文和讲解中的文字加入笔记。查看引用不改变笔记归档目标。
- 个人笔记“编辑”页发起 AI 整理，“笔记”页展示候选；确认才替换，新编辑阻止旧结果覆盖，支持条件撤销。整理只提交已有笔记，上限 20,000 码点，输出超限安全失败。
- 账号模式会在编辑暂停后自动同步，也可主动保存。切换设备前请确认账号面板显示“已与账号同步”。遇到版本冲突可先下载本页草稿，再加载最新版本手动合并。
- 浏览器模式下，在“我的笔记 → 笔记”中点击保存，PDF 原件写入 IndexedDB，提取文本、资料信息和笔记写入 localStorage。新导入资料完成研读后会尝试自动保存。丢失原件时仍可查看已保存的文字。存储配额不足或版本冲突时仍可预览并导出当前草稿。

## 用公式或表格开课

1. 打开 Markdown 或 PDF 的“文字”视图。公式支持 `$x_i^2$` 和用 `$$` 包围的多行 LaTeX。表格使用 Markdown 表头及分隔行。阅读器为独立公式和表格提供“讲解公式”“讲解表格”，行内公式在段落中排版。
2. 在“互动讲解”核对目标与资料范围，再点“开始讲解”。从 PDF 内容块进入只使用被点选的物理页，从 Markdown 进入使用该份资料。要沿用之前选择的多资料范围，先点“恢复研读范围”。
3. 阅读板书推导，在第二段点“打断讲解”并提问。答疑后点“反馈已读完”，回到第二段。每段第一条相关 PDF 引文会带动阅读器定位。也可展开原文手动跳转。
4. 点“将本段和板书加入笔记”，再点“保存资料与笔记”。等页面显示保存成功后刷新，在“我的笔记 → 笔记”点击出处页码回到原件。登录用户可通过学习历史继续未完成的课堂。

## PDF 扫描页与手写讲义

1. 在项目根目录的 `.env` 设置独立的 `VISION_API_KEY`，使用火山方舟 API Key。可选 `VISION_BASE_URL` 默认指向 https://ark.cn-beijing.volces.com/api/v3 ，`VISION_MODEL` 默认为 `doubao-seed-2-0-lite-260428`。配置后按原启动方式重启服务。演示模式关闭云端视觉，原版阅读和手动录入仍可用。
2. 浏览器在读取页数后打开预览，同时按页提取文字。导入本身不调用视觉模型。打开“识别文字”可选当前页或指定范围内无文字且无草稿的页，每次最多 20 页。已有文字的页面可选择“补充识别”。
3. 点击“发送并识别”会将所列页逐页渲染为 JPEG，通过后端转发给配置的视觉模型，可能产生费用。请先核对页码和隐私内容。停止或切换资料会中断剩余任务，已发出的请求仍可能计费。失败页可重试。
4. 对照原版检查公式、上下标和表格归属，再点“确认使用”。混合页请先删掉重复的文字，只追加缺少的部分。确认后的文字按原页进入新研读、课堂和测验，既有课堂继续使用开课时的资料。引用校验以已确认文字为准，不能自动证明转录与图片完全一致。
5. 若只需要局部，点“框选识别”，拖出区域并核对提示，再点“发送并识别选区”。浏览器仅生成选区 JPEG。校对时可以改块类型、原文、批注指向或移除整块。识别草稿不进入研读快照。
6. 点击“保存资料与笔记”保存 PDF 原件、已核对文字和未完成的草稿。刷新后可接着核对。同一资料自动跳过已有草稿的页面，重新导入会作为新资料处理。

后端在 `server/models/registry.ts` 统一装配研读、课堂、语音和视觉提供方。`POST /api/pdf/recognize` 仅接收单页 JPEG（最多 4 MiB），只返回通过 `shared/vision.ts` 校验的内容块和疑点。服务端单独限制为一个识别任务，单页超时 90 秒。测试通过注入替身运行，不产生推理费用。

## 课后练习与错题

1. 课堂结束后点“再练几题”会预填考查重点。也可点资料页顶部的“课后练习”自主练习。仅考查当前资料，PDF 的起止页可调整，可选择 1、3 或 5 道单选题。进入练习页不会自动调用模型。
2. 点击“生成练习”后，浏览器把当前范围的文字快照发给本机后端。后端校验 SHA-256 和页码，结合关键词命中与均匀抽样选择最多 16 个片段。每次出题最多调用 DeepSeek 两次，可能消耗额度。停止出题会中断请求。
3. 第一轮生成四选一题目、解析和引文。服务端检查选项、题干重复和原文出处，第二轮让同一模型在看不到初始答案与解析的情况下独立作答。只交付两轮一致的题目，数量可能少于所选题量。两次结果一致仍可能有误，请结合原文核对。
4. POST /api/quizzes 仅返回题面和试卷标识等信息。服务端单进程临时保留最近 64 份试卷，最长有效期 2 小时，服务重启后失效。刷新浏览器会丢失当前试卷。全部作答后通过 POST /api/quizzes/grade 交卷，服务端按答案键判分。相同答案可重试，不允许改答。浏览器复算正确数，核对原文与页码后展示解析。
5. 答错的题按资料归入错题本。点击“保存错题及工作台”将错题与资料、笔记和计划一起保存。重做已载入的错题无需调用模型，核对后可手动移除，再保存。删除资料会同步清理关联错题。

学习计划、闪卡制卡和间隔复习入口已经下线。原有存档字段、校验、迁移和同步逻辑继续保留。旧入口刷新后回到首页。删除资料仍会移除关联数据。

## 本地启动

需要 Node.js 24 和 npm。项目目录为 `E:\workspace\2026\study-notes-app`。

```powershell
npm.cmd ci
npm.cmd run db:generate
```

### 启动账号模式

已安装 PostgreSQL 18 命令行工具时，保留 `.env.example` 中数据库配置的注释，直接执行以下命令。

```powershell
npm.cmd run dev:cloud
```

脚本将在本机 55438 端口启动专用数据库、应用迁移并运行前后端。若已设置 `DATABASE_URL`，脚本会对该地址指向的数据库执行迁移。请先确认目标库。其他安装路径、Docker Compose、已有数据库、旧资料迁移和停止方法见[账号模式说明](docs/accounts.md)。

打开 [StudyNotes](http://127.0.0.1:5173)，点击“创建账号”。注册、导入、保存、同步和知识库普通检索无需模型密钥。

### 模型配置与普通开发

需要真实模型时，参考 [.env.example](.env.example) 在项目根目录配置 `.env`，保留已有有效配置。

```dotenv
MODEL_API_KEY=你自己的密钥
MODEL_BASE_URL=https://api.deepseek.com
MODEL_NAME=deepseek-flash
```

当前配置校验接受 deepseek-flash 与 deepseek-v4-pro，是否可用以账户权限为准。密钥仅后端读取，不能加 VITE_ 前缀或写到前端，.env 不提交 Git。Agent 一次任务可能多轮调用模型并消耗额度；停止会尽力取消上游，不能保证立即停止计费。

普通开发可以在两个终端分别运行后端和前端。

```powershell
# 终端一
npm.cmd run dev:server
# 终端二
npm.cmd run dev -- --host 127.0.0.1
```

也可以只开一条命令，同时启动前后端：

```powershell
npm.cmd run dev:all
```

普通开发命令不会启动数据库或执行迁移。若提供了 `DATABASE_URL`，请先确保数据库可用并执行 `npm.cmd run db:migrate`。打开前端显示的地址，通常为 http://127.0.0.1:5173。Vite 将 /api 代理到 http://127.0.0.1:3001，后端仅监听本机。健康检查为 GET /api/health。

### 免密钥演示（面试 / 离线）

没有 DeepSeek 密钥时，可用一条命令启动完整演示：

```powershell
npm.cmd run demo
```

`DEMO_MODE=1` 为资料研读和互动课堂使用内置模型，并为课堂提供测试音频和固定语音转写。开课、图推进、原文验证和页面交互都经过实际应用代码。启动后在首页点击“离线演示”，载入会计原理讲义，在右侧选择“互动讲解”并输入学习目标。

- 离线可用：资料研读与互动课堂、引用回跳、笔记编辑与导出、本地保存。
- 仍需真实密钥：笔记 AI 整理、课后练习。
- 新账号默认没有资料。浏览器旧存档可在原地址下的浏览器模式读取。

切换启动方式前请先关闭旧的前后端进程，避免占用 3001 或 5173 端口。

## 使用互动讲解

切换到笔记、其他标签页或首页时，课堂停止收音和播报，保留当前板书与已提交的问答。回到同一课堂后按“继续播放”，声音会从暂停前约 0.6 秒接上。换资料、刷新页面或关闭课堂后，播放器不保留秒数。账号用户可以从“学习历史”恢复到上次保存的段落。

1. 导入或选择资料，有需要时先用“本次研读”设置 PDF 页码和参考资料范围。打开右侧“互动讲解”，输入一个知识点并开始讲解。
2. 点击“开启声音”和“开启麦克风”进入语音模式。也可以逐段点“本段已读完”走完整个文字课堂。播放中开口或点“打断讲解”会保留当前板书。可以直接问“第二个等式为什么成立”，答疑后会从打断处附近续讲，界面显示接续秒数。
3. 最后一段播完或明确确认读完后，课堂会问一道理解检查题。可以直接说出答案，也可以先说“追问”再提问，答疑后仍回到原题。语音按常用求助句式区分意图，含糊时可用文字选择“作为追问”。提交回答后如需补讲，能针对刚才的错答继续提问。语音提交失败时，可在输入框为空时点“填入输入框”修改后再试。
4. 在讲解或“回看本堂内容”里打开引用。PDF 引用可以定位到原阅读器的页码。

正常模式使用 `MODEL_API_KEY`、`MODEL_BASE_URL` 和 `MODEL_NAME` 配置课堂模型。云端语音默认使用豆包流式语音识别 2.0 小时版（`VOICE_ASR_PROFILE=volc.seedasr.sauc.duration`）及语音合成 2.0 字符版（`VOICE_TTS_PROFILE=seed-tts-2.0`）。先前使用极速版的用户可保留 `volc.bigasr.auc_turbo`，该模式在发言结束后整句转写。

开课与恢复历史使用 HTTP。进入课堂后，浏览器通过一条 `/api/lessons/:id/live` WebSocket 收发控制动作、语音、板书和进度快照。部署代理需允许这个路径和兼容入口 `/api/lessons/:id/speech` 升级，并保留原始 Host 和 Origin。连接中断会暂停声音并关闭麦克风。重连先同步服务端进度，已发送的问题和录音不会自动重发。连续四次重连失败后仍可通过 HTTP 阅读、提问和推进课堂。

麦克风开启后由浏览器本地检测开口。开口立即停止当前播放，分包发送单声道 16 kHz PCM。Express 校验课堂、回合与段落，使用后端密钥连接[双向流式识别接口](https://docs.volcengine.com/docs/doubao-voice/large-model-streaming-automatic-speech-recognition-api-1?lang=zh)。中间字幕只用于显示，最终转写才交给课堂答疑或判分。

主讲计划和理解检查先完成整体校验。插话答疑支持模型逐句输出，每句通过讲稿、板书和引文校验后即可合成。开启声音时，浏览器用 Web Audio 播放逐批到达的 PCM，按实际听到的句子更新高亮和板书。一次答疑最多三句。已完整合成的句子可以在本次课堂内复用，中途取消的半句可能需要重新合成。分句合成会增加请求次数，请留意供应商额度。

### 语音配置和排查

- 在[豆包语音控制台](https://docs.volcengine.com/docs/doubao-voice/quick-start-new-console?lang=zh)的同一项目里核实计费并开通流式语音识别 2.0 小时版和语音合成 2.0 字符版。在「API Key 管理」复制密钥到项目根目录 `.env` 的 `VOICE_API_KEY`，音色库中已授权的音色 ID 填在 `VOICE_TTS_SPEAKER`。修改后按原启动方式重启服务。打开 [/api/health](http://127.0.0.1:5173/api/health) 时，`streamingAsr: true` 表示已选择流式识别。若返回 403 或 45000030，检查该密钥所属项目的开通状态和音色权限。
- Windows 主机安装了简体中文语音合成和识别包时，可用 `npm.cmd run dev:windows` 强制在后端用 Windows PowerShell 的 System.Speech 处理录音和朗读。模型仍使用 DeepSeek，转写文本及课堂选中的证据会发送给模型。缺少语音密钥时默认尝试此方式，`VOICE_WINDOWS_FALLBACK=0` 可禁用自动选择。已配置云服务但请求失败时，界面允许改用文字，不自动切换供应商。
- 打开 [/api/health](http://127.0.0.1:5173/api/health) 查看 `voice`。值为 `live` 代表已选云服务，授权仍需实际调用验证。`windows` 为本机中文语音，`demo` 为固定测试音频，`unavailable` 为文字课堂。
- 首次测试戴上耳机，在第二段开启麦克风和声音，开口提问并观察板书是否暂停。再用外放复测，确认讲稿不会变成提问。检测到与正在播放的讲稿相同的长片段时，课堂会关闭麦克风并续讲，避免反复触发。每次发言最多录制 12 秒。

活动课堂空闲 30 分钟后失效。切到笔记会暂停声音、关闭麦克风，回到课堂后可手动续播。浏览器模式下的课堂随后端进程结束。账号模式会另存教学进度，在“学习历史”选择未完成的课堂，点“继续这堂课”，再点“从上次进度继续”。可用 `node node_modules/vitest/vitest.mjs run server/routes/lessons.test.ts server/routes/lessonLive.test.ts server/lessons server/voice src/features/lesson` 复跑课堂和语音适配器回归。

## 使用 Agent

研读请求由 Express 的 `POST /api/agent/runs/stream` 接收，后端用 LangGraph.js 调度模型调用、工具执行和发出报告。报告引用校验失败时，工具错误会回到模型供下一轮修正。React 通过 SSE 接收进度和校验通过的报告。

1. 导入或打开 PDF、TXT 或 Markdown。账号模式下请等待所有选定资料同步完成，再发起研读或开课。
2. 展开“本次研读”，选择需要对照的资料。可为每份 PDF 单独指定起止页。例如只选第 3 至 5 页，资料快照就只包含这三页的文字，引用仍使用原文件页码。当前资料作为笔记默认归档目标。
3. 输入目标，例如“比较两份资料的状态管理方案，指出适用场景和原文依据”。
4. 点击引用核对原文。点“分步讲解这个问题”会将原问题带到互动讲解。
5. 选择讲解或原文中的重点加入笔记，自行编辑或发起 AI 整理，确认后再保存和导出。

选定文本会提交到本地后端，并根据工具读取和历史需要发送到模型服务。账号同步会将工作区和 PDF 原件发到后端，研读请求只携带选定资料的文本快照等信息。

- 任务与本次 HTTP 连接绑定，停止或断开就取消。当前页面、选中资料、研读草稿通过 sessionStorage 在同一标签页恢复。账号学习历史单独保存已完成报告与课堂进度。
- 两种存档都带修订号。账号模式由数据库事务拒绝过期版本。浏览器模式使用 Web Locks 协调多标签页写入，缺少 Web Locks 时仅保证当前标签页内串行提交。

## 运行边界

- 模型入口共享单进程任务锁，忙碌返回 409，不是多用户或分布式调度。
### 研读执行与恢复

打开一份讲义，在“本次研读”选择范围后发送学习目标。日常界面只展示查找、整理与核对进度。开发环境下在地址后添加 `?debug=1`，可查看抽读计划、执行步骤、耗时、Token、预估费用及追踪 ID。服务端根据所选资料数和目标中的关键词确定额度，多份资料优先进入多资料研读。未命中规则的单份资料按知识点讲解处理。

| 类型 | 模型轮次上限 | 工具次数上限 | 输出 token 上限 | 总时限 | 预留收尾轮次 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 定点查找 | 4 | 8 | 6,000 | 90 秒 | 1 |
| 知识点讲解 | 8 | 16 | 12,000 | 180 秒 | 2 |
| 系统研读 | 12 | 30 | 24,000 | 300 秒 | 2 |
| 多资料研读 | 16 | 40 | 32,000 | 420 秒 | 3 |

- LangGraph 先生成计划。系统研读按原文顺序分至多三组抽读，多资料按文件拆分。每组读取过一个片段只代表取得样本。提交时若有未读组，报告必须包含覆盖限制。
- 每轮根据新命中、实际读取和校验结果决定下一步。重复检索会收到反馈，连续两轮无新线索会提前进入收尾。一个提交中有多个章节时，只要任一引用无效，完整报告就无法通过。连续三次提交均未通过且最后一次引文无效时停止修正。
- 单轮最多 4 次工具调用、60 秒、3,000 个输出 token。按预留轮次同步留出时间、工具和输出额度，收尾时只有 `submit_report` 可用。缺失 usage 时按该轮上限扣减可用额度。客户端在总时限之后再留 10 秒接收终态。
- 额度耗尽时可查看已读原文和引文通过核对的部分章节。最近一次任务若保留了片段，可点“继续研读”。新任务按原快照重读最多五段，重建本次引用编号并重新计入工具额度。刷新同一标签页可恢复记录，关闭标签页或清理会话存储会丢失进度。启动新任务后旧任务只供查看。
- 开发环境开启调试后，“调用详情”展示追踪 ID、每轮模型、耗时、工具错误和用量。可选 `AGENT_TRACE=1` 在后端输出不含原文、目标和参数的调用摘要。按每百万 token 人民币填写 `MODEL_INPUT_CNY_PER_MILLION` 和 `MODEL_OUTPUT_CNY_PER_MILLION` 才会估算费用。缺少单价或用量显示未知，估算未区分缓存折扣，实际金额以账单为准。

### 研读评估

`npm run eval:live -- --list` 列出 21 个合成用例。用 `npm run eval:live -- --case pdf-citation-v1` 预览题目与资料。明确授权后执行 `npm run eval:live -- --live --case pdf-citation-v1`，一次只调用一个用例，省略编号默认同一题。覆盖知识点、PDF、多资料、信息缺失、范围限定与长文本定位。评分检查终态、关键事实、原文支撑、范围、逐字引文和预算。固定字符串检查仍可能漏掉语义错误，需人工复核回答。Vitest 用已知答案回放 21 例以验证工具与评分规则，不计入真实模型通过率。

### 其他限制

- 模型上下文消息体另设 UTF-8 字节预算，工具与报告有独立长度限制。字符、字节与模型 token 是不同单位，不保证任意长内容均可一次完成。
- 研读请求体不超过 512 KiB，资料 hash、范围、ID、格式与运行时数据都做校验。引用预算按码点，位置按规范化原文的 UTF-16 下标。账号工作区 JSON 请求上限为 24 MiB，单份 PDF 上传上限为 64 MiB。
- 删除任务参与的任一资料会取消活动任务，删除主资料同时清除其页面会话。浏览器模式需手动保存删除结果。账号模式下删除会自动同步，并清除关联学习历史。
- localStorage 与 IndexedDB 按来源隔离。localhost 与 127.0.0.1、不同端口不共享浏览器存档。账号同步要求两个客户端连接同一个后端，默认开发地址只允许本机访问。
- 当前支持 PDF、TXT 和 Markdown 文本资料，互动课堂支持语音输入和播报。音频文件导入、联网搜索和桌面文件操作仍在当前范围之外。
- 关键词检索可能漏掉语义相关内容，模型仍可能遗漏或误解，引用检查不是知识正确性证明。
- 项目默认用于本机开发。公开部署前仍需配置 HTTPS、访问控制、服务限流、用户配额和备份恢复。

## 代码结构

从 [AccountRoot](src/features/account/AccountRoot.tsx) 看如何选择登录或浏览器模式，再打开 [App.tsx](src/App.tsx) 看页面组合。Express 负责账号存档和模型调用，前后端共享 `shared/` 中的数据结构与校验规则。

```text
study-notes-app/
├── src/                         React 应用
│   ├── main.tsx 与 App.tsx      挂载、页面切换、跨模块协调
│   ├── features/account/        注册登录、迁移、冲突处理和历史
│   ├── features/knowledge/      检索范围、片段选择、引文定位和笔记摘录
│   ├── components/              资料库、阅读器、学习面板、计划和复习
│   ├── features/lesson/         互动课堂的界面、播放、录音和请求
│   ├── hooks/                   工作区、导航、研读、测验等状态逻辑
│   ├── services/                文件读取、浏览器存储、HTTP 和事件流
│   ├── utils/                   证据核对、计划、笔记导出和复习算法
│   ├── styles/                  基础样式、布局和各功能样式
│   ├── data/ 与 types/          离线示例和前端资料类型
│   └── test/                    跨组件应用测试与共用测试数据
├── server/                      Express 服务
│   ├── index.ts → routes/       注册接口，绑定请求和服务
│   ├── agent/                   研读图、文档索引、取证工具和预算
│   ├── knowledge/               知识库分段、混合检索、向量服务与问答校验
│   ├── lessons/                 课堂流程、模型输出校验和会话
│   ├── models/ 与 voice/        模型装配、视觉识别和语音适配
│   ├── services/                模型客户端、笔记整理和出题
│   ├── middleware/ 与 validators/ 会话鉴权与输入校验
│   ├── repositories/            工作区、PDF 原件和学习历史的读写
│   └── scripts/                 检索评估、解析器和模型评估入口
├── shared/                      工作区、资料块、引用、课堂、测验和 SSE 协议
├── prisma/                      PostgreSQL 数据模型与版本迁移
├── compose.yaml                 开发数据库容器配置
├── scripts/                     本地启动、演示与浏览器验收
├── public/ 与 examples/         图标、录音处理器和示例资料
└── docs/                        账号操作说明、验收清单与多模态验证记录
```

### 按功能找代码

| 要改的行为 | 从哪里开始 | 往下追踪 |
| --- | --- | --- |
| 导入、搜索、删除 | [DocumentLibrary](src/components/DocumentLibrary.tsx) | [useWorkspace](src/hooks/useWorkspace.ts) 调用 [documentImport](src/services/documentImport.ts)，按需加载 PDF.js |
| 查看笔记或报告的出处 | [useWorkspaceNavigation](src/hooks/useWorkspaceNavigation.ts) | [PdfReader](src/components/PdfReader.tsx) 渲染页面，[PdfOverlay](src/components/PdfOverlay.tsx) 标出区域 |
| 切换右侧四个面板 | [StudyPanels](src/components/StudyPanels.tsx) | [RightWorkspace](src/components/RightWorkspace.tsx) 负责页签、键盘和焦点 |
| 发起研读、停止或重试 | [useAgentRun](src/hooks/useAgentRun.ts) → [agentApi](src/services/agentApi.ts) | [agentRuns](server/routes/agentRuns.ts) → [runtime](server/agent/runtime.ts) → [tools](server/agent/tools.ts)，事件经 [SSE 解析器](shared/sse.ts) 返回 |
| 打断、答疑、续讲 | [useLesson](src/features/lesson/useLesson.ts) → [实时连接](src/features/lesson/liveClass.ts) 和 [分片播放器](src/features/lesson/pcmPlayer.ts) | [课堂网关](server/routes/lessonLive.ts) 收发帧，[课堂会话](server/lessons/service.ts) 校验动作，[课堂图](server/lessons/graph.ts) 推进教学阶段 |
| 账号与学习历史 | [AccountPanel](src/features/account/AccountPanel.tsx) → [apiClient](src/services/apiClient.ts) | [鉴权](server/middleware/accounts.ts)、[学习历史](server/repositories/history.ts) |
| 知识库检索与问答 | [KnowledgePage](src/features/knowledge/KnowledgePage.tsx) → [useKnowledge](src/features/knowledge/useKnowledge.ts) | [分段](server/knowledge/chunks.ts)、[排序](server/knowledge/rank.ts)、[向量编码](server/knowledge/embeddings.ts)、[引文校验](server/knowledge/answer.ts) |
| 保存资料与笔记 | [useWorkspace](src/hooks/useWorkspace.ts) → [workspaceCommit](src/services/workspaceCommit.ts) | 浏览器使用 [pdfStorage](src/services/pdfStorage.ts) 和 [workspaceStorage](src/services/workspaceStorage.ts)，账号使用 [cloudWorkspace](src/services/cloudWorkspace.ts) 和 [后端事务](server/repositories/workspace.ts) |
| 测验、计划与闪卡 | [useQuiz](src/hooks/useQuiz.ts)、[StudyPlanPage](src/components/StudyPlanPage.tsx)、[ReviewPage](src/components/ReviewPage.tsx) | [判分](shared/quiz.ts)、[计划生成](src/utils/planBuilder.ts)、[FSRS 调度](src/utils/review.ts) |

### 修改前留意三处边界

1. 主资料决定任务和笔记的归属。打开另一份 PDF 的出处只切换左侧阅读器。摘录可以明确指定目标资料。
2. 同一标签页刷新可恢复研读报告。持久存档以工作区修订号为准，写入 PDF 原件后要再次检查版本，清单提交成功后才清理旧原件。
3. 组件或服务自己的测试放在实现旁边，跨组件流程放在 [src/test](src/test)。改动数据格式时同步检查 [共享协议](shared)、旧存档兼容和 [回归清单](docs/acceptance.md)。

## 验证

```powershell
npm.cmd run check
npm.cmd run eval:retrieval
npm.cmd run eval:knowledge
```

包含 ESLint、Vitest、两份 SSE/模型流解析脚本、TypeScript 与生产构建。另可用 `npm run check:demo` 检查离线 Runtime；先运行 `npm run demo`，再执行 `npm run check:demo:http`，可验证真实 HTTP/SSE 链路确实使用 `demo-offline` 且引用来自讲义正文。GitHub Actions 在 push 和 pull request 执行 npm ci 和 npm run check，具体远程结果以 Actions 页面为准。

`eval:retrieval` 输出 12 个固定离线检索案例的 JSON 结果（同一案例集也由 Vitest 在 CI 执行）。覆盖中文、英文、混合查询、代码标识符、标题误匹配及无答案；另有章节结构、分页、代码边界、长资料和真实本机 HTTP/SSE 回归。它是可复现的初始定位基线，不代表真实模型任务完成率或相对旧版的收益。真实模型长资料评测仍需独立授权与费用预算。

新增回归覆盖工具自主选择与结果回传、版本与引用、参数分片、预算、真实本地 HTTP 取消、SSE 异常、迟到回调、多资料选择与笔记归档，以及 PDF 等待期间跨标签保存和冲突导出。测试使用可控上游，不调用付费模型。

浏览器验收使用离线模型替身，实际经过生产 Runtime、工具、HTTP、SSE 与 React；这验证工程链路，不代替真实模型的任务质量评估。项目未提供真实用户规模、线上收益或性能基准，面试时区分已实现机制、验证证据与规划。

### 阶段二浏览器验收

安装 Microsoft Edge 后运行 `npm run build` 和 `npm run check:ols`。可用 `BROWSER_PATH` 指定已有的 Chromium 系浏览器。脚本启动隔离的本地 Express 服务和无头浏览器，使用合成 OLS 扫描页与原生文字页，默认不使用密钥。运行范围、付费联调开关及判定方法见 [结构化资料和课堂验收](docs/multimodal.md)。

构建后运行 `npm run check:voice`，用合成音轨验证开口停播、板书冻结、按秒续播和检查题期间的语音追问。默认只访问本机，无需打开实体麦克风。付费测试的范围和剩余人工验收见[语音与课堂质量复测](docs/multimodal.md#语音与课堂质量复测)。

### 阶段三账号验收

安装 PostgreSQL 命令行工具与 Edge 后，运行 `npm run check:cloud`。脚本自动构建，使用独立的本机验收库、两个浏览器上下文和内置演示模型。详见[离线验收清单](docs/acceptance.md)。

### 阶段四知识库验收

`npm run eval:knowledge` 在合成资料上对比关键词检索和本地混合检索，报告前 3 条结果的召回率、平均倒数排名和负例空结果率。`npm run check:cloud` 还检查知识库账号隔离、索引更新、模拟向量缓存、跨资料引用与笔记同步。外部向量召回效果与真实生成质量需单独评估。复现步骤见[阶段四知识库验收](docs/acceptance.md#阶段四知识库验收)。
