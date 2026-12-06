//! When compacting pays: the history's cost model.
//!
//! Every request reads the whole history again, from the provider's cache at
//! `c` times the price of a fresh input token. A compaction costs once: the
//! summary request reads the history (`c·L`), writes the summary (`p·s`),
//! the next request writes the new history to the cache (`w·B`, with `B` the
//! summary and the tail kept verbatim) and the agent reads again what it
//! needed and lost (`w·E`). After it, the history grows again by `g` tokens a
//! request until the next compaction, so compactions repeat in cycles.
//!
//! Compacting once the history is `x` tokens above `B` spends, per request,
//! `c·(B + x/2)` on reading the history and `g·(a + c·x)/x` on compactions,
//! where `a = c·B + p·s + w·B + w·E`. The `c·x` part of a compaction is the
//! same per request whatever `x` is (`g·c`), so the sum is least at
//!
//! ```text
//! x* = √(2·g·a / c)
//! ```
//!
//! the economic order quantity of inventory theory: a compaction is an order
//! and the history a stock that costs `c` a token to hold. The cost around
//! `x*` is flat (half again as much history makes the part that depends on
//! it about 8% dearer), which
//! leaves room to wait for a better moment to cut: the start of a turn or the
//! end of a step of the plan, where the work changes subject (a compaction in
//! the middle of a stage loses more than one between two).
//!
//! A session that ends soon never earns a compaction back. Compacting `x`
//! tokens now saves `c·x` on each of the `R` requests still to come, the next
//! one included, and reads them once more to summarise them, so it pays only
//! if `c·(R − 1)·x > a`.
//!
//! Measured on 51 development stories (December 2026): about 45 requests
//! remain at any point of a story until its 80th (the median; the mean is
//! about 55), the context grows by about 2,300 tokens a request, and a
//! compaction replayed on them made the agent edit, without reading again,
//! files whose last read it would have lost: 3,000 to 6,000 tokens on average.
//! That count misses rework that leaves no edit behind, so the default rework
//! is about three times as much.

use blame_engine_protocol::catalog::Price;

/// What a token costs against a fresh input token.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PriceRatios {
    pub cache_read: f64,
    pub cache_write: f64,
    pub output: f64,
}

impl PriceRatios {
    /// Anthropic's: reads at a tenth, writes at a quarter more, output five
    /// times the price. The ratios when the model's price is unknown.
    pub const ANTHROPIC: Self = Self {
        cache_read: 0.1,
        cache_write: 1.25,
        output: 5.0,
    };

    /// The ratios of a listed price. A price that lists no cached read takes
    /// the `fallback`'s (the catalog misses providers that cache on their
    /// own); one with no cache write writes at no premium.
    pub fn of(price: &Price, fallback: Self) -> Option<Self> {
        if price.input == 0 {
            return None;
        }
        let input = price.input as f64;
        Some(Self {
            cache_read: price
                .cache_read
                .map_or(fallback.cache_read, |read| read as f64 / input),
            cache_write: price.cache_write.map_or(1.0, |write| write as f64 / input),
            output: price.output as f64 / input,
        })
    }
}

/// The settings of the cost model.
#[derive(Clone, Debug, PartialEq)]
pub struct CompactionCost {
    /// Requests a session is expected to send after any of its requests.
    pub remaining_requests: f64,
    /// The same, for sessions of these purposes.
    pub remaining_requests_by_purpose: Vec<(String, f64)>,
    /// Length of a summary, until the session has one of its own.
    pub summary_tokens: u64,
    /// Fresh tokens the agent reads again after a compaction.
    pub rework_tokens: u64,
    /// Growth of the history per request, until the session shows its own.
    pub growth_tokens: u64,
    /// How far past the best point a compaction waits for the start of a
    /// turn, as a share of `x*`.
    pub boundary_slack: f64,
    /// Used when the provider lists no price for the model, and for the
    /// cached read of a price that lists none.
    pub default_prices: PriceRatios,
}

impl Default for CompactionCost {
    fn default() -> Self {
        Self {
            remaining_requests: 45.0,
            remaining_requests_by_purpose: vec![
                ("orchestrator".into(), 15.0),
                ("quick-chat".into(), 8.0),
            ],
            summary_tokens: 3_000,
            rework_tokens: 15_000,
            growth_tokens: 2_300,
            boundary_slack: 0.5,
            default_prices: PriceRatios::ANTHROPIC,
        }
    }
}

impl CompactionCost {
    pub fn remaining_requests(&self, purpose: &str) -> f64 {
        self.remaining_requests_by_purpose
            .iter()
            .find(|(name, _)| name == purpose)
            .map_or(self.remaining_requests, |(_, remaining)| *remaining)
    }
}

/// One decision's facts, in tokens.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Situation {
    /// The history the next request would send, without the system prompt
    /// and tools (they stay cached across a compaction).
    pub history: f64,
    /// The summary's expected length.
    pub summary: f64,
    /// The tail a compaction keeps verbatim.
    pub kept: f64,
    pub rework: f64,
    /// Growth of the history per request.
    pub growth: f64,
    /// Requests expected from the next one on, the next one included.
    pub remaining: f64,
    pub prices: PriceRatios,
    /// The next request starts a turn or follows a finished step of the
    /// plan: the work changes subject, a good place to cut.
    pub boundary: bool,
    pub slack: f64,
}

impl Situation {
    /// The one-off cost of a compaction, but for reading the history above
    /// what it keeps: `a` in the module's notation.
    pub fn fixed_cost(&self) -> f64 {
        let after = self.summary + self.kept;
        let prices = self.prices;
        prices.cache_read * after
            + prices.output * self.summary
            + prices.cache_write * (after + self.rework)
    }

    /// `x*`: how far above what a compaction leaves the history should grow
    /// before one. `None` when nothing makes compacting pay.
    pub fn best_excess(&self) -> Option<f64> {
        let read = self.prices.cache_read;
        (read > 0.0 && self.growth > 0.0)
            .then(|| (2.0 * self.growth * self.fixed_cost() / read).sqrt())
    }

    /// Whether to compact before the next request.
    pub fn due(&self) -> bool {
        let Some(best) = self.best_excess() else {
            return false;
        };
        let excess = self.history - self.summary - self.kept;
        let wait = if self.boundary { 1.0 } else { 1.0 + self.slack };
        excess >= best * wait
            && self.prices.cache_read * (self.remaining - 1.0) * excess > self.fixed_cost()
    }
}

#[cfg(test)]
mod tests;
