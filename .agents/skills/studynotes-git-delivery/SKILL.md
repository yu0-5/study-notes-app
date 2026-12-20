---
name: studynotes-git-delivery
description: 在 StudyNotes 完成一项实际修改后，检查交付范围，提交本次变更、推送当前分支的上游并核验远端。适用于功能开发、修复、测试、配置、文档和技能变更。纯讨论和只读审查跳过。
---

# StudyNotes Git 交付

按仓库 AGENTS.md 的默认要求，每个独立工作包验证后提交并推送一次。若用户指定仅本地、只提交、暂不推送或其他目标，以用户要求为准。

## 开始修改前

- 运行 `git status --short --branch --untracked-files=all`、`git diff --cached --stat` 和 `git branch -vv`。记录既有改动、分支及原 HEAD。对混合修改的文件查看起始差异。
- 确认上游、推送目的地及本地领先的提交。避免在日志中展示带凭据的远端地址。若推送会附带未经授权的历史提交、上游不明或处于 detached HEAD，先完成可独立进行的工作，再请用户明确未决范围。

## 交付

1. 按同级 [三层测试技能](../studynotes-three-layer-testing/SKILL.md) 核对结果。先处理本次引入的失败。记录外部条件阻塞和与本次无关的既有失败。
2. 用 `git add -- <本次文件>` 逐项暂存，混合文件用 `git add -p` 或精确的索引补丁。已有暂存内容需保留，可用独立索引隔离。不要全量暂存、清理工作区或重置用户修改。
3. 检查 `git diff --cached --check`、`git diff --cached --stat` 与实际待提交补丁。排除密钥、真实 .env、用户讲义、会话记录、评估原始响应、依赖和构建产物。确认新增文件及依赖在此次提交中完整可用。
4. 用简明中文描述做了什么，沿用仓库的 `feat:`、`fix:`、`test:` 或 `chore:` 等提交前缀。提交后核对 `git show --stat -1`，确保其余工作区与暂存区内容未被夹带。
5. 推送前核对当前任务授权。读取 `git branch --show-current` 结果及对应的 `branch.<分支>.remote`、`branch.<分支>.merge`。向确认过的唯一上游执行 `git push <远端> HEAD:<完整分支引用>`，不推送其他分支或标签。
6. 用 `git ls-remote --exit-code <远端> <完整分支引用>` 对比 `git rev-parse HEAD`，再看 `git status --short --branch`。只有核验一致才报告已同步。

遇到非快进、受保护分支或认证失败时保留本地提交，说明具体阻塞。禁止强推、绕过钩子或自动改写历史。网络中断后先核对远端是否已收到，再决定是否重试，避免重复提交。
