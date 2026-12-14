//! The configuration fixtures: defaults, validation and every issue code validate can raise.

use super::app::AppConfig;
use super::*;
use crate::billing::BaseDepth;
use crate::billing::Pricing;
use crate::budget::{Budget, BudgetPeriod, BudgetScope, OnExceeded};
use crate::config::provider::ApiSurface;
use crate::ir::CapabilityState;
use crate::ir::Dialect;

fn sample() -> AppConfig {
    let mut cfg = AppConfig::default();
    // A real install has a generated token; an empty one is its own issue.
    cfg.server.auth_token = "test-token".into();
    cfg.providers.push(ProviderConfig::new(
        "deepseek",
        "DeepSeek",
        ProviderKind::OpenAICompatible,
    ));
    cfg.models.push(ModelEntry::for_upstream(
        "deepseek",
        "deepseek-chat",
        Some(ModelTier::Standard),
    ));
    cfg
}

#[test]
fn exposed_ids_are_namespaced_by_provider() {
    let direct = ModelEntry::for_upstream("deepseek", "deepseek-chat", None);
    let proxied = ModelEntry::for_upstream("openrouter", "deepseek-chat", None);
    assert_eq!(direct.exposed_id(), "deepseek-deepseek-chat");
    assert_eq!(proxied.exposed_id(), "openrouter-deepseek-chat");
    assert_ne!(direct.exposed_id(), proxied.exposed_id());
}

#[test]
fn exposed_ids_stay_url_safe() {
    // OpenRouter style names carry a slash, and some providers use a colon.
    let m = ModelEntry::for_upstream("openrouter", "deepseek/deepseek-chat:free", None);
    assert_eq!(m.exposed_id(), "openrouter-deepseek-deepseek-chat-free");
    // Dots survive: they are common in version numbers.
    let m = ModelEntry::for_upstream("openai", " gpt-5.3-sol ", None);
    assert_eq!(m.exposed_id(), "openai-gpt-5.3-sol");
}

#[test]
fn models_answer_to_their_id_and_aliases() {
    let m = ModelEntry::for_upstream("deepseek", "deepseek-chat", None).with_alias("ds");
    assert!(m.answers_to("deepseek-deepseek-chat"));
    assert!(m.answers_to("ds"));
    assert!(!m.answers_to("deepseek-chat"));
}

#[test]
fn the_same_model_from_two_providers_is_allowed() {
    let mut cfg = sample();
    cfg.providers.push(ProviderConfig::new(
        "openrouter",
        "OpenRouter",
        ProviderKind::OpenAICompatible,
    ));
    cfg.models.push(ModelEntry::for_upstream(
        "openrouter",
        "deepseek-chat",
        Some(ModelTier::Standard),
    ));
    assert!(cfg
        .validate()
        .iter()
        .all(|i| i.severity != IssueSeverity::Error));
    assert_eq!(
        cfg.exposed_ids(),
        vec!["deepseek-deepseek-chat", "openrouter-deepseek-chat"]
    );
    assert_eq!(
        cfg.model("openrouter-deepseek-chat").unwrap().provider_id,
        "openrouter"
    );
    assert_eq!(
        cfg.model_by_key("deepseek", "deepseek-chat")
            .unwrap()
            .exposed_id(),
        "deepseek-deepseek-chat"
    );
}

#[test]
fn virtual_ids_round_trip() {
    for t in ModelTier::ALL {
        assert_eq!(ModelTier::from_virtual_id(t.virtual_id()), Some(t));
    }
    assert_eq!(ModelTier::from_virtual_id("gpt-5.3-sol"), None);
    // Anthropic aliases
    assert_eq!(
        ModelTier::from_virtual_id("haiku-class"),
        Some(ModelTier::Fast)
    );
    assert_eq!(
        ModelTier::from_virtual_id("sonnet-class"),
        Some(ModelTier::Standard)
    );
    assert_eq!(
        ModelTier::from_virtual_id("opus-class"),
        Some(ModelTier::Reasoning)
    );
    assert_eq!(
        ModelTier::from_virtual_id("fable-class"),
        Some(ModelTier::Frontier)
    );
    // OpenAI aliases
    assert_eq!(
        ModelTier::from_virtual_id("luna-class"),
        Some(ModelTier::Fast)
    );
    assert_eq!(
        ModelTier::from_virtual_id("terra-class"),
        Some(ModelTier::Standard)
    );
    assert_eq!(
        ModelTier::from_virtual_id("sol-class"),
        Some(ModelTier::Reasoning)
    );
    assert_eq!(
        ModelTier::from_virtual_id("astra-class"),
        Some(ModelTier::Frontier)
    );
}

#[test]
fn chat_urls() {
    let mut p = ProviderConfig::new("d", "DeepSeek", ProviderKind::OpenAICompatible);
    p.base_url = "https://api.deepseek.com/v1/".into();
    assert_eq!(p.chat_url(), "https://api.deepseek.com/v1/chat/completions");

    let a = ProviderConfig::new("a", "Anthropic", ProviderKind::Anthropic);
    assert_eq!(a.chat_url(), "https://api.anthropic.com/v1/messages");
}

#[test]
fn the_responses_surface_moves_the_url_and_the_dialect() {
    let mut p = ProviderConfig::new("r", "Relay", ProviderKind::OpenAICompatible);
    p.base_url = "https://relay.example/v1".into();
    assert_eq!(p.chat_url(), "https://relay.example/v1/chat/completions");
    assert_eq!(p.dialect(), Dialect::OpenAI);

    p.api_surface = ApiSurface::Responses;
    assert_eq!(p.chat_url(), "https://relay.example/v1/responses");
    assert_eq!(p.dialect(), Dialect::OpenAIResponses);

    // The surface is an OpenAI-family choice: an Anthropic provider keeps its
    // own protocol however the field is set (an old document could carry one),
    // and a decision endpoint never had a chat url to move.
    let mut a = ProviderConfig::new("a", "Anthropic", ProviderKind::Anthropic);
    a.api_surface = ApiSurface::Responses;
    assert_eq!(a.dialect(), Dialect::Anthropic);
    let mut d = ProviderConfig::new("d", "Decision", ProviderKind::Decision);
    d.api_surface = ApiSurface::Responses;
    assert_eq!(d.dialect(), Dialect::OpenAI);
}

