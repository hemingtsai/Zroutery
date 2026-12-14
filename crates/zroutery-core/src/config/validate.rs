//! What `AppConfig::validate` checks, and the issues it reports.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use super::app::AppConfig;
use super::model::ModelCapabilities;
use super::model::ModelTier;
use super::provider::ProviderClientProfile;
use super::registry::qualified_id;
use super::registry::{ModelEntry, ProviderConfig};

/// A problem found by [`AppConfig::validate`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ConfigIssue {
    pub severity: IssueSeverity,
    pub code: String,
    pub message: String,
    /// Model id or provider id the issue refers to.
    pub subject: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum IssueSeverity {
    Error,
    Warning,
}

/// Only protocol overrides use this stricter save contract. Existing base_url
/// values retain their original validation when older documents are loaded.
fn valid_upstream_url(value: &str) -> bool {
    let Some((scheme, rest)) = value.split_once("://") else {
        return false;
    };
    let authority = rest.split('/').next().unwrap_or_default();
    (scheme.eq_ignore_ascii_case("http") || scheme.eq_ignore_ascii_case("https"))
        && !authority.is_empty()
        && !authority.contains('@')
        && !value.contains(['\\', '?', '#'])
        && !value.chars().any(|c| c.is_whitespace() || c.is_control())
        && reqwest::Url::parse(value).is_ok_and(|url| url.host_str().is_some())
}

impl AppConfig {
    pub fn provider(&self, id: &str) -> Option<&ProviderConfig> {
        self.providers.iter().find(|p| p.id == id)
    }

    pub fn model(&self, id: &str) -> Option<&ModelEntry> {
        self.models.iter().find(|m| m.answers_to(id))
    }

    /// Look a model up by identity rather than by exposed id.
    pub fn model_by_key(&self, provider_id: &str, upstream_model: &str) -> Option<&ModelEntry> {
        self.models
            .iter()
            .find(|m| m.provider_id == provider_id && m.upstream_model == upstream_model)
    }

    /// The exposed ids of every configured model, in order.
    ///
    /// The GUI renders these instead of deriving ids itself, so the naming rule
    /// has exactly one implementation.
    pub fn exposed_ids(&self) -> Vec<String> {
        self.models.iter().map(|m| m.exposed_id()).collect()
    }

