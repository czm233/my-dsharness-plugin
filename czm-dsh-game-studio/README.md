# czm-dsh-game-studio（游戏工坊 · czm 自维护版）

一句话做出能玩的小游戏，在 DSH 右栏试玩、换 AI 美术、导出微信小游戏 / GitHub Pages。

- **来源**：fork 自 [ZSeven-W/dsh-game-studio](https://github.com/ZSeven-W/dsh-game-studio) `0.1.0-rc.6`（MIT，见 LICENSE 与 THIRD_PARTY_NOTICES.md），此后由 czm233 自主维护，版本号自 `0.1.0-czm.1` 起独立递增，与上游不再同步。
- **身份**：包名 `@local/czm-dsh-game-studio`，目录 `my-dsharness-plugin/czm-dsh-game-studio/`，中文名「游戏工坊」（locale/zh.json）。
- **魔改流程**：改本目录代码 → 升 `package.json` 版本号 → `git commit` → `plugin_manager` remove+install（或重载界面）→ 验证通过后在根目录 `index.json` 登记该版本。
- 门禁：`npm test`（node --test test/*.test.mjs）。

结构、上游功能与模板说明见 git 历史中的上游 README（`0.1.0-rc.6` 导入提交）。