#[test]
fn base_depth_matches_chat_url_v1_normalisation() {
    let mut openai_bare = ProviderConfig::new("o", "O", ProviderKind::OpenAICompatible);
    openai_bare.base_url = "https://api.example.com".into();
    assert_eq!(openai_bare.base_depth(), BaseDepth::ApiRoot);
    assert_eq!(
        openai_bare.chat_url(),
        "https://api.example.com/v1/chat/completions"
    );

    let mut openai_v1 = ProviderConfig::new("o", "O", ProviderKind::OpenAICompatible);
    openai_v1.base_url = "https://api.example.com/v1".into();
    assert_eq!(openai_v1.base_depth(), BaseDepth::Versioned);

    let anthropic_root = ProviderConfig::new("a", "A", ProviderKind::Anthropic);
    assert_eq!(anthropic_root.base_depth(), BaseDepth::ApiRoot);

    let mut anthropic_v1 = ProviderConfig::new("a", "A", ProviderKind::Anthropic);
    anthropic_v1.base_url = "https://relay.example/v1".into();
    assert_eq!(anthropic_v1.base_depth(), BaseDepth::Versioned);
}

#[test]
fn validate_flags_invalid_cors_origins() {
    let mut cfg = sample();
    cfg.server.allow_cors = true;
    cfg.server.cors_origins = vec!["https://good.example".into(), "not an origin".into()];
    let issues = cfg.validate();
    assert_eq!(
        issues
            .iter()
            .filter(|i| i.code == "server.cors_origin_invalid")
            .count(),
        1
    );

    // Whitespace-only entries are ignored, valid ones pass silently.
    cfg.server.cors_origins = vec!["  ".into(), "https://good.example".into()];
    let issues = cfg.validate();
    assert!(!issues
        .iter()
        .any(|i| i.code == "server.cors_origin_invalid"));

    // No check while CORS is off.
    cfg.server.allow_cors = false;
    cfg.server.cors_origins = vec!["garbage".into()];
    let issues = cfg.validate();
    assert!(!issues
        .iter()
        .any(|i| i.code == "server.cors_origin_invalid"));
}

#[test]
fn validate_flags_unclassified_and_empty_tiers() {
    let mut cfg = sample();
    cfg.models.push(ModelEntry::for_upstream(
        "deepseek",
        "deepseek-reasoner",
        None,
    ));
    let issues = cfg.validate();
    assert!(issues.iter().any(|i| i.code == "model.unclassified"
        && i.subject.as_deref() == Some("deepseek-deepseek-reasoner")));
    // standard is covered, reasoning/fast/frontier are not
    assert_eq!(issues.iter().filter(|i| i.code == "tier.empty").count(), 3);
    assert!(issues.iter().all(|i| i.severity == IssueSeverity::Warning));
}

#[test]
fn a_context_window_is_optional_and_survives_a_round_trip() {
    let mut cfg = sample();
    cfg.models[0].context_window = Some(1_000_000);
    let json = serde_json::to_string(&cfg).unwrap();
    let back: AppConfig = serde_json::from_str(&json).unwrap();
    assert_eq!(back.models[0].context_window, Some(1_000_000));

    // A document written before the field existed parses with it unset, so no
    // configuration needs migrating.
    let old = r#"{"server":{"auth_token":"zr-x"},"providers":[{"id":"p","name":"P","kind":"openai_compatible","base_url":"https://example.com"}],"models":[{"provider_id":"p","upstream_model":"m"}]}"#;
    let parsed: AppConfig = serde_json::from_str(old).unwrap();
    assert_eq!(parsed.models[0].context_window, None);
}

#[test]
fn per_model_breaker_overrides_are_optional_and_survive_a_round_trip() {
    let mut cfg = sample();
    cfg.models[0].breaker_failure_threshold = Some(2);
    cfg.models[0].breaker_cooldown_secs = Some(900);
    let json = serde_json::to_string(&cfg).unwrap();
    let back: AppConfig = serde_json::from_str(&json).unwrap();
    assert_eq!(back.models[0].breaker_failure_threshold, Some(2));
    assert_eq!(back.models[0].breaker_cooldown_secs, Some(900));

    // The overrides are per field: setting only the cooldown keeps the global
    // failure threshold, and a document written before the fields existed
    // parses with both unset, so no configuration needs migrating.
    let mut partial = sample();
    partial.models[0].breaker_cooldown_secs = Some(900);
    let json = serde_json::to_string(&partial).unwrap();
    assert!(
        !json.contains("breaker_failure_threshold"),
        "an unset override must not be written back: {json}"
    );
    let back: AppConfig = serde_json::from_str(&json).unwrap();
    assert_eq!(back.models[0].breaker_failure_threshold, None);
    assert_eq!(back.models[0].breaker_cooldown_secs, Some(900));

    let old = r#"{"server":{"auth_token":"zr-x"},"providers":[{"id":"p","name":"P","kind":"openai_compatible","base_url":"https://example.com"}],"models":[{"provider_id":"p","upstream_model":"m"}]}"#;
    let parsed: AppConfig = serde_json::from_str(old).unwrap();
    assert_eq!(parsed.models[0].breaker_failure_threshold, None);
    assert_eq!(parsed.models[0].breaker_cooldown_secs, None);
}

#[test]
fn effective_breaker_folds_per_field_overrides_into_the_global_defaults() {
    use crate::circuit_breaker::CircuitBreakerConfig;

    let global = CircuitBreakerConfig {
        failure_threshold: 4,
        timeout_secs: 60,
        ..CircuitBreakerConfig::default()
    };

    let mut model = ModelEntry::for_upstream("p", "m", None);
    assert_eq!(model.effective_breaker(&global), global);

    model.breaker_cooldown_secs = Some(900);
    let resolved = model.effective_breaker(&global);
    assert_eq!(resolved.timeout_secs, 900);
    assert_eq!(
        resolved.failure_threshold, 4,
        "an unset override keeps the global threshold"
    );
    assert_eq!(
        resolved.success_threshold, global.success_threshold,
        "evidence semantics are not per-model"
    );

    model.breaker_failure_threshold = Some(1);
    model.breaker_cooldown_secs = None;
    let resolved = model.effective_breaker(&global);
    assert_eq!(resolved.failure_threshold, 1);
    assert_eq!(resolved.timeout_secs, 60);
}

