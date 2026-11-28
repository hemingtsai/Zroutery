use zroutery_plugin_api::{
    capability::Scope, manifest::PluginManifestV1, Capability, PermissionRequest, Principal,
};
fn provider() -> serde_json::Value {
    serde_json::json!({
        "manifest_version":1, "id":"dev.test.provider", "version":"1.0.0",
        "name":{"en":"Test","zh-CN":"测试","zh-TW":"測試"}, "host_api":{"major":1,"min_minor":0},
        "runtime":null,"requires":[],
        "permissions":[
            {"capability":"provider.register","principal":"host_binding","contributions":["test"],"reason":{"en":"Register","zh-CN":"注册","zh-TW":"註冊"}},
            {"capability":"host.operation.bind","principal":"host_binding","contributions":["test"],"operations":["completion"],"origins":["https://api.example.test"],"reason":{"en":"Send","zh-CN":"发送","zh-TW":"傳送"}},
            {"capability":"credential.store","principal":"host_binding","contributions":["test"],"credential_slots":["app_token"],"reason":{"en":"Store","zh-CN":"保存","zh-TW":"儲存"}},
            {"capability":"credential.use","principal":"host_binding","contributions":["test"],"credential_slots":["app_token"],"operations":["completion"],"origins":["https://api.example.test"],"reason":{"en":"Use","zh-CN":"使用","zh-TW":"使用"}}
        ],
        "contributions":{"providers":[{
            "id":"test","name":{"en":"Test","zh-CN":"测试","zh-TW":"測試"},
            "operations":[{"id":"completion","service":{"id":"host.protocol.openai_chat","api":{"major":1,"min_minor":0}},"base_url":"https://api.example.test/v1","credential_slots":["app_token"]}],
            "credentials":[{"id":"app_token","name":{"en":"Token","zh-CN":"令牌","zh-TW":"權杖"},"kind":"app_token","scope":"provider_instance","storage":"host_keyring","acquisition":{"kind":"host_secret_form"},"auth_service":{"id":"host.auth.bearer","api":{"major":1,"min_minor":0}}}]
        }]}
    })
}
#[test]
fn every_required_permission_is_explicit_and_missing_one_denies_installation() {
    let valid = provider();
    PluginManifestV1::decode(&serde_json::to_vec(&valid).unwrap()).unwrap();
    for index in 0..4 {
        let mut invalid = valid.clone();
        invalid["permissions"].as_array_mut().unwrap().remove(index);
        assert!(PluginManifestV1::decode(&serde_json::to_vec(&invalid).unwrap()).is_err());
    }
}
#[test]
fn scope_fields_and_irrelevant_restrictions_are_closed() {
    for field in ["operations", "origins", "credential_slots"] {
        let mut invalid = provider();
        invalid["permissions"][3][field] = serde_json::json!([]);
        assert!(PluginManifestV1::decode(&serde_json::to_vec(&invalid).unwrap()).is_err());
    }
    let mut invalid = provider();
    invalid["permissions"][3]["profiles"] = serde_json::json!(["*"]);
    assert!(PluginManifestV1::decode(&serde_json::to_vec(&invalid).unwrap()).is_err());
    let mut invalid = provider();
    invalid["permissions"][3]["credential_slots"] = serde_json::json!(["other_plugin_token"]);
    assert!(PluginManifestV1::decode(&serde_json::to_vec(&invalid).unwrap()).is_err());
}
#[test]
fn two_local_grants_cannot_be_cross_stitched_into_a_new_operation_origin_slot() {
    let mut value = provider()["permissions"][3].clone();
    value["origins"] = serde_json::json!(["https://one.example"]);
    let one: PermissionRequest = serde_json::from_value(value.clone()).unwrap();
    value["credential_slots"] = serde_json::json!(["different_slot"]);
    value["origins"] = serde_json::json!(["https://two.example"]);
    let two: PermissionRequest = serde_json::from_value(value).unwrap();
    let scope = Scope {
        slot: Some("app_token"),
        operation: Some("completion"),
        origin: Some("https://two.example"),
        ..Scope::contribution("test")
    };
    assert!(![one, two].iter().any(|p| p.covers(
        Capability::CredentialUse,
        Principal::HostBinding,
        scope
    )));
}

#[test]
fn provider_extra_headers_carry_identity_and_never_auth() {
    let mut panel = provider();
    panel["contributions"]["providers"][0]["extra_headers"] = serde_json::json!({
        "user-agent": "WorkBuddy/5.11.3 WorkBuddy/5.11.3 CLI/2.176.0",
        "accept": "application/json",
        "x-ide-version": "5.11.3",
        "x-requested-with": "XMLHttpRequest"
    });
    PluginManifestV1::decode(&serde_json::to_vec(&panel).unwrap()).unwrap();

    // Auth and framing names can never travel through the identity header map.
    for name in [
        "authorization",
        "x-api-key",
        "cookie",
        "content-type",
        "x-unknown-custom",
    ] {
        let mut rejected = panel.clone();
        rejected["contributions"]["providers"][0]["extra_headers"] =
            serde_json::json!({ name: "value" });
        assert!(
            PluginManifestV1::decode(&serde_json::to_vec(&rejected).unwrap()).is_err(),
            "{name}"
        );
    }
    // The map is bounded (8 entries) and its values are bounded text.
    let mut overflow = panel.clone();
    overflow["contributions"]["providers"][0]["extra_headers"] = serde_json::json!({
        "user-agent": "a", "accept": "a", "accept-language": "a",
        "accept-encoding": "a", "x-ide-version": "a", "x-client-version": "a",
        "x-client-platform": "a", "x-client-product": "a", "x-requested-with": "a"
    });
    assert!(PluginManifestV1::decode(&serde_json::to_vec(&overflow).unwrap()).is_err());
}

