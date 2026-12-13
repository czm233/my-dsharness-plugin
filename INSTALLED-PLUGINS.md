# INSTALLED-PLUGINS.md — 本机已装插件总表

本表是 MacBook 主开发机（`desktop` profile）已安装插件的对照总表。另一台电脑按本表逐项补装；**每次新增/升级/卸载插件，在同一改动单元里更新本表**（规则见 AGENTS.md §4）。版本以 `~/.dsh/profiles/desktop/package.json` 的 bundles 登记为准。

## 自研插件（本仓库，商店可装）

商店索引为本仓库根目录 `index.json`，安装时 target 填目录名即可。

| 插件 | 中文名 | 本机版本 | index.json 登记 |
|---|---|---|---|
| agy-provider | agy 供应商 | 0.6.1 | ✓ 0.6.1 |
| agent-workflow-board | 流程画布 | 2.19.0 | ✓ 2.19.0 |
| video-cards | 视频卡片 | 0.6.3 | ✓ 0.6.3 |
| auto-expand-thinking | 思考自动展开 | 1.6.0 | ✓ 1.6.0 |
| branch-switcher | 补丁·分支切换 | 0.4.0 | ✓ 0.4.0 |
| business-flows | 业务流程 | 1.0.5 | ✓ 1.0.5 |
| czm-dsh-game-studio | 游戏工坊 | 0.1.0-czm.1 | ✓ 0.1.0-czm.1 |
| composer-effort-chips | 快捷挂档 | 1.4.6 | ✓ 1.4.3（1.4.6 待验） |
| question-cards | 提问卡片 | 0.3.1 | ✓ 0.3.1 |
| composer-usage-plus | 输入框用量明细 | 1.5.1 | ✓ 1.5.1 |
| dsh-bark-notifications | Bark 通知 | 0.5.0 | ✓ 0.5.0 |
| dsh-full-access-default | 新会话默认完全权限 | 1.0.2 | ✓ 1.0.2 |
| image-reject-heal | 补丁·图片被拒自愈 | 0.1.4 | ✓ 0.1.4 |
| edit-restart | 修改重发 | 0.22.7 | ✓ 0.22.7 |
| side-chat | 侧边对话 | 0.5.0 | ✓ 0.5.0 |
| session-highlight | UI·会话高亮 | 0.1.1 | ✓ 0.1.1 |
| turn-cost | 本轮费用 | 1.18.0 | ✓ 1.18.0 |
| turn-queue | 完成队列 | 0.12.7 | ✓ 0.12.6（0.12.7 待验） |
| ui-subagent-settled | UI·子代理任务收尾 | 0.1.1 | ✓ 0.1.1 |
| quick-ask | 临时提问 | 0.2.2 | ✓ 0.2.2 |
| swarm-demo | 施工演示 | 0.2.2 | ✓ 0.2.2 |
| plugin-sync | 插件同步 | 0.3.0 | ✓ 0.3.0 |
| live-summary | 实时总结 | 0.2.3 | ✓ 0.2.3 |
| vision-bridge | 视觉桥 | 0.7.1 | ✓ 0.7.1 |

## 第三方插件（npm 包）

| 包名 | 本机版本 | 说明 | 安装 target |
|---|---|---|---|
| @linxin666/dsh-client-ui-skill-explorer | 0.4.8 | DSH skill center：按来源浏览/启停已加载技能 | `@linxin666/dsh-client-ui-skill-explorer` |
| @xiaoso/dsh-workflow-lite | 0.6.0 | 轻量工作流：画布上把步骤连成图，编译成派发计划交给模型执行 | `@xiaoso/dsh-workflow-lite` |
| dsh-mermaid | 0.4.2 | Mermaid 图渲染 | `dsh-mermaid` |

## DSH 内置核心（随应用自带，无需安装）