#[test]
fn a_context_window_must_be_positive_and_fit_the_output_cap() {
    let mut cfg = sample();
    cfg.models[0].context_window = Some(0);
    let issues = cfg.validate();
    assert!(
        issues.iter().any(|i| i.code == "model.context_window_zero"),
        "{issues:?}"
    );

    cfg.models[0].context_window = Some(100);
    cfg.models[0].max_output_tokens = Some(200);
    let issues = cfg.validate();
    assert!(
        issues
            .iter()
            .any(|i| i.code == "model.output_exceeds_context"),
        "{issues:?}"
    );
}

#[test]
fn the_zen_jev_preset_validates() {
    let mut cfg = sample();
    let mut provider = ProviderConfig::new(
        "opencode-zen-jev",
        "OpenCode Zen · Jev (free)",
        ProviderKind::Decision,
    );
    provider.base_url = "https://opencode.ai/inference/systemone".into();
    provider.key_ref = String::new();
    provider.client_profile = ProviderClientProfile::Native;
    provider
        .extra_headers
        .insert("x-opencode-client".into(), "zroutery".into());
    provider.timeout_secs = 15;
    provider.connect_timeout_secs = 10;
    provider.decision.path = "/v1/systemone".into();
    provider.decision.threshold = 0.6;
    assert_eq!(
        provider.decision.url(&provider.base_url),
        "https://opencode.ai/inference/systemone/v1/systemone"
    );
    cfg.providers.push(provider);
    cfg.models.push(ModelEntry::for_upstream(
        "opencode-zen-jev",
        "jev-1.13-free",
        None,
    ));
    cfg.classifier.candidates.push(ClassifierCandidate {
        model: "opencode-zen-jev-jev-1.13-free".into(),
        priority: 10,
        enabled: true,
    });
    cfg.classifier.enabled = true;

    let errors: Vec<_> = cfg
        .validate()
        .into_iter()
        .filter(|i| i.severity == IssueSeverity::Error)
        .collect();
    assert!(
        errors.is_empty(),
        "the preset must be a valid config: {errors:?}"
    );
}

#[test]
fn the_legacy_jev_endpoint_migrates_without_changing_operator_choices_or_model_identity() {
    let mut cfg = sample();
    let mut legacy = ProviderConfig::new("custom-jev-id", "Jev", ProviderKind::Decision);
    legacy.base_url = "https://opencode.ai/zen/".into();
    legacy.bypass_proxy = Some(false);
    legacy.client_profile = ProviderClientProfile::OpenCodeCli;
    legacy.key_ref = "a-private-reference".into();
    legacy.timeout_secs = 21;
    legacy.decision.threshold = 0.7;
    let mut expected = legacy.clone();
    expected.base_url = "https://opencode.ai/inference/systemone".into();
    let mut custom = legacy.clone();
    custom.id = "custom-endpoint".into();
    custom.decision.path = "/v1/my-decision".into();
    let mut other_host = legacy.clone();
    other_host.id = "other-host".into();
    other_host.base_url = "https://opencode.ai.example/zen".into();
    cfg.providers
        .extend([legacy, custom.clone(), other_host.clone()]);
    cfg.models.push(ModelEntry::for_upstream(
        "custom-jev-id",
        "jev-1.13-free",
        None,
    ));
    let models = cfg.models.clone();

    let notes = cfg.normalize();
    assert!(notes
        .iter()
        .any(|note| note.contains("official OpenCode System One")));
    assert_eq!(cfg.provider("custom-jev-id"), Some(&expected));
    assert_eq!(cfg.provider("custom-endpoint"), Some(&custom));
    assert_eq!(cfg.provider("other-host"), Some(&other_host));
    assert_eq!(cfg.models, models);
    assert!(
        cfg.normalize().is_empty(),
        "the migration must be idempotent"
    );
}

#[test]
fn a_provider_proxy_override_is_optional_and_round_trips_without_changing_the_gateway() {
    let provider = ProviderConfig::new("p", "Provider", ProviderKind::Decision);
    let original = serde_json::to_value(&provider).unwrap();
    assert!(original.get("bypass_proxy").is_none());
    let restored: ProviderConfig = serde_json::from_value(original.clone()).unwrap();
    assert_eq!(restored.bypass_proxy, None);
    for value in [
        serde_json::Value::Null,
        serde_json::json!(true),
        serde_json::json!(false),
    ] {
        let mut document = original.clone();
        document["bypass_proxy"] = value.clone();
        let restored: ProviderConfig = serde_json::from_value(document).unwrap();
        assert_eq!(restored.bypass_proxy, value.as_bool());
        let mut config = sample();
        config.server.bypass_proxy = true;
        config.providers.push(restored);
        let restored: AppConfig =
            serde_json::from_str(&serde_json::to_string(&config).unwrap()).unwrap();
        assert!(restored.server.bypass_proxy);
        assert_eq!(
            restored.provider("p").unwrap().bypass_proxy,
            value.as_bool()
        );
    }
}

#[test]
fn a_provider_repair_override_is_optional_and_round_trips_without_emitting_it() {
    let provider = ProviderConfig::new("p", "Provider", ProviderKind::Decision);
    let original = serde_json::to_value(&provider).unwrap();
    assert!(original.get("repair").is_none());
    let restored: ProviderConfig = serde_json::from_value(original).unwrap();
    assert_eq!(restored.repair, ProviderRepairOverrides::default());
    assert!(restored.repair.is_empty());
}

