# SYNC-PROMPT.md — 让另一台电脑的 DSH 插件与本仓库对齐

把下面代码块里的整段内容原样粘给那台电脑上的 DSH（新会话，完全权限），它会自己检查、自己补装、直到自检通过。
需要的两样东西都在本仓库里：`scripts/check-installed.mjs`（判定标准）+ 本文件（要执行的动作）。

```
任务：把这台电脑的 DSH 插件装到跟我的插件仓库完全一致，缺什么补什么，直到自检退出码为 0 为止。

工作目录：~/githubProject/my-dsharness-plugin
- 没有这个目录：git clone https://github.com/czm233/my-dsharness-plugin ~/githubProject/my-dsharness-plugin
- 已经有了：cd 进去，git pull --rebase --autostash（工作区脏先问我，不要代我提交）

第一步 先读规则
读仓库根目录 AGENTS.md 全文，尤其 §2.5（软链接的源头是 profile 登记表 + pnpm install，不是 ln -s）、§3.5（改什么要重装、门禁只看退出码）、§6（用户环境红线）。本任务以这些规则为准。

第二步 自检，看退出码
运行：node scripts/check-installed.mjs
- 0  = 已经装齐，直接跳到第五步汇报。
- 1  = 有缺失或不一致，进第三步。
- 2  = 这台机器没有 profile（DSH 没启动过，或 profile 不叫 desktop）：停下来问我，不要猜路径、不要自己造一个。

第三步 补装，一次一个
对清单里状态不是 ok 的每一项：
- 自研插件（清单里「仓库」列有版本）：用 plugin_manager 的 install_bundle，target 填仓库里对应子目录的绝对路径（例：<仓库绝对路径>/turn-queue）。装之前如果该插件有门禁脚本（test/ 下的 *.cjs 或 *.mjs），先跑一遍并用退出码判定：非 0 就不许装，把输出贴给我。
- 第三方插件（@linxin666/… 、@xiaoso/… 、dsh-mermaid）：同样 install_bundle，target 填包名。
- 每装完一个就重跑一次 node scripts/check-installed.mjs，直到 exit 0。
- 装不上的（报错、缺依赖、没权限）不许跳过、不许说成已完成：贴原始报错并停下等我。

第四步 没有 plugin_manager 时的兜底（严格按 AGENTS.md §2.5，禁止手建软链接）
1. 备份 ~/.dsh/profiles/desktop/package.json 到 ~/.dsh/backups/（带时间戳）；
2. 在 dependencies 里加 "@local/<名>": "link:<仓库里的绝对路径>"（第三方按包名 + 版本号），并把同一条追加到 dsh.profile.bundles；
3. 用 DSH 自带 runtime 跑 pnpm install（命令照抄 AGENTS.md §2.5）；
4. 重跑 node scripts/check-installed.mjs，必须 exit 0；
5. 告诉我改了哪个文件、备份在哪。

清理孤儿（只在清单报警时做）
自检输出里出现「多出来一条既不在仓库也不在第三方清单」时：先列给我，不要自己卸。唯一例外是 session-inspector（会话巡检）——它已被 turn-queue 取代，装了就卸载。

第五步 收尾汇报（一张表 + 两句话）
表格列：插件 / 本机版本 / 仓库版本 / 本次动作（新装·已最新·失败）。
然后明确告诉我：需要重启 DSH 客户端才会载入（桌面客户端没有刷新按钮，不要让我按 F5 之类）。
最后列出仍然失败的项；没有就写「全部装齐」。

不许做的事
- 不 git push，不改仓库里的代码和文档。
- 不碰 API Key、登录态、会话数据、画布数据。
- 不把任何真实地址或密钥写进文件、日志或回复。
- 不改 ~/.dsh/profiles/*/cordis.patch.yml；如果插件市场里看不到本仓库的插件，先告诉我，等我同意再动。
- 不装清单以外的东西，也不顺手升级已有插件。
```

## 备注

- 判定标准只有退出码：`node scripts/check-installed.mjs` 退出 0 才算装齐；不要用「看着装上了」下结论。
- 这台机器（主开发机）跑同一个脚本应同样 exit 0；脚本报告的缺失是真实缺失，不要用文档里的「已装」描述覆盖它的结论。
- 新插件加进仓库后，另一台只要 `git pull` + 重跑这段提示词即可增量补齐。