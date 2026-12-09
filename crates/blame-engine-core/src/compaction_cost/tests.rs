use super::*;

/// A development story with the defaults, its history at `history` tokens.
fn story(history: f64, boundary: bool) -> Situation {
    let cost = CompactionCost::default();
    Situation {
        history,
        summary: cost.summary_tokens as f64,
        verbatim: 0.0,
        kept: 20_000.0,
        rework: cost.rework(0),
        growth: cost.growth_tokens as f64,
        remaining: cost.remaining_requests("development-story"),
        prices: PriceRatios::ANTHROPIC,
        boundary,
        slack: cost.boundary_slack,
    }
}

#[test]
fn the_best_point_is_the_economic_order_quantity() {
    let situation = story(0.0, true);
    // a = 0.1·23k + 5·3k + 1.25·(23k + 15k)
    assert!((situation.fixed_cost() - 64_800.0).abs() < 1e-6);
    // x* = √(2 · 2,300 · 64,800 / 0.1)
    let best = situation.best_excess().unwrap();
    assert!((best - 54_597.0).abs() < 1.0, "{best}");
}

#[test]
fn a_boundary_compacts_at_the_best_point() {
    // 23k left after a compaction, plus x*.
    assert!(!story(77_000.0, true).due());
    assert!(story(78_000.0, true).due());
}

#[test]
fn inside_a_turn_it_waits_for_the_slack() {
    assert!(!story(78_000.0, false).due());
    assert!(!story(104_000.0, false).due());
    assert!(story(105_000.0, false).due());
}

#[test]
fn a_session_about_to_end_does_not_compact() {
    let mut ending = story(300_000.0, true);
    ending.remaining = 3.0;
    // 0.1 · 2 · 277k = 55.4k < 64.8k
    assert!(!ending.due());
    ending.remaining = 4.0;
    assert!(ending.due());
}

#[test]
fn a_history_that_does_not_grow_never_compacts() {
    let mut still = story(500_000.0, true);
    still.growth = 0.0;
    assert_eq!(still.best_excess(), None);
    assert!(!still.due());
}

#[test]
fn a_dearer_rework_compacts_later() {
    let mut careful = story(0.0, true);
    careful.rework = 100_000.0;
    assert!(careful.best_excess().unwrap() > story(0.0, true).best_excess().unwrap() * 1.5);
}

#[test]
fn ratios_come_from_the_listed_price() {
    let anthropic = Price {
        input: 3_000_000,
        output: 15_000_000,
        cache_read: Some(300_000),
        cache_write: Some(3_750_000),
    };
    assert_eq!(
        PriceRatios::of(&anthropic, PriceRatios::ANTHROPIC),
        Some(PriceRatios::ANTHROPIC)
    );
    // No write premium listed: writes cost a fresh token.
    let openai = Price {
        input: 2_000_000,
        output: 8_000_000,
        cache_read: Some(200_000),
        cache_write: None,
    };
    let ratios = PriceRatios::of(&openai, PriceRatios::ANTHROPIC).unwrap();
    assert!((ratios.cache_read - 0.1).abs() < 1e-9);
    assert!((ratios.cache_write - 1.0).abs() < 1e-9);
    assert!((ratios.output - 4.0).abs() < 1e-9);
    // No cached read listed: the catalog may only miss it.
    let unlisted = Price {
        cache_read: None,
        ..openai
    };
    let ratios = PriceRatios::of(&unlisted, PriceRatios::ANTHROPIC).unwrap();
    assert!((ratios.cache_read - 0.1).abs() < 1e-9);
    let free = Price {
        input: 0,
        output: 0,
        cache_read: None,
        cache_write: None,
    };
    assert_eq!(PriceRatios::of(&free, PriceRatios::ANTHROPIC), None);
}

#[test]
fn each_purpose_has_its_horizon() {
    let cost = CompactionCost::default();
    assert_eq!(cost.remaining_requests("development-story"), 45.0);
    assert_eq!(cost.remaining_requests("quick-chat"), 8.0);
}

#[test]
fn each_compaction_puts_the_next_further_away() {
    let cost = CompactionCost::default();
    assert_eq!(cost.rework(0), 15_000.0);
    assert_eq!(cost.rework(2), 33_750.0);
    assert_eq!(cost.rework(40), cost.rework(10));
    let bests: Vec<f64> = (0..4)
        .map(|earlier| {
            Situation {
                rework: cost.rework(earlier),
                ..story(0.0, true)
            }
            .best_excess()
            .unwrap()
        })
        .collect();
    assert!(
        bests.windows(2).all(|pair| pair[1] > pair[0] * 1.05),
        "{bests:?}"
    );
}

#[test]
fn the_persons_messages_are_copied_not_written() {
    let written = Situation {
        summary: 13_000.0,
        ..story(0.0, true)
    };
    let copied = Situation {
        verbatim: 10_000.0,
        ..story(0.0, true)
    };
    // Both leave 33k behind; only the summary is paid as output.
    assert!((written.fixed_cost() - copied.fixed_cost() - 5.0 * 10_000.0).abs() < 1e-6);
}
