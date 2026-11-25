# edit-restart（修改重发）

在会话里任意一条**用户消息**旁点「修改」，改完点发送：插件在**同一会话内**追加一条
遮蔽标记，把这条消息及其后的全部内容从模型上下文与界面里盖掉（与官方 `/compact`
同一条 surface replace 管线，只追加、永不删改日志），再把修改后的文本作为新消息发出。
**不 fork、不归档、不切会话**——侧栏里永远只有一个会话；被遮的内容留在会话日志里
（官方 Trajectory 面板可查），随时可审计。

遮蔽标记是一条 `user/message` 事件：`source.kind = 'edit-restart'`（非 user 源，
不会触发新轮，界面按注入上下文渲染），`surfaceOp = { op: 'replace', startSeq, endSeq }`
盖住目标消息到最后一个表面节点，`sourceEventSeqs` 列出被遮的全部事件。
修改后的新消息以 `source.kind = 'user'` 追加，正常触发新一轮。

## 语义与取舍

- **时间旅行**：遮蔽范围 = 目标消息及其后的所有表面节点，与 dsh-rewind 的回退一致。
- **排队消息作废**：发送时还没被消费的排队消息（next-turn / next-step）属于
  被作废的「之后」，会在发送前被丢弃（有日志记录）。
- **运行中拒绝**：会话正在跑时点发送会拒绝（遮蔽会中断运行中的轮），等它跑完再改。
- **遮蔽不可撤销**：日志 append-only，标记一旦落下就收不回。发送失败时编辑框留在
  原地可直接重试，但被遮的历史不会恢复——这是相对旧 fork 方案的本质取舍，
  换来的是零分支残留。
- **被压缩的消息不可改**：目标消息若已被 `/compact` 遮蔽（模型上下文不再到达它），
  会明确报错而不是静默改错位置。

## 为什么这样实现

0.2.1-rc.5 的 Chat 没有对「用户消息操作行」开放挂载点，事件分发也只认本进程内的
EnhancedEventTarget，跨进程合成可信点击行不通。因此界面上只做一件安全的事：

- 只给官方气泡列（`*_userRow`）加 class 与属性，不往 Chat 里插陌生节点；
- 「修改」按钮、编辑框由应用内独立 React 根渲染，再搬进目标容器。

## 诊断（桌面端没有控制台）

客户端把面包屑 POST 到 Host 路由 `/api/edit-restart/rpc`，Host 写文件：

- 日志：`~/.dsh/storages/edit-restart/client.log`
- 草稿：`~/.dsh/storages/edit-restart/drafts.json`

## 装机前门禁

```bash
node edit-restart/test/shadow-boundary.mjs   # 遮蔽范围 / 消息 id 定位 / 排队消息丢弃的边界
node edit-restart/test/resend-sim.mjs        # 遮蔽重发主流程（id 定位 + followup 开新轮）
node edit-restart/test/layout-harness.cjs    # 真实 client.js 的识别、装饰与交互链路
```

## 定位方式（0.22.1）

「修改」按钮的目标取官方 Chat 节点包装层的 `data-chat-node-key`
（`13:input-message<事件 data.id>`），**不按 DOM 序号数消息**：长会话的
Chat 虚拟列表只会挂可见的几行，DOM 序号与事件顺序对不上；遮蔽重发之后事件序号也会漂移。
按 id 定位后，改的就是眼前这条气泡；被遮掉的消息会被明确拒绝。

## 历史

0.22.1 修复「改的明明是最新一条，却改到旧消息并把后面几轮全遮掉」：定位从 DOM 序号
改成官方节点 id。

0.21.x 及以前走「原生 fork 新分支 + 归档源会话」：每次修改都产生一个新会话（源会话
归档进「全部对话」），切点计算（turn/start 前一事件、排队消息往后推）在 git 历史里。
0.22.0 起改为同会话遮蔽重发，不再产生分支。