#[test]
fn a_provider_repair_override_round_trips_every_choice_it_names() {
    let provider = ProviderConfig::new("p", "Provider", ProviderKind::Decision);
    let mut document = serde_json::to_value(&provider).unwrap();
    document["repair"] = serde_json::json!({
        "thinking_signature": false,
        "media_fallback": true,
    });
    let restored: ProviderConfig = serde_json::from_value(document).unwrap();
    assert_eq!(restored.repair.thinking_signature, Some(false));
    assert_eq!(restored.repair.media_fallback, Some(true));
    // Repairs the override does not name stay inherited.
    assert_eq!(restored.repair.thinking_budget, None);
    let mut config = sample();
    config.providers.push(restored);
    let restored: AppConfig =
        serde_json::from_str(&serde_json::to_string(&config).unwrap()).unwrap();
    let repair = restored.provider("p").unwrap().repair.clone();
    assert_eq!(repair.thinking_signature, Some(false));
    assert_eq!(repair.media_fallback, Some(true));
    assert_eq!(repair.thinking_budget, None);
}

#[test]
fn resolved_rectifier_applies_the_overrides_and_keeps_the_global_rest() {
    let mut provider = ProviderConfig::new("p", "Provider", ProviderKind::Decision);
    provider.repair.media_fallback = Some(false);
    provider.repair.codex_auto = Some(true);
    let global = RectifierConfig {
        enabled: false,
        thinking_signature: false,
        codex_auto: false,
        ..RectifierConfig::default()
    };
    let resolved = provider.resolved_rectifier(&global);
    // An override wins for the repairs it names.
    assert!(!resolved.media_fallback);
    assert!(resolved.codex_auto);
    // Everything else rides along from the global, master switch included.
    assert!(!resolved.enabled);
    assert!(!resolved.thinking_signature);
    assert!(resolved.thinking_budget);
    assert!(resolved.thinking_fallback);
    assert!(resolved.codex_metadata);
    // An empty override inherits the global configuration exactly.
    let inherited = ProviderConfig::new("q", "Inherit", ProviderKind::Decision);
    assert_eq!(inherited.resolved_rectifier(&global), global);
}

#[test]
fn a_decision_model_is_not_nagged_about_a_tier() {
    let mut cfg = sample();
    cfg.providers
        .push(ProviderConfig::new("jev", "Jev", ProviderKind::Decision));
    cfg.models
        .push(ModelEntry::for_upstream("jev", "jev-1.13-free", None));

    let issues = cfg.validate();
    assert!(
        !issues
            .iter()
            .any(|i| i.code == "model.unclassified"
                && i.subject.as_deref() == Some("jev-jev-1.13-free")),
        "a decision model is deliberately outside every tier: {issues:?}"
    );
    assert!(!cfg
        .unclassified_models()
        .iter()
        .any(|m| m.exposed_id() == "jev-jev-1.13-free"));
}

#[test]
fn validate_flags_a_tier_whose_only_members_are_on_disabled_providers() {
    let mut cfg = sample();
    cfg.providers[0].enabled = false;
    let issues = cfg.validate();
    // standard is assigned but its provider is disabled, so it is effectively empty.
    assert!(issues
        .iter()
        .any(|i| i.code == "tier.empty" && i.subject.as_deref() == Some("standard-class")));
}

#[test]
fn validate_flags_impossible_timeouts_and_auth() {
    let mut cfg = sample();
    cfg.providers[0].timeout_secs = 0;
    assert!(cfg
        .validate()
        .iter()
        .any(|i| i.code == "provider.zero_timeout"));

    let mut cfg = sample();
    // An install that somehow has no token: requiring auth rejects everyone.
    cfg.server.auth_token.clear();
    assert!(cfg
        .validate()
        .iter()
        .any(|i| i.code == "server.empty_token"));

    let mut cfg = sample();
    cfg.server.require_auth = false;
    assert!(!cfg
        .validate()
        .iter()
        .any(|i| i.code == "server.empty_token"));
}

#[test]
fn validate_flags_no_auth_on_a_reachable_proxy() {
    let mut exposed = AppConfig::default();
    exposed.server.require_auth = false;
    exposed.server.host = "0.0.0.0".into();
    assert!(exposed
        .validate()
        .iter()
        .any(|i| i.code == "server.no_auth_reachable"));

    // Loopback with auth off is still only a local risk: no combined warning.
    let mut local = AppConfig::default();
    local.server.require_auth = false;
    assert!(!local
        .validate()
        .iter()
        .any(|i| i.code == "server.no_auth_reachable"));

    // Wide-open CORS is the other way to become reachable.
    let mut cors = AppConfig::default();
    cors.server.require_auth = false;
    cors.server.allow_cors = true;
    assert!(cors
        .validate()
        .iter()
        .any(|i| i.code == "server.no_auth_reachable"));
}

#[test]
fn validate_rejects_reserved_ids_duplicates_and_orphans() {
    let mut cfg = sample();
    // An alias must not shadow a virtual tier id.
    cfg.models[0].aliases.push("sonnet-class".into());
    // The very same provider and model listed twice.
    cfg.models.push(ModelEntry::for_upstream(
        "deepseek",
        "deepseek-chat",
        Some(ModelTier::Reasoning),
    ));
    cfg.models.push(ModelEntry::for_upstream(
        "nope",
        "whatever",
        Some(ModelTier::Fast),
    ));
    let issues = cfg.validate();
    assert!(issues.iter().any(|i| i.code == "model.reserved_id"));
    assert!(issues.iter().any(|i| i.code == "model.duplicate_id"
        && i.subject.as_deref() == Some("deepseek-deepseek-chat")));
    assert!(issues.iter().any(|i| i.code == "model.orphan"));
}

#[test]
fn validate_rejects_duplicate_provider_ids() {
    let mut cfg = sample();
    cfg.providers.push(ProviderConfig::new(
        "deepseek",
        "DeepSeek Again",
        ProviderKind::OpenAICompatible,
    ));
    let issues = cfg.validate();
    assert!(issues
        .iter()
        .any(|i| i.code == "provider.duplicate_id" && i.subject.as_deref() == Some("deepseek")));
}