    /// Fold configurations written before ids were derived into the current
    /// shape, and tidy the alias lists.
    ///
    /// Must be called after every deserialization (including from the config
    /// file) so that legacy fields like `break_after_failures` and `cooldown_secs`
    /// are migrated into their current equivalents.  [`AppConfig::validate`]
    /// runs after this and only sees the post-migration state.
    ///
    /// Returns a note for every id that moved, so the UI can explain itself.
    pub fn normalize(&mut self) -> Vec<String> {
        let mut notes = Vec::new();
        self.routing.apply_legacy();
        for provider in &mut self.providers {
            // The official System One lane moved, independently of the chat
            // free tier. Only this exact legacy endpoint is migrated; custom
            // gateways, credentials, profiles and proxy choices stay intact.
            if provider.kind.is_decision()
                && provider.base_url.trim().trim_end_matches('/') == "https://opencode.ai/zen"
                && provider.decision.path.trim() == "/v1/systemone"
            {
                provider.base_url = "https://opencode.ai/inference/systemone".into();
                notes.push(format!(
                    "Provider `{}` migrated to the official OpenCode System One inference endpoint",
                    provider.name
                ));
            }
            if provider.kind == super::provider::ProviderKind::OpenCodeZenFree
                && matches!(
                    provider.base_url.trim_end_matches('/'),
                    "https://opencode.ai/zen" | "https://opencode.ai/zen/v1"
                )
            {
                provider.base_url = provider.kind.default_base_url().to_string();
                notes.push(format!(
                    "Provider `{}` migrated to the OpenCode V2 inference endpoint",
                    provider.name
                ));
            }
            #[allow(deprecated)]
            if provider.impersonate_claude_code {
                provider.client_profile = ProviderClientProfile::ClaudeCode;
                provider.impersonate_claude_code = false;
                notes.push(format!(
                    "Provider `{}` migrated from the Claude Code impersonation switch to the client profile",
                    provider.name
                ));
            }
        }
        for model in &mut self.models {
            let exposed = qualified_id(&model.provider_id, &model.upstream_model);
            if let Some(legacy) = model.legacy_id.take() {
                let legacy = legacy.trim().to_string();
                if !legacy.is_empty() && legacy != exposed && !model.aliases.contains(&legacy) {
                    model.aliases.push(legacy.clone());
                    notes.push(format!(
                        "`{legacy}` is now exposed as `{exposed}`; the old id still works as an alias"
                    ));
                }
            }
            model
                .aliases
                .retain(|a| !a.trim().is_empty() && a != &exposed);
            model.aliases.sort();
            model.aliases.dedup();

            // Migrate old supports_* fields into capabilities when capabilities
            // is still at its default (all false) and the old fields are set.
            #[allow(deprecated)]
            if model.capabilities == ModelCapabilities::default()
                && (model.supports_tools || model.supports_vision || model.supports_thinking)
            {
                model.capabilities.tools = model.supports_tools;
                model.capabilities.vision = model.supports_vision;
                model.capabilities.thinking = model.supports_thinking;
            }
            // Clear deprecated fields so they don't persist in new configs.
            #[allow(deprecated)]
            {
                model.supports_tools = false;
                model.supports_vision = false;
                model.supports_thinking = false;
            }
        }
        for budget in &mut self.budgets {
            if budget.id.trim().is_empty() {
                budget.id = format!("budget_{}", uuid::Uuid::new_v4().simple());
            }
        }
        notes
    }

    /// Models that the user still has to classify. The GUI nags about these.
    ///
    /// A decision model is not one of them. It answers typed questions and
    /// cannot serve a request that wants prose, so it is deliberately outside
    /// every tier; a warning asking the user to classify it would be a nag with
    /// no answer, and the Auto review pool is where it belongs instead.
    pub fn unclassified_models(&self) -> Vec<&ModelEntry> {
        self.models
            .iter()
            .filter(|m| m.tier.is_none() && !self.is_decision_model(m))
            .collect()
    }

    /// Whether this model belongs to a decision endpoint.
    fn is_decision_model(&self, model: &ModelEntry) -> bool {
        self.providers
            .iter()
            .find(|p| p.id == model.provider_id)
            .is_some_and(|p| p.kind.is_decision())
    }

    pub fn validate(&self) -> Vec<ConfigIssue> {
        let mut issues = Vec::new();
        self.validate_plugin_instances(&mut issues);
        self.validate_provider_duplicates(&mut issues);
        self.validate_cors_origins(&mut issues);
        self.validate_providers(&mut issues);
        self.validate_models(&mut issues);
        self.validate_tiers(&mut issues);
        self.validate_classifier(&mut issues);
        self.validate_server_exposure(&mut issues);
        self.validate_budgets(&mut issues);
        issues
    }

    /// Plugin instance bindings: unique ids that never shadow a native provider,
    /// and an installation identity whose uuid and content digest parse.
    fn validate_plugin_instances(&self, issues: &mut Vec<ConfigIssue>) {
        let mut plugin_ids = std::collections::BTreeSet::new();
        for instance in &self.plugin_instances {
            let collision = self.providers.iter().any(|provider| {
                #[cfg(feature = "plugin")]
                {
                    provider.id == instance.id && provider.plugin_binding.is_none()
                }
                #[cfg(not(feature = "plugin"))]
                {
                    provider.id == instance.id
                }
            });
            if instance.id.is_empty() || !plugin_ids.insert(&instance.id) || collision {
                issues.push(ConfigIssue {
                    severity: IssueSeverity::Error,
                    code: "plugin.instance_conflict".into(),
                    message:
                        "Plugin instance IDs must be unique and cannot shadow a native provider"
                            .into(),
                    subject: Some(instance.id.clone()),
                });
            }
            if uuid::Uuid::parse_str(&instance.installation_id).is_err()
                || instance.package_digest.len() != 64
                || !instance
                    .package_digest
                    .bytes()
                    .all(|c| c.is_ascii_hexdigit())
            {
                issues.push(ConfigIssue {
                    severity: IssueSeverity::Error,
                    code: "plugin.invalid_binding".into(),
                    message: "Plugin installation identity and content digest are invalid".into(),
                    subject: Some(instance.id.clone()),
                });
            }
        }
    }

