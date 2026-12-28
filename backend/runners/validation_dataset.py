"""Separate chronological validation datasets for Trainer protocol 2.

Internal splits of a (often balanced) training set remain available. Economic evaluation and
controlled research need a verified natural opportunity stream — typically a test-style dataset
with one chart per eligible bar and no class balancing. This module inspects provenance,
compares train/val feature and label configs, and builds a purged train + external-val plan.

No ASV/VTR calculation here; only eligibility metadata for later phases.
"""

from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from runners import data_split
from runners import sample_manifest as sm
from runners.data_split import SplitPlan
from runners.sample_manifest import Sample

COMPAT_VERSION = 1
NATURAL_STREAM_VERSION = 1


class ValidationDatasetError(ValueError):
    pass


def _read_json(path: Path) -> Dict[str, Any]:
    try:
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError, TypeError):
        return {}


def _dataset_root(images_or_dataset: str | os.PathLike) -> Path:
    """Accept an images/ folder or a dataset root that contains images/."""
    p = Path(images_or_dataset)
    if (p / "images").is_dir():
        return p
    if p.name == "images" and p.is_dir():
        return p.parent
    return p


def _images_dir(dataset_dir: str | os.PathLike) -> Path:
    root = _dataset_root(dataset_dir)
    images = root / "images"
    return images if images.is_dir() else root


def _load_provenance_bundle(dataset_dir: str | os.PathLike) -> Tuple[Dict[str, Any], List[Dict[str, Any]], Dict[str, Any]]:
    """(provenance.json, samples.jsonl rows, summary.json). Empty when absent."""
    root = _dataset_root(dataset_dir)
    images = _images_dir(dataset_dir)
    try:
        from app.services import dataset_provenance as dprov

        meta = dprov.load_provenance(root) or dprov.load_provenance(images) or {}
        samples = dprov.load_samples(root) or dprov.load_samples(images) or []
    except Exception:  # noqa: BLE001 — provenance helpers may be unavailable in isolated runner tests
        meta, samples = {}, []
        for cand in (root / "provenance", images / "provenance"):
            pj = cand / "provenance.json"
            if pj.is_file() and not meta:
                meta = _read_json(pj)
            sj = cand / "samples.jsonl"
            if sj.is_file() and not samples:
                samples = sm.load_provenance_samples(str(images)) or []
                break
    summary = _read_json(root / "summary.json")
    return meta if isinstance(meta, dict) else {}, list(samples or []), summary


def _outcome_spec(meta: Dict[str, Any], summary: Dict[str, Any]) -> Dict[str, Any]:
    oc = meta.get("outcome") if isinstance(meta.get("outcome"), dict) else {}
    ld = summary.get("label_definition") if isinstance(summary.get("label_definition"), dict) else {}
    return {
        "label_method": meta.get("label_method") or ld.get("label_method"),
        "horizon_bars": (
            oc.get("horizon_bars")
            if oc.get("horizon_bars") is not None
            else meta.get("horizon_bars")
            if meta.get("horizon_bars") is not None
            else ld.get("horizon_bars")
        ),
        "tp_frac": (
            oc.get("tp_frac")
            if oc.get("tp_frac") is not None
            else meta.get("tp_frac")
            if meta.get("tp_frac") is not None
            else ld.get("tp_frac") or ld.get("take_profit_fraction")
        ),
        "sl_frac": (
            oc.get("sl_frac")
            if oc.get("sl_frac") is not None
            else meta.get("sl_frac")
            if meta.get("sl_frac") is not None
            else ld.get("sl_frac") or ld.get("stop_loss_fraction")
        ),
        "timeframe": oc.get("timeframe") or ld.get("timeframe") or meta.get("timeframe") or summary.get("timeframe"),
        "entry": oc.get("entry"),
        "intrabar_tie": oc.get("intrabar_tie"),
        "timeout_exit": oc.get("timeout_exit"),
        "gap_through_stop": oc.get("gap_through_stop"),
        "gap_through_target": oc.get("gap_through_target"),
        "convention": oc.get("convention"),
        "contract_version": oc.get("contract_version"),
    }