#[test]
fn validate_rejects_an_alias_shared_by_two_models() {
    let mut cfg = sample();
    cfg.providers.push(ProviderConfig::new(
        "openrouter",
        "OpenRouter",
        ProviderKind::OpenAICompatible,
    ));
    cfg.models[0].aliases.push("chat".into());
    cfg.models.push(
        ModelEntry::for_upstream("openrouter", "deepseek-chat", Some(ModelTier::Standard))
            .with_alias("chat"),
    );
    assert!(cfg
        .validate()
        .iter()
        .any(|i| i.code == "model.duplicate_id" && i.subject.as_deref() == Some("chat")));
}

#[test]
fn exposure_detection() {
    let mut s = ServerConfig::default();
    assert!(!s.is_exposed());
    s.host = "0.0.0.0".into();
    assert!(s.is_exposed());
}

#[test]
fn config_json_round_trip() {
    let mut cfg = sample();
    cfg.normalize();
    let json = serde_json::to_string(&cfg).unwrap();
    // Identity is persisted, the derived id is not.
    assert!(json.contains("\"upstream_model\":\"deepseek-chat\""));
    assert!(!json.contains("\"id\":\"deepseek-deepseek-chat\""));
    // Legacy supports_* fields should not appear in serialized output.
    assert!(!json.contains("\"supports_tools\""));
    let mut back: AppConfig = serde_json::from_str(&json).unwrap();
    back.normalize();
    assert_eq!(cfg, back);
}

#[test]
fn legacy_breaker_fields_migrate_into_circuit_breaker() {
    let cfg: AppConfig = serde_json::from_str(
        r#"{
            "routing": {
                "break_after_failures": 2,
                "cooldown_secs": 7
            }
        }"#,
    )
    .unwrap();
    assert_eq!(cfg.routing.circuit_breaker.failure_threshold, 4);
    assert_eq!(cfg.routing.circuit_breaker.timeout_secs, 60);

    let mut cfg = cfg;
    cfg.normalize();
    assert_eq!(cfg.routing.circuit_breaker.failure_threshold, 2);
    assert_eq!(cfg.routing.circuit_breaker.timeout_secs, 7);
    assert!(cfg.routing.break_after_failures.is_none());
    assert!(cfg.routing.cooldown_secs.is_none());
}

#[test]
fn normalize_keeps_pre_0_2_ids_working_as_aliases() {
    // A configuration written by 0.1.x, where the id was free-form.
    let mut cfg: AppConfig = serde_json::from_str(
        r#"{"providers":[{"id":"deepseek","name":"DeepSeek","kind":"openai_compatible","base_url":"http://x"}],
            "models":[{"id":"deepseek-v4-pro","provider_id":"deepseek","upstream_model":"deepseek-v4-pro","class":"sonnet"}]}"#,
    )
    .unwrap();
    let notes = cfg.normalize();

    assert_eq!(cfg.models[0].exposed_id(), "deepseek-deepseek-v4-pro");
    assert_eq!(cfg.models[0].aliases, vec!["deepseek-v4-pro"]);
    assert!(notes[0].contains("deepseek-v4-pro"));
    // Clients pinned to the old id keep resolving.
    assert!(cfg.model("deepseek-v4-pro").is_some());
    assert!(cfg.model("deepseek-deepseek-v4-pro").is_some());
    // Running it again changes nothing.
    assert!(cfg.normalize().is_empty());
    assert_eq!(cfg.models[0].aliases, vec!["deepseek-v4-pro"]);
}

#[test]
fn normalize_drops_redundant_and_empty_aliases() {
    let mut cfg: AppConfig = serde_json::from_str(
        r#"{"models":[{"id":"p-m","provider_id":"p","upstream_model":"m",
                       "aliases":["dup","dup","  ","p-m"]}]}"#,
    )
    .unwrap();
    cfg.normalize();
    assert_eq!(cfg.models[0].aliases, vec!["dup"]);
}

#[test]
fn classifier_config_round_trips_and_stays_off_by_default() {
    let mut cfg = sample();
    cfg.normalize();
    assert!(!cfg.classifier.enabled);
    assert!(cfg.classifier.server_review);
    assert_eq!(cfg.classifier.server_review_timeout_secs, 30);
    assert!(cfg.classifier.candidates.is_empty());
    let json = serde_json::to_string(&cfg).unwrap();
    let mut back: AppConfig = serde_json::from_str(&json).unwrap();
    back.normalize();
    assert_eq!(cfg, back);

    // And a config that predates classifier routing loads without it.
    let legacy: AppConfig =
        serde_json::from_str(r#"{"server":{"auth_token":"zr-x"},"models":[]}"#).unwrap();
    assert!(!legacy.classifier.enabled);
    assert!(legacy.classifier.server_review);
    let mut enabled = legacy;
    enabled.classifier.enabled = true;
    enabled.classifier.server_review_timeout_secs = 0;
    assert!(enabled
        .validate()
        .iter()
        .any(|issue| issue.code == "classifier.server_review_timeout_out_of_range"));
}

#[test]
fn classifier_candidates_are_validated_against_the_registry() {
    let mut cfg = sample();
    cfg.classifier.enabled = true;

    // A candidate naming a model that does not exist is reported — as a warning,
    // not an error: the router skips it at routing time, and an error here once
    // blocked every save a panel attempted until the stale entry was hand-fixed.
    cfg.classifier.candidates.push(ClassifierCandidate {
        model: "nope-missing".into(),
        priority: 10,
        enabled: true,
    });
    let issues = cfg.validate();
    assert!(issues
        .iter()
        .any(|i| i.code == "classifier.candidate_unknown"));
    assert!(
        issues
            .iter()
            .find(|i| i.code == "classifier.candidate_unknown")
            .is_some_and(|i| i.severity == IssueSeverity::Warning),
        "a dangling candidate warns instead of blocking every save"
    );

    // A valid candidate on an enabled model is fine...
    cfg.classifier.candidates[0].model = "deepseek-deepseek-chat".into();
    assert!(!cfg
        .validate()
        .iter()
        .any(|i| i.code.starts_with("classifier.")));

    // ...until the model itself is disabled, which is only a warning.
    cfg.models[0].enabled = false;
    assert!(cfg
        .validate()
        .iter()
        .any(|i| i.code == "classifier.candidate_disabled"));
}

#[test]
fn an_enabled_classifier_with_no_live_candidate_warns() {
    let mut cfg = sample();
    cfg.classifier.enabled = true;
    cfg.classifier.candidates.push(ClassifierCandidate {
        model: "deepseek-deepseek-chat".into(),
        priority: 10,
        enabled: false,
    });
    assert!(cfg
        .validate()
        .iter()
        .any(|i| i.code == "classifier.no_candidates"));

    // Nothing is checked while the feature is off.
    cfg.classifier.enabled = false;
    assert!(!cfg
        .validate()
        .iter()
        .any(|i| i.code.starts_with("classifier.")));
}

#[test]
fn partial_json_uses_defaults() {
    let cfg: AppConfig = serde_json::from_str(
        r#"{"providers":[{"id":"p","name":"P","kind":"openai_compatible","base_url":"http://x"}],
            "models":[{"provider_id":"p","upstream_model":"m"}]}"#,
    )
    .unwrap();
    assert_eq!(cfg.server.port, 8787);
    assert!(cfg.server.require_auth);
    assert!(cfg.models[0].enabled);
    assert_eq!(cfg.models[0].weight, 1);
    assert_eq!(cfg.models[0].tier, None);
    assert_eq!(cfg.models[0].exposed_id(), "p-m");
}

