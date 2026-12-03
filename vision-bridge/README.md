# vision-bridge（视觉桥）

本目录是 [dsh-auto-vision](https://github.com/NormanFxxkingRockwell/dsh-auto-vision) v0.4.1 的本地分叉（MIT，见 `LICENSE`）。来源与改动记录见 [FORK.md](FORK.md)。

**作用**：给纯文本主模型提供 `vision` 工具（图片 → 多模态模型 → 文本返回）；粘贴进对话的图片按启用策略自动转述成文字。

## 设置页

设置 → 视觉桥：

| 控件 | 含义 |
|---|---|
| 视觉模型 | 从已注册且声明 `image` 输入的模型里选一个 |
| 启用策略 | 全部走桥 / 白名单外的模型走桥 / 关闭 |
| 自己能看图的模型 | 按模型 id 勾选，勾中的走原生读图，其余走桥（只在「白名单外的模型走桥」时生效） |

判断依据是模型 id 白名单，不是模型的 `image` 声明：DSH 用同一个声明当消息准入开关，声明了才能粘贴图片，所以声明值无法区分"真能看图"和"只是放行"。

配置写 `~/.dsh/storages/vision-bridge.json`，宿主每次用到时现读，**改完即时生效，不需要重启**。`cordis.patch.yml` 里的 `provider`/`model`/`strategy` 只作为首次的兜底。

## 安装（profile 内 link）

1. 在 `~/.dsh/profiles/desktop/package.json` 的 `dependencies` 加：
   `"@local/vision-bridge": "link:/Users/czm/githubProject/my-dsharness-plugin/vision-bridge"`
2. `dsh.profile.bundles` 里加 `"@local/vision-bridge"`。
3. `pnpm install`，重启 DSH。

同一时间只保留一个视觉桥：先摘掉原来的 `dsh-auto-vision`，否则两个插件会各自注册 `vision` 工具。

## 配置

profile 的 `cordis.patch.yml`：

```yaml
- id: vision-bridge
  config:
    provider: rightcode-gpt
    model: gpt-6.1-sol
```

其余可选项（`prefer`、`autoHideReadImage`、`transcribeImages`）语义同上游。不配 provider/model 时自动发现已声明 image 模态的模型。

## 结构

- `lib/index.js`：唯一入口，纯 JS、无构建。`vision` 工具、`read_image` 动态隐藏、`agent/pre-step` 粘贴图片转述都在这里。
- `cordis.patch.yml`：bundle 层插入行。
- `locale/zh.json`、`locale/en.json`：插件列表里的中英文名称。