# Copilot 本地代理

> **项目迁移：** 本项目已改用 Rust 实现，后续开发已迁至 [dianhsu/copilot-proxy-rs](https://github.com/dianhsu/copilot-proxy-rs)。以下说明仅适用于本仓库的 Electron 版本。

单用户 Electron 应用。使用有 Copilot 访问权限的 GitHub 账号登录，然后把支持 OpenAI 兼容协议的客户端连接到本机。

## 启动

安装 Node.js 22.12 或更新版本，在项目目录运行：

```sh
npm install
npm start
```

点击「连接 GitHub」，在系统浏览器中输入窗口显示的设备码并授权。窗口显示「Copilot 已连接」后，将 Base URL 和「复制 API Key」取得的密钥填入客户端。仅监听 127.0.0.1，关闭或最小化窗口会收起到系统托盘（macOS 菜单栏），代理继续工作。主窗口和托盘菜单均可查看监听状态、启动或停止代理服务。停止服务会释放端口并断开当前请求，应用和登录状态保留。停止期间可保存新端口，再次启动服务时生效。重新打开应用时默认启动服务。

安装版可在「运行设置」中开启登录系统时后台启动。监听端口默认 4141，修改后立即生效并保存；端口被占用时原监听保持可用。切换成功后请更新客户端 Base URL。环境变量优先于已保存端口，临时覆盖可运行 `COPILOT_PROXY_PORT=4242 npm start`（macOS/Linux）。

## 接口

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET | /v1/models | 获取上游模型 ID |
| POST | /v1/chat/completions | Chat Completions，支持 SSE |
| POST | /v1/responses | Responses，支持 SSE |

所有接口均使用本地密钥进行 Bearer 认证。模型与协议的可用性取决于当前 Copilot 账号。macOS 上登录令牌和本地密钥使用 Electron safeStorage 加密保存。系统加密不可用时仅保存在内存中。

复制 API Key 后在 macOS 终端验证：

```sh
curl -sS http://127.0.0.1:4141/v1/models -H "Authorization: Bearer $(pbpaste)"
```

运行 `npm test` 可用模拟上游验证转发逻辑，无需登录。GitHub 设备流和令牌交换沿用 dianhsu-world 的适配方式，使用的 Copilot 令牌接口属于上游内部接口。

## 桌面安装包

在 [GitHub Releases](https://github.com/dianhsu/copilot-proxy/releases) 下载对应架构的文件。Windows x64 使用 EXE，Apple 芯片的 Mac 使用 arm64 DMG，Intel Mac 使用 x64 DMG。macOS 应用使用 ad-hoc 签名，发布前会校验 DMG 内的应用完整性。目前尚无 Apple Developer ID 签名和公证。首次打开时，如果 macOS 提示无法验证开发者，确认下载来源后可在「系统设置 → 隐私与安全性」中选择「仍要打开」。

## 发布新版本

在 main 分支执行 `npm version patch`（或 minor、major），然后执行 `git push origin main --follow-tags`。推送与 package.json 版本一致的 v 开头标签后，GitHub Actions 会测试、构建三个安装包，全部成功后统一发布并附上 SHA-256 校验文件。

## 用量统计

在主窗口展开「用量统计」，可按小时、日、月或总计查看全部模型或指定模型的请求数、失败数、输入、输出与总 token。按请求结束时本机的日期和时间归档。从安装此版本起统计经过代理的生成请求，鉴权失败和模型列表查询不计入。上游未报告总 token 的请求计入「缺总量」，各字段只累计已知值。数据保存在本机 SQLite 中，仅保存按小时和模型汇总的计数。

## Chat 模型的 Responses 兼容层

客户端继续调用 `POST /v1/responses`。代理读取 Copilot 模型目录中的 `supported_endpoints`，优先使用原生 Responses；仅支持 Chat Completions 的模型会改走 `/chat/completions`，再转换为 Responses JSON 或 SSE。模型目录按登录账号缓存五分钟。能力未知时先尝试原生接口，只有明确的协议不支持错误才会重试 Chat。

转换支持文本、用户图片 URL、instructions、函数工具及工具结果、多轮消息历史、输出 token 限制和用量统计。流式客户端会收到文本和函数参数增量，以及完成、中断或失败事件。多轮调用请在 input 中传回消息及工具历史。Chat 转换不提供服务端会话存储、previous_response_id 或推理摘要；不支持的这些参数返回 HTTP 400。Codex 自动附带的可选 `web_search` 和 `web_search_preview` 在 Chat 转换时会被略过，其他函数工具仍可调用。明确指定网页搜索，或要求必须调用工具且只有网页搜索可选时，代理返回 HTTP 400。原生 Responses 请求保留搜索工具，由上游处理。

Codex 的 `namespace` 函数工具会转换为独立的 Chat 函数；返回给 Codex 时恢复原命名空间和函数名。若 Codex 只显示 “The model provider rejected the request”，请在代理的「请求日志 → 仅错误」中查看同一次请求的模型、上游接口、HTTP 状态和错误码；这条提示本身不能区分参数错误、账号权限和配额问题。

## Codex 模型目录

在支持 `model_catalog_url` 的 Codex 中，可将以下配置合并到 `~/.codex/config.toml`。如果调整过代理端口，请同步修改两个 URL。

```toml
model_provider = "copilot_proxy"

[model_providers.copilot_proxy]
name = "Copilot Proxy"
base_url = "http://127.0.0.1:4141/v1"
model_catalog_url = "http://127.0.0.1:4141/codex/models"
wire_api = "responses"
env_key = "COPILOT_PROXY_API_KEY"
```

将应用中「复制 API Key」取得的本地密钥设为启动 Codex 的进程环境变量 `COPILOT_PROXY_API_KEY`。例如在 macOS 终端复制密钥后运行 `export COPILOT_PROXY_API_KEY="$(pbpaste)"`，再从该终端启动 Codex。通过 `/model` 选择模型。

`GET /codex/models` 使用相同的 Bearer 鉴权，返回 Codex 目录 `{"models":[...]}`。目录包含上游声明支持工具调用、具有可用上下文额度、可通过原生 Responses 或 Chat 转换调用的模型；上游禁用的模型会被过滤。代理每次收到目录请求都会查询上游，使用提供商名称、工具调用和图像输入能力、推理档位、价格档位与上游公布的每百万 tokens 美元费率现场生成模型简介。长上下文费率有差异时单独列出，缺失的字段自动省略。目录反映账号可见能力，实际请求仍受模型权限、配额和转换层限制。

## 请求日志

在主窗口展开「请求日志」，默认仅显示错误，可切换到全部请求并分页查看。客户端响应头中的 `X-Request-Id` 对应表中的请求 ID。每个完成的代理请求记录开始时间、耗时、方法、接口、模型、HTTP 状态、上游接口和尝试次数。错误原因区分鉴权、请求校验、上游 HTTP 错误、网络异常及流式响应失败。SSE 发送响应头后出错时，HTTP 状态仍可能是 200，请结合错误原因排查。

日志保存在现有本机 SQLite 数据库中，滚动保留最近 10,000 次请求。不保存查询参数、请求头、请求正文、模型回复或上游自由文本错误消息。

## 应用更新

在安装版「运行设置」中点击「检查更新」。已登录 Copilot 时，代理使用当前 GitHub 账号查询最新版本；未登录时自动匿名查询。公开安装包和校验文件均匿名下载。

发现新版本后，选择「下载并安装更新」。应用从本仓库最新稳定版 Release 下载与当前架构一致的安装包，显示进度，并校验包大小和 SHA-256。安装会退出代理、中断进行中的请求。macOS 在安装目录可写时替换应用并重新打开；从 DMG 运行或目录不可写时打开已校验的 DMG 供手动安装。Windows 启动 EXE 安装程序。应用内更新从 v0.8.0 起可用；若旧版仅支持匿名检查且已被限流，可从 [Releases](https://github.com/dianhsu/copilot-proxy/releases/latest) 手动升级。
