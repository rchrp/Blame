//! Replacing the older part of the history by a summary the model writes.

use super::{Inner, stream};
use crate::compaction_cost::{CompactionCost, PriceRatios, Situation};
use crate::error::EngineError;
use crate::ports::{CachePlan, ModelMessage, ModelRequest};
use crate::projection::{View, cache_breakpoints, with_user_text};
use crate::race::{Either, race};
use blame_engine_protocol::catalog::Price;
use blame_engine_protocol::{
    AssistantBlock, CompactionMode, ErrorKind, NoticeLevel, RecordBody, Seq, SessionActivity,
    SessionConfig, ToolSpec, Usage,
};
use tokio_util::sync::CancellationToken;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Reason {
    /// Before a new request: only if the estimate says so or a compaction
    /// was asked for while the turn ran.
    Auto,
    /// The provider said the context does not fit.
    Overflow,
    Manual,
}

const NOTICE_FAILED: &str = "compaction_failed";

/// Compacts if `reason` calls for it. `Ok(true)` once a `ContextCompacted`
/// is stored.
///
/// When the summary request itself does not fit (a local server whose
/// window was full, say), the history is summarised in parts: the older
/// half first, then the rest on top of that summary, halving again as
/// often as needed. Only the final summary is stored.
pub(super) async fn compact(
    inner: &Inner,
    reason: Reason,
    cancel: &CancellationToken,
) -> Result<bool, EngineError> {
    let Some(through) = plan(inner, reason).await? else {
        return Ok(false);
    };
    inner.set_activity(SessionActivity::Compacting);
    // The summary so far: the compaction in effect, then each part done.
    let mut base: Option<(Seq, String)> = {
        let core = inner.core.lock().await;
        View::new(&core.records)
            .compaction()
            .map(|(seq, summary)| (seq, summary.to_owned()))
    };
    let mut end = through;
    // The first try sends the whole history, as the next request would: see
    // `request`. One that does not fit falls back to the history up to the
    // cut, in parts if need be.
    let mut whole = reason != Reason::Overflow;
    let mut spent = Usage::default();
    let mut attempt = 1;
    loop {
        let request = request(inner, base.as_ref(), end, whole).await?;
        match stream::run(inner, request, None, cancel).await {
            stream::End::Reply { blocks, usage, .. } => {
                add(&mut spent, &usage);
                // A model that calls a tool went on with the work: its text
                // is a line about the next step, not a summary, and storing
                // it would throw away the history for that line.
                if blocks
                    .iter()
                    .any(|block| matches!(block, AssistantBlock::ToolCall { .. }))
                {
                    inner
                        .notice(
                            NoticeLevel::Warning,
                            NOTICE_FAILED,
                            "The model went on with the work instead of summarising.".into(),
                        )
                        .await?;
                    return Ok(false);
                }
                let summary: Vec<&str> = blocks
                    .iter()
                    .filter_map(|block| match block {
                        AssistantBlock::Text { text, .. } => Some(text.as_str()),
                        _ => None,
                    })
                    .collect();
                let summary = summary.join("\n\n");
                if summary.trim().is_empty() {
                    inner
                        .notice(
                            NoticeLevel::Warning,
                            NOTICE_FAILED,
                            "The model returned an empty summary.".into(),
                        )
                        .await?;
                    return Ok(false);
                }
                if end < through {
                    base = Some((end, summary));
                    end = through;
                    attempt = 1;
                    continue;
                }
                inner
                    .append(vec![RecordBody::ContextCompacted {
                        through,
                        summary,
                        usage: spent,
                    }])
                    .await?;
                return Ok(true);
            }
            stream::End::Cancelled => return Ok(false),
            stream::End::Failed(error) if error.kind == ErrorKind::ContextOverflow && whole => {
                whole = false;
                attempt = 1;
            }
            stream::End::Failed(error) if error.kind == ErrorKind::ContextOverflow => {
                let floor = base.as_ref().map_or(0, |(seq, _)| *seq);
                let cut = {
                    let core = inner.core.lock().await;
                    View::new(&core.records).halfway_cut(floor, end)
                };
                let Some(cut) = cut else {
                    inner
                        .notice(
                            NoticeLevel::Warning,
                            NOTICE_FAILED,
                            format!(
                                "The history could not be compacted: even its smallest part \
                                 does not fit. {}",
                                error.message
                            ),
                        )
                        .await?;
                    return Ok(false);
                };
                end = cut;
                attempt = 1;
            }
            stream::End::Failed(error) => match inner.options.retry.delay(attempt, &error) {
                Some(wait) => {
                    inner.set_activity(SessionActivity::Retrying {
                        in_ms: u64::try_from(wait.as_millis()).unwrap_or(u64::MAX),
                    });
                    if let Either::Right(()) =
                        race(inner.ports.clock.sleep(wait), cancel.cancelled()).await
                    {
                        return Ok(false);
                    }
                    inner.set_activity(SessionActivity::Compacting);
                    attempt += 1;
                }
                None => {
                    inner
                        .notice(
                            NoticeLevel::Warning,
                            NOTICE_FAILED,
                            format!("The history could not be compacted: {}", error.message),
                        )
                        .await?;
                    return Ok(false);
                }
            },
        }
    }
}

