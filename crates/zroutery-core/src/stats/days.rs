use serde::{Deserialize, Serialize};

use crate::billing::{Cost, CostTotals};

use super::RequestRecord;

/// One local calendar day of usage, for the Activity page's charts.
///
/// The calendar is the operator's, not UTC: a request at 00:30 local time
/// belongs to the day they remember making it. History stays in UTC, so only
/// the bucket boundary moves here.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct UsageDay {
    /// Local day, `YYYY-MM-DD`.
    pub day: String,
    pub requests: u64,
    pub failures: u64,
    pub input_tokens: u64,
    pub output_tokens: u64,
    #[serde(default)]
    pub cache_read_tokens: u64,
    #[serde(default)]
    pub cache_write_tokens: u64,
    #[serde(default)]
    pub unpriced_requests: u64,
    /// Known subtotals only, always separated by currency.
    #[serde(default)]
    pub cost: CostTotals,
}

impl UsageDay {
    pub(crate) fn observe(&mut self, record: &RequestRecord) {
        let usage = record.observed_usage();
        self.requests += 1;
        self.failures += u64::from(!record.ok);
        self.input_tokens += usage.input_tokens;
        self.output_tokens += usage.output_tokens;
        self.cache_read_tokens += usage.cache_read_tokens;
        self.cache_write_tokens += usage.cache_write_tokens;
        self.unpriced_requests += u64::from(record.unpriced());
        record.add_known_cost(&mut self.cost);
    }

    /// Add another store's totals for the same calendar day.
    ///
    /// Every field is a count or a known amount, so the sum is exact; no
    /// average is derived here and no missing figure becomes zero.
    pub fn add_imported(&mut self, other: &UsageDay) {
        self.requests = self.requests.saturating_add(other.requests);
        self.failures = self.failures.saturating_add(other.failures);
        self.input_tokens = self.input_tokens.saturating_add(other.input_tokens);
        self.output_tokens = self.output_tokens.saturating_add(other.output_tokens);
        self.cache_read_tokens = self
            .cache_read_tokens
            .saturating_add(other.cache_read_tokens);
        self.cache_write_tokens = self
            .cache_write_tokens
            .saturating_add(other.cache_write_tokens);
        self.unpriced_requests = self
            .unpriced_requests
            .saturating_add(other.unpriced_requests);
        for (currency, amount) in &other.cost.0 {
            self.cost.add(&Cost {
                currency: currency.clone(),
                amount: *amount,
            });
        }
    }
}

/// Add imported days to this device's series, one row per local day.
///
/// A day the imported store never covered is not created: silence from another
/// tool is not a measured zero. A day both stores know about is summed, because
/// both describe requests made that day; repeated imports of the same source are
/// already deduplicated by source, instance and entity id when they are stored,
/// so they cannot be added twice here.
pub fn merge_imported_days(mut local: Vec<UsageDay>, imported: Vec<UsageDay>) -> Vec<UsageDay> {
    for day in imported {
        match local.iter_mut().find(|row| row.day == day.day) {
            Some(row) => row.add_imported(&day),
            None => local.push(day),
        }
    }
    local.sort_by(|left, right| left.day.cmp(&right.day));
    local
}