def _render_spec(meta: Dict[str, Any], summary: Dict[str, Any], gen: Dict[str, Any]) -> Dict[str, Any]:
    lookback = meta.get("lookback") if isinstance(meta.get("lookback"), dict) else {}
    image = meta.get("image") if isinstance(meta.get("image"), dict) else {}
    sma = image.get("sma")
    use_sma = None
    if sma is not None:
        use_sma = bool(sma)
    elif meta.get("use_sma") is not None:
        use_sma = meta.get("use_sma")
    elif gen.get("useSma") is not None:
        use_sma = gen.get("useSma") in (True, "yes", "Yes", 1, "1")
    use_candles = image.get("candles") if "candles" in image else None
    if use_candles is None:
        if meta.get("use_candles") is not None:
            use_candles = meta.get("use_candles")
        elif gen.get("useCandles") is not None:
            use_candles = gen.get("useCandles") in (True, "yes", "Yes", 1, "1")
    return {
        "image_dimension": (
            image.get("dim")
            or meta.get("image_dimension")
            or summary.get("image_dimension")
            or gen.get("imageDimension")
        ),
        "lookback_bars": lookback.get("count") or meta.get("lookback_bars") or gen.get("timespanCount"),
        "timespan_unit": lookback.get("unit") or meta.get("timespan_unit") or gen.get("timespanUnit"),
        "use_candles": use_candles,
        "use_sma": use_sma,
        "sma_length": sma if isinstance(sma, (int, float)) else meta.get("sma_length") or gen.get("smaLength"),
        "price_adjustment": meta.get("price_adjustment") or summary.get("price_adjustment"),
    }


def _near(a: Any, b: Any, tol: float = 1e-12) -> bool:
    if a is None or b is None:
        return a is b
    try:
        return abs(float(a) - float(b)) <= tol
    except (TypeError, ValueError):
        return str(a) == str(b)


def verify_natural_stream(dataset_dir: str | os.PathLike) -> Dict[str, Any]:
    """Decide whether the dataset is a verified natural chronological opportunity stream.

    Chronological timestamps or Test Dataset Generator origin alone are not enough: generation
    must preserve the eligible opportunity stream without label-dependent selection or balancing.
    """
    meta, samples, summary = _load_provenance_bundle(dataset_dir)
    gen = summary.get("generator_config") if isinstance(summary.get("generator_config"), dict) else {}
    findings: List[str] = []
    blockers: List[str] = []

    if not meta:
        return {
            "status": "unverifiable",
            "natural_stream_version": NATURAL_STREAM_VERSION,
            "verified": False,
            "reason": "No provenance.json; natural-stream status cannot be established for this dataset.",
            "findings": ["missing_provenance"],
            "blockers": ["missing_provenance"],
        }

    kind = meta.get("kind") or summary.get("kind")
    balance = str(meta.get("balance_mode") or gen.get("balanceMode") or "").strip().lower()
    if balance in ("match_minority", "balanced"):
        blockers.append("class_balancing")
        findings.append(f"Generation used balance mode {balance!r}.")

    if kind == "training" or (meta.get("per_class") not in (None, 0) and kind != "test"):
        blockers.append("per_class_or_training_sampling")
        findings.append(
            "Provenance indicates class-capped or training-style sampling rather than a full opportunity stream."
        )

    skipped = meta.get("skipped_windows") if isinstance(meta.get("skipped_windows"), dict) else {}
    selective_skip_keys = ("skipped_class_full", "class_full", "label_cap", "balanced_out", "outcome_filter")
    for key in selective_skip_keys:
        if skipped.get(key):
            blockers.append("selective_skip")
            findings.append(f"Generator recorded selective skips ({key}={skipped.get(key)}).")
            break
    if skipped:
        findings.append("Skipped windows: " + ", ".join(f"{k}={v}" for k, v in sorted(skipped.items()) if v))

    dated = 0
    with_outcome = 0
    for row in samples:
        if not isinstance(row, dict):
            continue
        if row.get("decision_ts") or row.get("observation_end"):
            dated += 1
        oc = row.get("outcome") if isinstance(row.get("outcome"), dict) else {}
        if oc.get("gross_return") is not None or row.get("exit_reason") is not None or oc.get("exit_reason"):
            with_outcome += 1

    if not samples:
        findings.append("No samples.jsonl; sample-level natural-stream checks are incomplete.")
        if kind != "test":
            blockers.append("missing_samples_jsonl")
    elif dated < max(1, int(0.9 * len(samples))):
        blockers.append("missing_timestamps")
        findings.append(f"Only {dated}/{len(samples)} samples have decision timestamps.")

    if kind == "test":
        findings.append("Provenance kind is test (candidate natural stream).")
    elif kind == "training":
        findings.append("Provenance kind is training.")
    else:
        findings.append(f"Provenance kind is {kind!r}; natural-stream status cannot be assumed.")
        if kind not in ("test",):
            blockers.append("unknown_kind")

    hard = [b for b in blockers if b != "unknown_kind"]
    if kind == "test" and not hard:
        status, verified, blockers = "verified", True, []
    elif hard:
        status, verified, blockers = "rejected", False, hard
    else:
        status, verified = "unverifiable", False

    return {
        "status": status,
        "verified": verified,
        "natural_stream_version": NATURAL_STREAM_VERSION,
        "kind": kind,
        "balance_mode": balance or None,
        "n_samples_records": len(samples),
        "n_dated_records": dated,
        "n_outcome_records": with_outcome,
        "findings": findings,
        "blockers": blockers,
        "reason": (
            "Verified natural chronological opportunity stream."
            if verified
            else (
                "Not a verified natural stream: " + "; ".join(findings[:4])
                if findings
                else "Natural-stream status could not be verified."
            )
        ),
    }


