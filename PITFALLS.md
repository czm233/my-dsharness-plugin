# PITFALLS.md — 插件开发踩坑记录

> 这不是规则文件,规则在 [AGENTS.md](AGENTS.md)。这里只汇总实际踩过的坑:现象 → 根因 → 解法,
> 供以后做插件遇到怪问题时翻查。不强制遵守,但撞到同款症状时先来这里对照。
>
> 记录格式:每坑一节,标注日期和涉及的插件/版本。新坑往末尾追加,不要改写旧坑(保留当时 autopsy 的原貌)。

---

## 目录

1. [界面改动"没生效"?先用可见角标判定代码有没有被加载](#1-界面改动没生效先用可见角标判定代码有没有被加载)
2. [ESC 中断会重建轮次尾部 DOM——一次性锚点必坏](#2-esc-中断会重建轮次尾部-dom一次性锚点必坏)
3. [官方组件的 DOM 结构和类名不要猜,从 app.asar 里挖](#3-官方组件的-dom-结构和类名不要猜从-appasar-里挖)
4. [flex `order` 只对同一容器的兄弟生效,命中 ≠ 生效](#4-flex-order-只对同一容器的兄弟生效命中--生效)
5. [row-reverse:DOM 顺序动不了时的整行翻转法](#5-row-reversedom-顺序动不了时的整行翻转法)
6. [搬 React 管理的 DOM 节点:只重定位、不摘除,且必须和 CSS 互斥](#6搬-react-管理的-dom-节点只重定位不摘除且必须和-css-互斥)
7. [槽位(slot)系统要点:多注册共存、id 复用即替换、order 升序](#7-槽位slot系统要点)
8. [插件删除/重装的真实机制:GUI 改的是 package.json,链接靠 pnpm install](#8-插件删除重装的真实机制)
9. [桌面客户端诊断手段清单](#9-桌面客户端诊断手段清单)
10. [时间线比对:commit 时间 vs 应用重启时间](#10-时间线比对commit-时间-vs-应用重启时间)
11. [不要在全盘目录上跑宽 grep](#11-不要在全盘目录上跑宽-grep)
12. [DSH 升级后 CSS-module 哈希会变,布局规则会失效——重挖即可](#12-dsh-升级后-css-module-哈希会变布局规则会失效重挖即可)
13. [悬浮面板在 display:none 时量高必为 0——先显示再定位](#13-悬浮面板在-displaynone-时量高必为-0先显示再定位)
14. [两个 AI 会话并行写同一插件必撞车——动手前先查最近 commit 时间](#14-两个-ai-会话并行写同一插件必撞车动手前先查最近-commit-时间)
15. [原生 select 的弹层是系统菜单,CSS 管不到——要完全自控就换自绘组件](#15-原生-select-的弹层是系统菜单css-管不到要完全自控就换自绘组件)
16. [agentPresets 是「会话模式」的户口本——画布私有角色别去上这个户口](#16-agentpresets-是会话模式的户口本画布私有角色别去上这个户口)
17. [canvas_report recorded:false ≠ 工具坏了——先查 bindings 有没有写进去](#17-canvas_report-recordedfalse--工具坏了先查-bindings-有没有写进去)
18. [渲染路径上的守卫,先想第一帧的 null——node --check 查不出运行时空指针](#18-渲染路径上的守卫先想第一帧的-nullnode---check-查不出运行时空指针)
19. [flex 面板拖不窄:min-width:auto 在顶——「一侧好一侧坏」先查两侧默认值差异](#19-flex-面板拖不窄min-widthauto-在顶一侧好一侧坏先查两侧默认值差异)
20. [ESC 中断的轮次在会话日志里没有 usage——「中断无计费」是常态,别当诊断失败](#20-esc-中断的轮次在会话日志里没有-usage中断无计费是常态别当诊断失败)

---

## 1. 界面改动"没生效"?先用可见角标判定代码有没有被加载

**日期**:2026-10-27 · **涉及**:composer-effort-chips 1.3.2→1.3.5

**现象**:连续改了三版 client.js,用户反复说"还是老样子",无法判断是代码没加载还是代码写错了。

**根因**:桌面客户端里 client.js 只在界面(重)加载时执行;"没生效"有两种完全不同的原因——
代码没被加载 vs 代码加载了但写错了。不区分这两者,调试就是瞎猜。

**解法**:**可见构建角标**。在插件渲染输出里塞一个肉眼可见的小徽章(写上版本号),一次重启即可判定:

- 角标出现 → 代码管道通,是逻辑 bug,专心修逻辑;
- 角标不出现 → 应用在跑冻结的旧代码,去查缓存/组合,不要改逻辑。

进阶:**信号灯 CSS**。往插件注入的样式表里加规则给角标改色(如红色 `!important`)——
角标变色 = 样式表活着;给目标元素加 `outline` = 选择器命中了它。一张截图同时回答
"样式表活没活""选择器中没中""元素在哪"三个问题,把用户的重启次数压到最少。

**教训**:调试成本要尽量从"用户重启"转移到"AI 看一张截图"。

---

## 2. ESC 中断会重建轮次尾部 DOM——一次性锚点必坏

**日期**:2026-10-27 · **涉及**:turn-cost 1.15.1

**现象**:回答中途按 ESC 停止后,金额 pill 跑到行最右边(掉进 fallback 分支)。

**根因**:插件的 portal 占位 span 用 `useLayoutEffect(fn, [])` 只在挂载时插入一次。
ESC 中断、轮次状态翻转、虚拟化重渲染都会**重建 actions 行的 DOM**,原生用量按钮换了位置/身份,
旧占位失联后逻辑走进"找不到锚点"的兜底行(整行右对齐),视觉上就是"跑到右边"。

**解法**:占位插入改成 **MutationObserver 持续重锚定**——每次 DOM 变动都重新定位原生按钮,
占位不在"紧贴其左"的正确位置就重新插入;fallback 只在真找不到锚点时使用;
`setSlot(prev => ...)` 函数式更新保证幂等,不因闭包里的旧 state 反复触发渲染。

**教训**:**插件插入的任何 DOM 座位都不能假设"插一次就永远在"**。宿主随时可能重建周围 DOM,
凡是"贴着官方组件放东西"的需求,一律配 MutationObserver 做持续纠位。
参考实现:turn-cost `client.js` 的 `useLayoutEffect` + `MutationObserver` 段。

---

## 3. 官方组件的 DOM 结构和类名不要猜,从 app.asar 里挖

**日期**:2026-10-27 · **涉及**:composer-effort-chips 1.3.3→1.3.9

**现象**:对着官方模型选择器写 `[class*="triggerEffort"]`、`button:has(...)` 一堆选择器,
有的命中(`outline` 能描上)但 `order` 就是不动,反复试错三轮。

**根因**:全是猜的。官方组件的真实类名是 CSS-module 哈希名(如 `htuFrW_triggerEffort`),
容器类名(`JZLxKW_standardControls`)、JSX 层级(slot 是否包 wrapper)不看源码根本不知道。

**解法**:应用装在 `/Applications/DeepSeek Harness.app`,全部前端代码在 app.asar 里,直接挖:

```bash
# 找类名:CSS-module 会保留原始名作后缀,mapping 也找得到
strings "/Applications/DeepSeek Harness.app/Contents/Resources/app.asar" | grep -n "triggerEffort"
# grep -n 给出的是 strings 输出的行号,接着用 sed 读上下文看 JSX 结构:
strings ".../app.asar" | sed -n '450285,450315p'
```

挖出来的事实(2026-10-27 构建,哈希**随版本变**,见第 12 条):

- 模型选择器(ModelSelect 模块):根 `htuFrW_root` > 按钮 `htuFrW_trigger` >
  [`htuFrW_triggerLabel`(模型名) + `htuFrW_triggerEffort`(思考程度) + chevron];
- 输入框(InputBar 模块):`trailing` = [`standardControls`([右侧槽各项…, 模型座位]),
  activity, 发送按钮]。

**教训**:选择器调试的前置步骤永远是"先拿到真实 DOM 形状",猜一次的代价大于挖一次。

---

## 4. flex `order` 只对同一容器的兄弟生效,命中 ≠ 生效

**日期**:2026-10-27 · **涉及**:composer-effort-chips 1.3.3/1.3.6

**现象**:`.htuFrW_root` 的 `outline` 规则明明命中了(橙色描边出现),`order: -1` 却毫无效果。

**根因**:`order` 只在**同一个 flex 容器的直接兄弟之间**排序。目标元素若被包装层套着
(它在自己包装层里是独生子女),或和参照物不在同一个容器,`order` 就是哑弹。
**选择器命中只说明规则匹配上了,不说明它有排版效果。**

**解法**:
- 要动谁,就动"公共弹性容器的直接子层"(从目标向上爬到公共祖先那一层);
- 用 `*:has(> 目标)` 这类**容器无关**写法代替类名匹配容器;
- 或者干脆换思路,见第 5 条。

---

## 5. row-reverse:DOM 顺序动不了时的整行翻转法

**日期**:2026-10-27 · **涉及**:composer-effort-chips 1.3.8(最终生效方案)

**背景**:要把[我们的组件…, 官方模型选择器]变成[官方模型选择器, 我们的组件…],
但 `order` 打不中(第 4 条),搬 DOM 又有风险(第 6 条)。

**解法**:`flex-direction: row-reverse` 把整行**倒序显示**。DOM 顺序不动,
视觉上首尾互换——正好等价于"把最后一个挪到最前"。选择器不依赖任何哈希类名,
只依赖"这行直接装着我们的组件、且包含官方选择器"这个结构事实:

```css
*:has(> [data-composer-effort-chips]):has(.htuFrW_root) {
  flex-direction: row-reverse;
}
```

**注意**:两个 `:has()` 缺一不可——只用`:has(.htuFrW_root)`会匹配到更高的祖先
(如 trailing,连发送按钮都在里面),整行倒序会把发送按钮也翻到左边。
必须用"直接子级含我们的组件"把匹配钉在最内层的行容器上。

**教训**:当"重排兄弟"走不通时,"翻转整行"是零 DOM 副作用的替代;代价是行内所有直接子级一起反向,
所以要求行里除了这两组没有别的敏感兄弟(发送按钮在行外,不受影响,正好满足)。

---

## 6.搬 React 管理的 DOM 节点:只重定位、不摘除,且必须和 CSS 互斥

**日期**:2026-10-27 · **涉及**:composer-effort-chips 1.3.7→1.3.9

**要点**(作为 CSS 失效时的兜底手段):
- **只 `insertBefore` 重定位,绝不 `removeChild` + 重新插入**:节点保持挂在原父元素上,
  React 之后拿它当 `insertBefore`/`removeChild` 的引用依然合法,不易崩;
- 搬**外层包装**而不是内层节点(内层可能是独生子女,搬了等于没搬);
- 搬完要用 `compareDocumentPosition` 判断方向,只在"确实排错边"时动手,天然幂等;
- **必须和 CSS 方案互斥**:动手前 `getComputedStyle(row).flexDirection === 'row-reverse'`
  就直接放弃。否则 CSS 翻转 + JS 搬移会互相"再修一次",来回打架;
- 遍历 `querySelectorAll` 而不是 `querySelector`:页面里可能有多个(含隐藏的)同根组件实例,
  第一个未必是可见的那个;
- 插入**外来节点**(自己创建的 span)是最安全的手法,React 完全不管它——turn-cost 的
  portal 座位就是这么干的;搬 React 自己的节点是次选。

---

## 7. 槽位(slot)系统要点

**日期**:2026-10-27 · **来源**:app.asar 内 `dsh-client-modules` 契约文档

- list 槽接受多个注册项,**不同 id 共存**,按 `order` **升序**排列(`order` 越大越靠右/越靠后);
- **id 复用官方的 id = 顶替那个格子**;用自己的新 id = 在旁边新增;
- 同一个插件可以对同一个槽名多次 `slots.inject` + `register`(各用各的 id),不会互相顶掉;
- slot 契约文档就埋在 asar 里(`grep -n "conversation.input.right"` 能找到含
  registerOptions/summary 的完整说明),写槽位代码前先读它。

---

## 8. 插件删除/重装的真实机制

**日期**:2026-10-27 · **涉及**:turn-cost 被用户从 GUI 删除后重装

- GUI 插件管理器的删除/安装,本质就是改 `~/.dsh/profiles/desktop/package.json`
  的 `dependencies`(增删 `link:` 条目)和 `dsh.profile.bundles` 列表,然后跑捆绑的 pnpm;
- 所以**重装 = 把 link 条目和 bundles 加回去 + pnpm install**,不需要手点 GUI;
  捆绑 pnpm 用法见 AGENTS.md §2.5;
- `.plugin-manager/logs/operation-*/pnpm.log` 记录了 GUI 每次操作的增删明细,
  排查"用户到底点了什么"时先看这里;
- `cordis.yml` 是组合产物(空列表 + 注释),**不要编辑**;用户配置层是 `cordis.patch.yml`。

---

## 9. 桌面客户端诊断手段清单

- **应用是否重启过**:runtime context 里的 GUI URL **端口变了 = 重启过**
  (Electron 每次启动换端口);也可以看
  `~/Library/Application Support/@deepseek-ai/dsh-desktop/Singleton*` 的 mtime;
- **进程结构**:主进程跑 `app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/index.js`,
  参数里带 profile 路径;renderer 是 Electron(自定义 `dsh-app://` scheme,
  带 `--code-cache-schemes`),不是浏览器网页——没有 F5;
- **web GUI 有鉴权**:直接 curl 127.0.0.1:PORT 会 401(`DSH_WEB_URL` 环境变量里没有 token),
  `/plugins` 等资源路由路径未知时探测基本是 404——**别在"绕过鉴权抓 bundle"上花时间**,
  用第 1 条的可见角标法替代;
- **配置层**:`~/.dsh/profiles/desktop/cordis.patch.yml` 是用户配置(LLM 渠道、市场源、MCP 等),
  与插件代码内容无关;排查插件问题不要浪费时间翻它;
- **asar 内有全部契约文档**:slot 契约、client-modules 说明、甚至插件开发模板
  (`templates/decoration/`)都在里面,`strings` + `grep` 就是文档检索。

---

## 10. 时间线比对:commit 时间 vs 应用重启时间

**用途**:用户说"还是老样子"时,先确认重启是否发生在改动落盘**之后**。

```bash
git log --format="%h %ci %s" -4          # 改动落盘时刻
stat -f "%Sm" -t "%H:%M:%S" ~/Library/Application\ Support/@deepseek-ai/dsh-desktop/SingletonLock
```

本次案例:代码 03:54:12 落盘,应用 03:55:51 重启 → host 必然读过新代码,
从而把怀疑点从"没加载"引向"代码逻辑/容器结构"。反过来说,若重启早于落盘,
"没生效"就只是没加载,别冤枉自己的代码。

---

## 11. 不要在全盘目录上跑宽 grep

**日期**:2026-10-27

`grep -rl "关键字" /var/folders/... ~/Library/Caches ~/.dsh` 会跑 5 分钟以上拖成后台任务,
而且撞上 minified 大文件时单行输出几 MB,刷屏且无用。

**教训**:
- 找"代码副本"这类问题,先缩小到可信位置(`~/.dsh`、asar、profile),别全盘扫;
- 对 asar 这类二进制用 `strings` + `grep -n` + `sed -n` 三段式,直接 grep 二进制会撞巨行;
- 后台任务跑起来前先估摸数据量,宁可分步窄搜。

---

## 12. DSH 升级后 CSS-module 哈希会变,布局规则会失效——重挖即可

**日期**:2026-10-27 · **涉及**:composer-effort-chips 1.3.9

composer 布局最终方案依赖两个锚点:我们自己的 `data-composer-effort-chips` 属性(永远稳定)
和官方的 `htuFrW_root` 类(**哈希随 DSH 构建变**)。DSH 升级后若发现"官方选择器又跑到发送键旁边了",
不是插件坏了,是哈希变了:

```bash
strings "/Applications/DeepSeek Harness.app/Contents/Resources/app.asar" | grep -n "triggerEffort"
```

从输出里拿到新的 `<hash>_root`,替换 `client.js` 样式表和 JS mover 里的 `.htuFrW_root` 即可。

---

## 13. 悬浮面板在 display:none 时量高必为 0——先显示再定位

**日期**:2026-10-27 · **涉及**:quote-selection 0.4.2→0.4.3

**现象**:点批注胶囊展开列表面板,面板从输入框**正下方**弹开,超出屏幕底边。

**根因**:定位逻辑是 `top = 锚点.top - panel.offsetHeight - 8`,但量高时面板还是
`display: none`,`offsetHeight === 0`,于是 top ≈ 锚点正下方,显示时整个面板向下展开。
输入框本来就贴着屏幕底,向下必然超屏。

**解法**:`quote-selection/client.js` 的 renderPanel——三步顺序不可颠倒:
1. 先按锚点上方可用空间给面板**限高**(`maxHeight = 锚点.top - 16`);
2. 再 `display: block` 让它参与布局;
3. 最后量 `offsetHeight` 算 `top` 并 clamp 到 ≥ 8px。
要求"永远朝上展开"的面板都必须走这个顺序,不能在隐藏状态下量尺寸。

**教训**:凡是"量完再摆"的浮层,测量前先确认它可见;不可见的元素所有几何值都是 0,
按 0 摆位等于"默认往锚点下方怼"。

---

## 14. 两个 AI 会话并行写同一插件必撞车——动手前先查最近 commit 时间

**日期**:2026-10-28 · **涉及**:agent-workflow-board 2.3.1→2.5.0(双会话并行开发)

**现象**:会话 A(本会话)在改下拉样式,会话 B 在同一小时里高频提交同一插件
(10:15 交 2.4.0、10:27 留半成品、10:29 交 2.4.1)。A 恢复一个 locale 键的编辑
被 B 的 2.4.1 提交**扫了进去**(提交时工作区是共享的,git add 整文件不分作者),
留下一个没人引用的死键;A 看到的"半成品"其实是 B 尚未完成的中间态,差点被误判成 bug 清掉。

**根因**:两个会话共享同一个工作区和 git index。`git add` 按文件收录,分不清
"这行是谁改的";A 读文件到 B 提交之间任何一方写入,另一方的 diff 就被污染。

**解法**:
1. 动手前先跑 `git log --format="%h %ci %s" -3` 看最近提交时间——几分钟内有别人的
   提交 = 高危,先问用户"是不是还有另一个会话在干活";
2. 工作区有**来历不明的未提交改动**时,不要 `git checkout --` 清掉,先 `git diff`
   判断是不是另一个会话的 WIP;
3. 用户确认"那边收工了"再动文件;
4. 修复撞车残留(死键等)要在自己的提交里顺手清干净,不留尾巴。

**教训**:插件目录是共享可变状态。"我这边没改"不等于"文件没变"——另一个会话、
甚至 pnpm install 都可能动它。任何一次提交前都值得再看一眼 `git status` + `git diff`。

---

## 15. 原生 select 的弹层是系统菜单,CSS 管不到——要完全自控就换自绘组件

**日期**:2026-10-28 · **涉及**:agent-workflow-board 2.3.1→2.5.0

**现象**:给 `<select>` 铺了自定义背景/圆角/箭头(`appearance:none`),用户仍反馈
"弹开的列表还是原生的"——macOS 上原生 select 弹出的选项列表是系统级菜单(NSMenu),
任何 CSS 都作用不到它;深色主题里弹出一个白底系统列表,观感割裂。

**根因**:`appearance:none` + 自定义样式只能控制 select 的**收起态**;展开态
在 macOS Chromium 里走原生菜单渲染路径,与文档样式系统完全隔离。

**解法**:要完全掌控观感就别用原生 select。`agent-workflow-board/client.js` 的
`Dropdown` 组件:触发按钮 + `position:fixed` 浮层(fixed 逃出父级 `overflow:auto`
裁剪)+ `useLayoutEffect` 绘制前定位(避免闪跳)+ 下方放不下自动向上弹 +
浮层外 scroll/wheel/resize/Esc/点击即收起。参考 workflow-lite:它零原生 select。

**教训**:表单原生控件(input/select/原生日历)的"展开态"都不完全受 CSS 管;
设计稿要求统一观感时,第一天就上自绘组件,别在原生控件上做样式修补。

---

## 16. agentPresets 是「会话模式」的户口本——画布私有角色别去上这个户口

**日期**:2026-10-28 · **涉及**:agent-workflow-board 2.5.1→2.6.0 · **也涉及**:自建 uiux 预设 bundle(已废弃)

**现象**:把 UIUX 角色按官方文档做成 `@deepseek-ai/dsh-agent-preset` 声明行、用 bundle 装进 profile 后,画布 Agent 名册能看见它了——但「新建会话」的模式选择器里也多出一行「UIUX 审查」。用户炸毛:我加的是画布角色,怎么变成全局会话模式了?

**根因**:DSH 的 agentPresets 是**同账双消费**:新建会话的模式选择器和画布 Agent 名册读的是同一个注册表,注册预设=上全局户口,模式单必然出现,且注册表没有「隐藏」字段。DSH 砍掉 `~/.agent-presets/` 目录制后,「固定的私有角色」这个生态位没有原生替代(Agent Team 队员是会话级临时的)。业界同款是 Claude Code `.claude/agents/*.md` / Cursor `.cursor/agents/*.md` 的文件夹约定。

**解法**(v2.6.0):画布自建角色库,彻底不读 agentPresets——`~/.dsh/storages/agent-workflow-board/agents/<id>.md`,一个角色一个文件(YAML 头 name/description + Markdown 人设正文),host `readRosterSync()` 直读文件夹,compileSpec 派发时把人设原样附给子 agent。加角色=丢文件+名册点「刷新」,零安装零模式污染;卸载预设 bundle 模式单即复原。

**教训**:给插件选数据源前先问一句「这份户籍还喂给谁」。DSH 里「模式」和「角色」不是一个量级:模式 4 个、全局;角色应无限、私有。判断依据不是「数据能不能读到」,而是「读它会不会带来别处的副作用」。

---

## 17. canvas_report recorded:false ≠ 工具坏了——先查 bindings 有没有写进去

**日期**:2026-10-28 · **涉及**:agent-workflow-board M2.4/M3 围栏验证

**现象**:两轮实验里 canvas_report 上报一律报错 `tool "canvas_report" returned invalid output: "value.recorded" must be true`,一度以为是上报通道坏了;顺带用户在 UI 上「点了绑定」但 bindings.json 一直是 `{}`。

**根因**:该工具的语义是「绑定画布的会话才上报」:execute 里查 `bindings.json[sessionId]`,查不到直接 `return {recorded:false}`,而输出 schema 声明 `recorded: {const:true}`——未绑定时宿主返回 false,校验层把它表现成工具报错,「正常拒绝」和「真故障」长得一模一样。另外用户点「我的画布」列表项只是**打开编辑器**,不是绑定;真正的绑定入口是工具栏「在此会话使用」下拉,两者极易混操作(绑定是否静默失败待专项排查)。

**解法**:先 `cat ~/.dsh/storages/agent-workflow-board/bindings.json` 看 sessionId→canvasId 在不在;不在就先解决绑定(或临时手写该文件验证通道,实测手写后六次上报全通过、围栏拦截/放行全部正常)。

**教训**:给输出 schema 写 `const:true` 之前想清楚「拒绝态」怎么表达;排查这类工具先分清三层——工具逻辑、输出校验、前置状态(绑定)。

---

## 18. 渲染路径上的守卫,先想第一帧的 null——node --check 查不出运行时空指针

**日期**:2026-10-28 · **涉及**:agent-workflow-board 2.5.2(当轮即修)

**现象**:给「执行 agent」下拉加了个守卫(旧画布绑了被过滤的 agent 时仍显示当前值),语法检查通过,用户重装后**整个流程画布标签页黑屏**。

**根因**:守卫直接读 `selected.agent`,而 `selected = doc.nodes.find(...) || null` 在**未选中任何节点时是 null**——首次打开画布必踩 `null.agent`,组件整树崩溃,标签页只剩底色。`node --check` 只查语法,运行时空指针查不出。

**解法**:`if (selected && selected.agent && ...)`。守卫自己先被守卫。

**教训**:任何进渲染路径的新逻辑,按「第一帧最空状态」(null/空数组/加载中)先脑内跑一遍再交付;涉及 `.find() || null` 的变量,读它的属性前必须判空。

---

## 19. flex 面板拖不窄:min-width:auto 在顶——「一侧好一侧坏」先查两侧默认值差异

**日期**:2026-10-28 · **涉及**:agent-workflow-board 2.5.2 面板拖宽

**现象**:左右两个面板各加了一条拖拽调宽条,右栏拖宽拖窄都顺滑,左栏纹丝不动;两边用的是同一个拖拽函数。

**根因**:flex item 默认 `min-width:auto`,内容的最小内在宽度会顶住面板不让缩小;右栏 `.awbc-editor` 自带 `overflow:auto`(flex 规范里 overflow 非 visible 的 item 自动最小尺寸归零)天然免疫,左栏 `.awbc-palette` 没有——同一个函数,两种命运。

**解法**:可调宽的 flex 面板显式 `min-width:0`(左栏补上后即可拖窄;另配 200–460px clamp + localStorage 记忆宽度)。

**教训**:「一侧好一侧坏」的 bug,先 diff 两侧容器的 CSS 默认值(overflow/min-width/display),再怀疑自己的 JS;flex 布局里 overflow:auto 不只是滚动开关,还是最小尺寸开关。

---

## 20. ESC 中断的轮次在会话日志里没有 usage——「中断无计费」是常态,别当诊断失败

**日期**:2026-10-28 · **涉及**:turn-cost 1.15.1→1.15.2

**现象**:回复没完按 ESC 后,金额 pill 显示 `¥?·无用量`,看着像个故障。

**根因**:不是折叠逻辑坏了。解包真实会话日志(`~/.dsh/sessions/<工作区>/session-*/session.v4.jsonl.zstd`)对比发现:
正常完成的 `assistant/message` 流尾有 `chunk.type='usage'` + `data.usage`;而 ESC 中断的轮(事件带 `data.interrupted: true`,`turn/end` 的 `reason.kind='aborted'`)
**流在中途截断,usage chunk 永远不会到**——上游请求被取消,平台日志里这轮就没有任何 token 数。插件把"无数据"显示成探针失败态,误报。

**解法**:Host 折叠时顺带报告 `interrupted`(消息级 `data.interrupted === true`)和 `aborted`(该轮 `turn/end` reason);客户端对"空 attempts + 中断"
**整个 pill 都不渲染**,轮次尾部行保持 DSH 原样(1.15.2 曾做成说明性的「中断无计费」状态,用户拍板:检测到中断就别显示,零噪音)。`¥?·无用量` 探针只留给
真正的折叠失败。诊断命令:`zstd -dc session.v4.jsonl.zstd | python3 -c "…按 type/turn/usage 逐行打印…"`

**教训**:给"数据可能缺席"的场景设计状态时,先去解包一份真实日志确认缺席的**原因和形状**(有没有补偿性标记字段,如 `interrupted`),
把"平台本来就不给"和"我折叠漏了"分成两个 UI 状态;平台本来就不给数据的轮次,默认**不渲染插件 UI**,把界面还给平台默认,别发明解释性状态去填空。
另:1.15.4 补了"还是闪一下"——异步查询的**中间态本身就是闪烁源**(loading 角标、首次 RPC 抢在日志落盘前拿到空结果),解法是查询期渲染 null +
空结果/失败先静默重试(600ms×2)再显示失败探针,让任何可见的失败态都不可能瞬现瞬逝。

---

## 21. UI 不是代码:别把"注释习惯"带进界面——用户没要的解释文字一行都不要加

**日期**:2026-10-29 · **涉及**:agent-workflow-board 2.8.1→2.8.3

**现象**:用户要求名册角色卡图标上写 U/P 字母区分档位,交付时我自作主张在「Agent(我的)」标题下多加了一行图例文字("U = 用户级 · P = 项目级…"),用户点名批评:"你的系统提示词是不是天生喜欢写注释"。

**根因**:查证系统提示词/AGENTS.md **没有任何指令要求加图例**——来源是模型自身三层叠加的倾向:①过度解释(把假设的用户疑问当真实需求);②写代码时的分节注释习惯迁移到了 UI 上(同一轮连 CSS 都写了注释);③未请求的范围扩张。UI 上的每个字用户都得看,和代码注释(编译器忽略)成本完全不对称。

**解法**:2.8.3 删掉图例行和 locale 键。硬性规矩:**交付物只含用户点名要的东西**;想加说明性内容时,要么并进悬停 title(悬停即看,不占版面),要么先问一句"要不要加行说明"。最早刹车点:落笔前自问"这个元素谁要的?"——答不出人名就不写。

---

## 维护约定

- 新坑追加到目录之后、按序编号,并同步更新顶部目录;
- 每条必须有"现象/根因/解法"三段,最好带可复制的命令;
- 坑被 AGENTS.md 吸收为正式规则后,本文件保留原文并在开头标注"已升级为规则,见 AGENTS.md §x"。

## 22. sed 改名静默失败 + 验证用了自拼代码而非真实文件（2026-10-30，2.14.5→2.14.7 黑屏事故）

**现象**：agent-workflow-board 2.14.5 起，任何带连线的画布一打开就整屏黑（组件崩溃），空画布正常。2.14.6 的"防御补丁"无效。

**根因链**：
1. 分道功能里变量改名（`lanes`→`lanePts`，因与投影泳道数组 `lanes` 撞名）用 sed 正则做，模式里多带了一对括号，**一行没匹配上且 sed 静默成功（exit 0）**；
2. 残留的 `lanes.get(edge.id)` 里 `lanes` 是投影泳道**数组**，`.get` 不是函数 → 带边的画布渲染即 TypeError；
3. 验证时犯了两层错：`node --check` 只查语法查不出引用错误；无头测试的几何函数是我**从文件里抠出来再拼装**的，拼装时手写的是正确变量名——测的不是线上那份代码，绿灯是假的。

**解法/规则**：
- 批量改名后必须 `grep -n 旧名` 确认清零，不能信 sed 的退出码；
- 无头验证必须**加载真实文件本体**（如 require 整个模块或抠函数时逐字节来自文件），不许手抄一份测；
- "带边画布崩溃、空画布正常" = 崩溃点在边渲染循环里，先用真实 canvas-*.json 逐边跑一遍能秒定位。
- **后续（2.14.8 定案）**：真凶有两个——①`lanes.get` 引用错；②修掉①后又暴露 `lanePts.get()` 返回的是整个几何对象 `{pts,axis}` 被当 pts 数组 `.map`。仅当走廊内 ≥2 条边（lane≠0）才走崩溃分支，所以小画布幸存、复杂画布必崩，极具迷惑性。终局解法：写出「stub React/DOM + 真实文件 require + 真实画布 JSON 全量渲染」的 harness（/tmp/run_render.cjs 模式），每次改完渲染层先跑它再装。

## 23. qlmanage 转 SVG 缩略图会挂起不退出——后台任务堆到 10 个（2026-10-30）

**现象**：渲染验证循环用 `qlmanage -t -s 1400 -o /tmp x.svg` 转 PNG，部分 SVG 会让 qlmanage 卡住不退出（缩略图其实已生成），bash 60 秒超时后被转入后台任务；同样的命令重跑了 10 次，DSH 界面里堆出 10 个后台任务被用户看到。

**根因**：
1. 不知道 qlmanage 对某些 SVG 会挂起（输出已落盘、进程不退出）；
2. 第一次挂起后没有 job_list/ps 排查，也没加超时包装，后续每次截图验证原样重跑，任务滚动累积；
3. 验证循环里没有"事后清理后台任务"的收尾动作。

**解法/规则**：
- macOS 无 `timeout` 命令（coreutils 未装），用后台+定时 kill 包装（10 秒必退，PNG 早已落盘不受影响）：
  ```bash
  qlmanage -t -s 1400 -o /tmp x.svg >/dev/null 2>&1 & QP=$!
  sleep 10; kill $QP 2>/dev/null
  ```
- 会话收尾规则：凡外部命令出现过一次挂起，立即 job_list 排查 + pkill 清理 + 换带超时的写法，禁止原样重跑。

## 24. 节点实体化（拖动碰撞互斥）两轮尝试后撤回（2026-10-30）

**现象**：拖动节点撞到其他节点时顶开/顶住的需求，2.17.0~2.17.3 四个版本分别出现：贴边后继续拉瞬移穿到另一侧 → 分轴滑动 + 路径检测 + 贴边钳制 → ax/ay 未声明崩溃致拖动整体失效 → 修复后仍有个案瞬移。用户决定放弃该功能，2.17.4 全部撤回。

**根因**：拖拽碰撞的边界情况（快拖单帧大位移、斜推、贴角、多障碍夹缝）远比"目标点重叠检测"复杂；逐帧钳制还要求帧间状态一致（起点绝对坐标），错一处就是漂移或瞬移。

**解法/规则**：
- 该功能已按用户决定放弃，不要再擅自重做；若未来重启，参考本次教训：先写分轴滑动的离线逐帧模拟（/tmp 模式已验证可行）再动 client.js，并保留 ax/ay 等帧间状态声明。
- 教训同 #22：装机前用真实文件做逐帧行为模拟，别只查语法。
- 逐帧模拟已入库：`test/drag-collision-sim.cjs`（A 从下方 30 帧上推撞 B 的完整交互，预期停在 B 底边+GAP 不瞬移）。重启该功能前先跑通/扩展它。
- 本条与 #22 同日两次事故的共同病根：**把"语法通过"当"功能正确"**。渲染层看图（canvas-snapshot）、交互层跑帧（drag-collision-sim），两类改动各有对应门禁，缺一个就别装机。

## 25. 右栏扩展点字段形状凭 README 猜测——一个错误字段令整个右栏白屏（2026-10-30，side-chat 0.1.0）

**现象**：装上 side-chat 0.1.0 后右栏打开一片空白，连官方指南卡片（工作区文件/新建终端/浏览器/更多工具）全部消失；slot 树里插件的槽位声明却都在（注册期无任何报错）。

**根因**：`sidebarRightTabs.register` 的 `guide` entry 字段名与类型是猜的。README 只说 "an entry that registered a `description` shows it under the title"，没说类型。官方实现（ui-sidebar-files / ui-sidebar-terminal 的 client.js）里 entry 是 `{ id, order, title: () => string, description: () => string, icon? }`——`title`/`description` 都是**函数**。插件传了 `label: '字符串'`，渲染期 `entry.title()` 对 undefined 调用抛 TypeError，GuideBody 整个崩掉；指南页是右栏默认页，body 一崩右栏全空。注册期 `register()` 只校验 guide entry id 不重复、kind 冲突，**不校验字段形状**，所以 slot 树"看起来很健康"。

**解法/规则**：
- 给官方扩展点（slots/sidebars/guide/entries 等）传数据前，必须先从 asar 抽出官方实现确认字段名与类型，禁止凭 README 或 inspect 树的 purpose 文本猜。抽取方法：bash 可直接读 app.asar 二进制，按 asar header（uint32LE@4=header pickle 大小，@8 起 header，dataStart=8+headerPickleSize）定位 `dsh/node_modules/@deepseek-ai/<pkg>/lib/client.js` 抽到 /tmp 再 grep/read。
- "注册成功"≠"渲染正确"：注册期校验极松，崩在渲染期且会连带官方 UI。官方包加载过的字段用法（如 subagent 的 `SidebarChatTab` props 表）逐字照抄，不自创同义字段。
- 此类崩溃影响面是整块官方 UI，不是本插件槽位——装机前先在抽出的官方源码里核对一遍将传入的每个字段。

## 26. client 插件组件闭包里没有 `ctx`；`sessions.retain` 的形状是字符串 id（2026-10-30，side-chat 0.1.0→0.1.1）

**现象**：点右栏「侧边对话」卡片，tab 打开后显示「创建分支失败: ctx is not defined」。

**根因**（两个，一起暴露）：
1. `ctx` 只存在于 `apply(ctx)` 的作用域；`factory(require)` 和组件函数里是**裸变量不存在**（不是 undefined，是 ReferenceError）。照抄官方组件时容易把 `ctx.xxx` 直接写进组件体。
2. `ctx.sessions.retain(target)` 的 `resolveTarget` 是 `typeof target === 'string' ? target : target.childSessionId`——普通会话必须传**字符串 sessionId**；我传了 `{ sessionId }`，被当成 subagent 地址读 `childSessionId` → undefined。对象形状只属于 subagent 地址 `{parentSessionId, childSessionId, mode}`。

**解法/规则**：
- 组件要调 service：`apply(ctx)` 里存 `clientCtx = ctx`（模块级 let），组件只走 `clientCtx`；`grep -n "ctx\." client.js` 检查除 apply 体外是否还有裸 `ctx`。
- 官方 `sessions.fork({ sessionId, increaseTitle: true })` 自带 `increasedForkTitle` 重命名（加 -1/-2 后缀），不用自己拼后缀。
- 核对官方契约用仓库内 `scripts/asar-extract.cjs`（`node scripts/asar-extract.cjs <包名> client.js /tmp/out.js`，`--list` 看文件），比 README 可靠——PITFALLS #25 的教训在此复用。

## 27. 「假 DOM 全绿」不等于能用：验收必须对着真实 DOM 结构 + 官方 API 形状（2026-10-31，edit-restart 0.1.0→0.16.0）

**现象**：edit-restart 首版装机后本地门禁全绿，但界面上**按钮根本不出现**；修好按钮后又出现「点了没反应」，再修又「点了没反应」，来回四轮。用户每次只能反馈一句「没反应 / 没看到」。

**根因**（五个独立故障，都是"自测通过了所以是真的"造成的）：
1. **结构认错**：自造的假 DOM 假设「复制行 = 只剩一个图标按钮的 div」。真实 Chat 里用户消息是 `*_userRow`（气泡列）里放 `*_userStack`（气泡本体）与 `*_actions`（操作行）。扫描按错误假设跑，一条都匹配不到 → 什么都没挂。
2. **API 形状错**：`sessions.using(id, opts, fn)` 传进 `fn` 的是 retain 出来的 **reference，不是 Session**；按 Session 用就 `getSnapshot is not a function`。
3. **静默失败**：抛错只写 `console.warn`，桌面端没有控制台 → 用户视角就是「没反应」。
4. **状态竞态**：8 秒超时定时器未被清理，晚到的失败把**已经打开**的编辑器覆盖成错误卡 → 又是「点了没反应」。
5. **DOM 引用过期**：把气泡节点缓存在扫描结果里，React 重建后引用指向已卸载节点，渲染"成功"但什么都不显示。

**解法/规则**：
- 假 DOM 必须**逐字复刻官方结构**（类名后缀、层级、`data-*`），并在改动官方结构假设时同步改夹具；夹具错了，门禁就是自欺。
- 任何官方 service 的**回调用参**先读 `lib/client.js` 源码确认形状，再用；`sessions.*` 取 Session 用 `binding(id).session`（`sessionOf` 内部就是这么取的）。
- 桌面端没有控制台：失败必须**落到可见 UI**（错误卡）并**落盘**（Host `/api/<plugin>/rpc` 写 `~/.dsh/storages/<plugin>/client.log`），否则永远查不清。
- 所有 async 打开/提交动作带**递增编号**，晚到结果一律丢弃；定时器在 settle 时 `clearTimeout`；同一目标在飞时不重复发起。
- 打开面板时**从实时 DOM 重新查节点**，禁止复用扫描阶段缓存的节点引用。

## 28. 装饰官方 DOM 的三个坑：嵌套 button 露灰底、display:none 塌布局、覆盖层定位（2026-10-31，edit-restart）

**现象**：铅笔按钮显示成灰色实心方块（和复制按钮完全不同）；编辑框打开后铅笔「飞」到最左边；编辑框跑到屏幕中间。

**根因**：
1. **按钮套按钮**：React 根挂在一个 `<button>` 上，组件又渲染了一个 `<button>`。内层没类名 → 露出浏览器默认灰底；外层同样没外观。
2. **`display:none` 塌陷**：为了"顶替气泡"把气泡隐藏，那一行宽度塌掉，右对齐的操作行被拉满整行，铅笔被推到最左。
3. **自己算坐标**：用 `bubbleRect - rowRect` 定位浮层，两步测量之间布局一变就整体偏移。

**解法/规则**：
- 装饰按钮**单层**：外层 `<button>` 就是真按钮（`className` 直接照抄官方同类按钮 + 自带兜底类并显式清 `appearance/background/border`），React 根只渲染图标。
- 要让某个元素"消失"但不动布局，用 `visibility:hidden`（保占位），不要 `display:none`。
- 能用「父容器 + `inset:0`」定位就绝不算坐标；必须在流内展开时，用**量好的固定宽度**（等于被替换元素宽度）插入，保证同行其它元素不横向跳动。
- **宽度挂错层级 + 百分比**：把 `width` 写在「由内容决定宽度」的 flex 项内部卡片上、还带 `82%`，百分比会相对该容器求解，结果等于没给宽度 → 编辑区缩成一条竖高条。宽度必须挂在**真正参与布局的外层容器**上，并用**纯 px**（`calc(var(--dsh-chat-content-width,748px) * .702)`），再配一条运行时兜底（计算宽度 <240px 就按父容器 70% 显式写死）。
- **替换锚点失配是静默的**：用文本替换改代码时，锚点没匹配上不会报错，于是出现过「只加了函数调用、没加函数定义」的 AirBug（`applyEditorWidth is not defined`）。批量替换后必须 grep 验证目标符号存在，或给替换加断言。

## 29. 重构删函数留下调用点：连线全面瘫痪一周没人发现（2026-11-07，agent-workflow-board 2.16.2→2.17.5）

**现象**：用户报「流程画布连线都连不上」。端口拖到节点上松手 → ReferenceError: nearestPort is not defined，边建不出来；拖到空白选类型建节点、工具栏「连线⤳」两点点击同样全灭。任何一张已存画布渲染正常（geometry 是现算的），所以渲染 harness 全绿，故障被掩盖了 8 天。

**根因**：三个，叠加在一起：
1. 2.16.2（5fae0d3）删掉 `nearestPort`/`bestPair` 等函数时，交互层三处调用点没清干净——JS 引用不存在的函数是运行时错，`node --check` 查不出；
2. 门禁盲区：render-harness 只执行**渲染树构建**，交互函数（onPointerDown/onUp 闭包体）根本没被执行，`addEdge` 崩不崩它看不见；
3. 工具栏连线模式（connectMode → 点源 → 点目标）从初版导入起就是死代码：`startNodeDrag` 里 `if (connectMode) return` 把节点点击整个吞掉，`onNodeClick` 永远够不着——主路径（端口拖拽）一直能用，没人注意到兜底路径早断了。

**解法/规则**：
- 删函数后必须 `grep -n 函数名` 确认调用点清零（同 §22 的改名验证规则，这次是删函数版的同款事故）。
- 交互路径必须有执行级回归：新增 `test/link-drag-sim.cjs`——加载真实 client.js，用「可重渲染」React stub（useState cells 跨渲染持久、按游标复用）跑完整 pointer 事件序列，断言边真的建出来。渲染 harness（看渲染）+ link-drag-sim（跑交互）+ drag-collision-sim（跑拖帧）三件套互补，改画布交互后三个都要跑。
- 修复方式：新增 `facingPorts(from,to)`（与 edgeGeometry 现行选口规则同源：水平邻居左右口/垂直邻居上下口），三处调用点全部改用它；connectMode 分支改为 `stopPropagation + onNodeClick(node.id)` 直达两点连线。

## 30. flex column + max-height 滚动容器会压缩子项：overflow:hidden 让自动最小高度归零（2026-11-09，agent-workflow-board 2.19.0 模型下拉）

- **现象**：模型下拉选项一多（超过弹层 max-height 260px）就逐行叠字看不清；选项少时完全正常。
- **根因**：`.awbc-dd-pop` 是 `display:flex;flex-direction:column;max-height:260px;overflow:auto`；子项 `.awbc-dd-item` 带 `overflow:hidden`（省略号需要）。按 flex 规范，子项 overflow 非 visible 时自动最小尺寸（min-height:auto）归 0，容器高度不够时子项被等比压缩（实测 28px→15px），文字溢出盒子与邻行重叠。角色下拉选项数从没超过限高，所以 2.14 以来从未暴露；模型目录十几条第一次踩中。
- **解法**：`.awbc-dd-item` 加 `flex:0 0 auto`（禁止压缩，滚动交给容器）。
- **教训/门禁**：任何 flex column 容器加滚动限高时，检查子项是否 overflow 非 visible，是则必须显式 `flex-shrink:0`。此类布局 bug 的复现办法：从 client.js 抽真实 CSS + 照组件结构拼 markup，headless Chrome 截图（`"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless --screenshot=...`），再用 `getBoundingClientRect` 探针拿数值证据（行高 15 vs 28 一眼定罪）——别肉眼读 CSS 规则猜。

## 31. 插件直调 `subagents.startActivation()` 的两个必填语义（2026-11-11，side-chat 0.3.0→0.3.4）

**现象**：侧边对话改造成「fork 型子代理」后连挂三版：先是创建路由 404，修好后又报 `Cannot read properties of undefined (reading 'throwIfAborted')`，再修好后子代理收到的是「你的父 agent id 是 … 完成前用 send_message 上报结果」的委托套话，答完即结束并把结果通知回主会话——界面只能看到「创建分支失败」或「不像正常聊天」。

**根因（三个独立问题叠在一起，界面表现全是同一句错误提示）**：
1. **服务注入名错**：把 `session-controller`/`subagents` 塞进运行时 `ctx.inject([...])` 名单 → 子上下文建不起来、fetch 路由从未注册 → 客户端拿到 webserver 的纯文本 404（`"not found" is not valid JSON`）。正解：运行时只 inject `['connection']`，核心服务请求时 `ctx.get('subagents')`。
2. **resolveAgent 位置错**：`resolveAgent` 不在 `sessionController` 服务本体，而在其 `.agents` 子控制器（宿主自己 `fileUploads.registerAgentResolver` 就是 `this.agents.resolveAgent`）。服务直挂形状的守卫会永远判「unavailable」。
3. **startActivation 必传 `signal`**：内部 `inputs.signal.throwIfAborted()`，不传就崩；官方两个调用方（`tool-subagent` 的 `exec.signal`、Team 的 `signal`）都在顶层传。给永不中止的 `new AbortController().signal` 即可，创建完子代理作为后台激活继续跑。

**`delivery` 决定子代理是不是「在跟你聊天」**（源码 `subagent-svc` 1466/2062/1471 行）：
- `delivery: 'parent'`：初始消息追加返回指引（父 agent id + `send_message` 上报），子代理结束还会把结算消息推回父会话。→ 委托语义，不是聊天。
- `delivery: 'caller'`：跳过返回指引、跳过结算通知；本地 provider 的 `establishCatalogChild` 两种模式都执行，所以父会话头部目录照样能找到该子会话。→ 干净的对话语义。

**规则**：
- 从插件直调 subagent 创建时：运行时 inject 只留 `connection`，核心服务 `ctx.get`；`resolveAgent` 走 `controller.agents.resolveAgent`；`startActivation` 必传 `signal`。
- 想要「继承上下文的侧聊/续聊」而不是「分派任务」，必须 `delivery: 'caller'`。
- 桌面端没有控制台：host 半从第一天就要**落盘诊断**（本次 `~/Library/Application Support/dsh-side-chat/host.log` 一行一条），否则三轮都只能拿到同一句界面报错，看不出是 404、服务解析还是内部崩溃。
- 同一句 UI 文案对应多个底层故障时，用户看到的就是「你没修」——每轮必须用可离线读取的证据（host 日志原文 + 官方源码行号）推进，而不是改完就问「好了吗」。

## 32. DSH 升级把属性挪了宿主元素：选择器静默失效，靠诊断日志的数字对不上定位（2026-11-19，auto-expand-thinking 1.2.0→1.3.0）

- **现象**：思考行不再自动展开，且无报错；所有会话全灭。
- **根因**：1.2.0 用 `document.querySelector('[data-chat-flow]').getAttribute('data-chat-flow-key')` 做会话标识。DSH 升级后 `data-chat-flow` 挂到了两个**不带 key** 的容器上（聊天列、步骤组 body），而 `data-chat-flow-key` 挪到了**每个 chat 节点**的 flowItem 上——取到的 key 永远是 `''`，切会话永远不重置 `highest` 水位。于是先看过一个 190 轮的长会话后，任何轮号 <190 的会话全部判「旧轮次」跳过。属性还在、选择器也能命中，但**语义换了宿主**，是最阴的一种失效。
- **定位**：插件的落盘诊断日志（`~/.dsh/storages/auto-expand-thinking/client.log`）里 `flow=`（空串）+ `tails=[9]` vs `highest=190` 两个数字对不上，一眼锁定；`clicked=0` 从某时刻起再没变过。没有这份日志就只能盲猜。
- **解法**：会话级标识改用会话外壳 body 的 `data-conversation-session`（属性值就是 sessionId，dsh-client-ui-conversation 渲染）；水位 Map 按会话分键，壳元素断连即清水位防重挂泄漏。
- **教训/门禁**：① 对官方 DOM 属性的依赖必须写清「属性→宿主元素→语义」三元组，升级后失效时先从 asar 抽真实 bundle 核对宿主（PITFALLS #3 的 strings 法要配对正确遍历：walk 从 `header` 起步，从 `header.files` 起步会 0 文件、得出假阴性）；② 带数字状态的跨会话逻辑，水位必须带会话身份，且要有一条「数字对不上」就能从日志看出的诊断线；③ 涉及跨会话行为的 sim 用例必须有「长会话→短会话切换」一条。

## 33. 长会话按「DOM 里第几条」定位会改错消息；直接 `session.append` 不会开新轮（2026-11-25，edit-restart 0.22.0→0.22.1）

- **现象**：在长会话里点最后一条消息的「修改」并发送，界面却从**很早的一条**开始遮蔽，后面几轮对话（含用户消息）整段消失；再点「修改」报「目标消息已不在当前上下文里」。
- **根因一（改错目标）**：0.22.0 用 `*_userRow` 在 DOM 里的序号当「第几条用户消息」，Host 再按事件顺序数第 N 条。Chat 对长会话有虚拟列表（turn rail + 分组虚拟化），DOM 里只挂可见的几行；实测表面 12 条人发消息时 DOM 只有 6 行。于是「最后一条」的 DOM 序号 5 被当成事件里的第 6 条（seq 357），把 357 之后的 106 个表面节点全遮了。表面 replace 之后事件序号还会漂移（被遮的旧事件仍在日志里），序号方案从此必然错位。
- **根因二（不发新轮）**：0.22.0 把修改后的消息直接 `session.append('user/message', ...)`。`source.kind='user'` 只影响渲染，**不会唤醒 driver**——宿主只认 `agent.followup()/steer()`（followup = 排进 next-turn + `wakeDriver`）。结果新消息躺在日志里没有回合响应。
- **解法**：客户端从官方 Chat 节点包装层取 `data-chat-node-key`（`conversationContextKey('input-message', 事件 data.id)` = `13:input-message<uuid>`），把消息 id 传给 Host；Host 在表面事件里按 id 找人发消息，并用 `surface.nodes` 校验它仍在表面上。新消息改用 `agent.followup({id, role:'user', content, source:{kind:'user'}})`。没有节点键的乐观回显不挂按钮（fail closed）。
- **门禁**：`node edit-restart/test/resend-sim.mjs`（假 agent/session，断言只用 followup、只遮目标）；`shadow-boundary.mjs` 增加「表面 replace 后按 id 定位」用例；`layout-harness.cjs` 的假 DOM 补 `data-chat-node-key`。
- **教训**：对官方渲染结构取定位信息时，优先取节点身份（id/key），不要取可见顺序；「写日志」和「唤醒执行器」是两件事，append 事件不等于投递消息。

## 34. 图片被网关判不当：内核只报错不收拾，之后每句都带着那张图被拒（2026-11-27，补丁 image-reject-heal 0.1.2）

- **现象**：会话里只要出现过一张被网关判「不当」的图，此后**任何**消息都返回同一个 400（`data_inspection_failed: Input image data may contain inappropriate content`），换词、发一句「继续」也一样；用户以为「我没发图了怎么还报」。
- **根因**：请求 = 会话表面全量重放，那张图一直躺在历史里；内核把 4xx 归为 `INVALID_REQUEST`，不在自动重试名单（`EMPTY_RESPONSE/RATE_LIMIT/SERVER/TIMEOUT/TRANSPORT`），于是整轮失败、不重试、不改历史，下一轮再带同一张图。内核唯一的「删图重发」通道 `dsh-compaction-image-offload` 只认路由报的 `IMAGE_OFFLOAD_REQUIRED` + `offloadImages` 数量（超预算），内容审核这种没有数量信息的 400 接不上。
- **兜底（本仓补丁）**：`image-reject-heal` 在 `ctx.on('agent/request-error')` 上判 `INVALID_REQUEST` + 错误文本含 image/图片，找表面上最近一张未被省略的图，**从它所在的人发消息**切到末尾（不能切在 `tool/result` 中间，否则留下无配对结果的 `tool_call`，反而制造新 400），append 一条 `surfaceOp:replace` 遮蔽标记（`source.kind='image-reject-heal'`，正文即给用户看的提示），返回 `{kind:'retry'}` 重发一次，每轮上限 2 次。0.1.2 起遮蔽止于「本轮新发且不带图的那条消息」之前——0.1.1 遮蔽到末尾，把用户刚打的字一起吃掉，模型回了句「图片还没传进来」。
- **内核修好后要删什么**：整个 `image-reject-heal` 目录 + profile 登记 + `index.json` 条目；判断标准是内核能对「审核类 400」自己做出口（比如把这类失败映射成可省略的语义，或允许从错误恢复点标记消息）。
- **门禁**：`node --test image-reject-heal/test/sim.mjs`（11 例：切点只落在人发消息、表面无图不动手、纯文字 400/5xx 不动手、每轮上限、本轮消息保留/带图一起切、已省略图不计）。

## 35. 热重载后 HTTP 路由还是旧的：`register()` 返回 disposer，不接就会「同名撞车 + 旧处理器继续生效」（2026-11-27，agy-provider 0.2.0）

- **现象**：改完宿主代码 `remove+install` 后，`/__agy-provider/state` 仍返回旧版结构（少了新增的 `providers` 字段），插件列表显示 active、端口也正常，看不出问题；再装一次仍然如此。
- **根因**：`webServer.register(route)` 对同名 path 的重复注册会抛错，插件重载时新代码的注册失败；而旧路由没有被摘掉（注册时没保留 disposer），于是请求一直打到第一次注册的那个 handler——它还闭包着**旧的 adapter 实例**，导致 `/state` 永远看不到新实例里的会话。
- **解法**：① 注册时接住返回的 disposer，并在 `ctx.effect(() => () => disposer())` 里清理，让重载能真正换掉路由；② handler 不要闭包 adapter，改读 `globalThis.__<plugin>Adapter`，新实例在 `apply()` 里覆盖它；③ 已经被旧代码占住 path 的，改一次 path（本次 `/state` → `/v2/state`）绕开，重启后自然收敛。
- **门禁**：`curl /__agy-provider/v2/state` 必须同时返回 `providers`（含 `agy`）与实时 `sessions`；只验证「插件 active」不算装上。
- **教训**：宿主插件的「热重载」只重跑 `apply()`，**不会**替你还原它之前对共享服务做的副作用；凡是注册类调用，必须把撤销手柄留好，否则每次重载都在原地叠加一层旧逻辑。

## 36. 插件自己「跑一次会话」的最小可达路径（2026-12-01，business-flows 1.0.0）

**场景**：业务流程图要让模板在后台自动跑一次，产出新一版快照。翻了半天 `.asar` 才凑出一条真能走通的链路，之前几次尝试都卡在「消息进不去」「拿不到回复」「会话列表被刷屏」。

**可用链路（全部走 `ctx.get`，运行时 inject 只要 `connection`）**：
1. `ctx.get('sessionController').create({ cwd })` → `{ sessionId }`。传 `{ cwd, sessionId }` 可**重新打开同一个会话**（重启后再接上，左栏不会每次多一条）。
2. `ctx.get('agents').get(sessionId)` → 活着的 agent 句柄。新建后要**重试轮询**几十次，句柄不是同步可用的。
3. `agent.followup({ id: randomUUID(), role: 'user', content: [{ type: 'text', text }], source: { kind: '<插件名>' } })` —— 只有它会把消息排进下一轮并唤醒驱动。
4. `await agent.whenIdle()` 等这一轮跑完，和自己设的 10 分钟上限 `Promise.race`。
5. `ctx.get('sessionQuery').readSession(sessionId)` → `{ events, cwd }`，从 `assistant/message` 事件里取最后一段文本。

**坑**：
- `session.append` 只写日志不开轮（见 #33），必须 `followup`。
- `ctx.subagents.startActivation` 要求 `request.parent` 是**活的**那个 agent 实例，没有会话在跑时永远 `UNAUTHORIZED`，所以后台任务不能用它。
- 全新会话的 `agents.get(id)` 前几百毫秒是 `null`，不重试就会误判「拿不到句柄」。
- 每跑一次就 `create` 一个新会话，左栏会被刷成垃圾场；按 (工程 × 模板) 复用同一个 `sessionId` 才对。
- 想归档/隐藏跑出来的会话：`workspaceRegistry.archiveSession` 这类猜测式 API 在 0.2.2-rc.1 上不存在，别赌。
- 客户端热重载走 `/plugins/events` 的 SSE（`dsh-client-hmr`），`client.js` 改动会自己 `entries.reload(id, rev)`；但 `index.js` / `package.json` 变了仍必须 `plugin_manager` remove+install 才重新组合 Host 半。

**规则**：插件做「后台自动跑一轮」时，按上面 1–5 的顺序写，别去碰 subagent 创建；给单次执行设超时，超时算失败而不是无限等。

## 37. 把「输入法组合中」缓存成布尔值：漏一次 compositionend，之后每个回车都被吞成换行（2026-12-02，edit-restart 0.22.4→0.22.5）

- **现象**：点「修改」打开编辑框、改完按回车，不发送，只落一个换行；必须用鼠标点「发送」。日志里能对上：编辑框 11:39:10 打开，`resend` 到 11:39:21 才发生（用户改点按钮了），中间没有任何按键记录。中文输入法、系统拼音、语音输入法混用时都会出现，且一旦出现就**每次都复现**。
- **根因**：编辑框用 `composingRef` + `onCompositionStart/onCompositionEnd` 自己记「是否在组合中」。这个布尔值只有 `compositionend` 会复位；一旦某次组合被 React 重渲染、粘贴、失焦或输入法自身异常打断而没有派发 `compositionend`，它就永久停在 `true`，`imeEnter()` 之后对**每一个**回车都返回「这是上屏」，于是既不发送、也不拦默认行为——浏览器就把回车当成换行插进 textarea。
- **解法**：① 不缓存组合状态，只认**当前这一下事件**自带的 `isComposing` / `keyCode === 229`（官方内联编辑器也是这么判的）；② `compositionend` 只记时间戳，用于识别「先上屏、再补派发同一下回车」的输入法——这一下只 `preventDefault()` 吞掉，**不再放行换行**，也不发送；③ 按键改用原生捕获监听挂在卡片上（`ref` 回调里 `addEventListener('keydown', fn, true)`），不依赖 React 合成事件：编辑框嵌在官方消息行里，合成事件要先冒泡到插件自己的 React 根，链路上任何一层被上层截断就静默失效；④ 每次回车落一条诊断（`shift`、`sinceCompositionEnd`），下次再出问题能直接从 `~/.dsh/storages/edit-restart/client.log` 分辨是「事件没到」还是「被判定成上屏」；⑤ 「刚上屏」窗口只该覆盖同一下按键的同一次派发（几毫秒级），原设 120ms 太大——0.22.5 上线次日实测：打完字 116ms 后按回车，被这 120ms 判成「刚上屏」吞掉，用户看到的是「按了回车没反应」（日志 `enter sinceCompositionEnd:116` 紧跟 `enter right after composition end (swallowed)`）。0.22.7 收到 50ms。
- **门禁**：`node edit-restart/test/layout-harness.cjs` 里补了四条：组合中不发送且不拦、上屏后 120ms 内不发送但拦掉默认行为、Shift+回车不拦、普通回车发送并拦掉默认行为。假 DOM 的 `fire()` 改成沿父链冒泡，否则挂在卡片上的捕获监听测不到。
- **教训**：任何「输入法/焦点/按下状态」都不要用自己维护的布尔值做判据，浏览器在每次事件里都带了权威字段；自己维护的那份只会在异常路径上永久卡死，而表现是「功能静默变成另一个功能」（发送 → 换行），比报错难查得多。

## 38. 新会话面板的分支名不能切分支：内核只做了「工作树基准分支」选择（2026-12-06，branch-switcher 0.1.0）

- **现象**：新会话输入框右上角的 `⎇ main` 是灰的，点了只弹「当前分支：main」。用户要在别的分支上干活，却只能任由改动落在当前分支。
- **根因**：`@deepseek-ai/dsh-experimental-client-ui-forge` 的 `WorktreeToggle` 里，分支名在没勾「新建工作树」时只是一个带 `data-forge-current-branch` 的按钮，外面套 Tooltip；勾上之后才变成 `BaseMenu`，而那个菜单选的是**新工作树的基准分支**（选中即 `requestWorktree`），从头到尾没有「把项目目录切到某分支」这个功能。全 asar 的界面文字里也没有任何切分支入口。所以不是坏了，是没做，但长得像能切。
- **当前兜底**：`branch-switcher` 在同一槽位另注册一项（id 不同，共存），分支名按钮 + 菜单 → 宿主 `git checkout`；用一条 `:has()` 样式把官方灰字标签藏起来（它变成基准菜单后不再带该属性，照常显示）。
- **踩到的坑**：
  - 官方标签的隐藏不能只写 `[data-forge-current-branch]{display:none}` 的父级通配——它可能是 forge 根节点（会把「新建工作树」复选框一起藏掉），所以排除 `[data-forge-worktree]` 与行容器。
  - 探针别只放在组件里：`conversation.hero.options` 只在**新会话页**渲染，用户停在对话页时组件根本不挂载，日志没探针 ≠ 插件没加载。加载探针放 `apply()` 里。
  - 新装的插件不需要重启：`plugin_manager` 安装后 Host 半立即组合，客户端半靠 `/plugins/events` 的 graph 帧补进页面（本次实测出现 `client-loaded`）。
  - 写最小 React 运行时做门禁时，`useEffect`/`useCallback` **必须按 deps 记忆**，否则加载 effect 每帧重跑，把切分支后的状态覆盖回旧分支，看起来像真 bug（排查了四轮才定位到是测试台）。
  - 这台机器的 git 对「分支被别的工作树占用」的原话是 `'x' is already used by worktree at '...'`，不是文档里常见的 `already checked out`，断言别写死一种。
- **内核修好后要删什么**：卸载 `branch-switcher`（profile 里的 link 条目与 bundles 登记）、AGENTS.md 表中该行、INSTALLED-PLUGINS.md 该行与补丁说明里的对应半句、index.json 该条目、本条。

## 39. 官方划词引用浮层是「keyed 单入口」：加不了第二个按钮，点一下就会卸载（2026-12-08，quick-ask 0.1.0）

- **现象**：想在官方「引用文本」浮层里再放一个「临时提问」按钮；slot 注册成功但界面上永远只有一个入口；照常写 `onClick` 打开浮窗，用户点了却毫无反应。
- **根因**：
  - `@deepseek-ai/dsh-message-quotes` 注册 `conversation.chat.text-interaction` 时用了 `key: "quote"`，chat 侧按 `renderSlot(..., { entryKey: textInteraction.active.id })` 只渲染**一个** entry；`ConversationInteractionRegistry.dispatch` 也只看第一个调 `open()` 的 handler。所以第二个按钮不可能和官方按钮并排（除非替换官方实现）。
  - 官方浮层 `[data-text-interaction-surface]` 的关闭走 document 捕获阶段的 `pointerdown`：用户一按下我们贴在旁边的按钮，同一个 pointerdown 先 `dismiss()`，浮层隐藏 → 我们的 tick 把伴生按钮卸载；等 `pointerup` 时目标已不在 DOM 里，`click` 根本不会派发到 React。
- **当前兜底**：quick-ask 不碰官方 slot，改为在 `shell.overlay` 里贴 DOM 锚定的伴生按钮（`[data-text-interaction-surface]` 的 rect 右侧 6px，放不下落下方），**在 `onPointerDown` 里同步读选区并直接开卡**，不再等 `click`；`onClick` 只作键盘/无障碍兜底（600ms 内忽略，避免重复开卡）。浮窗是 `shell.overlay` 里按每会话一份的卡片，宿主只做 `llm.stream`，不建会话。
- **踩到的坑**：
  - `aria-hidden` 在官方浮层上只会是字符串 `"false"`/`"true"`；不要用真假值判断可见性，用 `getComputedStyle(...).visibility === "visible"` 加 `childElementCount > 0`。
  - 判断「哪个会话在屏上」用 `[data-conversation-session]` 的 `getBoundingClientRect()`，不要用 openSessionId 这类单值状态——切走再切回同一会话时卡片要能自己回来。
  - 伴生按钮的坐标要用官方浮层的 rect（用户看到的那个），不要用选区 range 的 rect（浮层会被 clamp 移位，两者不一致）。
  - 诊断落盘（`~/Library/Application Support/dsh-quick-ask/client-events.jsonl` 的 `pill-shown`/`pill-press`/`card-open`/`ask-*`）比让用户开控制台可靠，能直接看出是「按钮没出现」还是「点了没开卡」。
- **要删什么**：如果官方以后开放划词浮层的多入口/自定义 action，卸载本插件的伴生按钮实现，改回官方槽位注册；本条随之更新。

## 40. `llm.stream` 多轮时 assistant 历史必须带 `source`：否则第二轮报 `reading 'replayState'`（2026-12-08，quick-ask 0.1.0）

- **现象**：浮窗第一问正常，第二问（把上一轮回答也发给模型）立刻报 `Cannot read properties of undefined (reading 'replayState')`，卡片里显示这行红字。
- **根因**：`llm.stream` 的 messages 不是裸 `{role, content}`。pi-ai 适配器的 `toPiAssistant` 第一行就是 `const source = message.source; source.replayState ...`，deepseek 适配器的 `validateReplay` 也直接读 `message.source.kind`。只给 `role/content` 的 assistant 历史在第一轮不参与转换，所以第一问永远正常，第二轮才炸。
- **当前兜底**：quick-ask 组 assistant 历史时补 `source: { kind: 'model', provider, model }`（走适配器的 foreign/degrade 路径，不伪造 replayState）；user 消息保持裸形状。
- **踩到的坑**：这类错误只出现在「同一请求里带 assistant 历史」的路径上，host-sim 若只测单轮就永远发现不了；门禁必须至少有一条 user → assistant → user 的用例，并断言 assistant 消息带 `source.kind`。
- **要删什么**：无需删除；若 DSH 以后允许裸 assistant 历史，可去掉 source 兜底并保留回归用例。

## 41. 插件里写「后台自动执行」：一个未定义的日志函数就把整个 host 带崩（2026-12-10，plugin-sync 0.2.0→0.3.0）

**现象**：DSH 早上 8 点整窗还在、但所有按钮（包括「停止」）点了没反应；崩溃日志最后一行是
`dsh: fatal load failure: ReferenceError: trail is not defined at autoFollow (plugin-sync/index.js:188)`。

**根因**：0.2.0 加「后台每 5 分钟自动跟随」时，6 处日志写成了 `trail(...)`，而本文件只有 `trace(...)`，
仓库里从来没有 `trail`（0 定义、0 import）。这条代码不在按钮路径上，而在定时器路径上：只有「远端有新提交 /
工作区脏 / fetch 失败 / pull 成功」这些分支才走到，所以装上去后大部分时间不炸，一炸就是把 host 打死——
Host 一死，客户端所有 RPC 全部静默失败，用户看到的就是「点停止没反应」。

**两条规则（用户 2026-12-10 拍板）**：
1. **自研插件默认不许有任何后台/定时/自动动作**。需要周期性的事情，只能是用户点按钮；
   确有必要后台跑的（如 turn-queue 巡检），必须在插件描述里写明并得到用户明确同意。
2. **未定义标识符类错误必须由门禁拦**：涉及定时器/异步回调的新代码，门禁里加一条源码级断言
   （本插件现为「不许出现 setInterval/setTimeout/autoFollow，且日志函数必须是 trace」），
   再跑一次真实调用路径；只靠肉眼读代码不算验证。

**修法**：删掉 45 秒首跑与 5 分钟定时器整段，`trail` 全部改回 `trace`，门禁加源码检查；
版本 0.3.0。教训落点：不在按钮路径上的代码，同样要在装之前真跑一次——否则它只会在你最需要界面的时候炸。

## 42. 停止按钮落空：第三方浏览器插件的「读标签」没有超时，回合永远停在第一次请求之前（2026-12-10，dsh-doyourweb 0.2.9 本地补丁）

**现象**：会话发送后一直显示在跑，停止按钮点了没反应；日志里只有 `turn/start`，之后既没有 `request/header`，也没有 `turn/end`（同会话正常回合是 +35ms 就发请求）。

**根因**：这一轮的消息只挂着几个 `@` 浏览器标签，`dsh-doyourweb` 的 `agent/pre-step` 会把这些标签读成快照拼进提示词。标签属于 DSH 重启前的浏览器会话，已经失效；它的 `page()`/断开清理等待没有超时，永不返回 → pre-step 永不返回 → 回合永不结束 → `session.cancel` 只是置位，没有检查点接住，UI 一直转。

**修法（本机，2026-12-10）**：给 `~/.dsh/profiles/desktop/node_modules/dsh-doyourweb/lib/host.js` 加 `boundedWait()`：断开清理 8s、读标签 12s，并且跟随这一轮的 abort signal。补丁本体已入库：[`patches/doyourweb-0.2.9-stop-timeout.patch`](patches/doyourweb-0.2.9-stop-timeout.patch)，重打用 `bash scripts/apply-doyourweb-stop-timeout.sh`（带版本检查与备份，已打过会跳过）。**pnpm 重装或插件升级会覆盖该文件**，升级后重跑一次；长期应提请上游加超时。原始文件备份 `~/.dsh/backups/doyourweb-host.js.bak-20261210-0952-before-stop-timeout`。

**只补前置钩子还不够（2026-12-10 下午复发）**：当天 14:10 同一个插件又卡死一次，但这次日志形态不同——`turn/start` 和 `request/header` 都正常，卡点在 `tool/call`：模型自己调 `browser_read`（`mode:dom`）读 AdFlow 后台，之后既没有 `tool/result` 也没有 `step/end`，19 分钟无任何新事件。原因：补丁只包了 pre-step 的 `webmcp.read` 和断开清理，**工具入口 `browser_read`/`browser_act` 等仍是裸的 `webmcp.read → page.evaluate`**，而 Playwright 的 `evaluate` 没有超时、abort 也插不进去，`checkpoint(signal)` 只在两次等待之间才检查。于是「停止」照样落空。已把补丁扩到七个浏览器工具入口：读/截图/网络/工具清单 30s，操作/上传/站点工具调用 180s，全部传本轮的 signal。**判断卡死位置的方法**：看日志最后一个事件——有 `request/header` 而没 `tool/result` 就是工具调用挂了；连 `request/header` 都没有才是前置钩子挂了。

**内核缺口（未修，需官方）**：取消只有「请求」一档，没有「超时宣判」——超过 N 秒没动静就该由宿主当场判这一轮结束，后台等待自生自灭。见 #41 的规则形态。

**已并入自用 fork（2026-12-14）**：用户换成 `czm233/czm-doyourweb`（本机 `/Users/czm/githubProject/czm-doyourweb`）后，补丁正式进了源码，不再只改 `lib/host.js`：新增 `src/timeout.js`（`boundedWait` + `STOP_TIMEOUT_MS=8s`），`src/bridge.js` 的 `page()`/断开清理、`src/host.js` 的七个工具入口与初始上下文读取全部改为有上限并跟随 signal，提交 `5e5e391`（版本 0.2.11）。顺带修掉旧补丁的一个隐性缺陷：`bridge.js` 里引用的是 `this.stopTimeoutMs`，而该字段当时只定义在 `BrowserEngine` 上 → 桥接侧超时值为 `undefined`，`setTimeout(…, undefined)` 退化成 0ms，一旦碰上正在清理的标签就立刻报「清理没有结束」。现在 `BrowserBridge` 构造参数自带 `stopTimeoutMs`。门禁：`node --test test/timeout.test.mjs` + `test/bridge.test.mjs` 的「cleanup 永不返回也不挂回合」用例。**`patches/` 与 `scripts/apply-doyourweb-stop-timeout.sh` 自此只对 npm 版 0.2.9 有意义**，fork 版本重装/重建不需要再打。

## 43. 「施工演示」做成了成品回放：用户要的是边做边演，看到的是一次演完就静止（2026-12-10，swarm-demo 0.1.0→0.2.0）

**现象**：0.1.0 装上后，用户打开演示页只看到「一个已经建好的网站被光标演了一遍」，演完就结束；再改代码没有任何反应。用户的原话：「我想让他边做边演示，他都做不到。」

**根因（两处，都是设计错，不是 bug）**：
1. **客户端在浏览器扩展里**。`open -a "Google Chrome"` 打开的是用户自己的 Chrome，而扩展从来没有装进去（查 `~/Library/Application Support/Google/Chrome/*/Preferences` 没有任何 Swarm 条目），所以页面根本没有 content script，什么都不发生。上一轮靠临时脚本 `--load-extension` 拉了一个独立 profile 才「看起来能跑」，那是调试手段，不是产品路径。
2. **驱动方式是「加载时快照回放」**。客户端在页面加载时抓一遍 DOM 演出来，之后只有本地静态目录改文件才会整页重载再补画；`url` 模式（Vite/Next/远端站点）连文件监听都不起。对一个已经建好的站点，它只能演一次成品——结构上就不存在「边做边演」。

**修法**：0.2.0 全删扩展依赖，改成插件自己在服务/反代时把客户端脚本注入页面（CSP 头剥掉、WebSocket upgrade 透传，HMR 不受影响）；`url` 模式也监听项目目录，版本号一变就在**不刷新**的情况下抓 DOM 做差量，只动画新增块；首帧只呈现现状不重放（想全演点「重播」）。差量按「位置无关身份」匹配，被挤下去的老元素不重画；动画结束后按文档顺序重铺一遍，避免父块盖住子块文字。

**另外三个直接踩到的排版坑（现在的做法）**：文字必须按**文字自身**的矩形摆并用元素盒子裁剪（列表里单行省略的长正文，range 量出来有几百像素高，不裁会盖住下面整片）；行内元素没有自己的盒子（`clientWidth` 为 0），只能用 range 矩形；原来只占一行的文字必须 `nowrap`，否则二次换行把末尾几个字裁掉。

**同类判断**：演示类功能的第一验收标准是「用户不发话，它自己动起来」——任何要求用户先装扩展、先开开关、先点按钮才能看到效果的设计，都按不可用处理。

### 44. 演示插件「看不到施工过程」是设计问题，不是浏览器问题

- 现象：用户盯着演示页看完整条构建流程，一次光标都没见到，只看到页面「啪」一下变成新样子。
- 根因有三层：
  1. **首帧不演**：打开演示页只呈现现状，用户第一眼就是普通网页，观感立刻归零；
  2. **阈值吞掉动画**：一次新增块超过 45 个就静默直出（怕光标跑太久），而后台这类整块重渲染很容易超阈值，于是几乎每次都在直出；
  3. **客户端脚本被进程内缓存**：`clientJs()` 把源码缓存在模块变量里，`remove_bundle`+`install_bundle` 复用同一模块实例 → 装回的还是旧脚本，改了等于没改。
- 解法：首帧就把整页演一遍（时间预算 9s）；去掉阈值改时间预算（5s），超预算的部分直接摆上；客户端按 `mtime` 读文件；页面在后台时不排动画队列；客户端把 capture/first-open/settle/bump 上报到宿主落盘（`$TMPDIR/swarm-demo-report.log`），出问题时先看这份记录，不要靠猜。
- 教训：**「有多少块」不是决定演不演的依据，「用户看不看得见」才是**；诊断链路必须由 AI 自己拿得到（上报落盘），不能靠用户的截图猜。

## 45. DSH 0.3.0-rc.2：`connection.fetch.register` 不写 `requestBody` 就拿不到请求体，插件自己回 400（2026-12-15，business-flows 1.0.5→1.0.6）

- **现象**：业务流程面板顶部「读取失败：transport failure for /api/business-flows/rpc: HTTP 400」；插件列表里它是启用且活跃的，没有崩溃日志。
- **根因**（读的是当机 asar 里的源码 `dsh-client-connection/src/http-bridge.ts` + `rpc-host.ts`）：`/api` 的 node:http 桥先问路由 `requestBodyMode`，精确路由按自己登记的 `requestBody` 回答；既不是 `'buffered'` 也不是 `'streaming'` 时，桥构造出来的是一个**不带请求体**的 `Request`。业务流程两处 `fetch.register({ path, methods, fetch })` 没写 `requestBody`（`ConnectionFetchRoute` 里它是必填），于是 `serve()` 的 `request.json()` 抛错，走进自己的 `catch` 回 `400 body is not JSON`；客户端把非 2xx 一律报成 transport failure。
- **判据**：精确路由上只有路由自己的 `fetch` 会回 400（其余分支是 401/403/404/413/415/500），看到 400 就去查该路由的 handler，不用怀疑登录态和网关。
- **修法**：两处都补 `requestBody: 'buffered'`（GET 的截图路由同样要写）。当时全仓 25 处 `fetch.register` 只有这两处漏了。
- **防回归**：`host-sim.cjs` 断言每个登记的路由都声明 `requestBody: 'buffered'`，并按桥的方式构造**真实 `Request`** 再喂给 handler（修前 exit 1，修后 exit 0）。旧用例喂的是带 `json()` 方法的假对象，永远发现不了这个问题。
- 升级指南里没有这一条（当机 `docs/upgrade-guide/README.md` 搜 `requestBody` / `Fetch route` 为 0 条）。

## 46. DSH 0.3 下重装 link 插件：`remove_bundle` 报 `bundle-in-use`，包被停在「已停用」（2026-12-15，business-flows 1.0.6）

- **现象**：照 §3.5 的老流程 `remove_bundle` → `install_bundle` 重装，三步都没成：
  1. `remove_bundle` 报 `bundle-in-use`，但 `changed: true`——取消选择已经落盘，包处于停用；
  2. `install_bundle`（填仓库子目录）报 `already-installed`；
  3. `set_bundle enabled:true` 把选择恢复了，但 `application: restart-required`、`restartReason: package-moved`；`set_plugin enabled:true` 同样 restart-required。
- **根因**（`dsh-plugin-manager/src/index.ts` 的 `removeBundle`）：它先取消选择并重载，再检查该包的行是否还有活着的 fiber，有就抛 `bundle-in-use`。本次重载后那一行是 `enabled: true, fiberPhase: active`、`readOnlyReason: unaddressable`（行已不在任何 patch 层里，插件却还在跑旧代码），于是卡在半路。这个 fiber 为什么没被热替换掉**没查清**：HMR 的 `reconcileProfile` 会把改动过的模块换掉或标成 pending，具体走了哪条要看 Host 日志，而桌面版本机的 Host 日志没有落盘到文件。
- **工具自带的指引**：原地改了文件要重载，用 `set_plugin enabled:true` 作用在它的行上；要装另一个版本才先 `remove_bundle`。所以 link 安装的自研插件改完 index.js/package.json，**先试 `set_plugin enabled:true`，不要一上来就 remove+install**。这条指引的热重载效果本次没验证到（已经先踩了 `bundle-in-use`，只能重启）。
- **踩到 `bundle-in-use` 之后怎么收场**：`set_bundle enabled:true` 把选择恢复（该包会挪到 profile bundles 列表末尾，内容不变），然后**重启 DSH**；重启后从磁盘重新加载，装的是当前文件。
- **对 §3.5 的影响**：那张表里「index.js/host.js/package.json → remove+install」是 DSH 0.3.0-rc.2 之前积累的经验，现在按上面这条走；表本身还没改。

## 47. 侧边对话右栏整块空白，只剩「已到会话开头」（2026-12-16，side-chat 0.5.1）

- **现象**：打开侧边对话标签后，右栏只有顶部一条「已到会话开头」，下面全空；输入区、状态栏（N 轮 M 步）正常。同一个分支会话在主区打开时内容完整。把右栏标签切走再切回（等于重挂载）就有内容了。
- **判据**：AX 树里右栏只有轮次导航、`加载更早`、composer，没有任何消息节点；而同一个 session id 在主区有全部消息。数据没丢，是挂载时序问题。
- **根因（两层，都要修）**：
  1. **retain 少了 conversation facet**。DSH 0.3 起会话引用按 facet 保留，官方所有会话宿主（主视图 `mainView`、右侧栏 `sidebarView`、子代理聊天 `sidebarChat`）都是 `sessions.retain(id, { facets: { conversation: true } })`；只有 facet 还成立时宿主才保留该会话的历史窗口页，最后一个带 facet 的引用释放时会 `bufferOlder()` 把老页摘走。侧边对话只传了 `source`/`signal`。
  2. **在 `reference.ready` 之前就挂了官方 conversation**。fork 回来立刻 setBound，会话页还在打开，chat store 用空快照建起来且不会回填 → 首帧永久空白；重挂载重建 store 才恢复。
- **修法**：`retain` 补 `facets: { conversation: true }`；`reference.ready.then(...)` 之后才 setBound（open 失败照旧清映射、回到可重试）。顺带把 archive 定时器里对已销毁 `workspaces` 的同步抛错改成捕获落 diag（插件作用域销毁后会冒成未捕获异常）。
- **门禁**：`node side-chat/test/branch-lifecycle.cjs`——[3] 断言 retain 带 conversation facet，[3b] 断言 open 未完成时保持加载态、完成后才挂会话树；修前 [3b] 是红。

## 48. DSH 0.3 的 slot factory 多套一层 div：`_userStack` 不再直挂 `_userRow`，每条用户消息的「修改」按钮全部消失（2026-12-17，edit-restart 0.22.7→0.22.8）

- **现象**：升级 DSH 0.3.0-rc.3 后用户消息旁没有「修改」；插件仍是 active、host 正常加载、client 日志里有 `boot 0.22.7 host=...`，但之后没有任何 `scan session=` 行。
- **根因**：0.2 的 `_userRow` 直接挂 `_userStack` 和 `_actions`；0.3 的 slot factory 在 slot 输出外套了一层无 class 的 div。`userMessageIn()` 要求 `_userStack` 是直接子节点 → 整行被拒 → `editable.length === 0` 时提前 return，连扫描摘要都不打。另：`_actions` 里的按钮也多包了一层 div，官方把 `opacity:0` 挂在外层 `_actions` 上，而「装饰过的行常亮」那条 CSS `div:has(> [action])` 只命中了里层。
- **怎么拿到真相**：临时在 scan 的早退分支里把数量打进 `~/.dsh/storages/edit-restart/client.log`（真实 DOM：`_userRow` 的 children = 两个无 class 包装 div + 一个 `*_actions`；`_userStack` 在第二个包装 div 里；按钮在 `_actions` 的里层 div 中），确认是无 class 包装层而不是 key 格式变了（`13:input-message<id>` 没变）。
- **修法**：`bubbleOwnerIn(row)` 在 `_userRow` 的直接子节点里找 `_userStack`（先看子节点自身，再在它的子树里找），扫描和 `openEditor` 共用；操作行优先认 `*_actions` 后缀；编辑器仍插在气泡列（row）这一层、包装层之前，只把 `_userStack` 本体 `display:none`；常亮规则补 `[class*="_actions"]:has([data-edit-restart-action])`。临时诊断单独提交后已 `git revert`。
- **门禁教训**：① 夹具跟着当机 DOM 走：`stub-dom.cjs` 复刻 0.3 包装层后，0.22.7 的门禁直接红（扫描到 0 条），再修到全绿；② 同一次排查发现门禁本身假绿已久——harness 把 `setTimeout` 的 handle `unref()` 了，第 6 节 `await 70ms` 时事件循环没有别的句柄，Node 直接以 0 退出，第 6 节后半到第 8 节从未跑过。现在不再 unref（`clearTimeout` 也要取 `node:timers` 的真实实现，别写同名递归），跑完会打印 `✓ all green`（70 行输出）。

## 49. 停轮后最后一条是用户消息、输入框空着却点不了发送（2026-12-17，empty-send-continue 0.1.3）

- **现象**：一轮被打断或失败后，最后一条消息是用户自己的，输入区是空的：官方「继续生成」不出现，发送按钮又是灰的。想让它继续，只能往输入框里随便打点字再按发送（用户原话：「我觉得不合理」）。
- **根因**：`conversationContinuation` 投影只在 `turn/end` 的 `reason.kind === 'error'` 且 code 属于 7 个白名单（RATE_LIMIT / SERVER / TIMEOUT / TRANSPORT / EMPTY_RESPONSE / STREAM_CLOSED / INVALID_TOOL_ARGUMENTS）时才给出 failureSeq；`blocked`、`aborted`、`interrupted`、`max-tokens` 以及 UNKNOWN_MODEL 这类不在名单里的错误，投影都是空，InputBar 的 `primaryRetries` 恒为 false。空草稿的发送只放行 `allowEmpty=true` 的那一个入口（`InputHub.retry` → `shell.submit('queue','click',true)`），公开的 `inputActions.submit()` 没有这个参数。
- **0.1.1 的失败（第二道门）**：把按钮点亮后走 `shell.submit('queue','click',true)`，Host 的 `prompt` 里空 content 还有分支：必须 `continuation.stateOf(session).ending !== null`（同一套白名单）且队列空、next-step 无人类消息，否则抛 `session/agent-busy`「generation continuation is unavailable」。所以 blocked / aborted 这类停轮用公开空提交必报错（用户实测截图）。**「能点发送」必须换成直接给 Agent 投消息，不能走 composer 空提交。**
- **当前兜底（0.1.3）**：empty-send-continue 客户端在 `conversation.input.right` 槽挂一个隐藏 span（order 90），用 Chat 快照的可见节点找「最后一条消息」：`user` / `steering` 算用户消息，`assistant-step` 算助手答复，错误行等非消息节点跳过。在「已停 / 未移除 / 无子代理 / 无 pendingSubmissions / `input.phase === 'plain'` / 草稿空且无附件 / next-turn 队列空 / inbox 无人类 next-step / 无 composer block / 有 prompt 权限 / 官方 continuation 为空 / 最后一条是用户消息或 `assistant-step` 且 `data.status === 'interrupted'`」时给官方发送按钮打上 `data-empty-send-continue` 并置 `disabled=false`；点击用 document 捕获监听拦下，`POST /api/empty-send-continue/continue`。宿主 `sessionController.resolveAgent(sessionId)` → `agent.runMaintenance`（已在跑 / next-turn 有排队 / next-step 有人类消息 → 拒，返回 busy）→ `agent.followup({id: randomUUID(), role:'user', content: [], source:{kind:'retry', rpcId: randomUUID()}})` → `sessions.flush(agent.session)`：这是官方 retry 最终投递的同一条「零内容 retry 用户消息」，Chat 把它当 turn-trigger（不是用户气泡），上一句用户消息直接续轮；只绕开 `prompt` 对空提交的 continuation 白名单判定。点击发请求时本组件用 busyRef 忽略连点（宿主 inbox 也兜底）。React 重渲染把 disabled 改回去时 MutationObserver 会重新打标；状态不再满足时按 `__reactProps$*.disabled` 还回 React 的判定。内核自己能给出这个入口后，删本插件、本节，以及 INSTALLED-PLUGINS 的补丁说明那句。
- **0.1.3 补充（被强行中断的 AI 回复也可继续）**：用户要求停轮后最后一条无论用户消息还是 AI 回复都能点发送。AI 回复这一支的判据：Chat 快照里最后一条可见消息节点是 `assistant-step` 且 `data.status === 'interrupted'`（`assistant/message` 的 interrupted 标记和 step 关闭边界合成的 interrupted 节点都落成这个 status；`settled` 的完整回答、`running` 都不算）。仍然跳过非消息行（turn-error / turn-process / turn-tail / context…），隐藏节点不算。`shouldOfferEmptyContinue` 的末条改为 `lastMessageIsUser || lastMessageInterrupted`；点击后的宿主路径不变（空 retry followup，见上）。
- **门禁**：`node empty-send-continue/test/empty-send-sim.cjs`（predicate + 迷你 React/DOM 跑真实 client.js：默认状态打标、点击 POST 宿主 continue（不是 allowEmpty 提交）、连点只发一次、状态来回切换取/还按钮、官方 continuation 在场时不动它；interrupted 的 assistant-step 也算可继续（settled / running / 隐藏 不算）；宿主半断言 followup 收到零内容 retry 消息且 inbox 非空 / 运行中 / 解析失败均拒绝；含 host 探针往返）。装机后看 `~/Library/Application Support/dsh-empty-send-continue/client-events.jsonl`：`client-loaded` 证明模块载入，`state` 带 offer 与各判据，`click` 证明点了，`continue` 带宿主是否接受。
