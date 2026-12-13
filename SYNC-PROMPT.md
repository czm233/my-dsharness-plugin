# SYNC-PROMPT.md — 让另一台电脑的插件与仓库清单对齐

把下面代码块里的整段内容原样粘给那台电脑上的 DSH（新会话，完全权限），它会自己检查、自己补齐、直到自检退出码为 0。

判定标准只有两样：仓库根的 `plugins.manifest.json`（所有电脑该装哪些、哪些该开）和 `node scripts/sync-plugins.mjs` 的退出码。清单不记版本、也不比较版本——升级由插件市场的 Git 源负责。

```
任务：把这台电脑的 DSH 插件对齐到仓库清单 plugins.manifest.json，缺什么装什么，直到退出码为 0。

工作目录：~/githubProject/my-dsharness-plugin
- 没有这个目录：git clone https://github.com/czm233/my-dsharness-plugin ~/githubProject/my-dsharness-plugin
- 已经有了：cd 进去，git pull --rebase --autostash（工作区脏先问我，不要代我提交）

第一步 先读规则
读仓库根 AGENTS.md 全文，尤其 §2.5（软链接源头是 profile 登记表 + pnpm install）、§3.5（门禁只看退出码）、§4（跨机清单语义：清单 + 按清单补齐）、§6（用户环境红线）。

第二步 看差异
node scripts/sync-plugins.mjs
- 0 = 已经对齐，跳到第四步汇报。
- 1 = 有差异，进第三步。
- 2 = 这台机器没有 profile（DSH 没启动过，或 profile 不叫 desktop）：停下来问我，不要猜路径。

第三步 按清单补齐
node scripts/sync-plugins.mjs --apply   # 等价于界面上的「拉取 Git 配置」
它会：装缺的（自己的插件按 link: 接到本机 checkout，第三方按包名从 npm 装）、把该开的开、该关的关、然后跑 pnpm install。它从不卸载，也不动版本。
- 跑完再执行一次 node scripts/sync-plugins.mjs，必须 exit 0；不是 0 就把输出贴给我并停下，不要改清单去迁就它。
- 报「仓库里没有」的条目 = 本机缺那个插件目录，git pull 后重跑；不要自己建目录、不要手改清单。
- 装不上的不许跳过、不许说成已完成：贴原始报错并停下等我。

第四步 收尾汇报（一张表 + 两句话）
表格列：插件 / 来源（本机仓库·npm）/ 本次动作（新装·打开·关闭·已一致）。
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

- 判定只有退出码：`node scripts/sync-plugins.mjs` 退出 0 才算对齐（它只列差异，不改任何东西）；`--apply` 才真执行。
- 主开发机跑同一个脚本也应 exit 0；脚本报的缺失是真实缺失，不要用文档里的「已装」描述覆盖它的结论。
- 清单变了以后（主开发机在面板里勾选并提交、或人手改），另一台 `git pull` 后重跑这段提示词，或直接在设置 › 插件同步 里点一次「拉取 Git 配置」。
- 旧的装机自检 `node scripts/check-installed.mjs` 仍然可用（更细：会单独校验 link 目标是否存在），作为兜底。