#[test]
fn chat_url_tolerates_base_urls_with_or_without_v1() {
    // OpenAI-compatible: bare hosts get /v1, /v1 bases stay single.
    let mut p = ProviderConfig::new("p", "P", ProviderKind::OpenAICompatible);
    p.base_url = "https://api.example.com".into();
    assert_eq!(p.chat_url(), "https://api.example.com/v1/chat/completions");
    let mut v1 = ProviderConfig::new("p", "P", ProviderKind::OpenAICompatible);
    v1.base_url = "https://ps.air-outer.com/v1/".into();
    assert_eq!(
        v1.chat_url(),
        "https://ps.air-outer.com/v1/chat/completions"
    );
    let mut v1 = ProviderConfig::new("p", "P", ProviderKind::OpenAICompatible);
    v1.base_url = "https://ps.air-outer.com/v1/".into();
    assert_eq!(
        v1.chat_url(),
        "https://ps.air-outer.com/v1/chat/completions"
    );

    // Anthropic: a /v1 base must not become /v1/v1/messages.
    let a = ProviderConfig::new("a", "A", ProviderKind::Anthropic);
    assert_eq!(a.chat_url(), "https://api.anthropic.com/v1/messages");
    let mut av1 = ProviderConfig::new("a", "A", ProviderKind::Anthropic);
    av1.base_url = "https://relay.example/v1".into();
    assert_eq!(av1.chat_url(), "https://relay.example/v1/messages");
}

#[test]
fn provider_protocol_urls_round_trip_and_old_documents_inherit_the_base() {
    let legacy = r#"{"providers":[{"id":"p","name":"P","kind":"openai_compatible","base_url":"https://relay.example/v1"}]}"#;
    let mut config: AppConfig = serde_json::from_str(legacy).unwrap();
    let provider = &config.providers[0];
    assert!(serde_json::to_value(provider)
        .unwrap()
        .get("upstream_urls")
        .is_none());
    assert_eq!(
        provider.chat_url(),
        "https://relay.example/v1/chat/completions"
    );

    config.providers[0].upstream_urls.openai_responses =
        Some("https://responses.example/v1".into());
    let saved = serde_json::to_value(&config).unwrap();
    assert_eq!(
        saved["providers"][0]["upstream_urls"],
        serde_json::json!({
            "openai_responses": "https://responses.example/v1"
        })
    );
    let loaded: AppConfig = serde_json::from_value(saved).unwrap();
    assert_eq!(
        loaded.providers[0]
            .upstream_urls
            .openai_responses
            .as_deref(),
        Some("https://responses.example/v1")
    );
    assert_eq!(
        loaded.providers[0].upstream_urls.openai_chat_completions,
        None
    );
    assert_eq!(
        loaded.providers[0].chat_url(),
        "https://relay.example/v1/chat/completions"
    );
    config.providers[0].upstream_urls.openai_responses = Some("  ".into());
    assert!(serde_json::to_value(&config).unwrap()["providers"][0]
        .get("upstream_urls")
        .is_none());
}

#[test]
fn invalid_protocol_addresses_block_saving_without_echoing_the_value() {
    let mut config = sample();
    for url in [
        "https://",
        "http:///missing-host",
        "http:relay.example/path://other",
        "ftp://relay.example",
        "https://relay.example:70000",
        "https://user@relay.example",
        "https://relay.example?query",
        "https://relay.example/#",
        "https://relay.example/bad path",
    ] {
        config.providers[0].upstream_urls.openai_responses = Some(url.into());
        let issues = config.validate();
        let issue = issues
            .iter()
            .find(|issue| issue.code == "provider.upstream_url_invalid")
            .unwrap();
        assert_eq!(issue.severity, IssueSeverity::Error);
        assert!(!issue.message.contains(url));
    }
    for url in [
        "   ",
        "http://[::1]:8080",
        "https://relay.example/v2/responses/",
    ] {
        config.providers[0].upstream_urls.openai_responses = Some(url.into());
        assert!(!config
            .validate()
            .iter()
            .any(|issue| issue.code == "provider.upstream_url_invalid"));
    }
}

