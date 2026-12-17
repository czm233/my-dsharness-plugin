# AGENTS.md — 本仓库开发规则

本仓库是 DeepSeek Harness(DSH)自定义插件的**唯一正式存放地**。
任何 AI 会话或开发者在本仓库工作时,必须遵守以下规则。

## 1. 路径唯一

- 本地开发路径**只有一个**:`/Users/czm/githubProject/my-dsharness-plugin/`
- 远程仓库**只有一个**:`https://github.com/czm233/my-dsharness-plugin`(公开;注意不要提交密钥等敏感信息)
- 任何其他位置(default-workspace、czm-personal-website 等)出现的插件副本都是过期残留:发现即删除,**绝不**在副本上改代码。
- DSH 的插件软链接在 `~/.dsh/profiles/desktop/node_modules/@local/<插件名>`,必须指向本仓库内的对应子目录。

## 2. 版本优先级

以内容新旧和归属判断,从高到低:

1. **项目/工作区文件夹内的插件**(临时覆盖版)——仅在明确处于某项目的临时测试期时存在,测试结束必须清理或转正;
2. **本仓库本地文件夹**(`/Users/czm/githubProject/my-dsharness-plugin/`)——日常开发与生效来源;
3. **云端**(GitHub 上的 main 分支)——正式版本的最终依据。

云端可随时 `git pull` 同步到本地;本地与云端冲突时,先确认哪边是要保留的结果,再决定合并方向,**不允许**两份长期分叉。

## 2.5 插件链接的登记表(2026-10-27 事故教训)

**软链接的源头不是 `ln -s`,而是 `~/.dsh/profiles/desktop/package.json` 的 `dependencies`(`@local/<名>: "link:<绝对路径>"`)+ `pnpm-lock.yaml`。**

- 任何时候跑 `pnpm install`(重启 DSH、装任何插件都会触发),pnpm 会**按登记表重建全部软链接**,手动 `ln -sfn` 改的链接会被无声覆盖回去。
- 因此:**搬家/迁移插件 = 改 package.json 里的 link: 条目(或用 plugin_manager 重装)→ 跑 pnpm install**,绝不是手改链接。
- 验证链接健康:所有 `@local/*` 都应指向本仓库对应子目录,且 `readlink` 目标存在。
- 本机捆绑的 pnpm 用法(和 DSH 内部完全一致):
  ```bash
  RUNTIME=~/.dsh/dsh-runtimes/dsh-primary-runtime
  export PATH="$RUNTIME/dependencies/node/bin:$PATH"
  cd ~/.dsh/profiles/desktop && node $RUNTIME/dependencies/pnpm/bin/pnpm.cjs install
  ```

## 3. 临时改动的生命周期

1. **临时测试**:可以直接在本仓库的插件目录里改文件覆盖生效(link 安装,重载界面即生效),快速验证想法;
2. **转正**:测试结果要保留时,必须走正规渠道——升 `package.json` 版本号 → `git commit` → `git push` 到云端;
3. **不允许**把临时改动长期留在本地不提交,也不允许绕过 git 直接"以后再说"。

## 3.5 热更新开发闭环(改完立刻看到,全程不重启 DSH)

每次改完代码,按下表走,**永远不需要重启 DeepSeek Harness**:

| 改了什么 | 要做什么 | 原理 |
|---|---|---|
| 只有 client.js / locale / icon | 重载界面即可;保险起见也可走重装 | Client 模块表在**页面加载时**注入(link 安装,文件即装的) |
| index.js / host.js / cordis.patch.yml / package.json | `plugin_manager` → `remove_bundle` → `install_bundle`(target=本仓库对应子目录) → 重载界面 | Host 半在**插件组合(compose)时**载入进程,remove+install 强制重新组合 |
| profile 的 cordis.patch.yml(市场源等应用级配置) | 才需要重启 DSH(与插件代码迭代无关) | 应用启动时读一次 |

**开发会话的强制动作**:
1. 动手前先确认本会话有没有 `plugin_manager` 工具;没有就不能承诺"自动生效",要明确告诉用户"请在 GUI 里点一次重装"。
2. 每轮改动结束,**主动**执行 remove+install(有工具时)并重载界面验收(见第 6 节红线:禁止让用户按 F5)——不要等用户发现"没生效"再来问。流程画布当年"改完自己就生效"的体感,就是这么来的:开发会话每轮都自动重装,用户只管验收;不是因为它是个 tab,也没有任何插件能"自己重启"。
3. 版本号显示来自安装时的组合元数据:只改文件不重装,页面上的版本号不会变——这也是验证"到底装没装上"的快捷办法。
4. **门禁只看退出码（2026-12-02 制定）**：任何门禁/harness 一律以进程退出码判定通过与否，禁止用 `grep passed`、`tail -1` 之类看输出文字——失败信息在中间、末尾照样有 `ok` 行，看着像过了实际是红的（turn-queue 0.9.10 就这么把两个失败提交了）。装机前必须 `node <脚本> ; echo exit=$?` 或 `&&` 链，非 0 一律不能装、不能登记 index.json。
5. **agent-workflow-board 渲染层改动装机门禁**(2026-10-30 三连黑屏事故产物,详见 PITFALLS.md 第 22 条):凡改 client.js 的渲染路径(CanvasPage 及其调用的任何函数),remove+install 之前必须先跑 `node agent-workflow-board/test/render-harness.cjs` 且全绿。该 harness 加载**真实 client.js** + **真实存储画布**全量渲染;禁止用"手拼函数片段的测试"代替——2.14.5/2.14.6/2.14.7 三个坏版本全部死于"测的不是装出去的那份代码"。另:批量改名后必须 `grep -n 旧名` 确认清零,sed 不匹配时是静默成功的。

### 3.6 提示词迭代与备份（quick-ask，2026-12-17 制定，用户要求）