    /// Provider ids must be unique; duplicates would make every reference to
    /// the id ambiguous.
    fn validate_provider_duplicates(&self, issues: &mut Vec<ConfigIssue>) {
        let mut seen_providers: BTreeMap<String, usize> = BTreeMap::new();

        for p in &self.providers {
            *seen_providers.entry(p.id.clone()).or_insert(0) += 1;
        }
        for (id, count) in seen_providers {
            if count > 1 {
                issues.push(ConfigIssue {
                    severity: IssueSeverity::Error,
                    code: "provider.duplicate_id".into(),
                    message: format!(
                        "Provider id `{id}` is used {count} times; provider ids have to be unique"
                    ),
                    subject: Some(id),
                });
            }
        }
    }

    /// CORS origins must be well-formed before the listener will honour them.
    fn validate_cors_origins(&self, issues: &mut Vec<ConfigIssue>) {
        if self.server.allow_cors {
            for o in &self.server.cors_origins {
                let trimmed = o.trim();
                if trimmed.is_empty() {
                    continue;
                }
                if !crate::server::is_valid_origin(trimmed) {
                    issues.push(ConfigIssue {
                        severity: IssueSeverity::Error,
                        code: "server.cors_origin_invalid".into(),
                        message: format!(
                            "`{o}` is not a valid CORS origin (expected scheme://host[:port]); \
                             invalid entries are ignored, and if none are valid no origin is \
                             allowed at all"
                        ),
                        subject: None,
                    });
                }
            }
        }
    }

