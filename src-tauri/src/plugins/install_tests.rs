//! The workbuddy relay plugin, exercised through the real composition:
//! install → activate → instantiate → credential → synthesize → conversation.
//!
//! Hermetic assertions run always. The live conversation test is `#[ignore]`:
//! it sends one request to the real `www.workbuddy.cn` upstream with a
//! placeholder credential, so it documents what the gateway does with an
//! unauthenticated relay request rather than asserting on network state.

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::Arc;

use crate::secrets::KeychainSecrets;
use crate::state::Desktop;
use zroutery_core::config::{AppConfig, ProviderKind};
use zroutery_core::upstream::Upstream;
use zroutery_plugin_api::manifest::PluginManifestV1;
use zroutery_plugin_host::install::Package;

const MANIFEST: &[u8] = include_bytes!("../../../plugins/workbuddy/zroutery.plugin.json");
const UI: &[u8] = include_bytes!("../../../plugins/workbuddy/ui.mjs");

fn workbuddy_package() -> Package {
    Package::from_files(
        BTreeMap::from([
            ("zroutery.plugin.json".to_string(), MANIFEST.to_vec()),
            ("ui.mjs".to_string(), UI.to_vec()),
        ]),
        false,
    )
    .expect("the workbuddy package must decode")
}

fn desktop_with() -> (Arc<Desktop>, PathBuf) {
    let dir = std::env::temp_dir().join(format!("zroutery-wb-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let secrets = Arc::new(KeychainSecrets::new(format!(
        "app.zroutery.test.{}",
        uuid::Uuid::new_v4()
    )));
    (
        Arc::new(Desktop::new(dir.clone(), AppConfig::default(), secrets)),
        dir,
    )
}

async fn installed_and_wired(
    desktop: &Desktop,
) -> (String, String, zroutery_core::config::ProviderConfig) {
    let package = workbuddy_package();
    let manager = desktop
        .plugins
        .manager
        .as_ref()
        .expect("the plugin manager opens");
    let installation = manager.install(package.clone()).expect("install");
    let installation_id = installation.grant.identity.installation_id.clone();
    manager
        .activate(&installation_id, package.manifest.permissions.clone())
        .expect("activate with the declared permissions");

    desktop
        .instantiate_plugin_instance(&installation_id, "workbuddy", "WB Test")
        .await
        .expect("instantiate");

    let revision = crate::state::config_revision(&desktop.core.config());
    let instance = desktop
        .core
        .config()
        .plugin_instances
        .last()
        .expect("the instance exists")
        .clone();
    desktop
        .store_plugin_slot(
            &instance.id,
            "access_token",
            "wb-placeholder-token",
            &revision,
            None,
        )
        .await
        .expect("the access token reaches the scoped keyring");

    let provider = desktop
        .core
        .config()
        .providers
        .iter()
        .find(|p| p.plugin_binding.is_some())
        .expect("the plugin provider synthesizes into the core config")
        .clone();
    (installation_id, instance.id, provider)
}

#[tokio::test]
async fn the_workbuddy_plugin_installs_and_the_relay_provider_synthesizes() {
    let (desktop, dir) = desktop_with();
    let (_installation_id, instance_id, provider) = installed_and_wired(&desktop).await;

    assert_eq!(provider.base_url, "https://www.workbuddy.cn/v2");
    assert_eq!(provider.kind, ProviderKind::OpenAICompatible);
    assert_eq!(
        provider.chat_url(),
        "https://www.workbuddy.cn/v2/chat/completions"
    );
    assert_eq!(
        provider
            .extra_headers
            .get("x-requested-with")
            .map(String::as_str),
        Some("XMLHttpRequest")
    );
    assert_eq!(
        provider.extra_headers.get("user-agent").map(String::as_str),
        Some("WorkBuddy/5.11.3 WorkBuddy/5.11.3 CLI/2.176.0")
    );
    assert!(!provider.extra_headers.contains_key("authorization"));

    let binding = provider.plugin_binding.as_ref().expect("the binding");
    let operation = binding
        .operation_for_url(&provider.chat_url())
        .expect("the declared operation covers the relay chat path");
    binding
        .authorize(operation)
        .expect("the active grant authorizes the chat operation");
    let slot = binding
        .selected_slot(&provider.key_ref, operation)
        .expect("slot lookup")
        .expect("the default slot is bound after the credential is stored");
    assert_eq!(
        binding
            .credential(&slot.key_ref, operation)
            .expect("credential resolution")
            .as_deref(),
        Some("wb-placeholder-token"),
        "the stored access token must resolve through the binding"
    );

    // The package view the manager keeps matches the manifest contribution.
    let manifest: PluginManifestV1 = PluginManifestV1::decode(MANIFEST).expect("manifest decodes");
    assert_eq!(manifest.id, "dev.zroutery.workbuddy");
    let _ = instance_id;
    let _ = std::fs::remove_dir_all(&dir);
}