- **每次迭代提示词都要备份**：改完一轮 prompt 立即跑 `node quick-ask/tools/prompt-backup.mjs <label> "<说明>"`，在 `quick-ask/prompt-backups/` 生成 `NNN-<label>.json`（只增不改；内容是 `PROMPT_DEFAULTS` 的四个默认 prompt 全文 + version/commit/time/note）。迭代起点是 `000-baseline.json`。
- 每轮在 `quick-ask/prompt-backups/README.md` 的迭代表追加一行：改了什么、评价（更好 / 持平 / 更差）。
- **判定更差 → 按快照回滚**：用上一份快照的 `prompts` 原文恢复 `index.js` 的对应常量（三组出题提示词在 `suggest`），重跑两条门禁、按正常流程升版本并 commit，表里写「已回滚到 NNN」。不许凭记忆重写。
- 提示词迭代仍按 §3.5 走：门禁 exit 0 → commit → remove+install → 重载；未验证前不 push。

## 4. 插件市场(index.json)

- 本仓库根目录的 `index.json` 是 DSH 插件市场的索引文件(format 1)。
- **新增或更新插件后必须同步更新 `index.json`**:新插件加一个条目;版本更新要在 `versions` 里追加一项,并填当时的 commit hash。
- **只登记能用的版本(2026-11-11 用户拍板)**:`versions` 的唯一用途是"回滚到某个可用版本",所以发布过程中被证实不可用的版本**不登记**——即使 commit 已经存在。做法:验证通过后再补登该版本条目;中间坏版本留在 git 历史里即可,需要时按 commit 回看。发现误登记了坏版本,直接删掉该条目。
- 本地 profile 的插件市场配置(`~/.dsh/profiles/desktop/cordis.patch.yml` 的 `plugin-market.indexes`)已包含本仓库的 raw 地址;新机器配置时记得加上。
- **插件与技能双机同步**：原 skill `dsh-plugin-sync` 已删除（2026-11-19），同步改为手动——插件仓 `git pull` + 按需补 profile 登记表（§2.5）+ `pnpm install`，push 即同步意图；技能走技能仓 `my-codex-skills` 的 `skills.sync.tsv` + `install.sh`/`install.ps1`(DSH 无技能市场,只读本机 `~/.dsh/skills/` 与 `~/.agents/skills/`);用户级配置不跨机。细则见 [WINDOWS-SETUP.md](WINDOWS-SETUP.md)。

- **跨机插件清单（2026-12-09 制定；2026-12-13 改为以 Git 为准）**：仓库根 `plugins.manifest.json` 是所有电脑「该装哪些、哪些该开」的唯一标准，**以 Git 里提交的那一版为准**（面板读 `HEAD:`，不看工作区）。设置 › 插件同步 只有三个按钮：
  - **检查并对比**：读本机 profile（装了哪些、开着哪些）与 Git 清单，逐条列出 待安装 / 待打开 / 待关闭 / 本机多出。
  - **拉取 Git 配置**：点之前先 `git fetch` 再拿**远端那一版**清单对比本机（`HEAD` 可能落后好几天，拿它比会让远端的新改动看起来「没变化」——2.2.0 修的就是这个），有差异才弹确认「拉取会照 Git 清单改本机插件开关」；确认后先 fetch 再快进；本地有自己的提交时改用合并（`--ff-only` 一有本地提交就报分叉，而这里本机有提交是常态），合并冲突则中止并说明；然后照清单装缺的（`@local/*` 写 `link:`、第三方按包名从 npm 装）、该开的开、该关的关，跑 `pnpm install`；**从不卸载**。
  - **推送到 Git**：同样先自动对比再确认「推送会覆盖远端清单」。确认后把本机实况写成清单（关着的写 `enabled:false`），只 `git add` 这一个文件，暂存区里若有别的文件或疑似链接/凭证就中止；推送时**只把清单这一个提交送上去**——该提交以远端当前提交为父（`commit-tree` 合成），本地其它未推送的提交不会跟随，推完把远端提交 merge 回本地。
  - 清单的开/关由本机实况产生，所以在 DSH 插件页手动关掉的插件，点一次「推送到 Git」就变成全局关闭；反过来另一台点「拉取 Git 配置」就照它执行。
  - **这个插件只管清单一个文件**：不推插件源码、不管冲突、不管别的改动；本地未提交的内容永远留在本机。
  - 没有定时器、没有后台 git，不点就不执行。门禁 `node plugin-sync/test/sim.mjs`。
- **本机已装插件总表**：[INSTALLED-PLUGINS.md](INSTALLED-PLUGINS.md) 维护 desktop profile 全部已装插件（自研/第三方/官方内置）的本机版本与 index.json 登记对照；新增/升级/卸载插件时在同一改动单元里更新它，另一台电脑按它补装。

## 5. 新插件上手清单

1. 在本仓库建子目录,包含 `package.json`、`cordis.patch.yml`、`client.js`/`index.js`、`locale/en.json` + `locale/zh.json`(中文名,见 §5.1)、`icon.svg`;
2. 更新根目录 `index.json`;
3. `git commit + push`;
4. plugin_manager install,目录填本仓库内路径;
5. 重载界面,用版本号确认生效。

## 5.1 插件中文名(强制,2026-11-16 制定)