    /// Per-provider rules: account ids, inference-key identity and separation
    /// from panel credentials, the locked OpenCode profile, base URLs, decision
    /// endpoint settings, timeouts and managed-header overrides. One loop per
    /// provider keeps the findings in the panel's display order.
    fn validate_providers(&self, issues: &mut Vec<ConfigIssue>) {
        for p in &self.providers {
            let mut accounts = std::collections::HashSet::new();
            for account in &p.accounts {
                if account.account_id.trim().is_empty() || !accounts.insert(&account.account_id) {
                    issues.push(ConfigIssue {
                        severity: IssueSeverity::Error,
                        code: "account.invalid_id".into(),
                        message: "Account ids must be non-empty and unique within their provider"
                            .into(),
                        subject: Some(p.id.clone()),
                    });
                }
                let mut keys = std::collections::HashSet::new();
                for key in &account.inference_keys {
                    if key.id.trim().is_empty() || key.id.len() > 64 || !keys.insert(&key.id) {
                        issues.push(ConfigIssue { severity: IssueSeverity::Error, code: "account.invalid_inference_key".into(),
                            message: "Inference key ids must be non-empty, bounded and unique within their account".into(), subject: Some(p.id.clone()) });
                    }
                    if key.key_ref.trim().is_empty()
                        || self
                            .providers
                            .iter()
                            .flat_map(|provider| &provider.accounts)
                            .any(|panel| !panel.key_ref.is_empty() && panel.key_ref == key.key_ref)
                    {
                        issues.push(ConfigIssue { severity: IssueSeverity::Error, code: "account.inference_panel_collision".into(),
                            message: "Inference keys must reference a secret distinct from every panel credential".into(), subject: Some(p.id.clone()) });
                    }
                }
            }
            if p.kind.is_opencode()
                && p.configured_client_profile() != ProviderClientProfile::OpenCodeCli
            {
                issues.push(ConfigIssue {
                    severity: IssueSeverity::Error,
                    code: "provider.opencode_profile_locked".into(),
                    message: format!(
                        "Provider `{}` targets OpenCode and must use the `opencode_cli` client \
                         profile; its fingerprint is locked",
                        p.name
                    ),
                    subject: Some(p.id.clone()),
                });
            }
            if p.base_url.trim().is_empty() {
                issues.push(ConfigIssue {
                    severity: IssueSeverity::Error,
                    code: "provider.base_url_empty".into(),
                    message: format!("Provider `{}` has no base url", p.name),
                    subject: Some(p.id.clone()),
                });
            }
            if p.upstream_urls
                .configured()
                .any(|url| !valid_upstream_url(url))
            {
                issues.push(ConfigIssue {
                    severity: IssueSeverity::Error,
                    code: "provider.upstream_url_invalid".into(),
                    message: "Use an HTTP(S) upstream URL without credentials, query or fragment"
                        .into(),
                    subject: Some(p.id.clone()),
                });
            }
            // A decision endpoint is asked a question, so it has two settings
            // that have to make sense: where the endpoint is, and how sure the
            // answer has to be. Both are refused here rather than clamped,
            // because a clamped threshold would quietly change what the Auto
            // Mode blocks.
            if p.kind.is_decision() {
                if p.decision.path.trim().is_empty() {
                    issues.push(ConfigIssue {
                        severity: IssueSeverity::Error,
                        code: "provider.decision_path_empty".into(),
                        message: format!(
                            "Provider `{}` answers decisions but has no decision path, so there \
                             is nowhere to ask it",
                            p.name
                        ),
                        subject: Some(p.id.clone()),
                    });
                }
                if !(0.5..=1.0).contains(&p.decision.threshold) {
                    issues.push(ConfigIssue {
                        severity: IssueSeverity::Error,
                        code: "provider.decision_threshold_invalid".into(),
                        message: format!(
                            "Provider `{}` needs a required confidence between 0.5 and 1; a lower \
                             value would let the proxy allow an action the model is not sure about",
                            p.name
                        ),
                        subject: Some(p.id.clone()),
                    });
                }
            }
            if p.timeout_secs == 0 {
                issues.push(ConfigIssue {
                    severity: IssueSeverity::Error,
                    code: "provider.zero_timeout".into(),
                    message: format!(
                        "Provider `{}` has a zero timeout, so every request would time out \
                         before it is sent",
                        p.name
                    ),
                    subject: Some(p.id.clone()),
                });
            }
            let managed_headers = ["content-type", "authorization", "x-api-key", "accept"];
            for key in p.extra_headers.keys() {
                if managed_headers.contains(&key.to_lowercase().as_str()) {
                    issues.push(ConfigIssue {
                        severity: IssueSeverity::Warning,
                        code: "provider.extra_header_override".into(),
                        message: format!(
                            "Provider `{}` has `extra_headers` setting `{}`, which Zroutery \
                             manages itself; the override may cause unexpected behavior",
                            p.name, key
                        ),
                        subject: Some(p.id.clone()),
                    });
                }
            }
        }
    }

