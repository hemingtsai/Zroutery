//! Terminal accounting when no candidate has been tried.

use std::sync::Arc;

use axum::http::HeaderMap;

use super::lifecycle::{RequestLifecycle, Settlement, TerminalKind};
use super::AppState;
use crate::error::Error;
use crate::ir::Dialect;
use crate::query::RequestKind;

/// Record a request that ended before any candidate was tried.
///
/// A budget denial, an unresolvable model and a pool with no candidate all land
/// here, and each of them is still a real request: one activity record, one
/// outcome, one canonical classification — and no router accounting, because no
/// provider was involved.
pub(super) fn reject(
    state: Arc<AppState>,
    dialect: Dialect,
    streaming: bool,
    kind: RequestKind,
    requested_model: &str,
    headers: &HeaderMap,
    error: &Error,
) {
    let mut lifecycle = RequestLifecycle::new(
        state,
        dialect,
        streaming,
        kind,
        requested_model,
        headers,
        #[cfg(feature = "ml")]
        None,
    );
    let _ = lifecycle.finalize(TerminalKind::failed(error), Settlement::default());
}