/// Where the summary will end, or `None` when no compaction is due or
/// possible.
async fn plan(inner: &Inner, reason: Reason) -> Result<Option<Seq>, EngineError> {
    let mut core = inner.core.lock().await;
    let Some(config) = View::new(&core.records).config().cloned() else {
        return Ok(None);
    };
    let specs = inner.specs_locked(&mut core, &config).await;
    let view = View::new(&core.records);
    let options = &inner.options.compaction;
    let max = config.limits.max_context_tokens;
    let smart = config.limits.compaction.unwrap_or_default() == CompactionMode::Smart;
    let keep = match (reason, max) {
        (Reason::Overflow, _) => 0,
        // Compacting long before the limit, keep no more than without one.
        (_, Some(max)) if smart => {
            ((max as f64 * options.keep_ratio) as u64).min(options.keep_tokens_without_limit)
        }
        (_, Some(max)) => (max as f64 * options.keep_ratio) as u64,
        (_, None) => options.keep_tokens_without_limit,
    };
    let due = match reason {
        Reason::Auto => {
            let estimate = view.estimate_tokens(&specs);
            // After a failed try, wait a few requests: the provider's
            // overflow still compacts when the history no longer fits.
            let waiting = view
                .requests_since_notice(NOTICE_FAILED)
                .is_some_and(|requests| requests < options.retry_after_requests);
            core.compact_requested
                || (!waiting
                    && max.is_some_and(|max| estimate as f64 >= max as f64 * options.trigger_ratio))
                || (smart
                    && !waiting
                    && options.cost.as_ref().is_some_and(|cost| {
                        let price = inner.ports.provider.price(&config.model);
                        // A model that costs nothing per token has nothing
                        // to save by compacting early.
                        !price
                            .as_ref()
                            .is_some_and(|p| p.input == 0 && p.output == 0)
                            && situation(&view, cost, &config, price, estimate, keep, &specs).due()
                    }))
        }
        Reason::Overflow | Reason::Manual => true,
    };
    if !due {
        return Ok(None);
    }
    let Some(through) = view.compaction_cut(keep) else {
        return Ok(None);
    };
    drop(view);
    core.compact_requested = false;
    Ok(Some(through))
}

/// The facts the cost model decides on, for the next request of `view`.
fn situation(
    view: &View<'_>,
    cost: &CompactionCost,
    config: &SessionConfig,
    price: Option<Price>,
    estimate: u64,
    keep: u64,
    specs: &[ToolSpec],
) -> Situation {
    // The session's own summary says how long the next will be, but never
    // less than the default: a short one makes compacting look cheap.
    let summary = view
        .compaction()
        .map_or(0, |(_, summary)| (summary.len() / 4) as u64)
        .max(cost.summary_tokens);
    // The summary is followed by the person's messages, kept word for word.
    let verbatim = view
        .kept_user_text(Seq::MAX)
        .map_or(0, |kept| (kept.len() / 4) as u64);
    Situation {
        history: estimate.saturating_sub(view.prefix_tokens(specs)) as f64,
        summary: summary as f64,
        verbatim: verbatim as f64,
        kept: keep as f64,
        rework: cost.rework(view.compactions()),
        growth: view.context_growth().unwrap_or(cost.growth_tokens as f64),
        remaining: cost.remaining_requests(&config.purpose),
        prices: price
            .as_ref()
            .and_then(|price| PriceRatios::of(price, cost.default_prices))
            .unwrap_or(cost.default_prices),
        boundary: view.at_turn_start() || view.step_just_finished(),
        slack: cost.boundary_slack,
    }
}