    /// Model entries: resolvable providers, present upstream names, reserved
    /// virtual ids, tier classification, context windows and pricing, plus the
    /// duplicate-id audit over exposed ids and aliases.
    fn validate_models(&self, issues: &mut Vec<ConfigIssue>) {
        let mut seen_ids: BTreeMap<String, usize> = BTreeMap::new();
        for m in &self.models {
            let exposed = m.exposed_id();
            *seen_ids.entry(exposed.clone()).or_insert(0) += 1;
            for alias in &m.aliases {
                *seen_ids.entry(alias.clone()).or_insert(0) += 1;
            }
            if self.provider(&m.provider_id).is_none() {
                issues.push(ConfigIssue {
                    severity: if self.plugin_instances.iter().any(|i| i.id == m.provider_id) {
                        IssueSeverity::Warning
                    } else {
                        IssueSeverity::Error
                    },
                    code: if self.plugin_instances.iter().any(|i| i.id == m.provider_id) {
                        "plugin.instance_unavailable"
                    } else {
                        "model.orphan"
                    }
                    .into(),
                    message: format!(
                        "Model `{}` points at missing provider `{}`",
                        m.upstream_model, m.provider_id
                    ),
                    subject: Some(exposed.clone()),
                });
            }
            if m.upstream_model.trim().is_empty() {
                issues.push(ConfigIssue {
                    severity: IssueSeverity::Error,
                    code: "model.no_upstream".into(),
                    message: format!("A model on provider `{}` has no name", m.provider_id),
                    subject: Some(exposed.clone()),
                });
            }
            for reserved in std::iter::once(&exposed).chain(m.aliases.iter()) {
                if ModelTier::from_virtual_id(reserved).is_some() {
                    issues.push(ConfigIssue {
                        severity: IssueSeverity::Error,
                        code: "model.reserved_id".into(),
                        message: format!("`{reserved}` is a reserved virtual model id"),
                        subject: Some(exposed.clone()),
                    });
                }
            }
            if m.tier.is_none() && !self.is_decision_model(m) {
                issues.push(ConfigIssue {
                    severity: IssueSeverity::Warning,
                    code: "model.unclassified".into(),
                    message: format!(
                        "Model `{exposed}` has no tier yet, so it is excluded from *-class routing"
                    ),
                    subject: Some(exposed.clone()),
                });
            }
            if m.context_window == Some(0) {
                issues.push(ConfigIssue {
                    severity: IssueSeverity::Error,
                    code: "model.context_window_zero".into(),
                    message: format!("Model `{exposed}` declares a zero-token context window"),
                    subject: Some(exposed.clone()),
                });
            } else if let (Some(window), Some(output)) = (m.context_window, m.max_output_tokens) {
                if output > window {
                    issues.push(ConfigIssue {
                        severity: IssueSeverity::Warning,
                        code: "model.output_exceeds_context".into(),
                        message: format!(
                            "Model `{exposed}` allows {output} output tokens from a {window}-token \
                             context window; the output cap cannot exceed the window it is cut \
                             from"
                        ),
                        subject: Some(exposed.clone()),
                    });
                }
            }
            if let Some(pricing) = &m.pricing {
                for problem in pricing.problems() {
                    issues.push(ConfigIssue {
                        severity: IssueSeverity::Error,
                        code: "model.bad_pricing".into(),
                        message: format!("The price for `{exposed}` {problem}"),
                        subject: Some(exposed.clone()),
                    });
                }
            }
        }

        for (id, count) in seen_ids {
            if count > 1 {
                issues.push(ConfigIssue {
                    severity: IssueSeverity::Error,
                    code: "model.duplicate_id".into(),
                    message: format!(
                        "`{id}` resolves to {count} models; the same provider and model must not \
                         be listed twice, and aliases have to be unique"
                    ),
                    subject: Some(id),
                });
            }
        }
    }

    /// Every routing tier must hold at least one enabled model on an enabled
    /// provider, or requests aimed at it can only fail.
    fn validate_tiers(&self, issues: &mut Vec<ConfigIssue>) {
        for tier in ModelTier::ALL {
            let has = self.models.iter().any(|m| {
                m.enabled
                    && m.tier == Some(tier)
                    && self
                        .provider(&m.provider_id)
                        .map(|p| p.enabled)
                        .unwrap_or(false)
            });
            if !has {
                issues.push(ConfigIssue {
                    severity: IssueSeverity::Warning,
                    code: "tier.empty".into(),
                    message: format!(
                        "No enabled model is assigned to `{}`, requests to it will fail",
                        tier.virtual_id()
                    ),
                    subject: Some(tier.virtual_id().to_string()),
                });
            }
        }
    }