1. 每个自研插件必须在插件目录提供 `locale/en.json` 与 `locale/zh.json`,两个文件的 `meta.title`、`meta.description` 都要写;`locale/zh.json` 的 `meta.title` 就是插件管理页显示的中文名。
2. `package.json` 必须让 `./locale/*.json` 子路径可解析:有 `exports` 时显式加 `"./locale/*.json": "./locale/*.json"`,并把 `locale/*.json` 写进 `files`;没有 `exports` 的包可直接被子路径访问,但仍要把 `locale/*.json` 写进 `files`。否则 DSH 读不到 locale,列表只能回落到包名。
3. **只写 `zh.json` 不写 `en.json` 无效**:DSH 以 `locale/en.json` 为入口发现同目录的语言文件。
4. 中文名要能直接看懂用途(例如「完成队列」「侧边对话」「业务流程」),不要音译包名;新增或改名的插件要同步更新根目录 `index.json` 的 `title.zh`,与该插件 `locale/zh.json` 的 `meta.title` 保持一致。
5. 新插件、改名、补语言时都按本节执行;上线前用 `require.resolve('<包名>/locale/zh.json')` 确认导出可用,并确认文件内容是合法 JSON。

## 5.2 补丁类插件必须带「补丁」前缀(强制,2026-11-27 制定)

内核缺一条判据或出口、用户又不能改源码时,只能靠插件兜底——这类东西**不是功能插件,是补丁**,必须在外观上写明,免得日后被当成普通功能维护或沉淀。

1. **定义**:做事的是 DSH 内核本身,插件只是补上它缺的那一条分支(判据、恢复出口、兜底策略),因此**内核一旦自己能处理,就该卸载**;反之,内核里根本没有这个概念、插件提供的是全新界面或能力(画布、视频卡、用量面板)的,是功能插件。
2. **拿不准就按补丁标**:是否属于内核缺陷不好判断时,一律走补丁命名,事后确认是功能再摘掉前缀。宁可多标一次,不要漏标。
3. **命名**:`locale/zh.json` 的 `meta.title` 以「补丁·」开头(例:「补丁·图片被拒自愈」),`locale/en.json` 的 `meta.title` 以「Patch · 」开头(例:「Patch · Image reject recovery」)。包名、目录名不加前缀,补丁身份只体现在显示名与描述里。
4. **描述**:必须写清三件事——补的是哪个内核缺口、插件现在的兜底行为、以及「内核自己能处理之后应卸载本插件」。标题已带「补丁」时,描述里不再重复「补丁:」这类前缀。
5. **同步**:`index.json` 的 `title.zh`/`title.en` 与 locale 完全一致;`INSTALLED-PLUGINS.md` 该行中文名同样带「补丁·」,并在表下补丁类说明里列明。
6. 补丁落地的同时,把该内核缺口记进 [PITFALLS.md](PITFALLS.md)(现象/根因/当前兜底/内核修好后要删什么),这样内核升级或被官方修掉时能直接对照清理。

## 5.3 纯外观插件必须带「UI·」前缀(强制,2026-12-01 制定,用户口述)

插件一多就分不清哪个是功能、哪个只是好看。**只改样式、不改任何行为的插件必须在显示名上标明**,让人一眼跳过,不用花时间了解。

1. **定义**:只注入样式表,不读写会话、不新增命令/工具/入口、不改任何逻辑——去掉它界面只是回到原样,没有任何功能损失。改行为、加能力、加信息的一律算功能插件。
2. **命名**:`locale/zh.json` 的 `meta.title` 以「UI·」开头(例:「UI·会话高亮」),`locale/en.json` 以「UI · 」开头(例:「UI · Session highlight」)。包名、目录名不加前缀,身份只体现在显示名与描述里。
3. **描述**:第一句必须写明「纯外观,不改任何功能」,再说改了哪里、官方原样为什么不行、以及「卸载后完全恢复原样」。不写实现细节。
4. **同步**:`index.json` 的 `title.zh`/`title.en`、`INSTALLED-PLUGINS.md` 该行中文名与 locale 完全一致。
5. 与 §5.2 的补丁类互斥:补丁补的是内核缺口(有行为),UI 类只调外观。一个插件同时属于两类时,按补丁处理。

## 6. 用户环境红线(永久有效,任何 AI 会话不得违反)

- **绝对不要让用户"按 F5 / 刷新页面"**。用户运行的是 **DeepSeek Harness 桌面客户端**,不是浏览器网页,界面上没有刷新手段,F5 无效。改完代码后的"刷新验证"一步由 AI 自己想办法(如通过工具触发重载),或明确告知用户需要**重启 DSH 应用**,禁止只说"刷新一下"。
- **绝对不要让用户"打开控制台 / DevTools / 执行 JS 命令"(2026-10-31 制定,用户已强调多次)**。用户环境是 DSH 桌面客户端,不是浏览器也不是 IDE,**没有可用的开发者控制台**,打不开、也不该被要求打开。因此:
  1. 禁止把"在控制台执行 `xxx` 然后把输出发给我"当作调试手段,一次都不许提;
  2. 需要运行时数据时,由 AI 自己想办法:导出诊断到文件、写进插件自己的存储、通过 Host 侧 `/api` 路由落盘,或直接用 `read` 读 DSH 自己的日志;拿不到的就说拿不到,不做无法执行的请求;
  3. 判定"是不是我这边出问题"的标准是**截图/用户可见的现象**,不是控制台输出。
- 用户不熟安装/配置操作,凡是要动 profile、软链接、pnpm 的事,默认由 AI 直接动手完成,只把最终需要用户做的一步(通常只剩"重启 DSH")讲清楚。
- **推送节奏**:改动先本地 `commit`,**等用户重启 DSH 验证通过后再 `git push`**。不许在用户还没看到效果时就急着 push;用户明确说"提交推送"或已确认效果,才推云端。
- **逐次 commit(2026-10-30 制定)**:每完成一个改动单元必须立即 `git commit`(commit 无需用户批准),禁止把多轮改动攒成一个 commit;目的:任何一版都能随时单独回滚。push 仍需用户批准,commit 与 push 分离。

## 7. 踩坑记录索引

