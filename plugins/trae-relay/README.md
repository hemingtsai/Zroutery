# Trae 反代 — 规划文档（先写文档，未实现）

> 状态：**规划/未实现**。本仓库目前**没有** `trae-relay` 插件、没有 Trae provider、
> 没有任何 Trae 相关代码或测试；本文件只把「反代 Trae」讲清楚，区分**已验证事实**、
> **本仓库可用构件**与**仍未知、必须先验证**的部分。不声称任何 Trae 端点可用。
> 「先写个文档」：实现之前，先用一次 spike 把下面的未知项逐个测实。

## 0. 先把“Trae 反代”说清楚（两种相反方向）

| 方向 | 含义 | 是否需要 Zroutery 插件 | 现状 |
|---|---|---|---|
| **A. Trae → Zroutery** | Trae 作为**客户端**，把模型请求发给 Zroutery | **不需要新插件**——Zroutery 本身就是反代 | 可用路径，见下；**本仓库未做 Trae 客户端实测** |
| **B. Zroutery → Trae** | `trae-relay` 插件，把 Zroutery 的对话中继到 **Trae 自己的模型后端** | 需要新插件 | **未实现；且 Trae 是否暴露上游模型 API，公开文档里看不到** |

“Trae反代”在中文语境里两种读法都通；本文两者都写，并建议**先按 A 验证**，只有
当 Trae 被证明提供对外模型 API 时才考虑 B。

## 1. 方向 A：Trae → Zroutery（今天就能试，无需插件）

**Zroutery 侧（本仓库已实现，可引用源码）：** 本地 LLM 网关，默认 `127.0.0.1`
+ 端口 `8787`，**`require_auth` 默认开**，本地 access token；暴露
`POST /v1/chat/completions`（OpenAI Chat）、`POST /v1/messages`（Anthropic）、
`POST /v1/responses`、`GET /v1/models`、`GET /v1/models/{id}`、`GET /v1/status`
（`crates/zroutery-core/src/server/handlers.rs`、`crates/zroutery-core/src/config/server.rs`）；
headless 同一套（`crates/zroutery-headless`，打印 token）；Zroutery 自己在上游
对 `host.protocol.*` 做身份/整形。**Zroutery 不需要为 Trae 写任何代码。**

**Trae 侧（官方文档可验证，非本仓库实测）：** Trae 是字节跳动的 AI IDE
（国际 `trae.ai`、国内 `trae.cn`/`trae.com.cn`，“TraeCode”）。添加自定义模型：
设置 → 模型/Add Model → 自定义模型；选 **API 格式** `OpenAI Chat Completions`
（兼容 `/v1/chat/completions`）或 `Anthropic Messages`（兼容 `/v1/messages`）；
填**自定义请求地址 + 模型 ID + API 密钥**（+ 可选展示名）；**「完整 URL」开关**：
关 → 按所选格式拼接路径（OpenAI 填以 `/v1` 结尾基础地址、Anthropic 填主机根），
开 → 填完整路径；**模型 ID 手填、不拉取列表**；**保存时做连通/鉴权检测，失败不
指名字段**；**Auto 模式只用内置模型**，要用自定义模型需手动选；本地
Ollama 例子 `http://localhost:11434`(+`/v1`) 说明 http/localhost 可配；国际/国内
菜单措辞不同、流程一致。**来源：docs.trae.ai/ide/models、docs.trae.cn/ide_custom-models、
TraeCode 集成文档等（联网核对 2026-11-28）；本仓库无 Trae 客户端实测。**

**A 的接线（建议，未实测）：** Trae API 格式选 OpenAI Chat Completions（或
Anthropic Messages）；请求地址指向 Zroutery `http://127.0.0.1:8787/v1`
（完整 URL 关；或完整 URL 开填 `http://127.0.0.1:8787/v1/chat/completions` /
`http://127.0.0.1:8787/v1/messages`）；API 密钥填 **Zroutery 的 auth token**
（不是上游 key；上游 key 在 Zroutery 自己的 keyring）；模型 ID 用 Zroutery
`GET /v1/models` 返回的 exposed id；关掉 Auto。**未验证：Trae 是否接受
`http://127.0.0.1`、token 头名、是否要 https、是否检测时会带额外字段。**

## 2. 方向 B：`trae-relay` Zroutery 插件（Zroutery → Trae，规划，未实现）

**前置问题（未知，必须先验证，不要臆造）：Trae 是否提供「对外」的模型 API？**
官方文档目前只描述 **Trae 消费** 上游（`Host OpenAI Chat Completions` /
`Anthropic Messages`、自己的 base URL+key），**没有显示 Trae 自身暴露一个可被
第三方调用的 OpenAI 兼容模型端点、也没有公开的“用 Trae 登录 token 当上游 key”**
方案。Trae 的模型后端（自研/合作模型、计费、Coding/Agent Plan 配额）从文档看
不是“可反代的上游”。**如果只有方向 A，B 就不成立。**

