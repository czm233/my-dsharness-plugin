# SYNC-PROMPT.md — 让另一台电脑的插件与仓库清单对齐

把下面代码块里的整段内容原样粘给那台电脑上的 DSH（新会话，完全权限），它会自己检查、自己补装、直到自检退出码为 0。

判定标准只有两样：仓库根的 `plugins.manifest.json`（所有电脑该装哪些）和 `node scripts/sync-plugins.mjs status` 的退出码。

```
任务：把这台电脑的 DSH 插件对齐到仓库清单 plugins.manifest.json，缺什么补什么，直到 status 退出码为 0。

工作目录：~/githubProject/my-dsharness-plugin
- 没有这个目录：git clone https://github.com/czm233/my-dsharness-plugin ~/githubProject/my-dsharness-plugin
- 已经有了：cd 进去，git pull --rebase --autostash（工作区脏先问我，不要代我提交）

第一步 先读规则
读仓库根 AGENTS.md 全文，尤其 §2.5（软链接源头是 profile 登记表 + pnpm install）、§3.5（改什么要重装、门禁只看退出码）、§4（跨机清单的推/跟语义）、§6（用户环境红线）。

第二步 看差异
node scripts/sync-plugins.mjs status
- 0 = 已经对齐，跳到第五步汇报。
- 1 = 有差异，进第三步。
- 2 = 这台机器没有 profile（DSH 没启动过，或 profile 不叫 desktop）：停下来问我，不要猜路径。
再跑 node scripts/sync-plugins.mjs apply，拿到要装、要升、要删的清单。

第三步 补装，一次一个
- 自研插件：plugin_manager 的 install_bundle，target 填仓库里对应子目录的绝对路径。
  装之前如果该插件有门禁（test/ 下的 *.cjs/*.mjs），先跑一遍并用退出码判定：非 0 就不许装，把输出贴给我。
- 第三方插件：同样 install_bundle，target 填包名。
- 每装完一个就重跑 status，直到 exit 0。
- 装不上的不许跳过、不许说成已完成：贴原始报错并停下等我。

第四步 清单里没有、本机多出来的（卸载）
把「多」的项目全部列给我，说明各自是什么，等我确认；我不确认就不卸。
唯一例外是 session-inspector（已被 turn-queue 取代，装了直接卸）。

第五步 收尾汇报（一张表 + 两句话）
表格列：插件 / 本机版本 / 清单 / 本次动作（新装·已最新·未确认卸载）。
然后明确告诉我：需要重启 DSH 客户端才会载入（桌面客户端没有刷新按钮，不要让我按 F5 之类）。
最后列出仍然失败的项；没有就写「全部对齐」。

不许做的事
- 不 git push，不改仓库里的代码和文档，不改 plugins.manifest.json。
- 不碰 API Key、登录态、会话数据、画布数据。
- 不把任何真实地址或密钥写进文件、日志或回复。
- 不改 ~/.dsh/profiles/*/cordis.patch.yml；如果插件市场里看不到本仓库的插件，先告诉我，等我同意再动。
- 不装清单以外的东西，也不顺手升级清单没要求的插件。
```

## 备注

- 判定只有退出码：`node scripts/sync-plugins.mjs status` 退出 0 才算对齐；`apply` 只是打印行动清单，不改任何东西。
- 主开发机跑同一个脚本也应 exit 0；脚本报的缺失是真实缺失，不要用文档里的「已装」描述覆盖它的结论。
- 清单只在主开发机说「同步到所有电脑」时才更新（`node scripts/sync-plugins.mjs push`：写清单 + 提交 + 扫敏感后推远端）；另一台只要 `git pull` 后重跑这段提示词即可增量补齐。
- 旧的装机自检 `node scripts/check-installed.mjs` 仍然可用（更细：会单独校验 link 目标是否存在、版本是否落后），作为兜底。