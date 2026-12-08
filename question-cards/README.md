# 提问卡片（question-cards）

把 DSH 的提问面板改成并排三张竖卡牌：点一张选中、再点发送，底部仍可自由输入。
牌框和牌面图标是海克斯（Hextech）风格的卡面，取自用户提供的游戏截图。

## 怎么生效的

官方提问面板本身是一个客户端模块（`@deepseek-ai/dsh-client-ui-user-questions`），
它占的是输入区的**链式槽位** `conversation.composer`：多个条目各自用 `select`
认领一次提问，第一个返回非 `null` 的条目获胜。

本插件注册同一个槽位：

- `priority: -1` —— 排在官方条目（无优先级，按 0 算）之前；
- `select` 只认领「**单题、非多选、不是计划确认、未作答**」的提问；
- 其余情况返回 `null`，原样交回官方面板。

提交不自己造通道：调官方待答对象的 `pending.answer({ answers: [...] })`，
内部仍是官方的 foreground claim 与 waterfall，答案回到工具调用的路径不变。

## 为什么要放行三类提问

| 情况 | 处理 | 原因 |
| --- | --- | --- |
| 多选题（`multiSelect`） | 交回官方 | 卡片只做了单选，多选要先有「打勾 + 提交」一套状态 |
| 一次多题（翻页） | 交回官方 | 官方的草稿/页码状态机还没搬过来 |
| 计划确认（`intent.kind === 'plan-review'`） | 交回官方 | 官方在这里画的不是选项列表，而是「批准 / 修改」专用卡；接管却不实现会把批准功能弄丢 |

## 素材是怎么来的

`assets/frame.png` 是从用户截图里切出来的**完整牌框**（内部挖空成黑面，保留
厚镶边与顶部/底部凸台刻线），`assets/icon1..3.png` 是牌面图标（背景已做透明）。

客户端模块没有文件系统，`<img>` 又带不上鉴权头（直接走 `/api/...` 会被 401
拒掉），所以素材由脚本压成 WebP 后**内联**进 `client.js`：

```bash
python3 question-cards/scripts/inline-assets.py
```

改了 `assets/` 里的图就重跑一次，`client.js` 会在 `// BEGIN ASSETS` 与
`// END ASSETS` 之间重新生成。

## 版权提示

牌框与图标来自游戏《英雄联盟》的界面截图。仅限本机自用；本仓库是公开仓库，
**不要把这些素材推送上去**，否则等于公开再分发官方美术资源。

## 探针

客户端没有控制台可看，宿主半提供 `POST /api/question-cards/rpc`（`action: log`），
把下面这些事件写进 `~/Library/Application Support/dsh-question-cards/client-events.jsonl`：

`client-loaded` / `slot-registered` / `composer-mounted` / `asset-ok` / `asset-failed` /
`submitted` / `submit-failed` / `select-error`

装机后读这个文件就能确认插件进没进页面、有没有抢到输入区、提交成没成。

## 门禁

```bash
node question-cards/test/sim.mjs   # 退出码 0 才算通过
```

离线校验：`select` 的认领边界（单题/多题/多选/计划确认/只读卡）、渲染出三张卡 + 输入 + 发送、
点选与取消、提交 payload 形状（`{ answers: [{ id, selected, custom? }] }`）、失败后按钮可重试、
探针有上报。