`@deepseek-ai/dsh-base`、`@deepseek-ai/dsh-web-app`、`@deepseek-ai/dsh-experimental-plugin-market-bundle`、`@deepseek-ai/dsh-experimental-cot-translation-bundle`、`@deepseek-ai/dsh-experimental-inspector-profile`、`@deepseek-ai/dsh-experimental-forge-bundle` —— 由 DSH 桌面客户端自带，不出现在插件市场，也不需要手动安装。

## 已移除

- **quote-selection（划词引用）**：2026-11-19 删除，DSH 官方已内置划词引用；另一台机器上已装的 0.5.7 可继续用，也可卸载腾位置。
- **@zseven-w/dsh-game-studio（第三方 0.1.0-rc.6）**：2026-12-04 卸载，已被自研 fork `czm-dsh-game-studio`（游戏工坊）取代；另一台机器装了第三方版的话，直接改装自研版即可。
- **gutter-float-demo（UI·沟槽悬浮卡（演示）0.2.0）**：2026-12-09 删除。它只是验证「把卡片画进会话右侧沟槽」的演示件，quick-ask 的浮窗已自带沟槽定位逻辑，不依赖它；另一台机器装了的话直接卸载即可，没有功能损失。
- **session-inspector（会话巡检 0.1.0）**：2026-12-08 从仓库删除。巡检功能已在 2026-12-04 并进 `turn-queue`（`inspector.js`/`judge.js`，标题栏「异常」计数 + 设置›巡检），独立插件是废弃前身；另一台机器**不要装它**，装了会出现两份巡检。代码在 git 历史里（最后一个提交 `9acb30f`）。

## 跨机同步（plugins.manifest.json）

仓库根的 `plugins.manifest.json` 是**所有电脑应装哪些插件、是否启用**的唯一清单，只记名单、不记版本（版本永远读各自 checkout 的 package.json，所以升版本不动清单）。条目可带 `"enabled": false` 表示所有电脑都应禁用（缺省＝启用）。这个插件**不卸载任何插件**：`apply` 只打印要做的事，装/卸都交会话执行。它**只有明确说「同步到所有电脑」时才会变**：平时不改、不提交，工作区保持干净。

- 查差异：`node scripts/sync-plugins.mjs status`（0=一致 1=有差异 2=找不到 profile）
- 跟随清单要做的事：`node scripts/sync-plugins.mjs apply`（只打印，不执行；装/卸仍走 plugin_manager）
- 把本机新装的加进清单、提交并推送到远端：`node scripts/sync-plugins.mjs push`（**只加不减**；推前自动扫凭证与「删除插件文件」的改动，命中就中止；`--no-push` 只本地提交）
- 从清单里删掉一项（唯一会减少清单的入口，须用户明说）：`node scripts/sync-plugins.mjs remove <插件名>`
- 跟随清单：设置页按钮，或后台每 5 分钟自动（工作区干净才拉）；只装缺的、关该关的、开该开的，**永不卸载**；改前备份到 `~/.dsh/backups/`，改完需重启 DSH
- 设置页「插件同步」显示同一份比对结果，两个按钮对应最后两条动作。

## 另一台电脑补装步骤

**最快路径**：把 [SYNC-PROMPT.md](SYNC-PROMPT.md) 里的提示词整段粘给那台电脑的 DSH，它用 `node scripts/check-installed.mjs` 判定（退出码 0 = 装齐）并自己补齐。下面是手工做法。

1. 本仓库 `git pull`，确认 `cordis.patch.yml` 的 `plugin-market.indexes` 已登记本仓库 raw 地址（详见 [WINDOWS-SETUP.md](WINDOWS-SETUP.md)）；
2. 商店里逐个安装上表全部自研插件（target = 目录名）；
3. 按 npm 包名安装 3 个第三方插件；
4. 安装即自动写入 profile 的 bundles 登记表，重载界面生效。

> 补丁类：补的是内核缺口，不是功能。内核自己能在图片被拒后自愈时，image-reject-heal 应卸载；内核的新会话面板自己能选择分支目录时，branch-switcher 应卸载。
