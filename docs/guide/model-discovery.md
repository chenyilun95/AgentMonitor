# 本机模型发现与 API 检测

创建 Agent 页的模型列表由 **实际执行 AgentMonitor 的服务器** 提供。浏览器或 relay 不提供凭据。

## 原生 Agent 模型

- CLI 是否安装与模型是否授权是两件事。模型目录均为**候选**，不是可用性承诺。
- Codex 从 `$CODEX_HOME/models_cache.json`（默认 `~/.codex`）发现模型。
- Claude 从 CLI 帮助、`$CLAUDE_CONFIG_DIR/settings.json`（默认 `~/.claude`）的 `model` 和模型环境变量发现候选。
- 两者都可通过管理员目录增加候选，或在创建页输入任意自定义 ID。未发现的旧模型不会自动被替换。
- CLI 版本仅用于原有推理参数兼容判断，不推断新模型授权。没有发现模型时列表保持为空，仍保留“默认”和已保存的自定义 ID。
- 原生 Agent 继续使用原有 CLI 登录和配置。发现不读取 OAuth 凭据、不切换登录、不修改项目配置。
- 这是服务用户级发现，不解析每个项目的覆盖配置，也不证明工具、图片、权限交互和恢复会话兼容。

## 管理员目录

默认读取 `~/.config/agent-monitor/models.json`（遵循 `XDG_CONFIG_HOME`），也可设置服务进程的 `MODEL_CATALOG_FILE`。
参考 `docs/examples/model-catalog.json`。其中型号是本次 MR 测试场景的候选示例，不是官方最新型号目录或其他电脑的授权清单。
样例中的 `gateway.example.com` 是占位地址，使用前必须替换为本机管理员认可的实际网关地址。

- `runtimes.codex.models` / `runtimes.claude.models`：仅给原生运行器增加候选 ID。
- `connections`：**独立的 API 检测连接**，不会为 Agent 选择或注入对应密钥。
- `id`：本机唯一连接 ID；`label`：公开显示名称。
- `protocol`：`responses`、`chat-completions`、`anthropic`。
- `baseUrl`：可信管理员配置的协议根地址，不含末尾的 `responses`、`chat/completions` 或 `messages`。
- `keyEnv` / `keyFile`：二选一。前者引用服务进程环境变量；后者引用本机纯文本密钥文件（支持 `~/`）。不支持直接把密钥写进目录。
- `auth`：可选 `bearer` / `x-api-key`。Anthropic 默认 `x-api-key`，其他协议默认 `bearer`；MR 的 Anthropic 连接用 `bearer`。
- `chatTokenParameter`：Chat Completions 可选 `max_tokens` / `max_completion_tokens`，默认后者，MR 示例使用前者。输出上限 512 tokens。
- `models`：允许显式验证的模型白名单。新模型加到文件后点击刷新即可，无需修改或发布前端。

不同机器独立安装 CLI、配置登录和目录；不自动复制其他电脑的密钥。本地没有 key 时显示“缺少凭据”；原生 OAuth 登录是否有效仍是“未知”，不会据此判定未登录。
端点仅允许 HTTPS 或 HTTP loopback；禁止 URL 用户信息、查询参数和重定向。配置文件必须由可信管理员管理，浏览器不能提交地址或密钥路径。
已有 API 与原生 CLI 即使使用同名模型，也不能互相继承验证结果。

## 发现与验证

启动时异步发现，或手动“刷新本机发现”。只执行 CLI `--version` / `--help` 和读取上述本机文件，不请求模型、不调用远端 `/models`。
MR 不支持列举模型的场景由管理员目录和自定义 ID 补足，不能因目录接口 404 判定模型不可用。

点击“验证所选 API 模型”需确认可能产生费用。仅发固定短提示和有限输出，无工具、无项目内容；默认 20 秒超时、最多两个并发、同一目标去重。
验证只接受本机目录中的连接与模型。使用 Node 的服务端 `fetch` 网络环境，不解析 CLI 专属代理或项目代理设置；网络不通标为请求失败，不冒充权限问题。
API 结果包含检测时间、完整请求耗时（不是流式首 token 时延）、状态和 HTTP 状态码。错误正文、端点、路径、密钥和内部指纹不返回浏览器。

- 401/403：只标记该连接该模型认证/授权失败。
- 429、5xx、超时等：本次失败，不永久禁用模型。`Retry-After` 和至少一分钟冷却限制重复调用。
- `lastSuccessAt` 在临时失败时保留，表示同连接/凭据曾成功，不替代当前健康状态；配置或密钥变更后失效。
- 成功只表示 API 文本请求完成；始终不标为 Agent 已验证。
- 正常证据五分钟过期，长冷却期间保留失败结果；刷新/验证时重新读取配置和凭据。密钥或连接变化使旧证据失效。
- GET 只读缓存；本机文件变更在刷新或下次显式验证时生效，不进行自动付费重测。

Gemini 当前出现在独立 API 检测目录，**尚不能创建 Gemini Agent**。真正的 Gemini 运行器、Agent 工具往返/续接验证、项目级能力、实际运行结果回写和可执行的多连接切换属于后续阶段。

## API

- `GET /api/settings/runtime-capabilities`：缓存的原生能力、候选来源和脱敏 API 目录。启动未完成时 `discoveryState: pending`。
- `POST /api/settings/runtime-capabilities/refresh`：不计费刷新，并发请求合并。
- `POST /api/settings/runtime-capabilities/verify`：JSON `{ "connectionId": "mr-responses", "modelId": "gpt-6.2-astra", "confirmBillable": true }`；返回 `ModelVerification`。

接口沿用应用现有登录保护和 relay 路径。若开放到不可信网络，必须配置 `DASHBOARD_PASSWORD`。
未知 Agent `provider` 返回 400，不再误归到 Claude。旧的缺省 provider 和持久化数据格式不变。