历史踩坑的完整"现象/根因/解法"汇总在 [PITFALLS.md](PITFALLS.md)(可见角标验证法、ESC 重建 DOM、asar 挖真实类名、flex order/row-reverse、React 节点搬移、槽位系统、重装机制、诊断命令等)。做插件遇到怪问题先翻它;本文件只放已升级为强制规则的条目,新坑一律先进 PITFALLS.md。

## 8. 反省协议(用户要求"反省"时必须按此执行)

反省 = **重走决策链,找到第一个能刹车的路口**,不是表决心。五步:

1. **摆事实链**:按时间列出"做了什么、依据是什么、结果是什么",每步带证据(commit 时刻、截图、命令输出),不带感想;
2. **错误分类**:知识错误(不知道→补知识进 AGENTS.md/PITFALLS.md)/ 方法错误(知道但顺序错→改动作顺序)/ 流程错误(流程必然导致犯错→加硬性关卡)。三类药的处方不同,不许混成一句"以后注意";
3. **找最早刹车点**:不问"哪步错了",问"最早哪一步本可拦住",反省落在那个点上;
4. **说具体的错**:指名具体行为(何时执行了什么、违反了哪条原则),禁止"太急了""会小心"这类空话;不甩锅环境,不空转自责;
5. **产出落盘**:每次反省必须以"改了什么"结尾——新坑写进 PITFALLS.md、升级成红线的进本文件、流程缺陷改成默认动作。**不落盘的反省视为没反省。**

## 现有插件

