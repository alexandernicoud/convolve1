"""A1 — Authoritative, versioned Convolve platform knowledge base & deterministic retriever.

Reflects the actual implemented Convolve architecture (including D2-D9 paper trading, server-side
paper wallet, multi-position execution policies, isolated CNN inference, analytics, and D9
notifications) plus live server capability flags so the assistant never gives stale explanations.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any, Dict, List, Optional, Sequence, Tuple

from app import config

KB_VERSION = "convolve.kb.v2026.12"


@dataclass(frozen=True)
class KnowledgeChunk:
    id: str
    title: str
    tools: Tuple[str, ...]
    routes: Tuple[str, ...]
    keywords: Tuple[str, ...]
    source_ref: str
    body: str


CHUNKS: Tuple[KnowledgeChunk, ...] = (
    KnowledgeChunk(
        id="general_workflow",
        title="Convolve Purpose, Navigation & Research Workflow",
        tools=("overview", "review", "general"),
        routes=("/dashboard", "/tools/search-hub", "/experiments"),
        keywords=(
            "convolve", "workflow", "start", "create", "model", "overview", "sidebar",
            "experiment", "library", "search hub", "credit", "beta", "how", "begin",
        ),
        source_ref="docs/design/convolve-workspace-system.md",
        body=(
            "Convolve (www.tradeconvolve.com) is a scientific research platform for training convolutional "
            "neural networks (CNNs) on financial price-chart images and evaluating them out of sample. "
            "It is a research and simulated paper-trading environment, not a broker and not investment advice.\n"
            "Canonical sidebar order: Overview; Research (Labeling Optimizer -> Generator -> Trainer -> "
            "Analysis -> Backtester -> Improve); Execution (Deploy, Fleet); Library (Search Hub).\n"
            "Typical first-model workflow: (1) optionally explore TP/SL/horizon parameters in Labeling Optimizer; "
            "(2) generate labeled chart images in Generator; (3) train and validate a CNN in Trainer; "
            "(4) inspect model attention and faithfulness in Analysis; (5) evaluate out-of-sample trading "
            "after costs on a later period in Backtester; (6) iterate systematically in Improve; "
            "(7) optionally deploy a validated model to simulated paper trading in Deploy and monitor in Fleet.\n"
            "Research Library / Search Hub and Experiment Folders organise runs, datasets, and models without "
            "duplicating underlying artifacts. Scientific compatibility is independent of folder membership."
        ),
    ),
    KnowledgeChunk(
        id="generator_methodology",
        title="Generator — Chart Images & Barrier Labelling",
        tools=("generator",),
        routes=("/tools/generator",),
        keywords=(
            "generator", "dataset", "chart", "image", "candle", "line", "window", "lookback",
            "resolution", "sma", "label", "imbalance", "minority", "keep_all", "match_minority",
            "take profit", "stop loss", "horizon", "positive", "negative", "class",
        ),
        source_ref="backend/runners/chart_generator",
        body=(
            "Generator builds labeled square chart images (e.g. 128/224/256/512 px) from Yahoo Finance "
            "adjusted OHLC bars (1d, 1wk, or 1mo). Each chart shows a historical lookback window (left = oldest, "
            "right = decision bar) with candlesticks or line and optional SMA overlay.\n"
            "Barrier label rule: hypothetical entry at the next bar's open; label 1 (BUY) if +TP% is hit "
            "before -SL% within horizon_bars; label 0 (NO BUY) if -SL% is hit first or neither barrier is hit "
            "before the horizon expires. If one bar touches both barriers, SL counts first (conservative). "
            "Bars whose forward outcome window extends past available data are excluded.\n"
            "Class balance modes: match_minority downsamples the majority class to 50/50; keep_all preserves "
            "the natural label ratio. Few positive labels usually arise from high TP relative to asset "
            "volatility, tight SL, short horizon, or unfavourable trend regime during the chosen dates."
        ),
    ),
    KnowledgeChunk(
        id="trainer_methodology",
        title="Trainer — Validation, Purging, Architectures & Checkpoint Metrics",
        tools=("trainer",),
        routes=("/tools/trainer",),
        keywords=(
            "trainer", "train", "epoch", "overfit", "overfitting", "validation", "val_loss",
            "purge", "embargo", "leakage", "architecture", "learning rate", "early stopping",
            "precision", "recall", "f1", "roc", "auc", "pr_auc", "asv", "vtr", "checkpoint",
            "accuracy", "metric", "class weight",
        ),
        source_ref="backend/runners/trainer_v2.py",
        body=(
            "Trainer fits a binary CNN outputting a label-1 score (sigmoid or 2-class softmax column 1). "
            "Default architecture is convolve-cnn-v1; pretrained transfer-learning backbones (frozen or fine-tuned) "
            "are also supported. Chronological validation is the honest default: overlapping chart/outcome windows "
            "near the split boundary are purged, with optional embargo bars, to prevent temporal leakage. "
            "An independent held-out test split or separate test dataset may be evaluated only after training.\n"
            "Checkpoint selection uses a validation criterion (val_loss, val_auc, val_pr_auc, "
            "val_balanced_accuracy, or economic validation metrics such as ASV — Average Strategy Value — "
            "and VTR — Validation Trade Return), never test-set or backtest results.\n"
            "Overfitting assessment requires comparing training vs validation trajectories across epochs "
            "(e.g. falling training loss while validation loss rises or validation PR-AUC/ASV degrades), "
            "not a single isolated metric. High classification accuracy alone does not imply profitable trading "
            "(base rate, reward-to-risk ratio, costs, and calibration all matter)."
        ),
    ),
    KnowledgeChunk(
        id="analysis_methodology",
        title="Analysis — Grad-CAM, Sensitivity, Faithfulness & Interpretability Limits",
        tools=("analysis",),
        routes=("/tools/analysis",),
        keywords=(
            "analysis", "grad-cam", "gradcam", "heatmap", "attention", "sensitivity", "mask",
            "occlusion", "faithfulness", "feature", "channel", "pca", "embedding", "shortcut",
            "explainability", "interpret", "causal",
        ),
        source_ref="backend/app/routers/cnn_lab.py",
        body=(
            "Analysis (CNN Interpretability Lab) inspects what a trained model responds to across five modules: "
            "(1) Attention Atlas (mean Grad-CAM spatial profiles across time and price), "
            "(2) Sensitivity (region masking & sliding occlusion measuring score drop when chart regions are hidden), "
            "(3) Faithfulness (tests whether masking Grad-CAM-highlighted cells hurts predictions more than random "
            "candle-matched masks), (4) Feature Lab (channel Cohen's d and logit correlation, dead/saturated channels), "
            "(5) Representation Embedding (penultimate-layer PCA separation).\n"
            "Scientific boundaries: Grad-CAM shows spatial model sensitivity, NOT causal proof that a visual "
            "pattern causes future market returns. Statistical attribution is distinct from predictive accuracy "
            "and economic profitability. Only validation/held-out samples reflect generalisation."
        ),
    ),
    KnowledgeChunk(
        id="backtester_methodology",
        title="Backtester — price_sim_v2 Execution, Costs, Exposure & Benchmarks",
        tools=("backtester",),
        routes=("/tools/backtester",),
        keywords=(
            "backtest", "backtester", "benchmark", "spy", "buy and hold", "drawdown", "sharpe",
            "profit factor", "exposure", "commission", "slippage", "cost", "position size",
            "multiple positions", "single position", "threshold", "leakage", "exploratory",
            "independent_test", "underperform", "trade",
        ),
        source_ref="backend/app/services/backtest_engine/",
        body=(
            "Backtester (price_sim_v2) evaluates a trained CNN on a test dataset's stored OHLC bars. "
            "Decisions occur at the chart's final close (signal when model score >= threshold, either "
            "validation_locked or user_fixed); fills occur at the next bar's open plus slippage, with "
            "commission and slippage charged per side. Exits follow the dataset's recorded TP, SL, and "
            "holding-horizon barriers (SL wins if both barriers are hit in one bar).\n"
            "Supports both single-position and multiple independent positions policies subject to "
            "max_concurrent_positions, max_gross_exposure_pct, and optional drawdown halt.\n"
            "Leakage audit classifies each run as independent_test (clean out-of-sample), exploratory "
            "(unverified overlap or threshold picked on test outcomes), or blocked. "
            "Strategy vs benchmark differences depend on average market exposure, signal conversion, "
            "win rate vs TP/SL payoff asymmetry, holding horizon, and transaction costs. Low exposure can "
            "be an explanatory factor when trailing a rising benchmark, but causal attribution requires "
            "comparing matched exposure and cost-sensitivity runs."
        ),
    ),
    KnowledgeChunk(
        id="improve_experiments",
        title="Improve & Experiment Comparison Methodology",
        tools=("improve", "review"),
        routes=("/tools/improve", "/experiments"),
        keywords=(
            "improve", "parent", "child", "lineage", "compare", "comparison", "better",
            "hyperparameter", "iteration", "experiment", "folder", "candidate",
        ),
        source_ref="backend/app/services/improve_sessions.py",
        body=(
            "Improve organises controlled parent -> child model iterations so researchers change one "
            "or a few targeted hyperparameters while holding the dataset and evaluation protocol constant.\n"
            "When evaluating whether a child model actually improved over its parent, strictly separate: "
            "(1) training statistics, (2) held-out validation statistics, (3) independent out-of-sample "
            "classification metrics, and (4) historical after-cost backtest economics.\n"
            "Models trained or evaluated on incompatible datasets, date spans, or barrier definitions "
            "cannot be declared strictly better; note the methodological difference and recommend an "
            "independent fresh-period comparison."
        ),
    ),
    KnowledgeChunk(
        id="deploy_fleet_paper",
        title="Deploy, Fleet, Paper Wallet & Scheduled Paper Execution (D2-D9)",
        tools=("deploy", "fleet"),
        routes=("/tools/deploy", "/tools/deploy/fleet", "/tools/deploy/bot"),
        keywords=(
            "deploy", "fleet", "bot", "monitor", "paper", "wallet", "capital", "virtual",
            "schedule", "cron", "inference", "worker", "stale", "error", "incident",
            "notification", "alert", "email", "sms", "ready", "blocker", "pause", "close",
        ),
        source_ref="backend/app/services/paper_wallet.py, paper_engine.py, bot_execution.py, notifications.py",
        body=(
            "Deploy & Fleet provide simulated paper trading (never real brokerage orders or real money):\n"
            "- Paper Wallet (D4): Server-authoritative multi-currency virtual wallet with append-only ledger. "
            "Currency compartments stay strictly separate (e.g. USD, CHF, EUR) unless converted explicitly.\n"
            "- Paper Execution (D3): Completed-bar decisioning (paper_next_open_v2) with next-open fills, "
            "slippage, commissions, and configurable single-position or multi-position policies.\n"
            "- Scheduling & Isolated Inference (D5-D7): Deterministic completed-bar slot scheduling with "
            "distributed lease fencing and isolated TensorFlow worker subprocesses.\n"
            "- Analytics (D8): Separates active-Fleet performance from total paper account equity, "
            "scientific predictions from economic P&L, and flags stale valuations explicitly.\n"
            "- Notifications (D9): Event-driven in-app notifications with server-authoritative global and "
            "per-bot preferences, incident deduplication, optional email (disabled by default until configured), "
            "and unconfigured SMS."
        ),
    ),
    KnowledgeChunk(
        id="labeling_optimizer",
        title="Labeling Optimizer — Current Implemented Methodology",
        tools=("labeling",),
        routes=("/tools/labeling-optimizer",),
        keywords=(
            "labeling", "optimizer", "optimise", "optimize", "grid", "cell", "cagr",
            "suitability", "robustness", "plateau", "walk-forward", "research period",
            "evaluation period", "breakeven", "lift",
        ),
        source_ref="backend/app/services/label_optimizer_spec.py",
        body=(
            "Labeling Optimizer searches a grid of TP%, SL%, and integer holding horizon on daily bars "
            "for one symbol (weekly and monthly optimisation are not supported). "
            "It splits history into a research period (used for ranking under max_cagr, max_sharpe, "
            "max_winrate, or min_drawdown) and an optional later evaluation period that never influences ranking.\n"
            "Candidates are also inspected for CNN suitability (class balance, label stability across time "
            "blocks, breakeven precision vs base rate) and neighbourhood robustness (plateau vs isolated spike). "
            "Remember: the optimizer scores idealised label payoffs assuming a perfect classifier, not an "
            "actual trained CNN."
        ),
    ),
    KnowledgeChunk(
        id="assistant_readonly_boundary",
        title="Assistant Read-Only Scope (A1-A2)",
        tools=("general",),
        routes=(),
        keywords=(
            "run", "start", "execute", "train for me", "deploy for me", "change setting",
            "modify", "automatically", "buy", "sell", "invest", "financial advice", "allocate",
        ),
        source_ref="A1-A2 Specification Sections 25, 28",
        body=(
            "Convolve Assistant (A1-A2) is strictly read-only. It can explain platform mechanics, interpret "
            "authorised research results, compare artifacts, diagnose deployment blockers, and suggest "
            "configuration ideas or navigation destinations. It CANNOT modify form fields, launch Generator/"
            "Trainer/Backtester/Analysis runs, deploy/pause/close bots, allocate virtual capital, or provide "
            "personalised real-money investment advice."
        ),
    ),
)


def get_live_platform_capabilities() -> Dict[str, Any]:
    """Authoritative live runtime capability snapshot derived from backend configuration."""
    return {
        "kb_version": KB_VERSION,
        "app_profile": config.APP_PROFILE,
        "canonical_origin": config.NOTIFICATIONS_APP_ORIGIN,
        "paper_trading": {
            "implemented": True,
            "real_brokerage_supported": False,
            "server_paper_wallet_implemented": True,
            "multi_position_policy_implemented": True,
            "isolated_cnn_inference_implemented": True,
            "live_deploy_enabled": bool(config.LIVE_DEPLOY_ENABLED),
            "scheduled_bots_enabled": bool(config.SCHEDULED_BOTS_ENABLED),
        },
        "notifications": {
            "in_app_available": True,
            "email_provider": config.NOTIFICATIONS_EMAIL_PROVIDER,
            "email_dispatch_enabled": bool(config.NOTIFICATIONS_DISPATCH_ENABLED),
            "sms_provider": config.NOTIFICATIONS_SMS_PROVIDER,
        },
        "commercial_credits": {
            "credits_mode": config.CREDITS_MODE,
            "billing_mode": config.BILLING_MODE,
        },
        "assistant": {
            "mode": "read_only_a1_a2",
            "autonomous_actions_supported": False,
        },
    }


def _tokenize(text: str) -> List[str]:
    return re.findall(r"[a-z0-9_+-]{2,}", (text or "").lower())


def retrieve_knowledge(
    *,
    route: Optional[str],
    tool: Optional[str],
    question: str,
    max_chunks: int = 3,
) -> List[KnowledgeChunk]:
    """Lightweight deterministic retriever selecting only relevant knowledge chunks."""
    q_lower = (question or "").lower()
    q_tokens = set(_tokenize(question))
    norm_route = (route or "").strip().lower()
    norm_tool = (tool or "").strip().lower()

    scored: List[Tuple[int, int, KnowledgeChunk]] = []
    for idx, chunk in enumerate(CHUNKS):
        score = 0
        if norm_tool and norm_tool in chunk.tools:
            score += 6
        if norm_route and any(norm_route.startswith(r) for r in chunk.routes):
            score += 5
        for kw in chunk.keywords:
            if " " in kw:
                if kw in q_lower:
                    score += 4
            elif kw in q_tokens:
                score += 2
        if score > 0:
            scored.append((score, -idx, chunk))

    scored.sort(reverse=True)
    selected = [c for _, _, c in scored[:max_chunks]]
    if not selected:
        selected = [CHUNKS[0]]
    # Always include read-only boundary if the question sounds like an action/execution request
    action_words = ("automatically", "deploy", "launch", "train", "start", "execute", "change", "modify", "close", "allocate", "invest", "buy")
    if any(w in q_lower for w in action_words):
        boundary = CHUNKS[-1]
        if boundary not in selected:
            if len(selected) >= max_chunks:
                selected[-1] = boundary
            else:
                selected.append(boundary)
    return selected
