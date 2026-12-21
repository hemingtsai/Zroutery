//! The top-level configuration document, plus the window and notification behaviour it carries.

use serde::{Deserialize, Serialize};

#[cfg(feature = "ml")]
use super::ml::MlRoutingConfig;
use super::provider::default_true;
use super::registry::{ModelEntry, ProviderConfig};
use super::routing::{ClassifierConfig, RoutingConfig, VisionConfig};
use super::server::ServerConfig;
#[cfg(feature = "ml")]
use super::server::ShadowConfig;
use crate::budget::Budget;

/// How the desktop app behaves as a resident process: what autostart, the
/// launch, and the close button do.
///
/// One set of names on every platform — the tray is a tray, the close button
/// is the close button, and "minimize" is deliberately not used: minimizing is
/// a window state, hiding to the tray is a lifecycle, and conflating them is
/// how users lose track of whether the app is still running.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct WindowBehavior {
    /// Register with the OS to launch Zroutery at login.
    #[serde(default)]
    pub launch_on_login: bool,
    /// Start without showing the main window; the tray is the only presence.
    #[serde(default)]
    pub silent_start: bool,
    /// Closing the window keeps the process (and the gateway) alive in the
    /// tray. Off: closing the window quits, stopping the gateway with it.
    #[serde(default = "default_true")]
    pub keep_in_tray: bool,
}

impl Default for WindowBehavior {
    fn default() -> Self {
        WindowBehavior {
            launch_on_login: false,
            silent_start: false,
            keep_in_tray: true,
        }
    }
}

/// Desktop notifications. Like [`WindowBehavior`], the gateway never reads this;
/// it belongs to the window layer.
///
/// Nothing here affects routing. It decides only whether a fact the router has
/// already produced is also raised at the user, and a notification that is not
/// raised changes nothing about the request it was about.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct NotificationConfig {
    /// Raise an OS notification when a tier's members all trip and requests
    /// start being escalated away from it, and again when it recovers.
    ///
    /// **Off by default, and the escalation is the reason.** Being answered from
    /// a tier you did not ask for costs more, so this is a billing signal rather
    /// than an emergency, and this app is built to sit in a menu bar all day.
    ///
    /// Fires on the transition, not per request: one notification per outage
    /// episode and one on recovery. A provider flapping cannot produce a stream
    /// of them, because the trigger is breaker state entering and leaving "fully
    /// cooling" rather than a request being escalated.
    ///
    /// Delivery is best effort and dependency-free — each platform's own
    /// mechanism, no plugin — so a failure is a missing notification and nothing
    /// else. See `tray::notify`.
    #[serde(default)]
    pub notify_on_tier_escalation: bool,
}

/// The two presentations of the interface.
///
/// Simple filters what the window *shows*; geek shows everything. Nothing
/// behind the curtain stops working in simple mode, so this is a reading
/// preference rather than a switch on any behaviour.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum UiMode {
    Simple,
    Geek,
}

/// Light, dark, or whatever the operating system reports.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ThemePreference {
    System,
    Light,
    Dark,
}

/// Interface presentation preferences: the mode and the light/dark choice.
///
/// The gateway never reads this section; like [`WindowBehavior`] and
/// [`NotificationConfig`] it belongs to the window layer. Every field is
/// optional on purpose: an absent field means the operator never stored a
/// choice, which lets the dashboard migrate its pre-configuration storage once
/// and then treat the document as authoritative. A defaulted field could not
/// tell "never chosen" from "chosen the default".
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct AppearanceConfig {
    /// The interface mode. Absent means the dashboard's first-launch default.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mode: Option<UiMode>,
    /// The light/dark/system preference. Absent means follow the system.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub theme: Option<ThemePreference>,
}

impl AppearanceConfig {
    /// Whether no preference has ever been stored in the document.
    pub fn is_empty(&self) -> bool {
        self.mode.is_none() && self.theme.is_none()
    }
}

/// Automatic balance checks. The panel path costs one request per account, so
/// the interval is deliberately coarse and can be switched off.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BalanceRefreshConfig {
    /// Check every provider that publishes a balance, on a timer.
    #[serde(default = "default_true")]
    pub enabled: bool,
    /// Seconds between sweeps. Clamped by the desktop loop.
    #[serde(default = "BalanceRefreshConfig::default_interval")]
    pub interval_secs: u64,
}

impl BalanceRefreshConfig {
    fn default_interval() -> u64 {
        900
    }
}

impl Default for BalanceRefreshConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            interval_secs: Self::default_interval(),
        }
    }
}