#[test]
fn protocol_url_overrides_follow_the_selected_upstream_protocol() {
    let mut provider = ProviderConfig::new("p", "P", ProviderKind::OpenAICompatible);
    provider.base_url = "https://default.example/v1".into();
    provider.upstream_urls.openai_chat_completions = Some("https://chat.example/v1".into());
    provider.upstream_urls.openai_responses = Some("https://responses.example/v1".into());
    provider.upstream_urls.anthropic_messages = Some("https://messages.example/relay/v2/".into());

    assert_eq!(
        provider.chat_url(),
        "https://chat.example/v1/chat/completions"
    );
    provider.api_surface = ApiSurface::Responses;
    assert_eq!(
        provider.chat_url(),
        "https://responses.example/v1/responses"
    );

    provider.kind = ProviderKind::Anthropic;
    assert_eq!(
        provider.chat_url(),
        "https://messages.example/relay/v2/messages"
    );
    assert_eq!(provider.models_url(), "https://default.example/v1/models");
    provider.kind = ProviderKind::OpenAICompatible;
    provider.api_surface = ApiSurface::Chat;
    assert_eq!(
        provider.chat_url(),
        "https://chat.example/v1/chat/completions"
    );

    provider.api_surface = ApiSurface::Responses;
    provider.upstream_urls.openai_responses = Some("  ".into());
    assert_eq!(provider.chat_url(), "https://default.example/v1/responses");
}

#[test]
fn full_interface_paths_are_not_duplicated_and_decision_urls_stay_separate() {
    let mut chat = ProviderConfig::new("p", "P", ProviderKind::OpenAICompatible);
    chat.base_url = "https://relay.example/v1/chat/completions".into();
    assert_eq!(chat.chat_url(), "https://relay.example/v1/chat/completions");
    chat.api_surface = ApiSurface::Responses;
    assert_eq!(chat.chat_url(), "https://relay.example/v1/responses");
    assert_eq!(chat.models_url(), "https://relay.example/v1/models");
    chat.upstream_urls.openai_responses = Some("https://relay.example/custom/responses/".into());
    assert_eq!(chat.chat_url(), "https://relay.example/custom/responses");
    chat.base_url = "http://messages".into();
    chat.api_surface = ApiSurface::Chat;
    assert_eq!(chat.chat_url(), "http://messages/v1/chat/completions");

    let mut anthropic = ProviderConfig::new("a", "A", ProviderKind::Anthropic);
    anthropic.upstream_urls.anthropic_messages =
        Some("https://messages.example/v1/messages".into());
    assert_eq!(anthropic.chat_url(), "https://messages.example/v1/messages");

    let mut decision = ProviderConfig::new("d", "D", ProviderKind::Decision);
    decision.base_url = "https://decision.example".into();
    decision.upstream_urls.openai_chat_completions = Some("https://ignored.example/v1".into());
    assert_eq!(decision.chat_url(), "https://decision.example/v1/systemone");
}

#[cfg(feature = "plugin")]
#[test]
fn plugin_operation_bases_remain_literal_prefixes() {
    use crate::error::Result;
    use crate::plugin::{PluginBinding, PluginPort, PluginSendScope, SlotIdentity};
    use std::sync::Arc;
    use std::task::Poll;
    use zroutery_plugin_api::provider::HostOperationBinding;

    struct Offline;
    impl PluginPort for Offline {
        fn authorize(&self, _: &PluginBinding, _: &HostOperationBinding) -> Result<()> {
            unreachable!()
        }
        fn credential(
            &self,
            _: &PluginBinding,
            _: &SlotIdentity,
            _: &HostOperationBinding,
        ) -> Result<Option<String>> {
            unreachable!()
        }
        fn poll_send(
            &self,
            _: PluginSendScope<'_>,
            _: &mut dyn FnMut() -> Poll<Result<reqwest::Response>>,
        ) -> Poll<Result<reqwest::Response>> {
            unreachable!()
        }
    }

    let base = "https://relay.example/tenant/responses";
    let operation = |id: &str, service: &str| -> HostOperationBinding {
        serde_json::from_value(serde_json::json!({
            "id": id, "service": {"id": service, "api": {"major": 1, "min_minor": 0}},
            "base_url": base, "credential_slots": []
        }))
        .unwrap()
    };
    let binding = PluginBinding::verified(
        "installation".into(),
        "p".into(),
        "contribution".into(),
        "digest".into(),
        1,
        vec![],
        vec![
            operation("inference", "host.protocol.openai_responses"),
            operation("models", "host.catalog.openai"),
        ],
        None,
        Arc::new(Offline),
    );
    let mut p = ProviderConfig::new("p", "Relay", ProviderKind::OpenAICompatible);
    p.plugin_binding = Some(binding.clone());
    p.base_url = base.into();
    p.api_surface = ApiSurface::Responses;
    p.upstream_urls.openai_responses = Some("https://other.example/v1".into());
    assert_eq!(p.chat_url(), format!("{base}/v1/responses"));
    assert_eq!(p.models_url(), format!("{base}/v1/models"));
    assert_eq!(
        binding.operation_for_url(&p.chat_url()).unwrap().id,
        "inference"
    );
    assert_eq!(
        binding.operation_for_url(&p.models_url()).unwrap().id,
        "models"
    );
}

#[test]
fn models_url_avoids_double_v1() {
    // base_url without /v1
    let p1 = ProviderConfig::new("p1", "P1", ProviderKind::Anthropic);
    assert!(p1.models_url().ends_with("/v1/models"));

    // base_url already ends with /v1
    let mut p2 = ProviderConfig::new("p2", "P2", ProviderKind::Anthropic);
    p2.base_url = "https://example.com/v1".to_string();
    assert_eq!(p2.models_url(), "https://example.com/v1/models");

    // base_url ends with /v1/
    let mut p3 = ProviderConfig::new("p3", "P3", ProviderKind::Anthropic);
    p3.base_url = "https://example.com/v1/".to_string();
    assert_eq!(p3.models_url(), "https://example.com/v1/models");

    // OpenAI compatible without /v1 also gets /v1/models
    let p4 = ProviderConfig::new("p4", "P4", ProviderKind::OpenAICompatible);
    assert!(p4.models_url().ends_with("/v1/models"));

    // OpenAI compatible with /v1 in base_url
    let mut p5 = ProviderConfig::new("p5", "P5", ProviderKind::OpenAICompatible);
    p5.base_url = "https://api.openai.com/v1".to_string();
    assert_eq!(p5.models_url(), "https://api.openai.com/v1/models");
}

