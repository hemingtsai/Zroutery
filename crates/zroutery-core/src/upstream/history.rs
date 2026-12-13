//! Final wire-body boundary: never mutate the request retained by the pipeline.
use std::borrow::Cow;

use serde_json::Value;

use crate::{config::ProviderConfig, error::Result};

pub(super) fn prepare<'a>(provider: &ProviderConfig, body: &'a Value) -> Result<Cow<'a, Value>> {
    #[cfg(feature = "plugin")]
    if provider.dialect() == crate::ir::Dialect::OpenAIResponses {
        if let Some(policy) = provider.responses_history {
            let mut wire = body.clone();
            crate::plugin::responses_history::pack(&mut wire, policy)?;
            return Ok(Cow::Owned(wire));
        }
    }
    #[cfg(not(feature = "plugin"))]
    let _ = provider;
    Ok(Cow::Borrowed(body))
}

#[cfg(all(test, feature = "plugin"))]
mod tests {
    use super::*;
    use crate::config::{ApiSurface, ProviderKind};
    use crate::error::Error;
    use crate::plugin::{PluginBinding, PluginPort, PluginSendScope};
    use std::{sync::Arc, task::Poll};
    use zroutery_plugin_api::provider::{HostOperationBinding, ProviderDescriptor};

    struct Denied;
    impl PluginPort for Denied {
        fn authorize(&self, _: &PluginBinding, _: &HostOperationBinding) -> Result<()> {
            Err(Error::Unauthorized)
        }
        fn credential(
            &self,
            _: &PluginBinding,
            _: &crate::plugin::SlotIdentity,
            _: &HostOperationBinding,
        ) -> Result<Option<String>> {
            Err(Error::Unauthorized)
        }
        fn poll_send(
            &self,
            _: PluginSendScope<'_>,
            _: &mut dyn FnMut() -> Poll<Result<reqwest::Response>>,
        ) -> Poll<Result<reqwest::Response>> {
            Poll::Ready(Err(Error::Unauthorized))
        }
    }

    #[test]
    fn verified_descriptor_maps_policy_only_to_selected_responses_provider() {
        let manifest = zroutery_plugin_api::manifest::PluginManifestV1::decode(include_bytes!(
            "../../../../plugins/xingchi-history/zroutery.plugin.json"
        ))
        .unwrap();
        let descriptor: &ProviderDescriptor = &manifest.contributions.providers[0];
        let binding = PluginBinding::verified(
            "installation".into(),
            "instance".into(),
            descriptor.id.clone(),
            "digest".into(),
            1,
            vec![],
            descriptor.operations.clone(),
            None,
            Arc::new(Denied),
        );
        let mut provider =
            crate::plugin::registry::provider("p", "fixture", descriptor, binding).unwrap();
        assert!(provider.responses_history.is_some());
        assert_eq!(provider.api_surface, ApiSurface::Responses);
        let input: Vec<_> = (0..21)
            .flat_map(|_| {
                [
                    serde_json::json!({"role":"user","content":"u"}),
                    serde_json::json!({"role":"assistant","content":"a"}),
                ]
            })
            .collect();
        let body = serde_json::json!({"input":input});
        assert_ne!(prepare(&provider, &body).unwrap().as_ref(), &body);
        let ordinary = ProviderConfig::new("other", "other", ProviderKind::OpenAICompatible);
        assert_eq!(prepare(&ordinary, &body).unwrap().as_ref(), &body);
        provider.api_surface = ApiSurface::Chat;
        assert_eq!(prepare(&provider, &body).unwrap().as_ref(), &body);
        let serialized = serde_json::to_value(&provider).unwrap();
        assert!(serialized.get("responses_history").is_none());
        let restored: ProviderConfig = serde_json::from_value(serialized).unwrap();
        assert!(restored.responses_history.is_none());
    }
}