fn client_manifest(setup: serde_json::Value) -> serde_json::Value {
    serde_json::json!({
        "manifest_version":1, "id":"dev.test.client", "version":"1.0.0",
        "name":{"en":"Test","zh-CN":"测试","zh-TW":"測試"}, "host_api":{"major":1,"min_minor":0},
        "runtime":null,"requires":[],
        "permissions":[
            {"capability":"client.register","principal":"host_binding","contributions":["agent"],"reason":{"en":"Register","zh-CN":"注册","zh-TW":"註冊"}},
            {"capability":"client.setup.propose","principal":"host_binding","contributions":["agent"],"reason":{"en":"Propose","zh-CN":"预览","zh-TW":"預覽"}},
            {"capability":"client.setup.restore","principal":"host_binding","contributions":["agent"],"reason":{"en":"Restore","zh-CN":"恢复","zh-TW":"恢復"}}
        ],
        "contributions":{"clients":[{
            "id":"agent","name":{"en":"Agent","zh-CN":"代理","zh-TW":"代理"},
            "setup": setup
        }]}
    })
}

fn client_setup() -> serde_json::Value {
    serde_json::json!({
        "target_schema": "generic_gateway",
        "service": {"id": "host.client.generic", "api": {"major":1,"min_minor":0}},
        "target": {
            "binary": "agentcli",
            "default_directory": ".agent",
            "relative": "settings.json",
            "format": "json"
        },
        "managed_slots": [
            {"slot":"gateway_url","path":"api.baseUrl","url_form":"root"},
            {"slot":"gateway_key","path":"api.token"},
            {"slot":"default_model","path":"model"}
        ]
    })
}

#[test]
fn a_client_setup_with_url_key_and_model_is_a_valid_takeover_declaration() {
    PluginManifestV1::decode(&serde_json::to_vec(&client_manifest(client_setup())).unwrap())
        .unwrap();
    // The environment override and a bare home-level file are both legal.
    let mut home = client_setup();
    home["target"]["environment"] = serde_json::json!("AGENT_HOME");
    home["target"]["default_directory"] = serde_json::json!("");
    PluginManifestV1::decode(&serde_json::to_vec(&client_manifest(home)).unwrap()).unwrap();
}

#[test]
fn a_client_setup_refuses_every_shape_the_host_cannot_verify() {
    let mutate = |change: &dyn Fn(&mut serde_json::Value)| {
        let mut setup = client_setup();
        change(&mut setup);
        assert!(
            PluginManifestV1::decode(&serde_json::to_vec(&client_manifest(setup)).unwrap())
                .is_err()
        );
    };
    // The field program and the service are host-published sets.
    mutate(&|setup| setup["target_schema"] = serde_json::json!("my_custom_schema"));
    mutate(&|setup| {
        setup["service"]["id"] = serde_json::json!("host.client.claude_code");
    });
    // No absolute paths, traversal or Windows aliases in the target.
    mutate(&|setup| setup["target"]["relative"] = serde_json::json!("/etc/passwd"));
    mutate(&|setup| setup["target"]["relative"] = serde_json::json!("../ssh/config"));
    mutate(&|setup| setup["target"]["relative"] = serde_json::json!("C:/x/config"));
    mutate(&|setup| setup["target"]["default_directory"] = serde_json::json!("../escape"));
    mutate(&|setup| setup["target"]["binary"] = serde_json::json!(".hidden"));
    mutate(&|setup| setup["target"]["environment"] = serde_json::json!("lower-case"));
    // Slot structure: exactly one url and one key; class catalogs are refused
    // because the host has no verified class-table program.
    mutate(&|setup| setup["managed_slots"][0]["slot"] = serde_json::json!("gateway_key"));
    mutate(&|setup| setup["managed_slots"][0]["url_form"] = serde_json::Value::Null);
    mutate(&|setup| setup["managed_slots"][1]["url_form"] = serde_json::json!("root"));
    mutate(&|setup| setup["managed_slots"][2]["slot"] = serde_json::json!("class_catalog"));
    mutate(&|setup| {
        setup["managed_slots"].as_array_mut().unwrap().remove(1);
    });
    // Paths are dotted object keys the ownership walk can address and restore.
    mutate(&|setup| setup["managed_slots"][0]["path"] = serde_json::json!("api.base/url"));
    mutate(&|setup| setup["managed_slots"][0]["path"] = serde_json::json!("providers.0.url"));
    mutate(&|setup| setup["managed_slots"][0]["path"] = serde_json::json!(""));
    mutate(&|setup| {
        setup["managed_slots"][2]["path"] = serde_json::json!("api.baseUrl");
    });
    mutate(&|setup| setup["managed_slots"][0]["path"] = serde_json::json!("a.b.c.d.e.f.g.h.i"));
}
