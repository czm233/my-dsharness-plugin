# 上游来源

本目录是 [dsh-auto-vision](https://github.com/NormanFxxkingRockwell/dsh-auto-vision) `v0.4.1` 的本地魔改分叉，按 MIT 许可保留原 `LICENSE`。

- 上游引入：2026-12-01，`v0.4.1`（commit `ae57b74`），去掉了嵌套 `.git`，纳入本插件仓统一管理。
- 改名：同日改为 `vision-bridge`（包名 `@local/vision-bridge`），版本从 `0.4.1` 起为 `0.5.0`。
- 本地改动逐条追加在这里。

## 本地改动

- 0.6.0：新增设置页（`settings.section` 分区「视觉桥」）：视觉模型下拉（只列声明 image 的模型）+ 启用策略三档（全部走桥 / 仅主模型不支持图片时 / 关闭）。配置落 `~/.dsh/storages/vision-bridge.json`，运行时现读，改完即生效；bundle 配置降为兜底。宿主新增 `lib/config.js`、`lib/routes.js`、`lib/client.js`。
- 待办：粘贴图片转述时把用户提问作为指令传给视觉模型（现在是写死的通用描述）。