/// Root persisted document.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct AppConfig {
    #[serde(default, skip_serializing_if = "is_legacy_schema")]
    pub schema_version: u16,
    /// Passive declarations: never present as executable native provider copies
    /// in a saved document, including exports handed to an older binary.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub plugin_instances: Vec<super::PluginInstanceConfig>,
    #[serde(default)]
    pub server: ServerConfig,
    #[serde(default)]
    pub routing: RoutingConfig,
    /// Routing for Auto Mode classifier side queries. Orthogonal to
    /// `routing`, which stays about the main conversation.
    #[serde(default)]
    pub classifier: ClassifierConfig,
    /// Desktop application lifecycle. The gateway itself never reads this —
    /// it belongs to the window layer.
    #[serde(default)]
    pub window: WindowBehavior,
    /// OS notifications. Also the window layer's, and also not something the
    /// gateway reads.
    #[serde(default)]
    pub notifications: NotificationConfig,
    /// Vision fallback for non-vision models.
    #[serde(default)]
    pub vision: VisionConfig,
    /// Automatic wallet checks for providers that publish a balance.
    #[serde(default)]
    pub balances: BalanceRefreshConfig,
    /// Interface presentation preferences. The gateway never reads this.
    #[serde(default, skip_serializing_if = "AppearanceConfig::is_empty")]
    pub appearance: AppearanceConfig,
    /// Shadow decision evaluation. Only present in `ml` builds; the default
    /// (off) keeps request handling byte-identical to a build without it.
    #[cfg(feature = "ml")]
    #[serde(default)]
    pub shadow: ShadowConfig,
    /// The learned model's role in routing. Only present in `ml` builds.
    ///
    /// `shadow` records what the model would have done; this decides whether it
    /// actually does. They are separate switches on purpose — a deployment can
    /// gather shadow evidence for weeks before letting a promoted model change a
    /// single served request.
    #[cfg(feature = "ml")]
    #[serde(default)]
    pub ml_routing: MlRoutingConfig,
    #[serde(default)]
    #[serde(serialize_with = "serialize_native_providers")]
    pub providers: Vec<ProviderConfig>,
    #[serde(default)]
    pub models: Vec<ModelEntry>,
    /// Spending limits. Empty means no limit, which is the default because a proxy
    /// that refuses requests out of the box would be a surprise.
    #[serde(default)]
    pub budgets: Vec<Budget>,
}

fn is_legacy_schema(version: &u16) -> bool {
    *version == 0
}
fn serialize_native_providers<S: serde::Serializer>(
    providers: &[ProviderConfig],
    serializer: S,
) -> Result<S::Ok, S::Error> {
    #[cfg(feature = "plugin")]
    let providers: Vec<_> = providers
        .iter()
        .filter(|provider| provider.plugin_binding.is_none())
        .collect();
    serde::Serialize::serialize(&providers, serializer)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn appearance_preferences_are_absent_by_default_and_old_documents_parse() {
        let legacy: AppConfig =
            serde_json::from_str(r#"{"server":{"auth_token":"zr-x"},"models":[]}"#).unwrap();
        assert!(legacy.appearance.is_empty());
        assert_eq!(legacy.appearance.mode, None);
        assert_eq!(legacy.appearance.theme, None);
        // Nothing was chosen, so nothing is written back into the document.
        let json = serde_json::to_string(&legacy).unwrap();
        assert!(!json.contains("appearance"));

        // A section with one field leaves the others unset rather than
        // defaulted: "never chosen" and "chosen the default" stay distinct.
        let partial: AppConfig =
            serde_json::from_str(r#"{"appearance":{"theme":"light"}}"#).unwrap();
        assert_eq!(partial.appearance.theme, Some(ThemePreference::Light));
        assert_eq!(partial.appearance.mode, None);
    }

    #[test]
    fn appearance_preferences_round_trip_with_the_ui_names() {
        let mut config = AppConfig::default();
        config.appearance.mode = Some(UiMode::Geek);
        config.appearance.theme = Some(ThemePreference::Dark);
        let json = serde_json::to_string(&config).unwrap();
        assert!(json.contains(r#""mode":"geek""#));
        assert!(json.contains(r#""theme":"dark""#));
        let back: AppConfig = serde_json::from_str(&json).unwrap();
        assert_eq!(config, back);

        // Every name the UI sends has the same wire name back.
        for (mode, wire) in [(UiMode::Simple, "simple"), (UiMode::Geek, "geek")] {
            assert_eq!(
                serde_json::to_value(mode).unwrap(),
                serde_json::Value::String(wire.into())
            );
        }
        for (theme, wire) in [
            (ThemePreference::System, "system"),
            (ThemePreference::Light, "light"),
            (ThemePreference::Dark, "dark"),
        ] {
            assert_eq!(
                serde_json::to_value(theme).unwrap(),
                serde_json::Value::String(wire.into())
            );
        }
    }
}
