# Zroutery

[English](README.md) | 简体中文 | [繁體中文](README.zh-TW.md)

[![CI](https://github.com/hemingtsai/Zroutery/actions/workflows/ci.yml/badge.svg)](https://github.com/hemingtsai/Zroutery/actions/workflows/ci.yml)
[![Packaging](https://github.com/hemingtsai/Zroutery/actions/workflows/packaging.yml/badge.svg)](https://github.com/hemingtsai/Zroutery/actions/workflows/packaging.yml)
[![release](https://img.shields.io/badge/release-1.0.0--rc.2-blue)](https://github.com/hemingtsai/Zroutery/releases)
[![license](https://img.shields.io/badge/license-MIT-green)](https://github.com/hemingtsai/Zroutery)
[![rust](https://img.shields.io/badge/rust-1.90-dea584)](https://github.com/hemingtsai/Zroutery)
[![platform](https://img.shields.io/badge/platform-macOS%2011%2B%20%7C%20Windows-blue)](#平台支持)

Zroutery 是一个本地 LLM 网关：把多家模型供应商接到同一个本地地址，统一处理协议转换、路由、预算和用量统计。

客户端用哪种协议都行——Anthropic、OpenAI Chat、OpenAI Responses、Gemini；Claude Code、Codex、Chatbox 或任意 SDK 指向 `http://127.0.0.1:8787` 即可使用，请求失败会自动切换到下一个模型。macOS 和 Windows 上是常驻菜单栏 / 托盘的桌面应用，也可以不开界面，只跑代理进程。

![总览](docs/images/overview.png)

## 功能

- **多协议**：支持 Anthropic、OpenAI Chat、OpenAI Responses、Gemini 四种客户端协议；上游支持 Anthropic Messages 或 OpenAI 兼容的 Chat Completions/Responses，也支持 OpenCode Zen、OpenCode Console 和决策模型。
- **主题与插件**：仪表盘内置多套主题和本地插件包管理；插件可不重启重载，供应商也可以使用 OpenCode 客户端身份。
- **可选历史插件**：星驰原生历史插件包按插件安装设置 Responses 历史阈值，只在存在安全切分点时改写超出阈值的历史；详见[运维手册](docs/development/runbook.md#xingchi-native-history-policy)。
- **模型分档**：模型分为 fast / standard / reasoning / frontier 四档，客户端只写 `standard-class`，由优先级、路由策略和上游健康状态决定实际使用的模型。
- **失败转移**：按错误类型决定重试或切换模型；模型连续失败触发熔断，熔断期间通过半开探针探测恢复，失败转移次数和熔断参数均可配置，也能为单个模型设置失败阈值和冷却时长；还可以手动熔断模型一段时间并提前恢复。
- **预算控制**：按总量、供应商或档位设置日 / 月上限，超限后可拒绝请求或自动降级到更便宜的档位；账本落盘，重启不丢。
- **密钥安全**：API key 存入系统凭据库（macOS 钥匙串 / Windows 凭据管理器），配置文件只保存引用，不出现密钥本身。唯一例外是供应商的 `extra_headers`：该映射会写进配置文件，不要把凭据放在那里。
- **隐私**：请求和回复正文不落盘，请求记录只保存元数据，上游错误正文写入前截断。

## 快速开始

环境：Rust 1.90（Tauri 2.12 要求的最低版本）、Node 22 和 pnpm 11。

```sh
rustup toolchain install 1.90.0
rustup override set 1.90.0     # 可选：固定本目录的版本
corepack enable                # 提供 pnpm
pnpm install

pnpm dev      # 启动开发模式
pnpm build    # macOS 出 .app/.dmg，Windows 出 .msi 和 NSIS 安装器
```

桌面版启动后没有 Dock 图标，只有菜单栏 / 托盘里的一份菜单：打开主窗口、启停网关、复制地址和 token，退出也在里面。关掉窗口程序不退出，代理继续运行。

不开界面、只跑代理：

```sh
cargo run -p zroutery-headless
```

无界面模式下 key 从环境变量读取，比如 `ZROUTERY_KEY_PROVIDER_DEEPSEEK=sk-...`（供应商 `provider:deepseek` 对应这个变量名）。配置目录用 `ZROUTERY_CONFIG_DIR` 指定；多个实例要共用用量记录时，让 `ZROUTERY_RUNTIME_DB` 指向同一个 `runtime.sqlite3`。无界面选项见[运维手册](docs/development/runbook.md#start-and-stop)。

## 配置

1. 在**供应商**页填写名称、协议（Anthropic、OpenAI 兼容、OpenCode Zen/Console 或决策模型）和**默认上游 URL**。如果中转服务为 Chat Completions、Responses 或 Messages 分配了不同地址，展开**按协议设置**逐项填写，留空则继承默认地址。在详情里添加 API key，密钥直接存入系统凭据库；Zen 免费层没有密钥输入框，Console 使用登录后已存储的 OAuth 凭据；指向本机回环地址（localhost、127.0.0.0/8 或 ::1）的供应商同样不需要密钥，行状态保持绿点且详情不显示密钥输入框（`ui/src/pages/providers/kindMeta.ts::isLocalHost`）。支持从 CC Switch 批量导入。决策模型的决策路径与置信阈值在失焦或回车提交时保存，不逐键保存；阈值范围为 0.5–1（`ui/src/pages/providers/ProviderDrawer.tsx::ProviderDrawer`、`crates/zroutery-core/src/config/validate.rs#L371-L382`）。

   ![供应商](docs/images/providers.png)

2. 在**模型**页拉取供应商目录并添加要用的模型。OpenCode Console 使用已登录 Console 配置中的目录。决策模型没有模型目录，需按 id 手动添加。目录筛选框按 Esc 只清空筛选，不关闭导入面板，也不清除已勾选的模型；加载中与空目录结果使用共享状态原语（`ui/src/pages/models/CatalogueImport.tsx::CatalogueImport`、`ui/src/components/states.tsx::Failure`）。每一条目录行与其他选模型处读取同一组模型字段：供应商、名称、上下文窗口、能力、思考强度档位与上游协议；已配置的模型读取其已配置条目（`ui/src/pages/models/CatalogueImport.tsx::CatalogueImport`、`ui/src/components/modelPicker.tsx::ModelSummary`、`ui/src/modelChoices.ts::catalogueChoice`）。目录面板只画有上限的首屏并说明省略了多少行；可随时刷新目录，拉取失败时通过共享 Failure 原语在面板内保留原因并提供「重试」；支持全选与清空；已选计数覆盖整个目录（被筛选隐藏的勾选仍计入并会被导入）；每行显示价格（`ui/src/pages/models/CatalogueImport.tsx::CatalogueImport`）。

3. **模型**页给每个模型定档。没有定档的模型仍可以用完整 id 调用，只是不参与 `*-class` 路由，页面会持续提示。档位名称可以自定义（`fast-class`、`haiku-class`、`luna-class` 都可以），在设置里修改。

   ![模型](docs/images/models.png)

4. **路由**页给每个档位排优先级，默认按数字，也可以改为按实测延迟和价格选举；同时设置失败转移次数和熔断参数。排好后页面按实际尝试顺序显示每档的候选模型。

   ![路由](docs/images/routing.png)

## 接上客户端

网关默认监听 `http://127.0.0.1:8787`，端口和监听地址都可以改。四种协议各有入口：

| 客户端协议 | 入口 |
| --- | --- |
| Anthropic Messages | `POST /v1/messages` |
| OpenAI Chat Completions | `POST /v1/chat/completions` |
| OpenAI Responses | `POST /v1/responses` |
| Gemini generateContent | `POST /v1/generateContent` |

另外有 `GET /v1/models`（列出所有可调用的 id）、`GET /v1/status` 和 `GET /health`（唯一不需要鉴权的接口）。鉴权支持 `x-api-key` 和 `Authorization: Bearer`，token 在「网关」菜单里复制。

Claude Code：

```sh
export ANTHROPIC_BASE_URL=http://127.0.0.1:8787
export ANTHROPIC_AUTH_TOKEN=<粘贴 token>
export ANTHROPIC_MODEL=standard-class
```

使用服务端 auto 模式时，开启 **自动审查** 和 **Claude Code 服务端 auto 审核**，并向模型池加入可信的审核模型。原生审核结果原样保留；其他上游由本池审核，逐工具结果随流式终态返回。审核模型会看到会话及工具输入，实际用量单独记账。这是客户端协议兼容，不代表官方私有分类器或官方免费审核资格。详见 [Auto 审核](docs/development/reference/request-purpose.md#embedded-claude-code-auto-review)。

OpenAI 系客户端：

```sh
export OPENAI_BASE_URL=http://127.0.0.1:8787/v1
export OPENAI_API_KEY=<粘贴 token>
```

## 数据放在哪

| 内容 | 位置 | 说明 |
| --- | --- | --- |
| 配置 | `config.json`：macOS 在 `~/Library/Application Support/app.zroutery.desktop/`，Windows 在 `%APPDATA%\app.zroutery.desktop\`，可用 `ZROUTERY_CONFIG_DIR` 覆盖 | 不含供应商密钥；本地网关 token 和自定义 `extra_headers` 会存在这里。文件损坏时先备份一份，再用默认值启动 |
| API key | 系统凭据库（macOS 钥匙串 / Windows 凭据管理器） | 配置里只有 `key_ref` |
| 预算账本 | 配置目录下的 `spend.json` | 定时和退出时写盘 |
| 运行时库 | 配置目录下的 `runtime.sqlite3`，或 `ZROUTERY_RUNTIME_DB` | 用量历史、导入历史和记账事实 |
| 学习轨迹 | 配置目录下的 `ml/traces.jsonl` | 仅在影子评估或已提升模型运行时追加；由操作者显式清空 |
| 请求记录、健康、延迟统计、Responses 会话 | 内存 | 有上限，重启清空 |

## 平台支持

- **macOS 11+**：提供 `.app` 和 `.dmg`；常驻菜单栏；开机启动通过 LaunchAgent 实现。签名是 ad-hoc，没有公证。
- **Windows**：提供 `.msi` 和 NSIS 安装器。
- **Linux**：不是支持的发布目标。没有 Linux 打包配置；`src-tauri/Cargo.toml` 中确实包含 Linux 凭据库依赖，因此源码构建或许能运行，但未经验证、也不随版本发布。
- **上游**：Anthropic、OpenAI 兼容（Chat Completions 或 Responses）、OpenCode Zen/Console，以及只回答判定问题、不做对话的决策模型；Gemini 只能作为客户端入口协议，不能作为上游。

## 统计

**活动**页列出每个请求的入口协议、实际使用的模型、尝试次数、延迟、token 和花费，并按模型汇总成功率和支出；熔断计数可以单独清零。自动审查产生的侧请求单独统计，不和主流量混在一起。

![请求记录](docs/images/activity.png)

预算在**设置**页配置，页面上同时显示已用量和限额。

## 学习型路由

桌面构建包含 `ml` 模块，但默认关闭：不采集、不训练、不影响选路。开启影子模式后，每个请求会多记录一条对照数据（按模型打分会选谁），实际路由不受影响。应用晋升模型由操作者触发——界面、桌面 IPC 或已认证的 `/v1/ml/promote` 接口——没有定时任务。

![学习型路由](docs/images/learning.png)

## 文档

- [贡献指南](CONTRIBUTING.md)：开发环境、提交规范和验证入口。
- [运维手册](docs/development/runbook.md)：启动、停止、发布、回滚和恢复。
- [参考文档](docs/development/reference/README.md)：协议、路由、记账、账号、插件和界面参考。
- [架构](docs/development/architecture.md)：分层、边界和不变量。
- [开发流程](docs/development/WORKFLOW.md)：分支模型、提交和文档同步。

## 许可

MIT（见 `Cargo.toml` 的 `license`）。

## 事实来源

- Rust 最低版本与 Node/pnpm 固定版本：`Cargo.toml::rust-version`、`package.json::packageManager`、`package.json::scripts`、`.github/workflows/ci.yml::setup-node`。
- Rust 依赖固定版本：`crates/zroutery-core/Cargo.toml::dependencies`、`crates/zroutery-plugin-host/Cargo.toml::dependencies`、`src-tauri/Cargo.toml::dependencies`；解析后的版本记录在 `Cargo.lock`。
- 默认监听地址、端口与请求体上限：`crates/zroutery-core/src/config/server.rs::ServerConfig`。
- HTTP 路由：`crates/zroutery-core/src/server/handlers.rs::build_app`。
- 上游协议与地址选择见 `crates/zroutery-core/src/config/provider.rs::ProviderKind`、`crates/zroutery-core/src/config/provider.rs::ApiSurface`、`crates/zroutery-core/src/config/provider.rs::ProviderKind::is_decision`、`crates/zroutery-core/src/config/registry.rs::ProviderConfig::dialect`、`crates/zroutery-core/src/config/registry.rs::ProviderConfig::chat_url`。
- 供应商类型的密钥与目录例外：`ui/src/pages/providers/kindMeta.ts::needsKey`、`ui/src/pages/providers/ProviderDrawer.tsx::ProviderDrawer`、`crates/zroutery-core/src/opencode/console.rs::discover`、`ui/src/pages/models/CatalogueImport.tsx::CatalogueImport`。
- 上游客户端身份：`crates/zroutery-core/src/config/provider.rs::AUTO_IDENTITY_HEADERS`、`crates/zroutery-core/src/config/provider.rs::resolve_client_identity`。
- 界面文案：`ui/src/i18n/en.ts::en` 是键集合；`ui/src/i18n/zh.ts::zh` 与 `ui/src/i18n.zhTW.ts::zhTW` 只保存与其所继承语言不同的条目，三种语言完全相同的文案只保留一个键。
- 主题与插件端面：`crates/zroutery-plugin-api/src/capability.rs::Capability`、`crates/zroutery-plugin-api/src/manifest.rs::PluginManifestV1`、`crates/zroutery-plugin-api/src/options.rs::OptionsSchemaV1`、`crates/zroutery-core/src/config/plugin.rs::PluginInstanceConfig`、`ui/src/themes/registry.ts`、`scripts/plugin_theme_test.py`、`scripts/theme_sources/manifest.json`。
- 打包目标：`src-tauri/tauri.conf.json::bundle`。
- 配置文件与网关 token：`src-tauri/src/store.rs::FILE_NAME`、`src-tauri/src/store.rs::generate_token`。
- Linux 凭据依赖：`src-tauri/Cargo.toml::keyring`。
- 服务端 auto 审核（空候选池使用共享 EmptyState）：`crates/zroutery-core/src/server/pipeline/safeguards/mod.rs::ReviewContext`、`ui/src/pages/routing/AutoModeDrawer.tsx::AutoModeDrawer`。
- 数据位置：`src-tauri/src/platform.rs::default_config_dir`、`crates/zroutery-core/src/runtime_store.rs::RuntimeStore`、`crates/zroutery-core/src/runtime_store.rs::RuntimeStore::usage_snapshot`。
- 可选历史插件：`crates/zroutery-core/src/plugin/responses_history.rs::pack`、`crates/zroutery-core/src/plugin/responses_history.rs::archive`、`src-tauri/src/plugins/bindings.rs::HostBindings::synthesize`。
