# 上游来源

本目录是 [dsh-auto-vision](https://github.com/NormanFxxkingRockwell/dsh-auto-vision) `v0.4.1` 的本地魔改分叉，按 MIT 许可保留原 `LICENSE`。

- 上游引入：2026-12-01，`v0.4.1`（commit `ae57b74`），去掉了嵌套 `.git`，纳入本插件仓统一管理。
- 改名：同日改为 `vision-bridge`（包名 `@local/vision-bridge`），版本从 `0.4.1` 起为 `0.5.0`。
- 本地改动逐条追加在这里。

## 本地改动

- 0.6.0：新增设置页（`settings.section` 分区「视觉桥」）：视觉模型下拉（只列声明 image 的模型）+ 启用策略三档（全部走桥 / 仅主模型不支持图片时 / 关闭）。配置落 `~/.dsh/storages/vision-bridge.json`，运行时现读，改完即生效；bundle 配置降为兜底。宿主新增 `lib/config.js`、`lib/routes.js`、`lib/client.js`。
- 0.7.0：启用策略改为按模型 id 白名单判断（`nativeModels`）。原因：DSH 用模型的 `input: [text/image]` 同时当消息准入开关，声明了才允许粘贴图片，所以插件读到的声明永远等于"准入已放行"，原来按声明判"是否多模态"的 `auto` 档在现行 DSH 里是死档。现在：always = 全走桥，listed = 白名单内原生读图、其余走桥，off = 不插手。状态接口加了模型清单缓存（单 provider 1.2s 超时），冷启动 1.2s、热启动 4ms。
- 0.7.1：换掉写死的描述型 prompt。现在是"先图后问"：图片在前、指令在后；system 只要求描述可见内容、不推测；有用户提问时把原话作为指令带上（用户的问题：…只回答与问题相关的可见内容），没有提问才用兜底的提取式指令。转述缓存键带上提问，同一张图换问题会重新识别。「【图片转述】」前缀保留（系统提示按这个前缀告诉主模型哪段是转述）。
- 待办：无。

## 接入与验证记录

- 2026-12-01：profile 换成 `@local/vision-bridge`（0.6.0），旧的 `dsh-auto-vision` 已移除；改前备份在 `~/.dsh/backups/*.bak-20261201-121621-before-vision-bridge`。
- 宿主部分不重启也能生效：改 `~/.dsh/profiles/desktop/cordis.patch.yml` 会触发 HMR 重新组合并加载新插件；`GET /api/vision-bridge/state` 返回 200、`POST /api/vision-bridge/config` 写入 `~/.dsh/storages/vision-bridge.json` 并即时生效，已实测。
- 客户端设置页仍需窗口重载一次（浏览器模块图不随宿主 HMR 替换）才会出现在「设置」里。