# quick-ask prompt 备份与迭代记录

每次迭代提示词都要先留快照（2026-12-17 用户要求）：改坏了可以照快照回滚。

快照用 `node quick-ask/tools/prompt-backup.mjs <label> "<说明>"` 生成，编号递增、不覆盖旧文件；内容直接来自 `index.js` 的 `PROMPT_DEFAULTS`（answer / session / suggest / quiz 四个默认提示词全文）。三组出题提示词（继续推进 / 你知道吗 / 我想知道）都在 `suggest` 里。

## 每轮流程

1. 改完提示词，运行备份脚本留一份新快照（label 如 `iteration-01`）。
2. 跑两条门禁（必须 exit 0），按正常流程升版本、commit、remove+install、重载。
3. 在下面迭代表追加一行：改了什么、评价（更好 / 持平 / 更差）。
4. 判定更差：用上一份快照的 `prompts` 恢复 `index.js` 对应的常量；重跑门禁、升版本、commit，表里写「已回滚到 NNN」。
5. 回滚按快照原文恢复，不要凭记忆重写。

## 迭代记录

| 快照 | 版本 | 日期 | 改了什么 | 评价 |
|---|---|---:|---|---|
| 000-baseline.json | 0.7.4 | 2026-12-17 | 迭代起点；提示词与 0.7.3 完全相同 | 基线 |