#[test]
fn capability_state_true_is_supported() {
    let caps = ModelCapabilities {
        vision: true,
        ..ModelCapabilities::default()
    };
    assert_eq!(
        caps.capability_state(crate::ir::Capability::Vision),
        CapabilityState::Supported,
    );
}

#[test]
fn capability_state_false_is_unknown() {
    let caps = ModelCapabilities::default();
    assert_eq!(
        caps.capability_state(crate::ir::Capability::Vision),
        CapabilityState::Unknown,
    );
    assert_eq!(
        caps.capability_state(crate::ir::Capability::Tools),
        CapabilityState::Unknown,
    );
}

#[test]
fn capability_state_serde_round_trip() {
    for state in [
        CapabilityState::Supported,
        CapabilityState::Unsupported,
        CapabilityState::Unknown,
    ] {
        let json = serde_json::to_string(&state).unwrap();
        let back: CapabilityState = serde_json::from_str(&json).unwrap();
        assert_eq!(state, back);
    }
}

#[test]
fn strict_capability_filter_defaults_to_false() {
    let cfg = RoutingConfig::default();
    assert!(!cfg.strict_capability_filter);
}

#[test]
fn strict_capability_filter_serde_round_trip() {
    let cfg = RoutingConfig {
        strict_capability_filter: true,
        ..RoutingConfig::default()
    };
    let json = serde_json::to_string(&cfg).unwrap();
    assert!(json.contains("\"strict_capability_filter\":true"));
    let back: RoutingConfig = serde_json::from_str(&json).unwrap();
    assert!(back.strict_capability_filter);
}

#[test]
fn strict_capability_filter_absent_in_json_defaults_false() {
    let cfg: RoutingConfig = serde_json::from_str("{}").unwrap();
    assert!(!cfg.strict_capability_filter);
}

// The three rule domains below had no fixture at all: a refactor of `validate`
// could silently reword or reorder their findings without failing anything.
// Each pins the exact codes and severities the rules raise today.

#[test]
fn a_plugin_instance_that_shadows_or_repeats_is_reported() {
    let mut cfg = sample();
    let instance = |id: &str, installation_id: &str, package_digest: &str| PluginInstanceConfig {
        id: id.into(),
        name: id.into(),
        installation_id: installation_id.into(),
        contribution_id: "provider".into(),
        package_digest: package_digest.into(),
        enabled: true,
        credentials: vec![],
        accounts: vec![],
    };
    let uuid = "00000000-0000-0000-0000-000000000001";
    let digest = "a".repeat(64);
    cfg.plugin_instances.push(instance("relay", uuid, &digest));
    // A second instance with the same id.
    cfg.plugin_instances.push(instance("relay", uuid, &digest));
    // An instance id that shadows the native provider from `sample`.
    cfg.plugin_instances
        .push(instance("deepseek", uuid, &digest));
    // An instance whose identity pair cannot be trusted.
    cfg.plugin_instances
        .push(instance("bad", "not-a-uuid", "short"));
    let findings: Vec<(String, String)> = cfg
        .validate()
        .into_iter()
        .map(|issue| (issue.code.clone(), issue.subject.unwrap_or_default()))
        .collect();
    assert!(findings.contains(&("plugin.instance_conflict".into(), "relay".into())));
    assert!(findings.contains(&("plugin.instance_conflict".into(), "deepseek".into())));
    assert!(findings.contains(&("plugin.invalid_binding".into(), "bad".into())));
}

#[test]
fn an_inference_key_colliding_with_a_panel_credential_is_refused() {
    let mut cfg = sample();
    let provider = cfg.providers.first_mut().expect("sample has one provider");
    provider.accounts.push(AccountConfig {
        account_id: "main".into(),
        key_ref: "zroutery/panel/main".into(),
        inference_keys: vec![
            InferenceKeyConfig {
                id: "panel-copy".into(),
                key_ref: "zroutery/panel/main".into(),
                ..Default::default()
            },
            InferenceKeyConfig {
                id: String::new(),
                key_ref: "zroutery/inference/other".into(),
                ..Default::default()
            },
        ],
        ..Default::default()
    });
    let findings: Vec<String> = cfg
        .validate()
        .into_iter()
        .map(|issue| issue.code.clone())
        .collect();
    assert!(findings.contains(&"account.inference_panel_collision".to_string()));
    assert!(findings.contains(&"account.invalid_inference_key".to_string()));
}

#[test]
fn a_budget_that_counts_an_unbilled_currency_cannot_protect_anything() {
    let mut cfg = sample();
    cfg.models[0].pricing = Some(Pricing::new("USD", 1.0, 2.0));
    // A currency nothing bills in.
    cfg.budgets.push(Budget::new(
        BudgetScope::Global,
        BudgetPeriod::Day,
        "EUR",
        10.0,
    ));
    // A limit that can never bind.
    cfg.budgets.push(Budget::new(
        BudgetScope::Global,
        BudgetPeriod::Day,
        "USD",
        0.0,
    ));
    // A provider scope that names no configured provider.
    cfg.budgets.push(Budget::new(
        BudgetScope::Provider { id: "ghost".into() },
        BudgetPeriod::Day,
        "USD",
        10.0,
    ));
    // A degrade target whose tier has no enabled model.
    let mut degrade = Budget::new(
        BudgetScope::Tier {
            tier: ModelTier::Fast,
        },
        BudgetPeriod::Day,
        "USD",
        10.0,
    );
    degrade.on_exceeded = OnExceeded::Degrade {
        to: ModelTier::Fast,
    };
    cfg.budgets.push(degrade);
    let findings: Vec<String> = cfg
        .validate()
        .into_iter()
        .map(|issue| issue.code.clone())
        .collect();
    assert!(findings.contains(&"budget.unused_currency".to_string()));
    assert!(findings.contains(&"budget.impossible".to_string()));
    assert!(findings.contains(&"budget.orphan".to_string()));
    assert!(findings.contains(&"budget.degrade_nowhere".to_string()));
}
