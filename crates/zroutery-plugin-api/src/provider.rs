//! Static service references; the host registry owns methods, codecs and effects.
use crate::{ApiVersion, Localized, PluginError, Result};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct HostServiceRef {
    pub id: String,
    pub api: ApiVersion,
}

/// Host-owned operations remain a closed set, never arbitrary request hooks.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ServiceOptions {
    #[serde(default)]
    pub bearer_auth: bool,
    #[serde(default)]
    pub stream_usage: bool,
    /// Opt-in Rust representation policy. Older hosts reject this unknown key.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub responses_history: Option<ResponsesHistoryPolicy>,
}

/// No upstream-wide limit is assumed. Bounds are chosen for one provider.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ResponsesHistoryPolicy {
    pub user_ceiling: usize,
    pub model_item_budget: usize,
}
impl ResponsesHistoryPolicy {
    pub fn valid(&self) -> bool {
        (2..=100_000).contains(&self.user_ceiling)
            && (1..=100_000).contains(&self.model_item_budget)
    }

    /// Schema-validated non-secret options may disable or replace the preset.
    /// An invalid envelope is an error, never a silent fallback to the preset.
    pub fn resolve(
        self,
        options: &std::collections::BTreeMap<String, serde_json::Value>,
    ) -> crate::Result<Option<Self>> {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Settings {
            enabled: bool,
            user_ceiling: usize,
            model_item_budget: usize,
        }
        let Some(value) = options.get("responses_history") else {
            return Ok(Some(self));
        };
        let settings: Settings =
            serde_json::from_value(value.clone()).map_err(|_| crate::PluginError::InvalidResult)?;
        let policy = Self {
            user_ceiling: settings.user_ceiling,
            model_item_budget: settings.model_item_budget,
        };
        if !policy.valid() {
            return Err(crate::PluginError::InvalidResult);
        }
        Ok(settings.enabled.then_some(policy))
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct HostOperationBinding {
    pub id: String,
    pub service: HostServiceRef,
    pub base_url: String,
    pub credential_slots: Vec<String>,
    #[serde(default)]
    pub service_options: ServiceOptions,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CredentialKind {
    ApiKey,
    AppToken,
    OauthBundle,
    SessionCookie,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CredentialScope {
    ProviderInstance,
    Account,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CredentialStorage {
    HostKeyring,
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Acquisition {
    HostSecretForm,
    HostAuth {
        service: HostServiceRef,
        operation: String,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CredentialSlotDeclaration {
    pub id: String,
    pub name: Localized,
    pub kind: CredentialKind,
    pub scope: CredentialScope,
    pub storage: CredentialStorage,
    pub acquisition: Acquisition,
    pub auth_service: HostServiceRef,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ProviderDescriptor {
    pub id: String,
    pub name: Localized,
    pub operations: Vec<HostOperationBinding>,
    pub credentials: Vec<CredentialSlotDeclaration>,
    #[serde(default)]
    pub transport_profile: Option<String>,
    /// Static, non-secret identity headers merged into every request this
    /// provider sends: client-look headers (`user-agent`, `accept`, the
    /// gateway's `x-client-*` family), never auth or framing. Values are
    /// bounded text; names come from the host's published allowlist
    /// (`transport::allowed_header`), the same closed set transport profiles
    /// use, so auth/framing names can never travel through it.
    #[serde(default)]
    pub extra_headers: std::collections::BTreeMap<String, String>,
    /// The host shaping profile applied to this provider's upstream requests:
    /// per-conversation session generation and injection, the profile's
    /// identity headers, environment-block completion, and pre-use catalog
    /// registration. Values come from the host's published set — v1 carries
    /// `"opencode_cli"` alone; anything else fails validation. A provider
    /// that selects a shaping keeps its `extra_headers`, which sit UNDER the
    /// profile's own fingerprint in the header precedence.
    #[serde(default)]
    pub shaping: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ClientDescriptor {
    pub id: String,
    pub name: Localized,
    #[serde(default)]
    pub ingress: Option<ClientIngress>,
    #[serde(default)]
    pub setup: Option<ClientSetup>,
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ClientIngress {
    pub route_suffix: String,
    pub service: HostServiceRef,
}
/// The takeover declaration a plugin ships for one client contribution.
///
/// The host owns the write: it resolves the target file, derives the managed
/// fields from [`Self::managed_slots`], previews every before/after value and
/// commits the adoption atomically with an ownership manifest it can restore
/// from. Plugin code never sees the file content or the gateway token.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ClientSetup {
    /// The host-published field program that turns [`ClientSlot`]s into
    /// managed fields. v1 carries `generic_gateway` alone: the host writes a
    /// gateway URL, a local gateway token and an optional default model.
    /// Anything else fails validation instead of being guessed at.
    pub target_schema: String,
    /// The host takeover service this declaration binds. v1 accepts
    /// `host.client.generic` only; the host registry, not the plugin, decides
    /// what a service can do.
    pub service: HostServiceRef,
    /// Where the client keeps its configuration.
    pub target: ClientTarget,
    /// The managed slots: which config field carries the gateway URL, the
    /// gateway token and, optionally, the default model. Paths are dotted
    /// object keys — the ownership walk cannot address array members, so a
    /// path through an array would write somewhere the client never reads.
    pub managed_slots: Vec<ClientSlot>,
}
/// On-disk syntax of a plugin-declared client's configuration file.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ClientConfigFormat {
    Json,
    Toml,
}
/// Where a plugin-declared client keeps its configuration file.
///
/// All fields are bounded portable path data resolved against the user's home
/// at takeover time. There is no absolute-path form: an absolute or traversal
/// path fails validation, so the declaration cannot authorize a write outside
/// the user profile the host already operates in.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ClientTarget {
    /// The client's executable name, used for detection only.
    pub binary: String,
    /// The environment variable the client documents for relocating its
    /// configuration, if any (e.g. `XDG_CONFIG_HOME`).
    #[serde(default)]
    pub environment: String,
    /// Directory under the home the config lives in by default.
    #[serde(default)]
    pub default_directory: String,
    /// The config file name, relative to the resolved directory.
    pub relative: String,
    pub format: ClientConfigFormat,
}
/// How the managed URL field must spell the gateway address.
///
/// An Anthropic-shaped SDK appends `/v1/messages` to a bare root; an
/// OpenAI-compatible client appends `/chat/completions` and needs the base to
/// carry `/v1`. Writing the wrong shape is a takeover that reports success and
/// routes nowhere, so the plugin must state which one its client is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GatewayUrlForm {
    /// The bare gateway root (`http://127.0.0.1:8787`).
    Root,
    /// The OpenAI-compatible base with `/v1` (`http://127.0.0.1:8787/v1`).
    OpenAiV1,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ManagedSlot {
    GatewayUrl,
    GatewayKey,
    DefaultModel,
    /// Declared in the v1 schema for forward compatibility; the host rejects a
    /// setup that asks for it because a model-class table's shape is
    /// client-specific and cannot be verified for a client the host does not
    /// know. Report the gap honestly instead of writing a guess.
    ClassCatalog,
}
/// One managed slot: which kind of gateway value lands at which dotted path.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ClientSlot {
    pub slot: ManagedSlot,
    pub path: String,
    /// Required on the `gateway_url` slot; nothing else may carry it.
    #[serde(default)]
    pub url_form: Option<GatewayUrlForm>,
}
impl ClientSetup {
    /// The host-published field program a v1 manifest may ask for.
    pub const GENERIC_GATEWAY_SCHEMA: &str = "generic_gateway";
    /// The host takeover service a v1 manifest may bind.
    pub const GENERIC_CLIENT_SERVICE: &str = "host.client.generic";
    pub fn validate(&self) -> Result<()> {
        use crate::strict::package_path;
        let path_ok = |path: &str| {
            let segments: Vec<&str> = path.split('.').collect();
            !path.is_empty()
                && path.len() <= 256
                && segments.len() <= 8
                && segments.iter().all(|segment| {
                    !segment.is_empty()
                        && segment.len() <= 64
                        && segment
                            .bytes()
                            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
                        && segment.bytes().any(|c| !c.is_ascii_digit())
                })
        };
        if self.target_schema != Self::GENERIC_GATEWAY_SCHEMA
            || self.service.id != Self::GENERIC_CLIENT_SERVICE
            || !self.service.api.supported()
            || !package_path(&self.target.relative)
            || self.target.binary.is_empty()
            || self.target.binary.len() > 64
            || !self
                .target
                .binary
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-' | b'.'))
            || self.target.binary.starts_with('.')
            || (!self.target.environment.is_empty()
                && (self.target.environment.len() > 64
                    || !self
                        .target
                        .environment
                        .bytes()
                        .all(|c| c.is_ascii_uppercase() || c == b'_' || c.is_ascii_digit())))
            || (!self.target.default_directory.is_empty()
                && (!package_path(&self.target.default_directory)
                    || self.target.default_directory.split('/').count() > 8))
        {
            return Err(PluginError::InvalidManifest);
        }
        if self.managed_slots.is_empty() || self.managed_slots.len() > 8 {
            return Err(PluginError::InvalidManifest);
        }
        let mut urls = 0usize;
        let mut keys = 0usize;
        let mut models = 0usize;
        let mut paths = std::collections::BTreeSet::new();
        for slot in &self.managed_slots {
            if !path_ok(&slot.path) || !paths.insert(&slot.path) {
                return Err(PluginError::InvalidManifest);
            }
            match slot.slot {
                ManagedSlot::GatewayUrl => {
                    if slot.url_form.is_none() {
                        return Err(PluginError::InvalidManifest);
                    }
                    urls += 1;
                }
                ManagedSlot::GatewayKey => {
                    if slot.url_form.is_some() {
                        return Err(PluginError::InvalidManifest);
                    }
                    keys += 1;
                }
                ManagedSlot::DefaultModel => {
                    if slot.url_form.is_some() {
                        return Err(PluginError::InvalidManifest);
                    }
                    models += 1;
                }
                // Not a validation failure of the shape but of the promise: the
                // host has no verified class-table program, so a setup that
                // asks for one would write a guess into someone's config.
                ManagedSlot::ClassCatalog => return Err(PluginError::InvalidManifest),
            }
        }
        if urls != 1 || keys != 1 || models > 1 {
            return Err(PluginError::InvalidManifest);
        }
        Ok(())
    }
}