**本仓库已有的可直接复用构件（不必重造）：**
- 插件 API：`zroutery.plugin.json`（`manifest_version 1`、`host.protocol.openai_chat`
  /`host.protocol.anthropic`/`host.protocol.openai_responses`、`host.catalog.openai`/
  `host.catalog.anthropic`、`host.auth.bearer`/`host.auth.anthropic`、`extra_headers`
  静态非密白名单、`transport_profile`(但宿主暂未实现其 TLS 后端)、`shaping`
  (**v1 仅 `opencode_cli`**，其它值安装时拒绝)、`credential`（host keyring、
  `host_secret_form`、`host.auth.bearer`）、权限闭包、`provider.register`/
  `host.operation.bind`/`credential.store`/`credential.use`/`ui.contribute`；
  `crates/zroutery-plugin-api`、`crates/zroutery-plugin-host`。
- 主机传输与安全：`ProviderKind::OpenAICompatible`；**SSRF**（仅 https 公网 IP、
  DNS 固定、无 query/fragment、撤销同锁、不把 native key/extra header 改到别的 owner）；
  **发送/撤销** `PluginPort::poll_send`（+`poll_send_fingerprint`）；
  **指纹传输** `wreq`/BoringSSL（仅 `opencode_cli`，Windows/macOS）；
  `crates/zroutery-core/src/upstream/*`。
- 范式可抄：`plugins/opencode-zen/`（匿名 + `opencode_cli` + `host.catalog.openai`
  登记 + 指纹传输）、`plugins/workbuddy/`（bearer token keyring + `extra_headers`
  身份头 + `/v2` 路径容错）、`plugins/pack.py`、
  `crates/zroutery-plugin-host/tests/community_packages_test.rs`。

**B 的最小设计（条件成立后）：** `id`、`host.protocol.*` 选对真实 Trae wire、
`base_url`（**https**，来自可验证的 Trae 上游，非 `127.0.0.1`）、`credentials`
（`kind api_key`、`host_keyring`、只发给 Trae origin、`host.auth.bearer`/`anthropic`
按实测）、`extra_headers`（身份头，仅白名单非密）、**不叠加 `opencode_cli`**
（除非实测 Trae 同样要求该整形/指纹——那就另评，不要假设）、`host.catalog.*`
拉模型或手动添加、**不开放额外端口、不跑后台、不把令牌写进配置/日志**。

## 3. 必须先验证的 Trae 侧事实（spike 清单，全部未证）

1. Trae 是否提供**对外**模型 API（base URL、endpoint 形状、是否 OpenAI/Anthropic
   兼容或私有 wire）；不是“Trae 消费上游”。
2. 鉴权：key 名/header/`Bearer` 格式/与 Trae 登录 token 的关系/刷新/作用域。
3. **TLS 指纹**：像本仓库已证的 Zen（BoringSSL-only）与 WorkBuddy（疑似 JA3/JA4），
   Trae 是否接受 `reqwest`/`native-tls`；若需精确指纹，指纹传输可复用但需另评。
4. 模型 ID、目录端点、能力；限流；**条款是否允许第三方反代**；本地 vs 远程。
5. Trae 客户端侧（方向 A）是否真接受 Zroutery 本地 http + token。

## 4. 明确不做 / 不声称

- 不读写 Trae 的本地配置/登录 token 做反代；不碰他人文件；**不读取、打印或提交任何令牌**。
- **不额外开放端口；不运行后台进程**（与本仓库约束一致；Zroutery 自身的本地
  proxy 是其产品本身，另说）。
- 不假设 Trae 提供上游；不声称任何 Trae 端点已实测。

## 5. 若要落地（建议顺序）

1. **先验证方向 A**（Trae → Zroutery）：真实 Trae + 本地 Zroutery + token + 模型，
   实测连通与对话；写一个 Trae 接线小文档。
2. **只有先证明 B 前置**（Trae 有对外 API + 条款允许 + TLS 形状可过）才建
   `trae-relay`：spike（MITM 捕获 + 对照 transport：Schannel/OpenSSL/rustls vs
   BoringSSL，像本仓库 `docs/archive/records/opencode-zen.md`）→ 脚手架
   `plugins/trae-relay/`（`zroutery.plugin.json`+`ui.mjs`+`pack`）→
   社区包测试 → 真实对话 → 文档 + **独立评审 + 台账 + 门禁**
   （`docs_verified.py --write`、横幅对齐、`docs_check`、`docs_review`、
   `docs_contracts`、feature matrix、MSRV、commit contract）→ 提交/推送。

## 6. 事实来源

- 本仓库：`crates/zroutery-core/src/server/handlers.rs`、`config/server.rs::default_port`、
  `crates/zroutery-headless`、`zroutery-plugin-api`、`zroutery-plugin-host`、
  `crates/zroutery-core/src/upstream/*`、`crates/zroutery-core/src/plugin/*`、
  `plugins/opencode-zen/*`、`plugins/workbuddy/*`、`plugins/pack.py`、
  `docs/archive/records/opencode-zen.md`。
- 联网核对（2026-11-28，未做本地实测）：docs.trae.ai/ide/models；docs.trae.cn/ide_custom-models；
  TraeCode/Trae international & China 集成文档；Trae + Ollama 本地模型文档与社区贴；
  关于「完整 URL」开关、API 格式、模型 ID 不拉取、保存检测、Auto 模式不用自定义模型的说明。
- **未证明项**见第 3、4 节；**方向 A 在本仓库未做 Trae 客户端实测**。
