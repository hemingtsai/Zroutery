//! The request pipeline, from ingress to execution in the client's dialect.
//!
//! [`entry`] owns the endpoint flow and hands a decoded request to [`planning`]
//! for admission and selection. [`continuation`] resolves Responses history;
//! [`rejection`] records requests that end before trying a candidate.
//! [`execution`] walks the plan, using [`mod@prepare`] for candidate-specific
//! shaping and encoding and [`retry`] for same-candidate recovery. [`transport`]
//! supplies the shared buffered send; [`lifecycle`] owns terminal settlement,
//! including streaming responses handed off to [`sse`].

use super::{error_response, AdmissionGuard, AppState};

mod anthropic_native;
mod auxiliary;
mod budget;
mod client;
pub(super) mod codex_auto;
mod continuation;
mod credentials;
mod effort;
mod entry;
mod execution;
mod lifecycle;
mod ml_rank;
mod planning;
mod prepare;
mod rejection;
mod repair;
mod response;
mod responses_native;
mod retry;
mod safeguards;
pub(super) mod session_binding;
mod sse;
mod transport;

pub(super) use entry::{handle_chat, native_count_tokens};

// Retain the internal paths used by the existing pipeline children.
use budget::apply_budgets;
use client::{client_for, client_identity};
use lifecycle::{RequestLifecycle, Settlement, TerminalKind};
use prepare::{apply_vision_fallback, console_key, encode_mode_for, prepare, shape_for_candidate};
use transport::buffered_upstream_once;

// A source move should not rename an event's target in tracing filters.
const TRACE_TARGET: &str = module_path!();

#[cfg(test)]
use crate::{ir::Dialect, protocol, registry::Resolution};
#[cfg(test)]
use budget::classifier_admission_scopes;
#[cfg(test)]
use std::sync::Arc;
#[cfg(test)]
mod tests;
