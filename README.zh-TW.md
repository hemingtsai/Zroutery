# Zroutery

[English](README.md) | [简体中文](README.zh-CN.md) | 繁體中文

[![CI](https://github.com/hemingtsai/Zroutery/actions/workflows/ci.yml/badge.svg)](https://github.com/hemingtsai/Zroutery/actions/workflows/ci.yml)
[![Packaging](https://github.com/hemingtsai/Zroutery/actions/workflows/packaging.yml/badge.svg)](https://github.com/hemingtsai/Zroutery/actions/workflows/packaging.yml)
[![release](https://img.shields.io/badge/release-1.0.0--rc.2-blue)](https://github.com/hemingtsai/Zroutery/releases)
[![license](https://img.shields.io/badge/license-MIT-green)](https://github.com/hemingtsai/Zroutery)
[![rust](https://img.shields.io/badge/rust-1.90-dea584)](https://github.com/hemingtsai/Zroutery)
[![platform](https://img.shields.io/badge/platform-macOS%2011%2B%20%7C%20Windows-blue)](#平台支援)

Zroutery 是一個本機 LLM 閘道：把多家模型供應商接到同一個本機位址，統一處理協定轉換、路由、預算和用量統計。

客戶端用哪種協定都行——Anthropic、OpenAI Chat、OpenAI Responses、Gemini；Claude Code、Codex、Chatbox 或任意 SDK 指向 `http://127.0.0.1:8787` 即可使用，請求失敗會自動切換到下一個模型。macOS 和 Windows 上是常駐選單列 / 系統匣的桌面應用，也可以不開介面，只跑代理程序。

![總覽](docs/images/overview.png)

## 功能

- **多協定**：支援 Anthropic、OpenAI Chat、OpenAI Responses、Gemini 四種客戶端協定；上游支援 Anthropic Messages 或 OpenAI 相容的 Chat Completions/Responses，也支援 OpenCode Zen、OpenCode Console 和決策模型。
- **主題與外掛**：儀表板內建多套主題和本機外掛套件管理；外掛可不重啟重載，供應商也可以使用 OpenCode 用戶端身分。
- **選用歷史外掛**：星馳原生歷史外掛套件依外掛安裝設定 Responses 歷史閾值，只在存在安全切分點時改寫超出閾值的歷史；詳見[維運手冊](docs/development/runbook.md#xingchi-native-history-policy)。
- **模型分級**：模型分為 fast / standard / reasoning / frontier 四級，客戶端只寫 `standard-class`，由優先順序、路由策略和上游健康狀態決定實際使用的模型。
- **失敗轉移**：依錯誤類型決定重試或切換模型；模型連續失敗會觸發斷路器，斷路期間以半開探測確認恢復，失敗轉移次數和斷路器參數皆可設定，也可為單一模型設定失敗閾值與冷卻時長；還能手動熔斷模型一段時間並提前恢復。
- **預算控制**：依總量、供應商或層級設定日 / 月上限，超限後可拒絕請求或自動降級到較便宜的層級；帳本落盤，重新啟動不會遺失。
- **金鑰安全**：API key 存入系統憑證庫（macOS 鑰匙串 / Windows 認證管理員），設定檔只保存參照，不出現金鑰本身。唯一例外是供應商的 `extra_headers`：該映射會寫進設定檔，不要把憑證放在那裡。
- **隱私**：請求與回覆本文不落盤，請求記錄只保存中繼資料，上游錯誤本文寫入前會截斷。

## 快速開始

環境：Rust 1.90（Tauri 2.12 要求的最低版本）、Node 22 和 pnpm 11。

```sh
rustup toolchain install 1.90.0
rustup override set 1.90.0     # 選用：固定本目錄的版本
corepack enable                # 提供 pnpm
pnpm install

pnpm dev      # 啟動開發模式
pnpm build    # macOS 產出 .app/.dmg，Windows 產出 .msi 和 NSIS 安裝器
```

桌面版啟動後沒有 Dock 圖示，只有選單列 / 系統匣裡的一份選單：開啟主視窗、啟停閘道、複製位址和 token，退出也在裡面。關掉視窗程式不會退出，代理繼續執行。

不開介面、只跑代理：

```sh
cargo run -p zroutery-headless
```

無介面模式下金鑰從環境變數讀取，例如 `ZROUTERY_KEY_PROVIDER_DEEPSEEK=sk-...`（供應商 `provider:deepseek` 對應這個變數名）。設定目錄用 `ZROUTERY_CONFIG_DIR` 指定；多個實例要共用用量記錄時，讓 `ZROUTERY_RUNTIME_DB` 指向同一個 `runtime.sqlite3`。無介面選項見[維運手冊](docs/development/runbook.md#start-and-stop)。

## 設定

1. 在**供應商**頁填寫名稱、協定（Anthropic、OpenAI 相容、OpenCode Zen/Console 或決策模型）和**預設上游 URL**。如果中繼服務為 Chat Completions、Responses 或 Messages 分配了不同網址，展開**按協議設定**逐項填寫，留空則沿用預設網址。在詳細資料中新增 API key，金鑰直接存入系統憑證庫；Zen 免費層沒有金鑰輸入框，Console 使用登入後已儲存的 OAuth 憑據；指向本機回環位址（localhost、127.0.0.0/8 或 ::1）的供應商同樣不需要金鑰，列狀態保持綠點且詳細資料不顯示金鑰輸入框（`ui/src/pages/providers/kindMeta.ts::isLocalHost`）。支援從 CC Switch 批次匯入。決策模型的路徑與信心閾值在失焦或 Enter 提交時儲存，不逐鍵儲存；閾值範圍為 0.5–1（`ui/src/pages/providers/ProviderDrawer.tsx::ProviderDrawer`、`crates/zroutery-core/src/config/validate.rs#L371-L382`）。

   ![供應商](docs/images/providers.png)

2. 在**模型**頁拉取供應商目錄並新增要用的模型。OpenCode Console 使用已登入 Console 設定中的目錄。決策模型沒有模型目錄，需按 id 手動新增。目錄篩選框按 Esc 只清空篩選，不關閉匯入面板，也不清除已勾選的模型；載入中與空目錄結果使用共享狀態原語（`ui/src/pages/models/CatalogueImport.tsx::CatalogueImport`、`ui/src/components/states.tsx::Failure`）。每一條目錄列與其他選模型處讀取同一組模型欄位：供應商、名稱、上下文視窗、能力、思考強度擋位與上游協議；已設定的模型讀取其已設定項目（`ui/src/pages/models/CatalogueImport.tsx::CatalogueImport`、`ui/src/components/modelPicker.tsx::ModelSummary`、`ui/src/modelChoices.ts::catalogueChoice`）。目錄面板只畫有上限的首屏並說明省略了多少列；可隨時重新整理目錄，取得失敗時透過共享 Failure 原語在面板內保留原因並提供「重試」；支援全選與清除；已選計數涵蓋整個目錄（被篩選隱藏的勾選仍計入且會被匯入）；每列顯示價格（`ui/src/pages/models/CatalogueImport.tsx::CatalogueImport`）。

3. **模型**頁為每個模型分級。沒有分級的模型仍可以用完整 id 呼叫，只是不參與 `*-class` 路由，頁面會持續提示。層級名稱可以自訂（`fast-class`、`haiku-class`、`luna-class` 都可以），在設定裡修改。

   ![模型](docs/images/models.png)

4. **路由**頁為每個層級排優先順序，預設按數字，也可以改為依實測延遲和價格選舉；同時設定失敗轉移次數和斷路器參數。排好後頁面依實際嘗試順序顯示每級的候選模型。

   ![路由](docs/images/routing.png)

## 接上客戶端

閘道預設監聽 `http://127.0.0.1:8787`，連接埠和監聽位址都可以改。四種協定各有入口：

| 客戶端協定 | 入口 |
| --- | --- |
| Anthropic Messages | `POST /v1/messages` |
| OpenAI Chat Completions | `POST /v1/chat/completions` |
| OpenAI Responses | `POST /v1/responses` |
| Gemini generateContent | `POST /v1/generateContent` |

另外有 `GET /v1/models`（列出所有可呼叫的 id）、`GET /v1/status` 和 `GET /health`（唯一不需要驗證的介面）。驗證支援 `x-api-key` 和 `Authorization: Bearer`，token 在「閘道」選單裡複製。

Claude Code：

```sh
export ANTHROPIC_BASE_URL=http://127.0.0.1:8787
export ANTHROPIC_AUTH_TOKEN=<貼上 token>
export ANTHROPIC_MODEL=standard-class
```

使用伺服器端 auto 模式時，開啟 **自動審查** 和 **Claude Code 伺服器端 auto 審核**，並向模型池加入可信的審核模型。原生審核結果原樣保留；其他上游由本池審核，逐工具結果隨串流終態傳回。審核模型會看到對話及工具輸入，實際用量單獨記帳。這是客戶端協定相容，不代表官方私有分類器或官方免費審核資格。詳見 [Auto 審核](docs/development/reference/request-purpose.md#embedded-claude-code-auto-review)。

OpenAI 系客戶端：

```sh
export OPENAI_BASE_URL=http://127.0.0.1:8787/v1
export OPENAI_API_KEY=<貼上 token>
```

## 資料放在哪

| 內容 | 位置 | 說明 |
| --- | --- | --- |
| 設定 | `config.json`：macOS 在 `~/Library/Application Support/app.zroutery.desktop/`，Windows 在 `%APPDATA%\app.zroutery.desktop\`，可用 `ZROUTERY_CONFIG_DIR` 覆寫 | 不含供應商金鑰；本機閘道 token 和自訂 `extra_headers` 會存在這裡。檔案損壞時先備份一份，再用預設值啟動 |
| API key | 系統憑證庫（macOS 鑰匙串 / Windows 認證管理員） | 設定裡只有 `key_ref` |
| 預算帳本 | 設定目錄下的 `spend.json` | 定時和退出時寫盤 |
| 執行期資料庫 | 設定目錄下的 `runtime.sqlite3`，或 `ZROUTERY_RUNTIME_DB` | 用量歷史、匯入歷史和記帳事實 |
| 學習軌跡 | 設定目錄下的 `ml/traces.jsonl` | 僅在影子評估或已提升模型執行時追加；由操作者明確清空 |
| 請求記錄、健康、延遲統計、Responses 工作階段 | 記憶體 | 有上限，重新啟動清空 |

## 平台支援

- **macOS 11+**：提供 `.app` 和 `.dmg`；常駐選單列；開機啟動透過 LaunchAgent 實現。簽章是 ad-hoc，沒有公證。
- **Windows**：提供 `.msi` 和 NSIS 安裝器。
- **Linux**：不是支援的發佈目標。沒有 Linux 打包設定；`src-tauri/Cargo.toml` 中確實包含 Linux 憑證庫相依，因此原始碼建置或許能執行，但未經驗證、也不隨版本發佈。
- **上游**：Anthropic、OpenAI 相容（Chat Completions 或 Responses）、OpenCode Zen/Console，以及只回答判定問題、不做對話的決策模型；Gemini 只能作為客戶端入口協定，不能作為上游。

## 統計

**活動**頁列出每個請求的入口協定、實際使用的模型、嘗試次數、延遲、token 和花費，並依模型彙總成功率和支出；斷路器計數可以單獨歸零。自動審查產生的側請求單獨統計，不和主流量混在一起。

![請求記錄](docs/images/activity.png)

預算在**設定**頁設定，頁面上同時顯示已用量和限額。

## 學習型路由

桌面建置包含 `ml` 模組，但預設關閉：不採集、不訓練、不影響選路。開啟影子模式後，每個請求會多記錄一筆對照資料（依模型打分會選誰），實際路由不受影響。套用晉升模型由操作者觸發——介面、桌面 IPC 或已驗證的 `/v1/ml/promote` 路由——沒有排程工作。

![學習型路由](docs/images/learning.png)

## 文件

- [貢獻指南](CONTRIBUTING.md)：開發環境、提交規範和驗證入口。
- [維運手冊](docs/development/runbook.md)：啟動、停止、發佈、回滾和恢復。
- [參考文件](docs/development/reference/README.md)：協定、路由、記帳、帳號、外掛和介面參考。
- [架構](docs/development/architecture.md)：分層、邊界和不變量。
- [開發流程](docs/development/WORKFLOW.md)：分支模型、提交和文件同步。

## 授權

MIT（見 `Cargo.toml` 的 `license`）。

## 事實來源

- Rust 最低版本與 Node/pnpm 固定版本：`Cargo.toml::rust-version`、`package.json::packageManager`、`package.json::scripts`、`.github/workflows/ci.yml::setup-node`。
- Rust 相依固定版本：`crates/zroutery-core/Cargo.toml::dependencies`、`crates/zroutery-plugin-host/Cargo.toml::dependencies`、`src-tauri/Cargo.toml::dependencies`；解析後的版本記錄於 `Cargo.lock`。
- 預設監聽位址、連接埠與請求本文上限：`crates/zroutery-core/src/config/server.rs::ServerConfig`。
- HTTP 路由：`crates/zroutery-core/src/server/handlers.rs::build_app`。
- 上游協定與網址選擇見 `crates/zroutery-core/src/config/provider.rs::ProviderKind`、`crates/zroutery-core/src/config/provider.rs::ApiSurface`、`crates/zroutery-core/src/config/provider.rs::ProviderKind::is_decision`、`crates/zroutery-core/src/config/registry.rs::ProviderConfig::dialect`、`crates/zroutery-core/src/config/registry.rs::ProviderConfig::chat_url`。
- 供應商類型之金鑰與目錄例外：`ui/src/pages/providers/kindMeta.ts::needsKey`、`ui/src/pages/providers/ProviderDrawer.tsx::ProviderDrawer`、`crates/zroutery-core/src/opencode/console.rs::discover`、`ui/src/pages/models/CatalogueImport.tsx::CatalogueImport`。
- 上游用戶端身分：`crates/zroutery-core/src/config/provider.rs::AUTO_IDENTITY_HEADERS`、`crates/zroutery-core/src/config/provider.rs::resolve_client_identity`。
- 介面文案：`ui/src/i18n/en.ts::en` 是鍵集合；`ui/src/i18n/zh.ts::zh` 與 `ui/src/i18n.zhTW.ts::zhTW` 只保存與其所繼承語言不同的條目，三種語言完全相同的文案只保留一個鍵。
- 主題與外掛端面：`crates/zroutery-plugin-api/src/capability.rs::Capability`、`crates/zroutery-plugin-api/src/manifest.rs::PluginManifestV1`、`crates/zroutery-plugin-api/src/options.rs::OptionsSchemaV1`、`crates/zroutery-core/src/config/plugin.rs::PluginInstanceConfig`、`ui/src/themes/registry.ts`、`scripts/plugin_theme_test.py`、`scripts/theme_sources/manifest.json`。
- 打包目標：`src-tauri/tauri.conf.json::bundle`。
- 設定檔與閘道 token：`src-tauri/src/store.rs::FILE_NAME`、`src-tauri/src/store.rs::generate_token`。
- Linux 憑證相依：`src-tauri/Cargo.toml::keyring`。
- 伺服器端 auto 審核（空候選池使用共享 EmptyState）：`crates/zroutery-core/src/server/pipeline/safeguards/mod.rs::ReviewContext`、`ui/src/pages/routing/AutoModeDrawer.tsx::AutoModeDrawer`。
- 資料位置：`src-tauri/src/platform.rs::default_config_dir`、`crates/zroutery-core/src/runtime_store.rs::RuntimeStore`、`crates/zroutery-core/src/runtime_store.rs::RuntimeStore::usage_snapshot`。
- 選用歷史外掛：`crates/zroutery-core/src/plugin/responses_history.rs::pack`、`crates/zroutery-core/src/plugin/responses_history.rs::archive`、`src-tauri/src/plugins/bindings.rs::HostBindings::synthesize`。