    /// Auto Mode's classifier: review timeout, detection confidence, and every
    /// candidate's resolvability, enabledness and provider health.
    fn validate_classifier(&self, issues: &mut Vec<ConfigIssue>) {
        // Classifier candidates reference models by exposed id or alias; a
        // dangling reference is reported so the panel can offer to clean it up,
        // but as a warning: the router skips unknown candidates at routing time,
        // and an error here once turned one stale entry into a lockout of every
        // save in the panel.
        if self.classifier.enabled {
            if self.classifier.server_review
                && !(1..=120).contains(&self.classifier.server_review_timeout_secs)
            {
                issues.push(ConfigIssue {
                    severity: IssueSeverity::Error,
                    code: "classifier.server_review_timeout_out_of_range".into(),
                    message: "Server review timeout must be between 1 and 120 seconds".into(),
                    subject: None,
                });
            }
            if !(0.0..=1.0).contains(&self.classifier.detection.minimum_confidence) {
                issues.push(ConfigIssue {
                    severity: IssueSeverity::Warning,
                    code: "classifier.confidence_out_of_range".into(),
                    message: format!(
                        "Classifier `minimum_confidence` is {}, which is outside the expected \
                         range of 0.0 to 1.0; the detector may never fire (or always fire)",
                        self.classifier.detection.minimum_confidence,
                    ),
                    subject: None,
                });
            }
            for candidate in &self.classifier.candidates {
                if candidate.model.trim().is_empty() {
                    issues.push(ConfigIssue {
                        severity: IssueSeverity::Error,
                        code: "classifier.candidate_empty".into(),
                        message: "A classifier candidate has no model id".into(),
                        subject: None,
                    });
                    continue;
                }
                let entry = self.model(&candidate.model);
                if let Some(entry) = entry {
                    let exposed = entry.exposed_id();
                    if !entry.enabled {
                        issues.push(ConfigIssue {
                            severity: IssueSeverity::Warning,
                            code: "classifier.candidate_disabled".into(),
                            message: format!(
                                "Classifier candidate `{}` is a disabled model",
                                candidate.model
                            ),
                            subject: Some(exposed),
                        });
                    } else if self
                        .provider(&entry.provider_id)
                        .map(|p| !p.enabled)
                        .unwrap_or(true)
                    {
                        issues.push(ConfigIssue {
                            severity: IssueSeverity::Warning,
                            code: "classifier.candidate_provider_off".into(),
                            message: format!(
                                "Classifier candidate `{}` sits on a disabled provider",
                                candidate.model
                            ),
                            subject: Some(exposed),
                        });
                    }
                } else {
                    // A warning, not an error — and that is a lesson from the field,
                    // not a softening. As an error this blocked *every* save: a user
                    // who deleted the model a stale candidate pointed at could not
                    // delete it, could not save anything else, and could only learn
                    // of the lockout through this English sentence. The router
                    // already skips unknown candidates at routing time (see
                    // `plan_classifier`), so a dangling reference costs the pool one
                    // member and nothing more; the panel says which candidate and
                    // offers removal, and the rest of the configuration keeps
                    // saving.
                    issues.push(ConfigIssue {
                        severity: IssueSeverity::Warning,
                        code: "classifier.candidate_unknown".into(),
                        message: format!(
                            "Classifier candidate `{}` is not a configured model",
                            candidate.model
                        ),
                        subject: Some(candidate.model.clone()),
                    });
                }
            }
            if self.classifier.candidates.iter().all(|c| !c.enabled) {
                issues.push(ConfigIssue {
                    severity: IssueSeverity::Warning,
                    code: "classifier.no_candidates".into(),
                    message: "Classifier routing is on but no candidate is enabled, so \
                              classifier requests will fail"
                        .into(),
                    subject: None,
                });
            }
        }
    }

