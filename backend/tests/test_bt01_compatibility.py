"""Targeted tests for BT-01 / UX-14 backend compatibility & testdata experiment association.

Runs exclusively against the disposable SQLite database provided by conftest.py.
"""
from __future__ import annotations

import json
from pathlib import Path

from tests.test_isolation import _auth


def _write_json(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, indent=2), encoding="utf-8")


def test_evaluate_model_dataset_compatibility_matrix(tmp_path: Path):
    import app.main as main

    ds_dir = tmp_path / "ds_match"
    (ds_dir / "images").mkdir(parents=True)
    _write_json(
        ds_dir / "summary.json",
        {
            "dataset_id": "ds_match",
            "kind": "test",
            "symbols": "MSFT",
            "timeframe": "1d",
            "use_candles": True,
            "span_unit": "months",
            "span_units_count": 6,
            "img_dim": 224,
            "use_sma": False,
            "period_start": "2024-01-02",
            "period_end": "2025-12-31",
            "label_definition": {
                "horizon_bars": 10,
                "tp_frac": 0.04,
                "sl_frac": 0.02,
                "timeframe": "1d",
            },
        },
    )

    model_meta = {
        "dataset_id": "ds_train",
        "symbols": "QQQ",
        "timeframe": "1d",
        "useCandles": True,
        "timespanUnit": "months",
        "timespanCount": 6,
        "imageDimension": 224,
        "useSma": False,
        "horizonBars": 10,
        "takeProfitFraction": 0.04,
        "stopLossFraction": 0.02,
        "training_period_start": "2018-01-01",
        "training_period_end": "2023-12-31",
    }

    # 1. Compatible cross-asset test set (cross-asset disclosed, not blocked)
    res_ok = main._evaluate_model_dataset_compatibility(model_meta, ds_dir)
    assert res_ok["status"] == "compatible"
    assert res_ok["hard_mismatches"] == []
    assert any(n["code"] == "cross_asset_universe" for n in res_ok["methodological_notes"])

    # 2. Hard mismatch: timeframe + chart style + TP
    bad_model = dict(model_meta, timeframe="1wk", useCandles=False, takeProfitFraction=0.02)
    res_bad = main._evaluate_model_dataset_compatibility(bad_model, ds_dir)
    assert res_bad["status"] == "incompatible"
    fields = {m["field"] for m in res_bad["hard_mismatches"]}
    assert {"timeframe", "chart_representation", "take_profit"}.issubset(fields)

    # 3. Missing model metadata (uploaded external model) -> insufficient_metadata
    res_unverified = main._evaluate_model_dataset_compatibility(None, ds_dir)
    assert res_unverified["status"] == "insufficient_metadata"
    assert "model_metadata" in res_unverified["missing_fields"]


