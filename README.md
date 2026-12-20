# 肥鱼工作室 · dsh-chibi-studio

把 DeepSeek Harness 的多智能体会话变成一间会呼吸的二次元工作室。

肥鱼工作室是一个 **DSH 客户端插件**：八套模型角色在同一个小屋里入座、工作、眨眼、庆祝；右侧群聊把用户消息、助手答复、子代理委派与回传整理成可读的交互记录；底部悬浮输入框可以选一位在岗角色，让纸飞机把消息直接送到对应席位。

An illustrated multi-agent studio for DeepSeek Harness: eight animated model characters, live work status, and a read-only crew ledger.

> **状态：Alpha 预览**（`0.1.0-alpha.1`）。面向 DeepSeek Harness `0.3.0-rc.4` 及以上版本，接口可能随 DSH 更新调整。目前在 GitHub 发布，尚未发布到 npm。

## 界面预览

| 夜灯 | 晨光 |
| --- | --- |
| ![夜灯主题的肥鱼工作室](docs/studio-night.png) | ![晨光主题的肥鱼工作室](docs/studio-morning.png) |

预览使用演示会话数据，展示当前版本的主舞台、群聊记录与两套房间背景。

## 功能

- **八套模型形象**：DeepSeek、GPT、GLM、Claude、Gemini、Qwen、Kimi、Grok 各有独立配色、头像与 8 帧表情，支持待机、工作、完成庆祝、眨眼、减动偏好。
- **实时工作室**：主管固定在主位，其余成员按工作状态和最近活跃度入座，最多七席同台；工作中的成员亮起，休息、离席和归档都有独立状态。
- **群聊与交互记录**：右侧「群聊」按成员和消息类型整理对话，「原始记录」保留逐条轨迹，可筛选、搜索并打开只读详情。支持轻量富文本、行内代码、粗体、链接和图片。
- **纸飞机传话**：从悬浮输入框选择主管或可继续的子代理发送文字、图片与文件；一次发送只投递一次，纸飞机从发送按钮飞向所选角色。
- **模型人设**：在「模型人设」里为八个模型分别写子代理角色提示，运行在对应模型的委派子代理会自动在系统提示词头部注入。**插件随包附带八套默认角色设定**，开箱即用；保存过的自定义会覆盖默认，显式留空即可关闭该模型的人设。
- **工作详情与席位管理**：点角色查看当前步骤、工具进度、上下文和 token 用量；支持固定、休息、归档与手动召回。重载后默认过滤不活跃成员，工作唤醒会自动回场。
- **双背景**：同一间温馨创意休息厅的「晨光」与「夜灯」两套 1920×1080 手绘背景，顶栏一键切换并记住偏好。
- **本地优先**：工作室只通过 DSH 的公开客户端接口读取当前会话快照。没有额外后端、没有遥测；发消息仍走 DSH 自己的 Session API。聊天里的远程图片默认只显示占位按钮，明确点击后才加载。

## 安装

当前可以从 GitHub 安装，包名是 `dsh-chibi-studio`。要求 DeepSeek Harness `^0.3.0-rc.4`，并且本机 `git` 已加入 `PATH`。

**DSH Desktop**

打开 **插件 → 添加插件**，填入：

```text
github:HoppoChan0721/dsh-chibi-studio
```

确认来源后安装并启用。启用后进入「肥鱼工作室」页签。

**DSH CLI**

```bash
dsh plugin --profile web add github:HoppoChan0721/dsh-chibi-studio
```

把 `web` 换成实际使用的 profile，安装完成后按 DSH 的提示启用。DSH Desktop 的 profile 由桌面端管理，请在桌面端插件页安装。

首次打开如果看不到角色，先发起一个会话或唤起带 `[studio]` 前缀描述的子代理。使用「模型人设」注入子代理时，建议先在 DSH 的 **设置 → Agent 预设** 选择「标准」，再新建会话。子代理默认继承主会话预设；如果主会话自带很强的角色设定，可能压过这里的模型人设。

## 默认模型人设

默认文本保存在仓库根目录的 `personas.js`，Host 的配置模型与客户端编辑器共用这一份来源。

- 新安装或缺失的字段直接使用随包默认值。
- 已经保存的值始终优先；自定义文本不会被升级覆盖。
- 把字段显式保存为空字符串即可关闭默认人设，默认值不会把它重新填回去。
- 注入只作用于委派子代理，不会修改主会话或根代理的身份；人设正文按字面插入，不展开模板变量。

## 开发

需要 Node.js 与 pnpm/npm 可用的环境。

```bash
npm install
npm run build
npm test
node scripts/check-package.mjs
```

`client.js` 是 `scripts/build-client.mjs` 的生成物，不直接手改；修改 `src/client/runtime.js`、`styles.css`、`locales.json` 或美术资源后要重新构建。

部分端到端回归需要本机安装 Microsoft Edge，并传入一个全新的临时目录，例如：

```bash
node scripts/test-review-fixes.mjs .tmp-review
node scripts/test-crew-layout.mjs .tmp-layout
node scripts/test-attachments.mjs .tmp-attachments
```

### 目录

| 路径 | 用途 |
|---|---|
| `index.js` | DSH Host 入口：模型人设的配置模型与系统提示词注入 |
| `personas.js` | 八套随包默认人设的唯一真源 |
| `src/client/runtime.js` | 工作室前端运行时：舞台、角色、群聊、输入框与纸飞机 |
| `src/client/styles.css` | 工作室界面与动画样式 |
| `src/client/locales.json` | 客户端中英文文案 |
| `scripts/build-client.mjs` | 把运行时、样式、词条与压缩后的美术资源打进 `client.js` |
| `client.js` | 可直接加载的生成物，已经内嵌全部所需美术 |
| `assets/` | 64 帧角色立绘、三张办公桌、两套背景与插件图标 |
| `scripts/test-*.mjs` | 纯逻辑、Host 契约与无头浏览器回归 |

## 隐私与权限

- 读取限于当前 DSH 会话和公开的子代理目录、消息、工具与用量投影；归档只影响插件里的展示状态，不删除、不停止真实会话。
- 所有设置与角色映射保存在当前 DSH 浏览器本地；模型人设由 DSH 自己的配置系统保存。
- 插件没有自建网络服务，也不上传聊天内容。对话里出现的远程图片只有用户点击后才由浏览器直接请求。

## 许可

代码以 [MIT License](./LICENSE) 发布。产品名称、模型名称与官方图标归各自权利人所有；仓库中的角色立绘与场景图仅作为本插件的界面资源。