    /// The listener's exposure: reachable binds, disabled authentication, an
    /// empty required token, and the dangerous no-auth-plus-reachable pair.
    fn validate_server_exposure(&self, issues: &mut Vec<ConfigIssue>) {
        if self.server.is_exposed() {
            issues.push(ConfigIssue {
                severity: IssueSeverity::Warning,
                code: "server.exposed".into(),
                message: format!(
                    "Server binds {} which is reachable from the network; keep authentication on",
                    self.server.host
                ),
                subject: None,
            });
        }
        if !self.server.require_auth {
            issues.push(ConfigIssue {
                severity: IssueSeverity::Warning,
                code: "server.no_auth".into(),
                message: "Authentication is disabled: any local process can spend your API credit"
                    .into(),
                subject: None,
            });
        } else if self.server.auth_token.trim().is_empty() {
            // Auth that rejects everyone looks like a broken proxy from the
            // outside; say so instead of letting the user debug their client.
            issues.push(ConfigIssue {
                severity: IssueSeverity::Error,
                code: "server.empty_token".into(),
                message: "Authentication is required but the token is empty, so every request \
                          would be rejected"
                    .into(),
                subject: None,
            });
        }
        // Surface the dangerous combination explicitly: either warning alone is
        // recoverable, but no auth plus reachability (the network, or any website
        // when CORS is wide open) hands the proxy spending power to anything that
        // can reach the port.
        if !self.server.require_auth
            && (self.server.is_exposed() || self.server.cors_is_wide_open())
        {
            issues.push(ConfigIssue {
                severity: IssueSeverity::Warning,
                code: "server.no_auth_reachable".into(),
                message: "Authentication is off while the proxy is reachable from the network or from any website via CORS; anything that can reach the port can spend your API credit".into(),
                subject: None,
            });
        }

        if self.server.cors_is_wide_open() {
            issues.push(ConfigIssue {
                severity: IssueSeverity::Warning,
                code: "server.cors_any_origin".into(),
                message: "CORS is on with no origin list, so any website you visit can call the \
                          proxy from your browser; list the origins you need"
                    .into(),
                subject: None,
            });
        }
    }

    /// Budgets: self-consistent limits, a currency something bills in, scopes
    /// that name real providers, and degrade targets that have a member.
    fn validate_budgets(&self, issues: &mut Vec<ConfigIssue>) {
        for budget in &self.budgets {
            let subject = format!("{} / {}", budget.scope.label(), budget.period.label());
            for problem in budget.problems() {
                issues.push(ConfigIssue {
                    severity: IssueSeverity::Error,
                    code: "budget.impossible".into(),
                    message: format!("The budget for {subject} {problem}"),
                    subject: Some(subject.clone()),
                });
            }
            // A limit in a currency nothing bills in can never be reached, which
            // looks like protection without being any.
            let billed: Vec<&str> = self
                .models
                .iter()
                .filter_map(|m| m.pricing.as_ref().map(|p| p.currency.as_str()))
                .collect();
            if !billed.is_empty() && !billed.contains(&budget.limit.currency.as_str()) {
                issues.push(ConfigIssue {
                    severity: IssueSeverity::Warning,
                    code: "budget.unused_currency".into(),
                    message: format!(
                        "The budget for {subject} counts {}, which none of your models bill in, \
                         so it can never be reached",
                        budget.limit.currency
                    ),
                    subject: Some(subject.clone()),
                });
            }
            if let crate::budget::BudgetScope::Provider { id } = &budget.scope {
                if self.provider(id).is_none() {
                    issues.push(ConfigIssue {
                        severity: IssueSeverity::Warning,
                        code: "budget.orphan".into(),
                        message: format!("The budget for {subject} names a missing provider"),
                        subject: Some(subject.clone()),
                    });
                }
            }
            if let crate::budget::OnExceeded::Degrade { to } = &budget.on_exceeded {
                let reachable = self.models.iter().any(|m| m.enabled && m.tier == Some(*to));
                if !reachable {
                    issues.push(ConfigIssue {
                        severity: IssueSeverity::Warning,
                        code: "budget.degrade_nowhere".into(),
                        message: format!(
                            "The budget for {subject} degrades to {}, which has no enabled model",
                            to.virtual_id()
                        ),
                        subject: Some(subject),
                    });
                }
            }
        }
    }
}