def economic_readiness(dataset_dir: str | os.PathLike, natural: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """ASV/VTR eligibility flags only — no economic metric values."""
    meta, samples, summary = _load_provenance_bundle(dataset_dir)
    natural = natural or verify_natural_stream(dataset_dir)
    root = _dataset_root(dataset_dir)
    has_returns = False
    has_exit_reason = False
    has_entry_exit_ts = False
    for row in samples[:5000]:
        if not isinstance(row, dict):
            continue
        oc = row.get("outcome") if isinstance(row.get("outcome"), dict) else {}
        if oc.get("gross_return") is not None:
            has_returns = True
        if oc.get("exit_reason") or row.get("exit_reason"):
            has_exit_reason = True
        if (oc.get("entry_ts") or row.get("earliest_entry_ts")) and (oc.get("exit_ts") or row.get("exit_ts") or oc.get("exit_reason") == "timeout"):
            has_entry_exit_ts = True
    ohlcv = False
    missing_bars: List[str] = []
    try:
        from app.services import dataset_provenance as dprov

        ohlcv = bool(meta.get("market_data"))
        missing_bars = list(dprov.missing_market_data(root) or [])
    except Exception:  # noqa: BLE001
        ohlcv = bool(meta.get("market_data"))

    asv_ok = bool(natural.get("verified")) and has_returns
    vtr_ok = asv_ok and ohlcv and not missing_bars
    return {
        "statistical_validation": True,
        "asv": {
            "compatible": asv_ok,
            "requires_natural_stream": True,
            "has_gross_returns": has_returns,
            "has_exit_reasons": has_exit_reason,
            "has_entry_exit_timestamps": has_entry_exit_ts,
            "natural_stream": natural.get("status"),
            "reason": (
                "Eligible for Annualised Signal Value (asv_v1)."
                if asv_ok
                else "ASV needs a verified natural stream and per-sample gross_return in provenance."
            ),
        },
        "vtr": {
            "compatible": vtr_ok,
            "has_ohlcv": ohlcv,
            "market_data_missing": missing_bars,
            "reason": (
                "Eligible for Validation Trading Return (vtr_v1)."
                if vtr_ok
                else "VTR needs ASV-ready outcomes plus complete stored OHLCV bars."
            ),
        },
        "summary_timeframe": summary.get("timeframe") or (meta.get("outcome") or {}).get("timeframe"),
    }


def inspect_dataset(dataset_dir: str | os.PathLike) -> Dict[str, Any]:
    """Resolved configuration fingerprint and eligibility for a dataset folder."""
    images = _images_dir(dataset_dir)
    meta, samples, summary = _load_provenance_bundle(dataset_dir)
    gen = summary.get("generator_config") if isinstance(summary.get("generator_config"), dict) else {}
    outcome = _outcome_spec(meta, summary)
    render = _render_spec(meta, summary, gen)
    natural = verify_natural_stream(dataset_dir)
    econ = economic_readiness(dataset_dir, natural)
    symbols = sorted(
        {
            str(r.get("symbol"))
            for r in samples
            if isinstance(r, dict) and r.get("symbol")
        }
        | set(str(s) for s in (summary.get("symbols") or "").replace(",", " ").split() if s)
    )
    if meta.get("symbols"):
        if isinstance(meta["symbols"], list):
            symbols = sorted(set(symbols) | {str(s) for s in meta["symbols"]})
        elif isinstance(meta["symbols"], str):
            symbols = sorted(set(symbols) | {s for s in meta["symbols"].replace(",", " ").split() if s})

    period = None
    dated = [
        sm._date(r.get("decision_ts") or r.get("observation_end"))  # noqa: SLF001
        for r in samples
        if isinstance(r, dict)
    ]
    dated = [d for d in dated if d]
    if dated:
        period = [min(dated), max(dated)]
    elif summary.get("period_start") or summary.get("test_period"):
        period = [
            summary.get("period_start") or (summary.get("test_period") or [None, None])[0],
            summary.get("period_end") or (summary.get("test_period") or [None, None])[-1],
        ]

    label_counts: Dict[str, int] = {}
    for r in samples:
        if isinstance(r, dict) and r.get("label") is not None:
            label_counts[str(r["label"])] = label_counts.get(str(r["label"]), 0) + 1
    if not label_counts and isinstance(summary.get("label_distribution"), dict):
        label_counts = {str(k): int(v) for k, v in summary["label_distribution"].items()}

    fingerprint_payload = {
        "outcome": outcome,
        "render": render,
        "label_method": outcome.get("label_method"),
        "compat_version": COMPAT_VERSION,
    }
    digest = hashlib.sha256(json.dumps(fingerprint_payload, sort_keys=True, default=str).encode()).hexdigest()

    return {
        "compat_version": COMPAT_VERSION,
        "dataset_dir": str(_dataset_root(dataset_dir)),
        "images_dir": str(images),
        "has_provenance": bool(meta),
        "provenance_kind": meta.get("kind"),
        "outcome": outcome,
        "render": render,
        "symbols": symbols,
        "decision_period": period,
        "n_sample_records": len(samples),
        "label_counts": dict(sorted(label_counts.items())),
        "config_sha256": digest,
        "natural_stream": natural,
        "economic_readiness": econ,
        "missing_metadata": [
            k
            for k, v in {
                "provenance": meta,
                "outcome.horizon_bars": outcome.get("horizon_bars"),
                "outcome.tp_frac": outcome.get("tp_frac"),
                "outcome.sl_frac": outcome.get("sl_frac"),
                "outcome.timeframe": outcome.get("timeframe"),
                "render.image_dimension": render.get("image_dimension"),
            }.items()
            if not v
        ],
    }


def compare_datasets(train_dir: str | os.PathLike, val_dir: str | os.PathLike) -> Dict[str, Any]:
    """Centralised compatibility check. Missing metadata is not treated as compatible."""
    train = inspect_dataset(train_dir)
    val = inspect_dataset(val_dir)
    mismatches: List[Dict[str, Any]] = []
    warnings: List[str] = []

    def req(path: str, a: Any, b: Any, *, numeric: bool = False) -> None:
        if a is None or b is None:
            mismatches.append({"field": path, "train": a, "validation": b, "issue": "missing_metadata"})
            return
        ok = _near(a, b) if numeric else a == b
        if not ok:
            mismatches.append({"field": path, "train": a, "validation": b, "issue": "mismatch"})

    to, vo = train["outcome"], val["outcome"]
    for key, numeric in (
        ("timeframe", False),
        ("horizon_bars", True),
        ("tp_frac", True),
        ("sl_frac", True),
        ("label_method", False),
    ):
        req(f"outcome.{key}", to.get(key), vo.get(key), numeric=numeric)
    for key in ("entry", "intrabar_tie", "timeout_exit", "gap_through_stop", "gap_through_target", "convention", "contract_version"):
        if to.get(key) is not None or vo.get(key) is not None:
            req(f"outcome.{key}", to.get(key), vo.get(key))

    tr, vr = train["render"], val["render"]
    for key, numeric in (
        ("image_dimension", True),
        ("lookback_bars", True),
        ("timespan_unit", False),
        ("use_candles", False),
        ("use_sma", False),
        ("sma_length", True),
        ("price_adjustment", False),
    ):
        if tr.get(key) is not None or vr.get(key) is not None:
            req(f"render.{key}", tr.get(key), vr.get(key), numeric=numeric)

    if not train["has_provenance"] or not val["has_provenance"]:
        warnings.append("One or both datasets lack provenance; compatibility cannot be fully verified.")

    train_syms, val_syms = set(train["symbols"]), set(val["symbols"])
    symbol_diff = {
        "train_only": sorted(train_syms - val_syms),
        "validation_only": sorted(val_syms - train_syms),
        "shared": sorted(train_syms & val_syms),
    }
    if train_syms and val_syms and not symbol_diff["shared"]:
        warnings.append("Training and validation share no symbols (cross-asset validation).")

    natural = val["natural_stream"]
    compatible = not any(m["issue"] == "mismatch" for m in mismatches) and not any(
        m["issue"] == "missing_metadata" and m["field"].startswith("outcome.") for m in mismatches
    )
    # Hard-require core outcome fields present and matching
    core_missing = [m for m in mismatches if m["field"] in ("outcome.timeframe", "outcome.horizon_bars", "outcome.tp_frac", "outcome.sl_frac") and m["issue"] == "missing_metadata"]
    if core_missing:
        compatible = False

    return {
        "compat_version": COMPAT_VERSION,
        "compatible": compatible,
        "train": train,
        "validation": val,
        "mismatches": mismatches,
        "warnings": warnings,
        "symbol_universe": symbol_diff,
        "natural_stream": natural,
        "economic_readiness": val["economic_readiness"],
        "reason": (
            "Datasets are compatible for statistical validation on a shared label and chart definition."
            if compatible
            else "Datasets are not compatible: " + "; ".join(f"{m['field']} ({m['issue']})" for m in mismatches[:6])
        ),
    }


def load_annotated_samples(
    images_dir: str,
    *,
    horizon_bars: Optional[int] = None,
    timeframe: Optional[str] = None,
    cancel: Any = None,
) -> Tuple[List[Sample], Dict[str, int]]:
    samples = sm.scan(images_dir, cancel)
    sources = sm.annotate(
        samples,
        provenance=sm.load_provenance_samples(images_dir),
        horizon_bars=horizon_bars,
        timeframe=timeframe,
    )
    return samples, sources


def plan_external_validation(
    train_images_dir: str,
    val_images_dir: str,
    *,
    horizon_bars: Optional[int] = None,
    timeframe: Optional[str] = None,
    purge_chart_windows: bool = True,
    embargo_bars: int = 0,
    test_fraction: float = 0.0,
    seed: int = 7,
    cancel: Any = None,
    require_compatible: bool = True,
) -> Tuple[SplitPlan, Dict[str, Any]]:
    """Use the entire validation dataset as val; purge the training set against it.

    Optional test_fraction is carved from the training dataset only (chronological), then train
    is purged against both test and external validation.
    """
    comparison = compare_datasets(train_images_dir, val_images_dir)
    if require_compatible and not comparison["compatible"]:
        raise ValidationDatasetError(comparison["reason"])

    train_samples, train_sources = load_annotated_samples(
        train_images_dir, horizon_bars=horizon_bars, timeframe=timeframe, cancel=cancel
    )
    val_samples, val_sources = load_annotated_samples(
        val_images_dir, horizon_bars=horizon_bars, timeframe=timeframe, cancel=cancel
    )
    if not train_samples:
        raise ValidationDatasetError("The training dataset has no labeled images.")
    if not val_samples:
        raise ValidationDatasetError("The validation dataset has no labeled images.")

    val_ids = {s.id for s in val_samples}
    duplicate = [s for s in train_samples if s.id in val_ids]
    train_samples = [s for s in train_samples if s.id not in val_ids]

    dated_train = [s for s in train_samples if s.decision]
    dated_val = [s for s in val_samples if s.decision]
    if not dated_val:
        raise ValidationDatasetError(
            "The validation dataset has no decision timestamps, so chronological separation cannot be enforced."
        )
    if not dated_train:
        raise ValidationDatasetError(
            "The training dataset has no decision timestamps, so chronological separation cannot be enforced."
        )

    first_val = min(s.decision for s in dated_val)
    last_train = max(s.decision for s in dated_train)
    # Initial rule: validation decision period must follow training decision period.
    if first_val <= last_train:
        # Still allow if purging removes the overlap — check after purge below.
        pass

    flat_sources: Dict[str, int] = {}
    for prefix, src in (("train", train_sources), ("val", val_sources)):
        for key, n in (src or {}).items():
            flat_sources[f"{prefix}:{key}"] = int(n)
    plan = SplitPlan(
        method="external_chronological",
        partitions={},
        settings={
            "validation_source": "external_dataset",
            "val_fraction": None,
            "test_fraction": float(test_fraction),
            "seed": int(seed),
            "purge_label_windows": True,
            "purge_chart_windows": bool(purge_chart_windows),
            "embargo_bars": int(embargo_bars),
            "assets": "pooled",
        },
        sources=flat_sources,
        manifest_digest=sm.digest(train_samples) + ":" + sm.digest(val_samples),
    )
    if duplicate:
        plan.excluded.extend({"id": s.id, "reason": "duplicate_in_validation"} for s in duplicate)
        plan.warnings.append(f"{len(duplicate)} identical sample id(s) were removed from training because they also appear in validation.")

    test: List[Sample] = []
    pool = sorted(dated_train, key=lambda s: (s.decision, s.symbol or "", s.id))
    undated = [s for s in train_samples if not s.decision]
    for s in undated:
        plan.excluded.append({"id": s.id, "reason": "no_date"})
    if undated:
        plan.warnings.append(f"{len(undated)} undated training chart(s) were left out.")

    if test_fraction > 0:
        cut = data_split._cut_by_date(pool, int(round(len(pool) * test_fraction)))  # noqa: SLF001
        pool, test = pool[:cut], pool[cut:]
        if len(test) < data_split.MIN_EVAL:
            raise ValidationDatasetError("The test share leaves no test charts; lower it or add training data.")
        plan.boundaries["test_start"] = test[0].decision

    train = pool
    val = sorted(dated_val, key=lambda s: (s.decision, s.symbol or "", s.id))
    plan.boundaries["val_start"] = val[0].decision

    train, ex, unverified = data_split._purge(  # noqa: SLF001
        train, val, later_name="val", chart_windows=purge_chart_windows, embargo_bars=embargo_bars
    )
    plan.excluded.extend(ex)
    if test:
        train, ex2, u2 = data_split._purge(  # noqa: SLF001
            train, test, later_name="test", chart_windows=purge_chart_windows, embargo_bars=embargo_bars
        )
        plan.excluded.extend(ex2)
        unverified = unverified or u2
        val, ex3, u3 = data_split._purge(  # noqa: SLF001
            val, test, later_name="test", chart_windows=purge_chart_windows, embargo_bars=embargo_bars
        )
        plan.excluded.extend(ex3)
        unverified = unverified or u3

    plan.label_purge = "unverified" if unverified else "applied"
    if unverified:
        plan.warnings.append(
            "Some training outcome windows are unknown; label-window purge against validation may be incomplete."
        )

    if not train:
        raise ValidationDatasetError(
            "No training samples remain after purging against the validation period. "
            "Choose an earlier training dataset or a later validation period."
        )
    if not val:
        raise ValidationDatasetError("No validation samples remain after applying the test-period purge.")

    last_train = max(s.decision for s in train if s.decision)
    first_val = min(s.decision for s in val if s.decision)
    if first_val <= last_train:
        raise ValidationDatasetError(
            f"Validation decisions must follow training decisions after purging "
            f"(training ends {last_train}, validation starts {first_val})."
        )

    plan.partitions = {"train": train, "val": val}
    if test:
        plan.partitions["test"] = test
    plan.boundaries["train_end"] = last_train
    plan.boundaries["val_end"] = max(s.decision for s in val if s.decision)

    for name, part in plan.partitions.items():
        present = {s.label for s in part}
        if len(present) < 2:
            plan.warnings.append(f"The {name} partition contains only label {sorted(present)[0]}.")

    meta = {
        "validation_source": "external_dataset",
        "compatibility": comparison,
        "natural_stream": comparison["natural_stream"],
        "economic_readiness": comparison["economic_readiness"],
        "purged_total": len(plan.excluded),
        "train_decision_period": [min(s.decision for s in train if s.decision), last_train],
        "val_decision_period": [first_val, plan.boundaries["val_end"]],
        "not_independent_test": True,
        "not_independent_test_note": (
            "This validation dataset is used for checkpoint selection and is not an independent "
            "out-of-sample test set for the resulting model."
        ),
    }
    return plan, meta
