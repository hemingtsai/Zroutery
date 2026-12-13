use std::collections::BTreeMap;
use zroutery_plugin_api::{
    ipc::{Locale, OptionsInput, UiActionInput, UiInput, WorkerBootstrap, WorkerCall, WorkerReply},
    ui::{Projection, UiEffect},
    ResourceLimits,
};

fn bootstrap() -> WorkerBootstrap {
    WorkerBootstrap {
        entry: "control.mjs".into(),
        modules: BTreeMap::from([(
            "control.mjs".into(),
            include_str!("../../../plugins/xingchi-history/control.mjs").into(),
        )]),
        limits: ResourceLimits::default(),
        diagnostics: vec![],
    }
}

#[test]
fn real_quickjs_package_renders_and_proposes_host_validated_options() {
    let schema = zroutery_plugin_api::options::OptionsSchemaV1::decode(include_bytes!(
        "../../../plugins/xingchi-history/options.json"
    ))
    .unwrap();
    let manifest = zroutery_plugin_api::manifest::PluginManifestV1::decode(include_bytes!(
        "../../../plugins/xingchi-history/zroutery.plugin.json"
    ))
    .unwrap();
    let actions = manifest
        .contributions
        .actions
        .iter()
        .map(|a| a.id().clone())
        .collect::<Vec<_>>();
    let render = WorkerCall::UiRender {
        hook: "settings".into(),
        input: UiInput {
            contribution_id: "history-settings".into(),
            locale: Locale::En,
            view_revision: "revision".into(),
            projection: Projection::default(),
        },
    };
    let WorkerReply::UiTree { result } =
        zroutery_plugin_worker::runtime::execute(&bootstrap(), &render).unwrap()
    else {
        panic!("render reply")
    };
    result.validate(&actions, &[]).unwrap();
    for (action, enabled, users, models) in [
        ("history-20-100", true, 20, 100),
        ("history-100-100", true, 100, 100),
        ("history-20-20", true, 20, 20),
        ("history-off", false, 20, 100),
    ] {
        let call = WorkerCall::UiAction {
            hook: "settings".into(),
            input: UiActionInput {
                contribution_id: "history-settings".into(),
                locale: Locale::En,
                view_revision: "revision".into(),
                projection: Projection::default(),
                action: "opaque-host-token".into(),
                action_id: action.into(),
                fields: Default::default(),
            },
        };
        let WorkerReply::UiEffect {
            result:
                UiEffect::OptionsProposal {
                    expected_revision,
                    options,
                },
        } = zroutery_plugin_worker::runtime::execute(&bootstrap(), &call).unwrap()
        else {
            panic!("options reply")
        };
        assert_eq!(expected_revision, "revision");
        assert!(schema.validate_value(&options).is_empty());
        assert_eq!(options["responses_history"]["enabled"], enabled);
        assert_eq!(options["responses_history"]["user_ceiling"], users);
        assert_eq!(options["responses_history"]["model_item_budget"], models);
        let validate = WorkerCall::ValidateOptions {
            input: OptionsInput {
                schema_version: 1,
                revision: "revision".into(),
                options,
            },
        };
        assert!(
            matches!(zroutery_plugin_worker::runtime::execute(&bootstrap(), &validate).unwrap(),WorkerReply::OptionsValidation {result} if result.errors.is_empty())
        );
    }
}
