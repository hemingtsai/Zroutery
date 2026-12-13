use serde::Deserialize;
use serde_json::json;
use zroutery_plugin_api::{
    manifest::PluginManifestV1,
    provider::{ResponsesHistoryPolicy, ServiceOptions},
};

#[test]
fn old_options_stay_off_and_old_hosts_reject_the_new_field() {
    let old: ServiceOptions = serde_json::from_value(json!({"bearer_auth": true})).unwrap();
    assert!(old.responses_history.is_none());
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct OldOptions {
        #[serde(default, rename = "bearer_auth")]
        _bearer_auth: bool,
        #[serde(default, rename = "stream_usage")]
        _stream_usage: bool,
    }
    let new = json!({"responses_history":{"user_ceiling":20,"model_item_budget":100}});
    assert!(serde_json::from_value::<OldOptions>(new.clone()).is_err());
    assert!(serde_json::from_value::<ServiceOptions>(new)
        .unwrap()
        .responses_history
        .is_some());
    assert!(serde_json::from_value::<OldOptions>(serde_json::to_value(old).unwrap()).is_ok());
}

#[test]
fn policies_validate_protocol_bounds_and_closed_fields() {
    let bytes = include_bytes!("../../../plugins/xingchi-history/zroutery.plugin.json");
    let mut value: serde_json::Value = serde_json::from_slice(bytes).unwrap();
    PluginManifestV1::decode(bytes).unwrap();
    for policy in [
        json!({"user_ceiling":1,"model_item_budget":100}),
        json!({"user_ceiling":20,"model_item_budget":0}),
        json!({"user_ceiling":100001,"model_item_budget":100}),
        json!({"user_ceiling":20,"model_item_budget":100,"hook":"arbitrary"}),
    ] {
        value["contributions"]["providers"][0]["operations"][0]["service_options"]
            ["responses_history"] = policy;
        assert!(PluginManifestV1::decode(&serde_json::to_vec(&value).unwrap()).is_err());
    }
    value = serde_json::from_slice(bytes).unwrap();
    value["contributions"]["providers"][0]["operations"][0]["service"]["id"] =
        json!("host.protocol.openai_chat");
    assert!(PluginManifestV1::decode(&serde_json::to_vec(&value).unwrap()).is_err());
}

#[test]
fn typed_options_resolve_disable_and_custom_thresholds_without_echoing_values() {
    let policy = ResponsesHistoryPolicy {
        user_ceiling: 20,
        model_item_budget: 100,
    };
    let settings = |value| std::collections::BTreeMap::from([("responses_history".into(), value)]);
    assert_eq!(policy.resolve(&Default::default()).unwrap(), Some(policy));
    assert_eq!(
        policy
            .resolve(&settings(
                json!({"enabled":false,"user_ceiling":20,"model_item_budget":100})
            ))
            .unwrap(),
        None
    );
    assert_eq!(
        policy
            .resolve(&settings(
                json!({"enabled":true,"user_ceiling":100,"model_item_budget":20})
            ))
            .unwrap(),
        Some(ResponsesHistoryPolicy {
            user_ceiling: 100,
            model_item_budget: 20
        })
    );
    for value in [
        json!({"enabled":true,"user_ceiling":1,"model_item_budget":10}),
        json!({"enabled":"SYNTHETIC_PRIVATE"}),
    ] {
        assert!(!policy
            .resolve(&settings(value))
            .unwrap_err()
            .to_string()
            .contains("SYNTHETIC_PRIVATE"));
    }
}