def test_backtest_run_rejects_hard_incompatible_dataset_with_422(client, user_a, tmp_path: Path, monkeypatch):
    import app.main as main
    from app.services import library_models

    headers = _auth(client, user_a)

    # Set up fake trainer run with recorded 1d candlestick TP 4% / SL 2% / H10 metadata
    run_id = "20261219_120000_aaaaaa"
    run_dir = tmp_path / "runs" / run_id
    run_dir.mkdir(parents=True)
    model_file = run_dir / "model.keras"
    model_file.write_bytes(b"fake-keras")
    _write_json(
        run_dir / "model_metadata.json",
        {
            "training_run_id": run_id,
            "symbols": "QQQ",
            "timeframe": "1d",
            "useCandles": True,
            "timespanUnit": "months",
            "timespanCount": 6,
            "imageDimension": 224,
            "horizonBars": 10,
            "takeProfitFraction": 0.04,
            "stopLossFraction": 0.02,
        },
    )

    # Set up incompatible dataset: 1wk line charts with TP 2%
    ds_id = "ds_incompat_test"
    ds_dir = tmp_path / "datasets" / ds_id
    (ds_dir / "images").mkdir(parents=True)
    _write_json(
        ds_dir / "summary.json",
        {
            "dataset_id": ds_id,
            "kind": "test",
            "symbols": "QQQ",
            "timeframe": "1wk",
            "use_candles": False,
            "span_unit": "months",
            "span_units_count": 6,
            "img_dim": 224,
            "label_definition": {
                "horizon_bars": 10,
                "tp_frac": 0.02,
                "sl_frac": 0.02,
                "timeframe": "1wk",
            },
        },
    )

    monkeypatch.setattr(main, "assert_cross_owned", lambda *a, **kw: None)
    monkeypatch.setattr(main, "get_run_dir", lambda rid: str(tmp_path / "runs" / rid))
    monkeypatch.setattr(main, "_locate_dataset_dir", lambda did, uid=None, restore=True: str(ds_dir) if did == ds_id else None)
    monkeypatch.setattr(library_models, "owned_model_file", lambda uid, training_run_id=None, model_id=None: model_file)

    # Capabilities endpoint reports server-side incompatibility
    cap_resp = client.get(f"/api/backtests/dataset-capabilities/{ds_id}?trainer_run_id={run_id}", headers=headers)
    assert cap_resp.status_code == 200
    cap_body = cap_resp.json()
    assert cap_body["compatibility"]["status"] == "incompatible"
    assert any(m["field"] == "timeframe" for m in cap_body["compatibility"]["hard_mismatches"])

    # Launching backtest is rejected on backend with HTTP 422 before creating/billing any run
    run_resp = client.post(
        "/api/backtests/run",
        headers=headers,
        json={
            "trainer_run_id": run_id,
            "dataset_path": f"backend/datasets/{ds_id}/images",
            "engine": "v1",
            "tp_pct": 2.0,
            "sl_pct": 2.0,
        },
    )
    assert run_resp.status_code == 422
    detail = run_resp.json()["detail"]
    assert detail["code"] == "model_dataset_incompatible"
    assert detail["compatibility"]["status"] == "incompatible"


def test_finalize_testdata_associates_dataset_with_experiment_and_persists_contract(user_a, tmp_path: Path, monkeypatch):
    import app.main as main
    from app.services import experiment_workspaces as exp_ws

    uid_str = str(user_a)
    folder = exp_ws.create_folder(uid_str, name="BT01 Test Experiment")
    run_dir = tmp_path / "runs" / "20261219_123000_bbbbbb"
    out_img_dir = run_dir / "output"
    out_img_dir.mkdir(parents=True)
    # Minimal PNG bytes
    (out_img_dir / "QQQ_2025-01-02_label1.png").write_bytes(b"\x89PNG\r\n\x1a\n")

    ds_root = tmp_path / "datasets"
    ds_root.mkdir(parents=True)
    monkeypatch.setattr(main, "dataset_dir_for", lambda did, uid=None: ds_root / did)

    cfg = {
        "user_id": uid_str,
        "symbols": "QQQ",
        "dataset_name": "QQQ 2025 OOS Test",
        "use_candles": True,
        "timeframe": "1d",
        "span_unit": "months",
        "span_units_count": 6,
        "future_horizon_bars": 10,
        "tp_frac": 0.04,
        "sl_frac": 0.02,
        "img_dim": 224,
        "use_sma": True,
        "sma_length": 20,
        "test_period_start": "2025-01-02",
        "test_period_end": "2025-12-31",
        "experiment_folder_id": folder["id"],
    }

    results = main._finalize_testdata_from_output(cfg, run_dir, lambda *a, **kw: None)
    assert results is not None
    ds_id = results["dataset_id"]
    assert results["experiment_assignment"]["status"] == "ok"
    assert results["experiment_assignment"]["experiment_folder_id"] == folder["id"]

    # Verify summary.json carries full recorded chart/label contract + experiment_folder_id
    summary = json.loads((ds_root / ds_id / "summary.json").read_text(encoding="utf-8"))
    assert summary["use_candles"] is True
    assert summary["span_unit"] == "months"
    assert summary["span_units_count"] == 6
    assert summary["img_dim"] == 224
    assert summary["use_sma"] is True
    assert summary["sma_length"] == 20
    assert summary["experiment_folder_id"] == folder["id"]

    # Verify membership index contains the generated dataset under the experiment folder
    idx = exp_ws.membership_index(uid_str)
    assert folder["id"] in idx.get(f"dataset:{ds_id}", [])
