use chrono::Utc;

use crate::client::ClientFingerprint;
use crate::ir::{Dialect, Usage};
use crate::policy::{DecisionReason, RouteDecision};
use crate::query::RequestKind;

use super::{redact_upstream_body, RequestRecord};

/// Accumulates the facts about one in-flight request.
pub struct RecordBuilder {
    record: RequestRecord,
}

impl RecordBuilder {
    pub fn new(ingress: Dialect, requested_model: &str, stream: bool) -> Self {
        RecordBuilder {
            record: RequestRecord {
                id: format!("req_{}", uuid::Uuid::new_v4().simple()),
                at: Utc::now(),
                ingress,
                kind: RequestKind::Main,
                requested_model: requested_model.to_string(),
                resolved_model: None,
                provider_name: None,
                stream,
                status: 200,
                ok: true,
                error: None,
                latency_ms: 0,
                ttft_ms: None,
                usage: Usage::default(),
                cost: None,
                attempts: 0,
                escalated_from: None,
                routing_decision: None,
                client: ClientFingerprint::unknown(),
                account_id: None,
                inference_key_id: None,
                provider_id: None,
                model_name: None,
                upstream_declared: None,
                accounting: None,
            },
        }
    }

    /// Stamp the request's client fingerprint. Set once, before the record is
    /// finished.
    pub fn client(&mut self, client: ClientFingerprint) -> &mut Self {
        self.record.client = client;
        self
    }

    pub fn inference_credential(
        &mut self,
        credential: Option<&crate::router::InferenceCredential>,
    ) {
        self.record.account_id = credential.map(|key| key.account_id.clone());
        self.record.inference_key_id = credential.map(|key| key.key_id.clone());
    }

    /// Stamp the request's kind. Set once, before the record is finished.
    pub fn kind(&mut self, kind: RequestKind) -> &mut Self {
        self.record.kind = kind;
        self
    }

    pub fn id(&self) -> &str {
        &self.record.id
    }

    pub fn resolved(&mut self, model_id: &str, provider_name: &str) -> &mut Self {
        self.record.resolved_model = Some(model_id.to_string());
        self.record.provider_name = Some(provider_name.to_string());
        self
    }

    pub fn execution(&mut self, snapshot: &crate::accounting::ExecutionSnapshot) {
        self.record.provider_id = Some(snapshot.provider_id.clone());
        self.record.model_name = Some(snapshot.model_name.clone());
    }

    /// Record what the upstream's structured response declared it ran.
    ///
    /// Taken from the attempt that settled the request; per-attempt facts keep
    /// every other attempt's own declaration. `None` is honest for a record
    /// that predates the capture or never reached a response — it is never a
    /// stand-in for "the provider declared nothing".
    pub fn upstream_declared(
        &mut self,
        declared: Option<crate::ir::UpstreamModelDeclaration>,
    ) -> &mut Self {
        self.record.upstream_declared = declared;
        self
    }

    pub fn attempt(&mut self) -> &mut Self {
        self.record.attempts += 1;
        self
    }

    pub fn usage(&mut self, usage: Usage) -> &mut Self {
        self.record.usage = usage;
        self
    }

    /// Price the recorded usage. Called once the answering model is known, so a
    /// later price change never rewrites history.
    pub fn priced_with(&mut self, pricing: Option<&crate::billing::Pricing>) -> &mut Self {
        self.record.cost = pricing.map(|p| p.cost_of(&self.record.usage));
        self
    }

    pub fn ttft(&mut self, ms: u64) -> &mut Self {
        if self.record.ttft_ms.is_none() {
            self.record.ttft_ms = Some(ms);
        }
        self
    }

    pub fn ok(&mut self) -> &mut Self {
        self.record.ok = true;
        self.record.status = 200;
        self.record.error = None;
        self
    }

    /// Record the failure message shown in Activity.
    ///
    /// Prefer [`crate::error::Error::safe_message`] as the argument: it redacts
    /// a structured error without having to recognise the provider's body
    /// format. This method still guards itself, but only against this proxy's
    /// own `upstream … returned … : <body>` prefix, never against the shape of
    /// the body — see [`redact_upstream_body`].
    pub fn fail(&mut self, status: u16, error: String) -> &mut Self {
        self.record.ok = false;
        self.record.status = status;
        self.record.error = Some(redact_upstream_body(&error));
        self
    }

    /// Close the record and hand it over.
    ///
    /// Takes `&mut self` like every other builder step, so the request
    /// lifecycle can finish the record it owns without giving up the request
    /// state around it.
    pub fn finish(&mut self, latency_ms: u64) -> RequestRecord {
        self.record.latency_ms = latency_ms;
        self.record.clone()
    }

    /// Attach a routing decision trace for diagnostics.
    ///
    /// This is also where the record's own `escalated_from` comes from. The two
    /// are set together or not at all: a caller that hands over a decision
    /// cannot produce a record whose escalation field disagrees with it, and a
    /// record with an escalation field always carries the decision that explains
    /// it.
    pub fn routing_decision(&mut self, decision: RouteDecision) -> &mut Self {
        if let DecisionReason::Escalated { from_tier } = &decision.reason {
            self.record.escalated_from = Some(from_tier.clone());
        }
        self.record.routing_decision = Some(decision);
        self
    }
}