fn xingchi_package() -> Package {
    Package::from_files(
        BTreeMap::from([
            (
                "zroutery.plugin.json".into(),
                include_bytes!("../../../plugins/xingchi-history/zroutery.plugin.json").to_vec(),
            ),
            (
                "control.mjs".into(),
                include_bytes!("../../../plugins/xingchi-history/control.mjs").to_vec(),
            ),
            (
                "options.json".into(),
                include_bytes!("../../../plugins/xingchi-history/options.json").to_vec(),
            ),
        ]),
        false,
    )
    .unwrap()
}

#[test]
fn saved_disabled_history_stays_inactive_when_options_read_fails() {
    use crate::plugins::{bindings::HostBindings, options, PluginState};
    use zroutery_core::plugin::PluginPort;

    let dir = std::env::temp_dir().join(format!(
        "zroutery-xingchi-read-failure-{}",
        uuid::Uuid::new_v4()
    ));
    let plugins = Arc::new(PluginState::new(&dir));
    let manager = plugins.manager.as_ref().expect("plugin manager opens");
    let package = xingchi_package();
    let installation = manager.install(package.clone()).unwrap();
    let installation_id = installation.grant.identity.installation_id;
    manager
        .activate(&installation_id, package.manifest.permissions.clone())
        .unwrap();
    let port = HostBindings::new(
        Arc::clone(&plugins),
        Arc::new(KeychainSecrets::new(format!(
            "app.zroutery.test.{}",
            uuid::Uuid::new_v4()
        ))),
    );
    let mut config = AppConfig::default();
    config
        .plugin_instances
        .push(zroutery_core::config::PluginInstanceConfig {
            id: "xingchi-instance".into(),
            name: "Xingchi".into(),
            installation_id: installation_id.clone(),
            contribution_id: package.manifest.contributions.providers[0].id.clone(),
            package_digest: package.digest.clone(),
            enabled: true,
            credentials: vec![],
            accounts: vec![],
        });
    options::store(
        &dir,
        &installation_id,
        package.schema.as_ref().unwrap().schema_version,
        &BTreeMap::from([(
            "responses_history".into(),
            serde_json::json!({"enabled":false,"user_ceiling":20,"model_item_budget":100}),
        )]),
    )
    .unwrap();
    let assert_disabled = || {
        let providers = port.synthesize(&config);
        assert_eq!(providers.len(), 1);
        assert!(providers[0].responses_history.is_none());
    };
    assert_disabled();
    let path = options::options_path(&dir, &installation_id);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        // A sharing violation leaves the saved enabled:false file untouched.
        let lock = std::fs::OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(&path)
            .unwrap();
        assert!(matches!(
            options::load(&dir, &installation_id, package.schema.as_ref()),
            options::StoredOptions::ReadFailed(_)
        ));
        assert!(port.synthesize(&config).is_empty());
        drop(lock);
    }
    #[cfg(not(windows))]
    {
        // A directory at the storage path deterministically fails reads even
        // for root, unlike permission bits. Preserve the saved file alongside it.
        let saved = path.with_extension("saved");
        std::fs::rename(&path, &saved).unwrap();
        std::fs::create_dir(&path).unwrap();
        assert!(matches!(
            options::load(&dir, &installation_id, package.schema.as_ref()),
            options::StoredOptions::ReadFailed(_)
        ));
        assert!(port.synthesize(&config).is_empty());
        std::fs::remove_dir(&path).unwrap();
        std::fs::rename(saved, &path).unwrap();
    }
    assert_disabled();
    drop(port);
    drop(plugins);
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn xingchi_compact_uses_the_existing_responses_grant_and_revocation_boundary() {
    use crate::plugins::{bindings::HostBindings, PluginState};
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::task::Poll;
    use zroutery_core::{
        error::Error,
        plugin::{PluginBinding, PluginPort},
    };

    let dir =
        std::env::temp_dir().join(format!("zroutery-xingchi-binding-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let plugins = Arc::new(PluginState::new(&dir));
    let manager = plugins.manager.as_ref().expect("plugin manager opens");
    let package = xingchi_package();
    let descriptor = package.manifest.contributions.providers[0].clone();
    let installation = manager.install(package.clone()).unwrap();
    let installation_id = installation.grant.identity.installation_id.clone();
    let grant = manager
        .activate(&installation_id, package.manifest.permissions.clone())
        .unwrap()
        .grant;
    let port: Arc<dyn PluginPort> = Arc::new(HostBindings::new(
        Arc::clone(&plugins),
        Arc::new(KeychainSecrets::new(format!(
            "app.zroutery.test.{}",
            uuid::Uuid::new_v4()
        ))),
    ));
    let binding = PluginBinding::verified(
        installation_id.clone(),
        "xingchi-instance".into(),
        descriptor.id.clone(),
        package.digest.clone(),
        grant.epoch,
        vec![],
        descriptor.operations.clone(),
        None,
        Arc::clone(&port),
    );

    let mut config = AppConfig::default();
    config
        .plugin_instances
        .push(zroutery_core::config::PluginInstanceConfig {
            id: "xingchi-instance".into(),
            name: "Xingchi".into(),
            installation_id: installation_id.clone(),
            contribution_id: descriptor.id.clone(),
            package_digest: package.digest.clone(),
            enabled: true,
            credentials: vec![],
            accounts: vec![],
        });
    let provider_for = |providers: Vec<zroutery_core::config::ProviderConfig>| {
        providers
            .into_iter()
            .next()
            .expect("the authorized Responses provider is synthesized")
    };
    let default_provider = provider_for(port.synthesize(&config));
    assert_eq!(
        default_provider.responses_history,
        descriptor.operations[0].service_options.responses_history,
        "absent settings preserve the manifest preset"
    );
    assert!(serde_json::to_value(&default_provider)
        .unwrap()
        .get("responses_history")
        .is_none());

    let schema_version = package.schema.as_ref().unwrap().schema_version;
    crate::plugins::options::store(
        &dir,
        &installation_id,
        schema_version,
        &BTreeMap::from([(
            "responses_history".into(),
            serde_json::json!({
                "enabled": false,
                "user_ceiling": 20,
                "model_item_budget": 100
            }),
        )]),
    )
    .unwrap();
    assert!(provider_for(port.synthesize(&config))
        .responses_history
        .is_none());
    crate::plugins::options::store(
        &dir,
        &installation_id,
        schema_version,
        &BTreeMap::from([(
            "responses_history".into(),
            serde_json::json!({
                "enabled": true,
                "user_ceiling": 100,
                "model_item_budget": 20
            }),
        )]),
    )
    .unwrap();
    assert_eq!(
        provider_for(port.synthesize(&config)).responses_history,
        Some(zroutery_plugin_api::provider::ResponsesHistoryPolicy {
            user_ceiling: 100,
            model_item_budget: 20
        })
    );
    crate::plugins::options::store(
        &dir,
        &installation_id,
        schema_version,
        &BTreeMap::from([(
            "responses_history".into(),
            serde_json::json!({ "enabled": "SYNTHETIC_INVALID" }),
        )]),
    )
    .unwrap();
    assert!(
        port.synthesize(&config).is_empty(),
        "invalid settings fail closed"
    );

    let compact = binding
        .operation_for_url("https://api.xingchiapi.com/v1/responses/compact")
        .expect("compact is covered by the declared Responses operation");
    binding
        .authorize(compact)
        .expect("active grant authorizes compact");
    let sends = AtomicUsize::new(0);
    let mut send = || {
        sends.fetch_add(1, Ordering::SeqCst);
        Poll::Ready(Err(Error::Unauthorized))
    };
    assert!(matches!(
        binding.poll_send(compact, "https://api.xingchiapi.com", &mut send),
        Poll::Ready(Err(Error::Unauthorized))
    ));
    assert_eq!(sends.load(Ordering::SeqCst), 1);
    let responses = binding
        .operation_for_url("https://api.xingchiapi.com/v1/responses")
        .expect("the same declaration keeps the regular Responses endpoint");
    binding.authorize(responses).unwrap();
    assert!(matches!(
        binding.poll_send(responses, "https://api.xingchiapi.com", &mut send),
        Poll::Ready(Err(Error::Unauthorized))
    ));
    assert_eq!(sends.load(Ordering::SeqCst), 2);

    for url in [
        "https://api.xingchiapi.com/v1/responses/compact/extra",
        "https://api.xingchiapi.com/v1/responses/compact?path=other",
        "https://other.example/v1/responses/compact",
        "https://api.xingchiapi.com/v1/chat/completions",
    ] {
        assert!(binding.operation_for_url(url).is_err(), "{url}");
    }

    manager.disable(&installation_id).unwrap();
    assert!(binding.authorize(compact).is_err());
    assert!(matches!(
        binding.poll_send(compact, "https://api.xingchiapi.com", &mut send),
        Poll::Ready(Err(_))
    ));
    assert_eq!(
        sends.load(Ordering::SeqCst),
        2,
        "revoked binding never sends"
    );
    drop(plugins);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
#[ignore = "requires the locally generated Xingchi .zrp; run with ZROUTERY_XINGCHI_PACKAGE set"]
fn xingchi_zrp_loads_installs_and_reopens_offline() {
    let artifact = std::env::var_os("ZROUTERY_XINGCHI_PACKAGE")
        .expect("set ZROUTERY_XINGCHI_PACKAGE to the generated .zrp path");
    let bytes = std::fs::read(artifact).expect("read the packaged .zrp from disk");
    let package = Package::from_archive(&bytes).expect("host loads the packaged archive");
    let expected = Package::from_files(
        BTreeMap::from([
            (
                "zroutery.plugin.json".into(),
                include_bytes!("../../../plugins/xingchi-history/zroutery.plugin.json").to_vec(),
            ),
            (
                "control.mjs".into(),
                include_bytes!("../../../plugins/xingchi-history/control.mjs").to_vec(),
            ),
            (
                "options.json".into(),
                include_bytes!("../../../plugins/xingchi-history/options.json").to_vec(),
            ),
        ]),
        false,
    )
    .unwrap();
    assert_eq!(
        package.digest, expected.digest,
        "archive hash matches its source"
    );
    let digest = package.digest.clone();
    let root = std::env::temp_dir().join(format!("zroutery-xingchi-zrp-{}", uuid::Uuid::new_v4()));
    let manager = zroutery_plugin_host::lifecycle::Manager::open(root.clone()).unwrap();
    let installed = manager.install(package).unwrap();
    assert!(!installed.grant.enabled, "install starts disabled");
    let id = installed.grant.identity.installation_id;
    manager
        .activate(
            &id,
            manager.package(&id).unwrap().manifest.permissions.clone(),
        )
        .unwrap();
    drop(manager);

    let reopened = zroutery_plugin_host::lifecycle::Manager::open(root.clone()).unwrap();
    assert_eq!(reopened.package(&id).unwrap().digest, digest);
    assert!(reopened.authority.record(&id).unwrap().enabled);
    assert!(reopened
        .package(&id)
        .unwrap()
        .schema
        .as_ref()
        .unwrap()
        .validate_value(&Default::default())
        .is_empty());
    drop(reopened);
    let _ = std::fs::remove_dir_all(root);
}

#[tokio::test]
#[ignore = "sends one request to the real www.workbuddy.cn upstream; needs network"]
async fn a_relay_conversation_reaches_the_real_upstream() {
    let (desktop, dir) = desktop_with();
    let (_installation_id, _instance_id, provider) = installed_and_wired(&desktop).await;
    let upstream = Upstream::new(true, 5);
    let body = serde_json::json!({
        "model": "claude-sonnet-4-5-20250929",
        "messages": [{ "role": "user", "content": "只回复两个字：成功" }],
    });
    let result = upstream.send(&provider, None, &body).await;
    match &result {
        Err(zroutery_core::error::Error::Upstream { status, body, .. }) => {
            println!("the relay conversation reached the upstream: http {status} body={body}")
        }
        Err(zroutery_core::error::Error::Transport { source, .. }) => println!(
            "the connection stage failed (TLS/WAF layer): {source} — see SPIKE-FINDINGS.md"
        ),
        Err(other) => println!("pipeline error: {other}"),
        Ok(answer) => println!("unexpected success: model={} ", answer.model),
    }
    // The only assertion: the request traveled the plugin pipeline to the
    // network stage — never a composition-side denial.
    assert!(
        matches!(
            &result,
            Err(zroutery_core::error::Error::Upstream { .. })
                | Err(zroutery_core::error::Error::Transport { .. })
        ),
        "the conversation must reach the network stage through the installed plugin: {result:?}"
    );
    let _ = std::fs::remove_dir_all(&dir);
}