| 插件 | 版本 | 说明 |
|---|---|---|
| agy-provider | 0.6.1 | agy 供应商：把本机 Antigravity CLI 注册成 DSH 的 LLM 渠道；一个会话一个常驻 agy 进程（`--input-format stream-json`，只发最新用户消息、上文由 agy 自己记），空闲 30 分钟回收、模型切换重启、单轮超时兜底；回收只关进程不丢会话——DSH 会话与 agy 的 conversation_id 绑定持久化在 ~/.dsh/storages/agy-provider/bindings.json，进程重建/DSH 重启都用 --conversation 续上原会话（手动点结束才清绑定）；0.6.0 起标题栏胶囊只报状态、不可点：**活跃**=会话背后有常驻进程，**休眠**=进程已回收但绑定还在（下次发消息用 --conversation 恢复同一个 agy 会话）；没有关闭/清空入口，避免把「清 agy 记忆」误读成「清整个会话」；0.5.0 加工具 `agy_task(task, model?, workdir?)`：任何会话（不必切渠道、不改白名单、不碰付费模型）都能把整件事交给 agy 跑完拿回结果，默认模型 gemini-4-hydrogen-high；0.6.1 修「agy 收到的是时间戳快照」：DSH 会在真实用户消息后追加合成的 user 消息（`source.kind=time-context`、系统提醒等），取提示时跳过它们，历史摊平同样跳过；路由 `/__agy-provider/v2/state`（含 sessions 与 bindings）`/v2/kill`；门禁 `node agy-provider/test/harness.mjs`（同会话两轮，第二轮应含 42）+ `node agy-provider/test/client-sim.mjs`（活跃/休眠两态、只认本会话、胶囊不可点击） |
| agent-workflow-board | 2.19.0 | 流程画布;2.19.0 节点级模型选择(工作节点/角色可指定 provider+model,生效模型=节点??角色??会话默认;绑定时向会话 append 官方 model-selection-policy 事件授权画布路由(方案A);启动 checkModels 主检查:missing+fallback=照跑+toast、missing+stop/会话授权未覆盖=弹窗改选;围栏 pre-execute 自动改写 subagent 的 provider/model,失效删参放行;compileSpec 三态措辞;节点卡片失效红⚠悬停提示;lane.model 记录派发模型);2.14.x 连线全面重构:电路板式正交走线+平行线分道+同侧端口对(分支语义除外:是=右出/否=下出)、判断分支按钮组、绑定锁(锁徽章可查引用会话与解绑,只锁存活会话)、画布名唯一(时间戳默认名)、蛇形整理布局、空格+滚轮缩放、节点卡片精简(名称自适应宽/等边距/居中,错误=红边框);2.17.5 修复连线全面瘫痪(2.16.2 删 nearestPort 留死调用)+connectMode 死代码;2.18.0 钩子改节点自带时机段(拖面板钩子卡到节点=挂钩子+弹八大时机菜单,节点底边长⚡小块,无连线,旧 hook 节点自动迁移,分派型钩子注入所属节点段落);2.18.1~2.18.4 角色图标=角色名首字+名册内不重色的专属配色(8 色板按 id 排序发色,角色卡/画布节点/拖拽浮窗/创建菜单四处统一);门禁:渲染层过 test/render-harness.cjs、交互层过 test/link-drag-sim.cjs、host 注入过 test/host-spec-sim.cjs、模型围栏过 test/model-fence-sim.cjs、绑定授权过 test/bind-policy-sim.cjs(AGENTS.md §3.5 第4条) |
| composer-usage-plus | 1.5.1 | 用量明细;1.5.1 去掉换算备注行;1.5.0 面板标题旁 ￥/$ 切换显示币种(记忆到 localStorage,全局生效);只有单一币种官方牌价的模型按 1 美元≈7.1 元换算并在备注注明,双币种模型优先用官方价不换算;1.4.0 按渠道分流套餐额度:qwen 渠道走百炼 Token Plan(月度额度,委托 `token-plan-quota` 技能脚本查询,过期时面板内「授权登录」直接拉起浏览器授权并轮询回填),zai 渠道保持 GLM 5h/7d;1.3.1 修复额度条刷新时间不显示(nextResetTime 被解析压扁丢弃);1.3.0 额度条显示 5h/7d 下次刷新时间;1.2.0「今日用量」改为官方 model-usage 接口实数(含缓存,与使用详情页同口径);门禁:`node composer-usage-plus/test/bailian-sim.cjs` + `node composer-usage-plus/test/render-sim.cjs` |
| composer-effort-chips | 1.4.6 | 1.4.6 修 DSH 0.3 下默认档显示成 OFF:0.3 的 pi-ai 对列了 off 档的模型回报 `defaultEffort: off`(0.2 没有这个字段),旧逻辑把目录默认当成用户所选,OFF 被点亮且「默认」胶囊消失;现只有用户显式选过的档才算选中,「默认」恒在,实际默认档位放进悬停提示;1.4.1 推理力度切换;1.3.25 模型下拉(按钮+菜单)不再限宽省略,模型名完整显示(渠道下拉仍 96px 省略);1.3.9 官方模型选择器让位至最左,我们的组件贴发送按钮 |
| turn-cost | 1.18.0 | 单轮成本;1.18.0 已过去后面追加本轮耗时(turn/start→turn/end);1.17.0 原生时间右侧显示「已过去 N 分钟」(按该轮 turn/end 时刻实时递增,不足 1 分钟按秒,再往上是分钟/小时/天),与官方时间同一事件、不另算;1.16.1 按模型原生币种与官方牌价显示:国内模型 ¥(DeepSeek 官方缓存 ¥0.04/M 高峰;阿里云按量通道单独覆盖为 10% 缓存价),国外模型 $,多币种不合并合计;按每条 assistant/message 的 provider/model 分别定价(中途换模型即按新模型单价),药丸显示完整模型名,换模型首轮提示旧缓存不继承并给出首个请求缓存命中率;面板显示计费时段(高峰/空闲);未收录模型不再套用旧价;门禁:`node turn-cost/test/pricing-sim.cjs` + `node turn-cost/test/render-sim.cjs` |
| dsh-full-access-default | 1.0.2 | 新会话默认完全权限;宿主半在 session/created 时固定权限预设,客户端半在设置›通用替换权限行;1.0.1 修复 client.js `note` 先用后定义的 TDZ(新版 DSH 启动激活审计因此判未激活并崩溃),inject 砍掉未用的 settingsSchema/slots;客户端行为可用 ~/Library/Application Support/dsh-client-plugin-full-access-default/client-events.jsonl 离线观测 |
| auto-expand-thinking | 1.6.0 | 思考自动展开;1.6.0 改按"正在生成"定位:`div[data-variant="think"]` 的 `data-state="running"` 只挂在当前流式块上,展开它 = 官方思考翻译当场生效;回复结束后保留展开,下一条消息开始的第一次扫描把上一轮本插件点开的行收回(只收一次),并用空闲时看到的最高 turn tail 作封印,已结束轮次的折叠步骤组不再点开——修掉 1.5.x 用 turn tail 找"当前轮"(实时轮 tail 往往回合快结束才挂载,整段回复都在点上一轮)导致的"发下一条时上一轮思考刷新、被重译一遍";自己手动收起的、非本插件点开的、随组卸载的行都不碰;门禁:`node auto-expand-thinking/test/auto-expand-sim.cjs` |
| edit-restart | 0.22.8 | 修改重发;0.22.8 适配 DSH 0.3.0-rc.3 的 slot 包装层:`_userStack` 不再直挂 `_userRow`(找气泡/操作行往下看一层),外层 `_actions` 也常亮,门禁夹具改 0.3 结构并修 unref 定时器导致门禁提前退出 0;0.22.7 「刚上屏」窗口 120ms→50ms(只该覆盖同一下按键的同一次派发,120ms 会把打完字 100 多毫秒后按的回车也吞掉);0.22.6 去掉改旧消息的二次确认(编辑框不再有「确认重发」/警告行,回车或点发送直接遮蔽重发;影响范围仍由 Host 回给客户端);0.22.5 编辑框的回车改走原生捕获监听(挂在卡片上,不再依赖 React 合成事件),并删掉「组合中」布尔标记——漏掉一次 compositionend 它就会卡住、之后每个回车都被当成输入法上屏吞成换行;现在只认事件自身的 isComposing/keyCode 229,上屏后的同一下回车只拦掉不发送、绝不落成换行;0.22.4 被遮蔽的旧内容整轮置灰(界面是日志视图,遮蔽只改模型上下文,旧行不会消失;Client 窗口只有分页日志拿不到旧标记,汇总由 Host 读全量日志(resend 响应顺带返回,切会话时走 `shadowed` 动作)按遮蔽标记 sourceEventSeqs 里 assistant/message 的 turn 标整轮、user/message 的 data.id 兜底标单条,灰行不再挂「修改」按钮,悬停 title 说明「已移出上下文」);0.22.0 改为同会话遮蔽重发：发送走 Host RPC『resend』,追加 user/message 遮蔽标记(source kind edit-restart,不触发新轮;surfaceOp replace 盖住目标消息及其后的全部表面节点+sourceEventSeqs,与官方 /compact 同一条管线)再追加修改后的新消息触发新轮,不 fork、不归档、不切会话;运行中拒绝;排队未消费消息(next-turn/next-step)按时间旅行语义丢弃;已被压缩遮蔽的目标明确报错;遮蔽不可撤销(append-only),失败时编辑框原地可重试但历史不回滚;0.21.x 的 fork 切点逻辑见 git 历史;渲染/交互改动装机前跑 `node edit-restart/test/layout-harness.cjs`;遮蔽边界跑 `node edit-restart/test/shadow-boundary.mjs` |
| side-chat | 0.5.0 | 侧边对话;打开 tab 挂载时立即 sessions.fork 原生分叉出真会话(已完成轮次前缀,increaseTitle 区分左栏标题),从第一帧起就是官方 conversation:完整输入区(+按钮/权限/模型/力度档)、状态栏、继承的历史全部原生,划词引用走官方内置文本交互;0.4.x 的自制输入卡/只读预览/markdown 借用已退役(0.4.4 曾修 assistant/message surfaceOp:'append' 流式增量需按轮合并——该经验仍适用于任何读会话事件的插件);fork 出的分支会话进左侧列表(用户拍板接受);**不要再试图直接渲染 `conversation.view`**——该槽位已被 `conversation.session` 独占声明,别处声明会抛「already declared」并让整个插件注册失败、入口消失(2026-11-13 踩过);tab→child 映射持久化到 localStorage 按 (sessionId,tabId) 绑回同一 child,死映射自动重新 fork,fork 失败显示错误面板+重试;含 composer 脱节自愈(提示词不消失);0.5.0 起不再使用子代理后端/host 创建路由(旧方案见 git 历史与 PITFALLS #31)。门禁:`node side-chat/test/branch-lifecycle.cjs` |
| dsh-bark-notifications | 0.5.0 | Bark 通知;每轮真正停下或等待审批时发 Bark 推送(可选桌面横幅),子会话/目标续轮不误报,设备配置只存本机;0.5.0 加「只播紧急」:侧栏「插件」→ 该行「配置」里的开关,默认关(全部播报);开启后宿主读 turn-queue 落盘的判定结果(~/Library/Application Support/dsh-turn-queue/urgent.json),只放行标了紧急的会话,读不到一律不发,每次判断写一条 urgent-gate 诊断;审批等待通知不受该开关影响;2026-11-19 自 my-codex-skills 迁入(该目录原是 DSH 插件+Codex skill/hook 双身份,迁走 DSH 四件套 dsh/locale/cordis.patch.yml/package.json,Codex 侧 skills+hooks+.codex-plugin 仍留原仓);门禁:`node --test dsh-bark-notifications/dsh/test.mjs` |
| business-flows | 1.1.0 | 业务流程;快照 × 模板 × 定时任务三层:回复尾部一键收藏成快照(可编辑、粘贴截图、改名、追加),快照可「变成模板」——后台跑一次会话把内容提炼成可复用指令(AI 起名、附原文范例),模板页只有标题/正文/立即执行/定时/删除;执行=自建会话发一条提示、等 idle、从会话日志取回标记之间的 Markdown,写成该模板在本工程的新一版快照(按 工程×模板 复用一个会话);定时档位 关闭/10分/30分/1小时/每天/每周/每次提交后/自定义 cron,宿主内 30 秒 tick,按 git 签名判断有无变化、上一次没跑完就跳过、10 分钟超时算失败;快照页有版本条(点任意一版)与「与上一版对比」行级 diff,相对上一版的变化单独存索引不写进正文;删模板只停定时、保留全部快照;全部存 Obsidian 库 business-flows/(快照按工程、模板在 templates/),0.4.x 旧数据首次使用自动迁入;改定时即重设时间钟、下一次 tick 立即评估;点「立即执行」后自己轮询到跑完才刷新(快跑也不会停在旧页面);门禁 `node business-flows/test/host-sim.cjs` + `node business-flows/test/client-load-sim.cjs`(后者带 hook 运行时渲染真实页面走完整交互) + `node business-flows/test/schedule-sim.cjs`(真 git 仓库上验证定时触发/无变化跳过/提交后模式/失败记录/工程隔离)；1.1.0 设置 › 业务流程 可查看/修改运行与提炼提示词 |
| turn-queue | 0.13.8 | 0.12.7 适配 DSH 0.3:会话状态拆成独立服务 `uiSession.sessionStatus`,inject 只写 `uiSession` 时读它抛 `cannot get property without inject`、标题栏整块渲染失败(队列四个计数全没了),已补进 inject 并加 `test/inject-sim.cjs` 防回归;0.12.6 新增紧急投影:`POST /api/turn-queue/urgent` 收客户端算好的「哪些会话算紧急」(只有 true 的会话)并原子落盘到 urgent.json,供 Bark 的「只播紧急」读取;客户端在标记变化和每次 sync 时按名单重算、内容没变不重发;0.12.5 修「巡检一直拿不到用户原话」：user/message 的真实字段是 data.content / data.source，代码按 assistant 的 data.message 形状读，导致判词里永远是「（没有捕获到用户消息）」；现改读 data.content、只认 source.kind=user（时间戳/技能目录等注入不覆盖），原话上限 600→2000 字。其余：完成队列 + 会话巡检;标题栏常驻「待处理 / 工作中 / 待恢复 / 巡检」四个计数(展开列出背后的会话,巡检列表展开期间冻结成员与顺序不跳动);巡检只覆盖正在跑回合的会话,每分钟把最近 30 条动作、最近 12 段思考、本轮目标与整轮累计交给第三方模型判断「有没有在瞎忙」,分数越高越正常(≥55 绿 / 25–54 琥珀 / <25 红),结论是一句结论先行的管理者口吻人话("看起来正常"/"有可能在绕圈"/"已经钻进死胡同"),列表只显示标题、分数、结论与「上次巡检 · 已巡检 N 次 · 下次倒计时」;整轮累计(调用总数、同工具与同文件最多几次、最长连续失败)弥补只取最近窗口看不到长期重复;设置页可选渠道与模型(来自 DSH 模型目录)、开始时间、间隔(下限 1 分钟)、两条分数线;回合结束立即从巡检列表消失;漏收 turn/start 或 turn/end 都能自愈(按回合内活动接管、沉默 10 分钟视为结束、卡住的判定自动释放);门禁 `node turn-queue/test/queue-logic.cjs` + `node turn-queue/test/inspect-sim.mjs` + `node turn-queue/test/host-log-sim.cjs`；0.13.0 设置 › 完成队列 可查看/修改巡检 system 与评分提示词；0.13.1 待处理计数从黄色改为绿色；0.13.2 四个计数改用更鲜艳配色（绿/蓝/玫红/紫）；0.13.3 计数底色改为明亮色块并用深色字；0.13.4 巡检底色改为橙色；0.13.5 巡检底色改为浅灰；0.13.6 待处理计数改为纯展示，不再展开下拉（其余计数仍有下拉）；0.13.7 展开了的下拉菜单全部字体调大一号；0.13.8 下拉菜单字体再放大、行距加宽 |
| quick-ask | 0.7.5 | 临时提问；两个入口：划词引用旁的伴生按钮（官方引用浮层是 keyed 单入口，不能加第二个 slot 按钮），和会话行右键菜单「临时提问」（order 350，位于分叉会话之后）。浮窗可拖拽/缩放、每会话一份，切走隐藏切回原样、关闭即清空；不建会话、不写会话日志、不进左栏，宿主只做 llm.stream。回复下方分三行：①「继续推进」3 条可点追问（1 条卡点确认 + 2 条下一步分别问马上做什么 / 怎么验证；prompt 要求贴着本轮问答往前问，不问名词概念），点一下只把问句填进主输入框（已有草稿接在后边），不发送、不开浮窗；②「你知道吗」固定 3 道检验题：点开后浮窗切判卷模式，题目挂在卡里等作答，提交后按懂/半懂/没懂判分并指出漏掉的环节（题目不进对话历史）；③「我想知道」固定 3 条概念题：猜用户可能不懂的非常识术语，口吻句式可参考（不再强制三种各一），点开在临时浮窗里自动问（该轮回答作隐藏引用）。只在最后一轮生成，回答短于 160 字不生成，设置页可关；生成时传 reasoningEffort:'low'（显式最低思考档），不声明该档的模型自动退回默认档重试；输出 12000 token（0.7.3 从 3000 再提高；0.7.2 从 1500 提高：加第三组后常被思考耗尽、finish=max-tokens 出不来；超时 45s→120s），诊断里带 out/think token 数；最后一轮未完成时先显示「出题中…」占位，老轮次靠 Chat 快照 timeline.turnOrder 判断后不请求也不显示。会话入口不带引用：宿主用 sessionQuery.readSession 读整段记录后折叠——你的每条原话全程保留，助手只取当前回合（从最后一条你的消息到现在）的正文、思考摘要（400 字）、工具调用（命令/路径 150 字）与结果（200 字、失败标记），更早回合的回复不带；任务目标取 goal/change（已完成的目标不显示），超 6 万字先丢本回合最早的步骤、再丢更早的你的消息。划词入口仍用引用+附近上下文。默认跟随当前会话模型，设置页可固定渠道+模型；支持卡内多轮追问与轻量 Markdown。门禁 `node quick-ask/test/host-sim.cjs`（112 项）+ `node quick-ask/test/client-sim.cjs`；两条 asar 哨兵已放宽到兼容上游反引号压缩格式；0.7.5 第一轮 prompt 全改（快照 001）：继续推进去掉做不到的「对话目标」要求、两条下一步分方向并明示 kind；你知道吗去掉强制开头、禁是非题、示例不再打架；我想知道句式改可选、优先非常识词；补全跨组去重；0.7.4 加 prompt 备份工具（`tools/prompt-backup.mjs` + `prompt-backups/`，§3.6），提示词未改；0.7.3 出题预算 3000→12000 token、超时 45s→120s（用户拍板不必保守）；0.7.2 出题预算 1500→3000 token、超时 20s→45s（0.7.1 加 wonders 后常 max-tokens 无结果）；0.7.1「接着问」改名「继续推进」并改 prompt 为推进任务；0.7.0 改为只把问句填进输入框（不发送、不开浮窗），新增「我想知道」三条术语概念题（走浮窗、隐藏引用）；0.6.1 引用原文不显示；0.6.0 设置 › 临时提问 可查看/修改回答/会话/追问/出题四类提示词 |
| video-cards | 0.5.0 | 视频卡片;卡片由本轮出现的视频链接驱动(B站/YouTube/Vimeo/Dailymotion),web_search 引用或正文手贴的链接同样出卡;工具 video_search 匿名搜 **5 个平台**:B站、YouTube、Dailymotion(公开 API)、PeerTube(SepiaSearch 联邦索引)、Archive.org(公开检索),**不带条数参数、搜索页给多少显示多少**(0.4.0 去掉 DEFAULT/MAX 配额,每平台只剩 100 张的失控保护),PeerTube 封面按"搜到过的实例"动态放行,b23.tv 短链自动展开,其余封面按平台白名单由宿主代理;不登录、不存用户 Cookie;门禁:`node video-cards/test/host-sim.mjs` + `node video-cards/test/client-sim.mjs` |
| session-highlight | 0.1.1 | UI·会话高亮;纯外观,不改任何功能,只注入一条样式表,把左栏当前会话那一行从「和悬停同色」改成品牌蓝底+左边缘 3px 色条+蓝色加粗标题;选择器走 `role=treeitem`+`data-row-key="session:<id>"`+`aria-selected="true"`,不用 workspace 包里按构建哈希变化的 `JoiKIa_*` 类名;颜色取主题变量 `--dsw-alias-link`(浅色 deepseek-500/深色 deepseek-400),深色主题自动跟随;门禁:`node session-highlight/test/dom-sim.cjs`(校验注入与卸载,并对 app.asar 里 workspace 的产物做 DOM 契约检查,DSH 改了行结构会直接报错) |
| image-reject-heal | 0.1.4 | 补丁·图片被拒自愈：内核在图片被网关判不当后无自愈出口(4xx 不重试、请求重放历史),本补丁在 `agent/request-error` 上遮蔽含图那段(切点只落在人发消息,0.1.2 起保住本轮新消息)、留一行提示并重试一次,每轮上限 2;内核能自愈后应卸载;门禁 `node --test image-reject-heal/test/sim.mjs` |
| last-question | 0.1.0 | 上次提问;输入框上方固定一行（`conversation.input.dock`，order 30，排在目标/排队之后），显示你最后一次亲手发的指令；收起一行省略，点击在它上方弹出原文，点外面/Esc 收起。只认 `user/message` 且 `source.kind=user`，目标续轮（`kind=goal`）、定时任务、时间提醒等一概排除；正文从 `sessionQuery.readSession` 整段日志倒查，长会话/压缩过也能找到。与目标条同高（36px）同宽（输入框宽度），队列在上时接成同一条。门禁 `node --test last-question/test/extract.test.mjs` + `node last-question/test/client-contract.mjs` |
| empty-send-continue | 0.1.3 | 补丁·空发送继续：官方「继续生成」只在 7 个白名单错误码后出现；blocked / aborted / UNKNOWN_MODEL 等停轮后，最后一条是用户消息（或 `assistant-step` 且 `data.status === 'interrupted'` 的强行中断回复）、草稿空着时发送按钮仍灰着，只能随便打点字再发。本补丁在这时把官方发送按钮变成可点（`conversation.input.right` 一个隐藏锚点；MutationObserver 重打标；释放时按 `__reactProps$*.disabled` 还回 React），点击走 document 捕获监听 → POST 宿主 `/api/empty-send-continue/continue` → `agent.runMaintenance` → `agent.followup` 投一条零内容 `retry` 用户消息（官方 retry 最终投的同一种，UI 是 turn-trigger 不是用户气泡）；不能走 composer 空提交（Host `prompt` 还会查 continuation 白名单，其余停轮一律 `session/agent-busy`）。不加按钮、不加文案；内核自己能处理之后应卸载。诊断：`~/Library/Application Support/dsh-empty-send-continue/client-events.jsonl`（client-loaded / state / click / continue）；门禁：`node empty-send-continue/test/empty-send-sim.cjs` |
| branch-switcher | 0.4.0 | 补丁·分支切换：内核新会话面板里的分支名只是灰字（点击只弹提示），没有「这个会话针对哪个分支」的入口。做法就是用户在发消息前自己打的那句话：同一槽位（`conversation.hero.options`）的分支按钮+菜单列出本地分支，选一条就往草稿最前面放一句「我接下来要改的分支是 X。」（用 `inputActions.setDraft`，已有同类句子就替换不叠加，草稿其余内容原样保留）。宿主只剩只读的 status（`git for-each-ref` + `git worktree list`），不换工作目录、不建工作区、不建工作树、不 checkout——0.1 的 checkout、0.2 的新建工作区、0.3 的偷换会话目录都已废。客户端探针写 `~/Library/Application Support/dsh-branch-switcher/client-events.jsonl`（client-loaded / probe）；内核自己能记录目标分支后应卸载；门禁 `node branch-switcher/test/sim.mjs`（真实临时仓库跑 inspect/RPC + 最小 React 运行时渲染真实 client.js，exit 0） |
| plugin-sync | 2.2.1 | 插件同步（2.2.1 拉取不再用 `--ff-only`：本地有自己的提交时改用合并，冲突则中止——修「本机开发过插件后拉取直接报分叉」；2.2.0 对比/确认一律对着**远端那一版**清单（先 fetch），不再拿落后的 HEAD 比——修「B 机推了、A 机拉取却说没变化」；2.1.0 拉取/推送都先自动对比再弹确认；推送只推清单那一个提交——以远端当前提交为父合成 commit，本地其余未推送提交不跟上去，推完 merge 回本地；2.0.2 遇到 404/非 JSON 给「宿主半是旧版本」；2.0.1 三按钮置顶、带进行中与完成反馈）：仓库根 `plugins.manifest.json` 是「该装哪些、哪些该开」的唯一标准，面板读的是 **Git 里提交的版本**。三个按钮——**检查并对比**（本机装了/开着哪些 vs Git 清单，标出待安装/待打开/待关闭/本机多出）、**拉取 Git 配置**（先自动对比并确认，`git pull --ff-only` 后照清单装缺的、开该开的、关该关的，跑 `pnpm install`，从不卸载）、**推送到 Git**（先自动对比并确认；本机实况写清单，只 `git add` 这一个文件、暂存区有杂项或疑似凭证就中止，然后只把这一个提交推到远端、本地其它未推送提交不跟随）。清单里的开关由本机实况产生，所以手动关掉的插件推一次即全局关闭。不比较版本，无定时器、无后台 git，不点就不执行。命令与界面共用 `plugin-sync/lib/manifest.mjs` + `lib/git.mjs`；门禁 `node plugin-sync/test/sim.mjs`（28 项：快照/对比/计划/写盘 + 真实临时裸仓跑 push、拒绝杂项、pull 往返、只推清单（本地独有提交不上远端） + 真实加载宿主半断言四条路由与对比表 + 客户端「按钮在表格之前、三个正在…文案、拉取/推送必过对比与确认」 + 「另一台推了、本机没拉时对比能看见远端新条目」 + 「本机有本地提交时拉取仍能合并」）；客户端探针 `~/Library/Application Support/dsh-plugin-sync/client-events.jsonl`。 |

**已移除**: quote-selection(0.5.7,2026-11-19 删除;DSH 官方已内置划词引用,插件不再维护;源码与历史版本见 git 历史,PITFALLS #13 保留作经验记录);session-inspector(0.1.0,2026-12-08 删除;巡检功能已于 2026-12-04 并入 turn-queue 的 `inspector.js`/`judge.js`,独立插件是废弃前身,另一台机器不要装,最后提交 `9acb30f`)。

---
*规则制定于 2026-10-26,由用户口述、AI 整理。修改本文件本身也要 commit + push。*