/// The request that summarises the history up to `end`, starting from
/// `base`, the summary of what comes before.
///
/// With `whole`, it sends the whole history the model has read instead: the
/// turn's last request plus the reply and results since, which the provider
/// has just cached, the instruction joining them. On Claude Code it is also the only request the bridge can give
/// the running process as its next turn; the history up to the cut, shorter
/// than what that process holds, starts a new one that writes the whole
/// history to the cache again (96k and 66k tokens written for the two
/// summaries of a December 2026 story, about 60% of their cost). The model
/// is told how much of the end stays word for word, so the summary does not
/// spend output on it.
async fn request(
    inner: &Inner,
    base: Option<&(Seq, String)>,
    end: Seq,
    whole: bool,
) -> Result<ModelRequest, EngineError> {
    let mut core = inner.core.lock().await;
    let config = View::new(&core.records)
        .config()
        .cloned()
        .ok_or_else(|| EngineError::InvalidLog("no configuration".into()))?;
    let specs = inner.specs_locked(&mut core, &config).await;
    let view = View::new(&core.records);
    let base = base.map(|(seq, summary)| (*seq, summary.as_str()));
    let instruction = &inner.options.compaction.instruction;
    let messages = if whole && base.map(|(seq, _)| seq) == view.compacted_through() {
        let messages = seen(view.messages());
        let kept = replies(&messages).saturating_sub(replies(&view.messages_through(end)));
        with_user_text(messages, &kept_note(instruction, kept))
    } else {
        with_user_text(view.messages_after(base, end), instruction)
    };
    // Same system prompt, tools and leading messages as the turn's requests,
    // so the provider serves most of this one from its cache.
    Ok(ModelRequest {
        cache: CachePlan {
            key: inner.id.0.clone(),
            breakpoints: cache_breakpoints(&messages),
            long_lived_prefix: true,
        },
        model: config.model,
        system: config.system_prompt,
        messages,
        tools: specs.to_vec(),
        reasoning: config.reasoning,
        max_output_tokens: config.max_output_tokens,
        forced_tool: None,
        blobs: inner.ports.store.clone(),
    })
}

/// The history without what the model has not read yet: a turn's new
/// message, a steer. Next to the instruction the model would answer it
/// rather than summarise; it stays after the summary, the person's words
/// word for word. Tool results stay: Claude Code's process waits for them.
fn seen(mut messages: Vec<ModelMessage>) -> Vec<ModelMessage> {
    if messages.len() > 1 && matches!(messages.last(), Some(ModelMessage::User(_))) {
        messages.pop();
    }
    messages
}

fn replies(messages: &[ModelMessage]) -> usize {
    messages
        .iter()
        .filter(|message| matches!(message, ModelMessage::Assistant(_)))
        .count()
}

/// The instruction, told that the last `kept` replies stay after the summary.
fn kept_note(instruction: &str, kept: usize) -> String {
    match kept {
        0 => instruction.to_owned(),
        1 => format!(
            "{instruction}\nYour last reply and what followed it stay word for word after the \
             summary: one line about them in Current state is enough."
        ),
        _ => format!(
            "{instruction}\nYour last {kept} replies and what followed them stay word for word \
             after the summary: one line about them in Current state is enough."
        ),
    }
}

/// Adds the tokens and cost of one summary request to those before it.
fn add(total: &mut Usage, usage: &Usage) {
    let sum = |a: Option<u64>, b: Option<u64>| match (a, b) {
        (None, None) => None,
        (a, b) => Some(a.unwrap_or(0) + b.unwrap_or(0)),
    };
    total.input_tokens = sum(total.input_tokens, usage.input_tokens);
    total.output_tokens = sum(total.output_tokens, usage.output_tokens);
    total.cache_read_tokens = sum(total.cache_read_tokens, usage.cache_read_tokens);
    total.cache_write_tokens = sum(total.cache_write_tokens, usage.cache_write_tokens);
    total.reasoning_tokens = sum(total.reasoning_tokens, usage.reasoning_tokens);
    total.cost_micro_usd = sum(total.cost_micro_usd, usage.cost_micro_usd);
}
