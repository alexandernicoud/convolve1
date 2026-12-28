"""Authoritative server-side paper-trading wallet, append-only ledger & Fleet financial accounting (D4).

All funds managed by this module are 100% virtual paper-trading capital with zero real monetary value.
Completely independent of Convolve billing, credits, and Stripe.

Financial precision:
- Wallet balances and ledger entries use integer fixed-precision minor units at scale 10,000
  (1 minor unit = 0.0001 major currency unit) converted via Decimal(ROUND_HALF_UP).
- Display formatting is handled in the UI; ledger math never accumulates binary float drift.

Lock ordering (PostgreSQL & SQLite):
- Deployment authorization: lock ``Profile`` FIRST (admission + active-bot cap), then
  ``PaperWalletAccount``, then insert/lock ``Bot``. Never lock ``Profile`` after a wallet
  or bot row. Do not hold the Profile lock across model-file I/O.
- Whenever an operation touches both a wallet compartment and an existing bot row, lock
  ``PaperWalletAccount`` FIRST, then ``Bot`` SECOND to maintain a strict global lock order
  and prevent deadlocks.
- ``BetaPolicyConfig`` is locked only by admin policy updates. Do not acquire it while
  holding wallet or bot locks.
- Credit-account locks are independent of the paper wallet and must not be nested with
  paper deployment.
- On PostgreSQL, ``with_for_update()`` acquires row locks.
- On SQLite, deductions additionally execute an atomic conditional ``UPDATE ... WHERE unallocated_cash_minor >= :amt``
  so concurrent local requests can never double-spend or push the wallet negative.
- Wallet creation races use a nested savepoint. Never ``Session.rollback()`` inside an
  in-progress caller transaction.
"""

from __future__ import annotations

import hashlib
import json
import logging
import uuid
from dataclasses import dataclass
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from typing import Any, Dict, List, Optional, Tuple

import pandas as pd
from sqlalchemy import func, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.models import Bot, BotEquitySnapshot, BotTrade, PaperWalletAccount, PaperWalletLedgerEntry
from app.ownership import bot_scope_clause
from app.services import paper_engine
from app.services.fleet import infer_currency

logger = logging.getLogger(__name__)

# Fixed-precision minor unit scale: 10,000 minor units = 1.0000 major currency unit.
MINOR_SCALE = 10_000
MINOR_QUANT = Decimal("0.0001")
RECONCILIATION_TOLERANCE_MINOR = 5  # $0.0005 tolerance for legacy float<->minor comparison
MAX_SINGLE_OP_AMOUNT = Decimal("1000000000")  # $1B virtual ceiling to prevent integer overflow

SUPPORTED_CURRENCIES = frozenset({"USD", "EUR", "CHF", "GBP", "JPY", "CAD", "AUD", "HKD", "SGD", "SEK", "NOK", "DKK"})
DEFAULT_WALLET_CURRENCY = "USD"

# Canonical ledger event types
EVT_INITIAL_FUNDING = "initial_funding"
EVT_EXTERNAL_FUNDING = "external_funding"
EVT_EXTERNAL_WITHDRAWAL = "external_withdrawal"
EVT_BOT_INITIAL_ALLOCATION = "bot_initial_allocation"
EVT_BOT_CAPITAL_ADDITION = "bot_capital_addition"
EVT_BOT_CAPITAL_RETURN = "bot_capital_return"
EVT_BOT_FINAL_RETURN = "bot_final_return"
EVT_MIGRATION_OPENING = "migration_opening_balance"
EVT_COMPENSATION_REVERSAL = "compensation_reversal"

EXTERNAL_FLOW_EVENTS = frozenset({
    EVT_INITIAL_FUNDING,
    EVT_EXTERNAL_FUNDING,
    EVT_EXTERNAL_WITHDRAWAL,
    EVT_MIGRATION_OPENING,
})

INTERNAL_TRANSFER_EVENTS = frozenset({
    EVT_BOT_INITIAL_ALLOCATION,
    EVT_BOT_CAPITAL_ADDITION,
    EVT_BOT_CAPITAL_RETURN,
    EVT_BOT_FINAL_RETURN,
    EVT_COMPENSATION_REVERSAL,
})

ELIGIBLE_TOPUP_STATES = frozenset({"active", "paused"})
ELIGIBLE_RETURN_STATES = frozenset({"active", "paused", "expired"})


class WalletError(Exception):
    """Base business error for paper-wallet operations."""

    status_code: int = 400
    code: str = "wallet_error"

    def __init__(self, message: str, *, code: Optional[str] = None, status_code: Optional[int] = None, details: Optional[Dict[str, Any]] = None):
        super().__init__(message)
        self.message = message
        if code:
            self.code = code
        if status_code:
            self.status_code = status_code
        self.details = details or {}


class InvalidAmountError(WalletError):
    status_code = 422
    code = "invalid_amount"


class InsufficientFundsError(WalletError):
    status_code = 400
    code = "insufficient_funds"


class UnsupportedCurrencyError(WalletError):
    status_code = 422
    code = "unsupported_currency"


class LifecycleStateError(WalletError):
    status_code = 400
    code = "unsupported_lifecycle_state"


class IdempotencyConflictError(WalletError):
    status_code = 409
    code = "idempotency_conflict"


class AccountingStateError(WalletError):
    status_code = 409
    code = "unresolved_accounting_state"


def _now_utc() -> datetime:
    return datetime.now(timezone.utc)


def _is_postgres(db: Session) -> bool:
    try:
        bind = db.get_bind()
        return bind is not None and bind.dialect.name == "postgresql"
    except Exception:
        return False


def normalize_currency(currency: Optional[str]) -> str:
    ccy = (currency or DEFAULT_WALLET_CURRENCY).strip().upper()
    if not ccy or len(ccy) > 8 or not ccy.isalpha():
        raise UnsupportedCurrencyError(f"Invalid currency code: {currency!r}")
    if ccy not in SUPPORTED_CURRENCIES:
        raise UnsupportedCurrencyError(
            f"Currency '{ccy}' is not currently supported for paper-wallet compartments. "
            f"Supported: {', '.join(sorted(SUPPORTED_CURRENCIES))}."
        )
    return ccy


def bot_currency_of(bot: Bot) -> str:
    explicit = getattr(bot, "currency", None)
    if explicit and str(explicit).strip():
        return str(explicit).strip().upper()
    inferred, _ = infer_currency(bot.symbol)
    return (inferred or DEFAULT_WALLET_CURRENCY).upper()


def to_minor(amount: float | int | Decimal | str) -> int:
    try:
        dec = Decimal(str(amount))
    except (InvalidOperation, ValueError, TypeError) as exc:
        raise InvalidAmountError("Amount must be a valid finite number.") from exc
    if not dec.is_finite() or dec <= 0:
        raise InvalidAmountError("Amount must be strictly greater than zero.")
    if dec > MAX_SINGLE_OP_AMOUNT:
        raise InvalidAmountError(f"Virtual paper amount cannot exceed {MAX_SINGLE_OP_AMOUNT:,}.")
    quantized = dec.quantize(MINOR_QUANT, rounding=ROUND_HALF_UP)
    minor = int(quantized * MINOR_SCALE)
    if minor <= 0:
        raise InvalidAmountError("Amount is smaller than minimum ledger precision (0.0001).")
    return minor


def from_minor(minor: int) -> float:
    return float(Decimal(int(minor)) / Decimal(MINOR_SCALE))


def _fingerprint(event_type: str, currency: str, amount_minor: int, bot_id: Optional[str] = None) -> str:
    raw = f"{event_type}|{currency}|{int(amount_minor)}|{bot_id or ''}"
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:32]


def _check_idempotency(
    db: Session,
    owner_id: str,
    idempotency_key: str,
    expected_fp: str,
) -> Optional[PaperWalletLedgerEntry]:
    existing = (
        db.query(PaperWalletLedgerEntry)
        .filter(
            PaperWalletLedgerEntry.user_id == owner_id,
            PaperWalletLedgerEntry.idempotency_key == idempotency_key,
        )
        .first()
    )
    if existing is None:
        return None
    if existing.request_fingerprint and existing.request_fingerprint != expected_fp:
        raise IdempotencyConflictError(
            "This operation key was already used with a different amount, currency, or destination.",
            details={"idempotency_key": idempotency_key, "existing_entry_id": existing.id},
        )
    return existing


def _lock_or_create_wallet(db: Session, owner_id: str, currency: str) -> PaperWalletAccount:
    """Acquire the authoritative wallet row for (owner_id, currency), creating an uninitialized 0 row if needed."""
    q = db.query(PaperWalletAccount).filter(
        PaperWalletAccount.user_id == owner_id,
        PaperWalletAccount.currency == currency,
    )
    if _is_postgres(db):
        q = q.with_for_update()
    wallet = q.first()
    if wallet is not None:
        return wallet

    wallet = PaperWalletAccount(
        id=str(uuid.uuid4()),
        user_id=owner_id,
        currency=currency,
        unallocated_cash_minor=0,
        initialized_at=None,
        initialization_source=None,
    )
    try:
        with db.begin_nested():
            db.add(wallet)
            db.flush()
    except IntegrityError:
        q2 = db.query(PaperWalletAccount).filter(
            PaperWalletAccount.user_id == owner_id,
            PaperWalletAccount.currency == currency,
        )
        if _is_postgres(db):
            q2 = q2.with_for_update()
        wallet = q2.one()
    return wallet


def _atomic_adjust_wallet_minor(
    db: Session,
    wallet: PaperWalletAccount,
    delta_minor: int,
) -> int:
    """Adjust wallet unallocated_cash_minor with SQL-level non-negative guard (PostgreSQL + SQLite safe)."""
    if delta_minor < 0:
        need = -delta_minor
        res = db.execute(
            text(
                "UPDATE paper_wallet_accounts "
                "SET unallocated_cash_minor = unallocated_cash_minor - :need, updated_at = :now "
                "WHERE id = :wid AND unallocated_cash_minor >= :need"
            ),
            {"need": int(need), "now": _now_utc(), "wid": wallet.id},
        )
        if res.rowcount != 1:
            db.refresh(wallet)
            avail = from_minor(wallet.unallocated_cash_minor)
            req = from_minor(need)
            raise InsufficientFundsError(
                f"Insufficient unallocated {wallet.currency} paper wallet funds: "
                f"requested {req:,.2f} {wallet.currency}, available {avail:,.2f} {wallet.currency}.",
                details={
                    "currency": wallet.currency,
                    "requested": req,
                    "available": avail,
                    "shortfall": round(max(0.0, req - avail), 4),
                },
            )
    else:
        db.execute(
            text(
                "UPDATE paper_wallet_accounts "
                "SET unallocated_cash_minor = unallocated_cash_minor + :add, updated_at = :now "
                "WHERE id = :wid"
            ),
            {"add": int(delta_minor), "now": _now_utc(), "wid": wallet.id},
        )
    db.refresh(wallet)
    return int(wallet.unallocated_cash_minor)


def _record_capital_snapshot(db: Session, bot: Bot, market_data: Optional[pd.DataFrame], *, now: datetime) -> None:
    """Record an immutable equity snapshot immediately after a bot capital addition or return."""
    st = paper_engine.portfolio_state(db, bot, market_data)
    db.add(
        BotEquitySnapshot(
            bot_id=bot.id,
            as_of=now,
            total_equity=st.current_equity,
            realized_pnl=st.realized_pnl,
            unrealized_pnl=st.unrealized_pnl,
            cash_balance=st.current_cash,
            reserved_cash=st.reserved_cash,
            open_market_value=st.open_market_value,
            gross_exposure_pct=st.gross_exposure_pct,
            open_positions_count=st.open_positions_count,
            pending_entries_count=st.pending_entries_count,
        )
    )


def _serialize_entry(e: PaperWalletLedgerEntry, bot_names: Optional[Dict[str, str]] = None) -> Dict[str, Any]:
    meta: Dict[str, Any] = {}
    if e.metadata_json:
        try:
            meta = json.loads(e.metadata_json)
        except Exception:
            meta = {}
    return {
        "id": e.id,
        "wallet_id": e.wallet_id,
        "event_type": e.event_type,
        "currency": e.currency,
        "amount": from_minor(e.amount_minor),
        "wallet_delta": from_minor(e.wallet_delta_minor),
        "bot_delta": from_minor(e.bot_delta_minor),
        "source_compartment": e.source_compartment,
        "destination_compartment": e.destination_compartment,
        "bot_id": e.bot_id,
        "bot_name": (bot_names or {}).get(e.bot_id) if e.bot_id else None,
        "effective_at": e.effective_at.isoformat() if e.effective_at else None,
        "processed_at": e.processed_at.isoformat() if e.processed_at else None,
        "idempotency_key": e.idempotency_key,
        "operation_ref": e.operation_ref,
        "corrects_entry_id": e.corrects_entry_id,
        "reason": e.reason,
        "is_external_flow": e.event_type in EXTERNAL_FLOW_EVENTS,
        "metadata": meta,
    }


def fund_wallet(
    db: Session,
    owner_id: str,
    *,
    currency: str,
    amount: float,
    idempotency_key: str,
    reason: Optional[str] = None,
) -> Tuple[PaperWalletAccount, PaperWalletLedgerEntry, bool]:
    """Add explicit virtual paper funds to the user's wallet compartment.

    Returns ``(wallet, ledger_entry, replayed)``.
    First funding on an uninitialized wallet records ``initial_funding``; subsequent additions record ``external_funding``.
    """
    ccy = normalize_currency(currency)
    amt_minor = to_minor(amount)
    ikey = (idempotency_key or "").strip()
    if not ikey:
        raise WalletError("idempotency_key is required for simulated funding.", code="missing_idempotency_key", status_code=422)

    # Check idempotency across either initial_funding or external_funding
    existing = (
        db.query(PaperWalletLedgerEntry)
        .filter(
            PaperWalletLedgerEntry.user_id == owner_id,
            PaperWalletLedgerEntry.idempotency_key == ikey,
        )
        .first()
    )
    if existing is not None:
        if existing.event_type not in (EVT_INITIAL_FUNDING, EVT_EXTERNAL_FUNDING) or existing.currency != ccy or existing.amount_minor != amt_minor:
            raise IdempotencyConflictError(
                "Idempotency key already used for a different funding operation.",
                details={"idempotency_key": ikey, "existing_entry_id": existing.id},
            )
        wallet = db.query(PaperWalletAccount).filter(PaperWalletAccount.id == existing.wallet_id).one()
        return wallet, existing, True

    wallet = _lock_or_create_wallet(db, owner_id, ccy)
    now = _now_utc()
    is_initial = wallet.initialized_at is None
    evt_type = EVT_INITIAL_FUNDING if is_initial else EVT_EXTERNAL_FUNDING
    fp = _fingerprint(evt_type, ccy, amt_minor)

    _atomic_adjust_wallet_minor(db, wallet, amt_minor)
    if is_initial:
        wallet.initialized_at = now
        wallet.initialization_source = "explicit_funding"
        if wallet.performance_start_at is None:
            wallet.performance_start_at = now

    entry = PaperWalletLedgerEntry(
        id=str(uuid.uuid4()),
        wallet_id=wallet.id,
        user_id=owner_id,
        event_type=evt_type,
        currency=ccy,
        amount_minor=amt_minor,
        wallet_delta_minor=amt_minor,
        bot_delta_minor=0,
        source_compartment="external_virtual",
        destination_compartment="wallet",
        bot_id=None,
        effective_at=now,
        idempotency_key=ikey,
        request_fingerprint=fp,
        operation_ref=f"fund:{ikey[:48]}",
        reason=(reason or ("Initial virtual paper funding" if is_initial else "Added virtual paper funds")).strip()[:280],
        metadata_json=json.dumps({"virtual_only": True, "resulting_wallet_cash": from_minor(wallet.unallocated_cash_minor)}),
    )
    db.add(entry)
    db.commit()
    db.refresh(wallet)
    db.refresh(entry)
    return wallet, entry, False


def withdraw_wallet(
    db: Session,
    owner_id: str,
    *,
    currency: str,
    amount: float,
    idempotency_key: str,
    reason: Optional[str] = None,
) -> Tuple[PaperWalletAccount, PaperWalletLedgerEntry, bool]:
    """Remove eligible unallocated virtual paper funds from the wallet (never touches bot capital)."""
    ccy = normalize_currency(currency)
    amt_minor = to_minor(amount)
    ikey = (idempotency_key or "").strip()
    if not ikey:
        raise WalletError("idempotency_key is required for simulated withdrawal.", code="missing_idempotency_key", status_code=422)

    fp = _fingerprint(EVT_EXTERNAL_WITHDRAWAL, ccy, amt_minor)
    replay = _check_idempotency(db, owner_id, ikey, fp)
    if replay is not None:
        wallet = db.query(PaperWalletAccount).filter(PaperWalletAccount.id == replay.wallet_id).one()
        return wallet, replay, True

    wallet = _lock_or_create_wallet(db, owner_id, ccy)
    _atomic_adjust_wallet_minor(db, wallet, -amt_minor)
    now = _now_utc()

    entry = PaperWalletLedgerEntry(
        id=str(uuid.uuid4()),
        wallet_id=wallet.id,
        user_id=owner_id,
        event_type=EVT_EXTERNAL_WITHDRAWAL,
        currency=ccy,
        amount_minor=amt_minor,
        wallet_delta_minor=-amt_minor,
        bot_delta_minor=0,
        source_compartment="wallet",
        destination_compartment="external_virtual",
        bot_id=None,
        effective_at=now,
        idempotency_key=ikey,
        request_fingerprint=fp,
        operation_ref=f"withdraw:{ikey[:48]}",
        reason=(reason or "Removed unallocated virtual paper funds").strip()[:280],
        metadata_json=json.dumps({"virtual_only": True, "resulting_wallet_cash": from_minor(wallet.unallocated_cash_minor)}),
    )
    db.add(entry)
    db.commit()
    db.refresh(wallet)
    db.refresh(entry)
    return wallet, entry, False


def lock_compartment_in_tx(db: Session, owner_id: str, currency: str) -> PaperWalletAccount:
    """Lock the authoritative wallet compartment before inserting a new bot (wallet → bot)."""
    return _lock_or_create_wallet(db, owner_id, normalize_currency(currency))


def allocate_to_new_bot_in_tx(
    db: Session,
    owner_id: str,
    *,
    bot: Bot,
    currency: str,
    amount: float,
    idempotency_key: str,
) -> Tuple[PaperWalletAccount, PaperWalletLedgerEntry]:
    """Atomically validate and deduct initial deployment capital from the wallet inside the caller's transaction.

    Caller commits after bot + ledger entry are both flushed. Never creates a partially funded bot.
    """
    ccy = normalize_currency(currency)
    amt_minor = to_minor(amount)
    ikey = f"bot_create_alloc:{idempotency_key}"
    fp = _fingerprint(EVT_BOT_INITIAL_ALLOCATION, ccy, amt_minor, bot.id)

    replay = _check_idempotency(db, owner_id, ikey, fp)
    if replay is not None:
        wallet = db.query(PaperWalletAccount).filter(PaperWalletAccount.id == replay.wallet_id).one()
        return wallet, replay

    wallet = _lock_or_create_wallet(db, owner_id, ccy)
    if wallet.initialized_at is None and wallet.unallocated_cash_minor == 0:
        raise InsufficientFundsError(
            f"Your {ccy} paper wallet has not been funded yet. Add simulated {ccy} funds before deploying a bot.",
            code="wallet_uninitialized",
            details={"currency": ccy, "requested": from_minor(amt_minor), "available": 0.0},
        )

    _atomic_adjust_wallet_minor(db, wallet, -amt_minor)
    now = _now_utc()
    bot.currency = ccy
    bot.funding_source = "paper_wallet"
    bot.additional_capital_contributed = 0.0
    bot.capital_returned = 0.0

    entry = PaperWalletLedgerEntry(
        id=str(uuid.uuid4()),
        wallet_id=wallet.id,
        user_id=owner_id,
        event_type=EVT_BOT_INITIAL_ALLOCATION,
        currency=ccy,
        amount_minor=amt_minor,
        wallet_delta_minor=-amt_minor,
        bot_delta_minor=amt_minor,
        source_compartment="wallet",
        destination_compartment="bot",
        bot_id=bot.id,
        effective_at=now,
        idempotency_key=ikey,
        request_fingerprint=fp,
        operation_ref=f"deploy:{bot.id}",
        reason=f"Initial paper allocation to bot {bot.name or bot.symbol}",
        metadata_json=json.dumps({
            "symbol": bot.symbol,
            "resulting_wallet_cash": from_minor(wallet.unallocated_cash_minor),
        }),
    )
    db.add(entry)
    db.flush()
    return wallet, entry


def compensate_failed_allocation(
    db: Session,
    owner_id: str,
    *,
    original_entry_id: str,
    reason: str,
) -> Optional[PaperWalletLedgerEntry]:
    """Append an explicit traceable reversal entry if a post-allocation non-transactional step fails."""
    orig = (
        db.query(PaperWalletLedgerEntry)
        .filter(
            PaperWalletLedgerEntry.id == original_entry_id,
            PaperWalletLedgerEntry.user_id == owner_id,
        )
        .first()
    )
    if orig is None:
        return None
    ikey = f"compensate:{orig.id}"
    existing = (
        db.query(PaperWalletLedgerEntry)
        .filter(
            PaperWalletLedgerEntry.user_id == owner_id,
            PaperWalletLedgerEntry.idempotency_key == ikey,
        )
        .first()
    )
    if existing is not None:
        return existing

    wallet = _lock_or_create_wallet(db, owner_id, orig.currency)
    reverse_wallet_delta = -int(orig.wallet_delta_minor)
    reverse_bot_delta = -int(orig.bot_delta_minor)
    _atomic_adjust_wallet_minor(db, wallet, reverse_wallet_delta)
    now = _now_utc()

    rev = PaperWalletLedgerEntry(
        id=str(uuid.uuid4()),
        wallet_id=wallet.id,
        user_id=owner_id,
        event_type=EVT_COMPENSATION_REVERSAL,
        currency=orig.currency,
        amount_minor=orig.amount_minor,
        wallet_delta_minor=reverse_wallet_delta,
        bot_delta_minor=reverse_bot_delta,
        source_compartment=orig.destination_compartment,
        destination_compartment=orig.source_compartment,
        bot_id=orig.bot_id,
        effective_at=now,
        idempotency_key=ikey,
        request_fingerprint=_fingerprint(EVT_COMPENSATION_REVERSAL, orig.currency, orig.amount_minor, orig.bot_id),
        operation_ref=f"compensate:{orig.id}",
        corrects_entry_id=orig.id,
        reason=reason[:280],
        metadata_json=json.dumps({"compensated_event_type": orig.event_type}),
    )
    db.add(rev)
    db.commit()
    return rev


def add_capital_to_bot(
    db: Session,
    owner_id: str,
    *,
    bot_id: str,
    amount: float,
    idempotency_key: str,
    reason: Optional[str] = None,
    market_data: Optional[pd.DataFrame] = None,
) -> Tuple[PaperWalletAccount, Bot, PaperWalletLedgerEntry, bool]:
    """Transfer unallocated wallet cash into an existing active or paused bot.

    Preserves immutable ``bot.starting_capital``, existing open lots, TP/SL levels, and pending reserves.
    Does not reactivate paused bots. Effective for future sizing decisions on subsequent completed bars.
    """
    amt_minor = to_minor(amount)
    ikey = (idempotency_key or "").strip()
    if not ikey:
        raise WalletError("idempotency_key is required.", code="missing_idempotency_key", status_code=422)

    # First read bot ownership & currency so we acquire locks in canonical order: Wallet -> Bot.
    bot_peek = db.query(Bot).filter(Bot.id == bot_id, bot_scope_clause(owner_id)).first()
    if bot_peek is None:
        raise WalletError("Bot not found.", code="bot_not_found", status_code=404)
    ccy = normalize_currency(bot_currency_of(bot_peek))

    fp = _fingerprint(EVT_BOT_CAPITAL_ADDITION, ccy, amt_minor, bot_id)
    replay = _check_idempotency(db, owner_id, ikey, fp)
    if replay is not None:
        wallet = db.query(PaperWalletAccount).filter(PaperWalletAccount.id == replay.wallet_id).one()
        return wallet, bot_peek, replay, True

    # Lock Wallet FIRST, then Bot SECOND.
    wallet = _lock_or_create_wallet(db, owner_id, ccy)
    bq = db.query(Bot).filter(Bot.id == bot_id, bot_scope_clause(owner_id))
    if _is_postgres(db):
        bq = bq.with_for_update()
    bot = bq.first()
    if bot is None:
        raise WalletError("Bot not found.", code="bot_not_found", status_code=404)

    ls = (bot.lifecycle_state or "active").lower()
    if ls not in ELIGIBLE_TOPUP_STATES:
        raise LifecycleStateError(
            f"Cannot add capital to a bot in '{ls}' state. Only active or paused bots accept additional allocations.",
            details={"lifecycle_state": ls},
        )

    _atomic_adjust_wallet_minor(db, wallet, -amt_minor)
    now = _now_utc()
    add_float = from_minor(amt_minor)
    bot.currency = ccy
    bot.additional_capital_contributed = round(float(bot.additional_capital_contributed or 0.0) + add_float, 4)
    db.flush()

    entry = PaperWalletLedgerEntry(
        id=str(uuid.uuid4()),
        wallet_id=wallet.id,
        user_id=owner_id,
        event_type=EVT_BOT_CAPITAL_ADDITION,
        currency=ccy,
        amount_minor=amt_minor,
        wallet_delta_minor=-amt_minor,
        bot_delta_minor=amt_minor,
        source_compartment="wallet",
        destination_compartment="bot",
        bot_id=bot.id,
        effective_at=now,
        idempotency_key=ikey,
        request_fingerprint=fp,
        operation_ref=f"topup:{bot.id}:{ikey[:32]}",
        reason=(reason or f"Added capital to bot {bot.name or bot.symbol}").strip()[:280],
        metadata_json=json.dumps({
            "effective_policy": "next_decision_session",
            "resulting_wallet_cash": from_minor(wallet.unallocated_cash_minor),
            "resulting_net_bot_contributions": round(paper_engine.net_contributed_capital(bot), 4),
        }),
    )
    db.add(entry)
    db.flush()
    from app.services import notifications as notif_svc
    notif_svc.emit_capital_event_in_tx(db, user_id=owner_id, bot=bot, ledger_entry=entry, event_type="capital.allocated")
    _record_capital_snapshot(db, bot, market_data, now=now)
    db.commit()
    db.refresh(wallet)
    db.refresh(bot)
    db.refresh(entry)
    return wallet, bot, entry, False


def get_bot_transferable_state(
    db: Session,
    owner_id: str,
    bot: Bot,
    *,
    market_data: Optional[pd.DataFrame] = None,
) -> Dict[str, Any]:
    """Authoritative preview of returnable idle cash and transfer constraints for one bot."""
    ccy = bot_currency_of(bot)
    st = paper_engine.portfolio_state(db, bot, market_data)
    ls = (bot.lifecycle_state or "active").lower()
    wallet = (
        db.query(PaperWalletAccount)
        .filter(PaperWalletAccount.user_id == owner_id, PaperWalletAccount.currency == ccy)
        .first()
    )
    wallet_cash = from_minor(wallet.unallocated_cash_minor) if wallet else 0.0

    can_add = ls in ELIGIBLE_TOPUP_STATES and wallet_cash > 0.0
    can_return = (
        ls in ELIGIBLE_RETURN_STATES
        and bot.final_capital_returned_at is None
        and st.accounting_warning is None
        and st.returnable_cash > 1e-4
    )
    restrictions: List[str] = []
    if ls not in ELIGIBLE_TOPUP_STATES:
        restrictions.append(f"Bot is '{ls}' and cannot receive new capital allocations.")
    if st.reserved_cash > 0:
        restrictions.append(
            f"{st.reserved_cash:,.2f} {ccy} is reserved for {st.pending_entries_count} pending entry order(s) and cannot be returned."
        )
    if st.open_positions_count > 0:
        restrictions.append(
            f"{st.open_market_value:,.2f} {ccy} is invested across {st.open_positions_count} open position(s); "
            "returning idle cash will not liquidate open positions and will increase percentage exposure."
        )
    if st.accounting_warning:
        restrictions.append(f"Transfers paused due to accounting warning: {st.accounting_warning}")

    return {
        "bot_id": bot.id,
        "bot_name": bot.name or bot.symbol,
        "symbol": bot.symbol,
        "currency": ccy,
        "lifecycle_state": ls,
        "original_starting_capital": round(st.starting_capital, 4),
        "additional_capital_contributed": round(st.additional_capital_contributed, 4),
        "capital_returned": round(st.capital_returned, 4),
        "net_contributed_capital": round(st.net_contributed_capital, 4),
        "current_equity": round(st.current_equity, 4),
        "current_cash": round(st.current_cash, 4),
        "reserved_cash": round(st.reserved_cash, 4),
        "available_cash": round(st.available_cash, 4),
        "returnable_cash": round(st.returnable_cash, 4),
        "open_market_value": round(st.open_market_value, 4),
        "open_positions_count": st.open_positions_count,
        "pending_entries_count": st.pending_entries_count,
        "gross_exposure_pct": round(st.gross_exposure_pct, 2),
        "max_gross_exposure_pct": paper_engine.max_gross_exposure_of(bot),
        "wallet_unallocated_cash": round(wallet_cash, 4),
        "can_add_capital": can_add,
        "can_return_capital": can_return,
        "final_capital_returned_at": bot.final_capital_returned_at.isoformat() if bot.final_capital_returned_at else None,
        "restrictions": restrictions,
    }


def return_capital_from_bot(
    db: Session,
    owner_id: str,
    *,
    bot_id: str,
    amount: float,
    idempotency_key: str,
    reason: Optional[str] = None,
    market_data: Optional[pd.DataFrame] = None,
) -> Tuple[PaperWalletAccount, Bot, PaperWalletLedgerEntry, bool]:
    """Return eligible idle unreserved bot cash back to the user's paper wallet.

    Never counts unrealised P&L as returnable cash; never forces liquidation of open lots.
    """
    amt_minor = to_minor(amount)
    ikey = (idempotency_key or "").strip()
    if not ikey:
        raise WalletError("idempotency_key is required.", code="missing_idempotency_key", status_code=422)

    bot_peek = db.query(Bot).filter(Bot.id == bot_id, bot_scope_clause(owner_id)).first()
    if bot_peek is None:
        raise WalletError("Bot not found.", code="bot_not_found", status_code=404)
    ccy = normalize_currency(bot_currency_of(bot_peek))

    fp = _fingerprint(EVT_BOT_CAPITAL_RETURN, ccy, amt_minor, bot_id)
    replay = _check_idempotency(db, owner_id, ikey, fp)
    if replay is not None:
        wallet = db.query(PaperWalletAccount).filter(PaperWalletAccount.id == replay.wallet_id).one()
        return wallet, bot_peek, replay, True

    # Lock Wallet FIRST, then Bot SECOND.
    wallet = _lock_or_create_wallet(db, owner_id, ccy)
    bq = db.query(Bot).filter(Bot.id == bot_id, bot_scope_clause(owner_id))
    if _is_postgres(db):
        bq = bq.with_for_update()
    bot = bq.first()
    if bot is None:
        raise WalletError("Bot not found.", code="bot_not_found", status_code=404)

    ls = (bot.lifecycle_state or "active").lower()
    if ls not in ELIGIBLE_RETURN_STATES:
        raise LifecycleStateError(
            f"Cannot return partial capital from a bot in '{ls}' state.",
            details={"lifecycle_state": ls},
        )
    if bot.final_capital_returned_at is not None:
        raise LifecycleStateError("Final capital has already been returned for this bot.")

    st = paper_engine.portfolio_state(db, bot, market_data)
    if st.accounting_warning:
        raise AccountingStateError(
            f"Cannot return capital while bot accounting has an unresolved warning: {st.accounting_warning}"
        )

    ret_float = from_minor(amt_minor)
    if ret_float > st.returnable_cash + 1e-4:
        raise InsufficientFundsError(
            f"Requested return ({ret_float:,.2f} {ccy}) exceeds returnable idle bot cash "
            f"({st.returnable_cash:,.2f} {ccy}). Reserved pending capital ({st.reserved_cash:,.2f} {ccy}) "
            f"and open investments ({st.open_market_value:,.2f} {ccy}) cannot be withdrawn.",
            code="exceeds_returnable_cash",
            details={
                "requested": ret_float,
                "returnable_cash": round(st.returnable_cash, 4),
                "reserved_cash": round(st.reserved_cash, 4),
                "open_market_value": round(st.open_market_value, 4),
            },
        )

    # Check resulting gross exposure disclosure/limit if open positions exist
    new_equity = st.current_equity - ret_float
    resulting_exp_pct = (st.open_market_value / new_equity * 100.0) if new_equity > 1e-6 else (100.0 if st.open_market_value > 0 else 0.0)
    if st.open_positions_count > 0 and new_equity < st.open_market_value - 1e-4:
        raise InsufficientFundsError(
            "Returning this amount would leave bot equity below open position market value.",
            code="exposure_exceeded",
        )

    now = _now_utc()
    _atomic_adjust_wallet_minor(db, wallet, amt_minor)
    if wallet.initialized_at is None:
        wallet.initialized_at = now
        wallet.initialization_source = "legacy_migration_zero"
        if wallet.performance_start_at is None:
            wallet.performance_start_at = now

    bot.currency = ccy
    bot.capital_returned = round(float(bot.capital_returned or 0.0) + ret_float, 4)
    db.flush()

    entry = PaperWalletLedgerEntry(
        id=str(uuid.uuid4()),
        wallet_id=wallet.id,
        user_id=owner_id,
        event_type=EVT_BOT_CAPITAL_RETURN,
        currency=ccy,
        amount_minor=amt_minor,
        wallet_delta_minor=amt_minor,
        bot_delta_minor=-amt_minor,
        source_compartment="bot",
        destination_compartment="wallet",
        bot_id=bot.id,
        effective_at=now,
        idempotency_key=ikey,
        request_fingerprint=fp,
        operation_ref=f"return:{bot.id}:{ikey[:32]}",
        reason=(reason or f"Returned idle capital from bot {bot.name or bot.symbol}").strip()[:280],
        metadata_json=json.dumps({
            "resulting_wallet_cash": from_minor(wallet.unallocated_cash_minor),
            "resulting_gross_exposure_pct": round(resulting_exp_pct, 2),
        }),
    )
    db.add(entry)
    db.flush()
    from app.services import notifications as notif_svc
    notif_svc.emit_capital_event_in_tx(db, user_id=owner_id, bot=bot, ledger_entry=entry, event_type="capital.idle_returned")
    _record_capital_snapshot(db, bot, market_data, now=now)
    db.commit()
    db.refresh(wallet)
    db.refresh(bot)
    db.refresh(entry)
    return wallet, bot, entry, False


def return_final_bot_capital_in_tx(
    db: Session,
    owner_id: str,
    *,
    bot: Bot,
    market_data: Optional[pd.DataFrame] = None,
) -> Optional[PaperWalletLedgerEntry]:
    """Return final settled cash to the paper wallet upon bot closure (strictly idempotent, once-only).

    Caller must have already closed all open positions and cancelled pending entries in the transaction.
    After this runs, ``bot.current_cash == 0`` and ``bot.final_capital_returned_at`` is set, so closed-bot
    equity is never double-counted alongside the returned wallet cash while ``realized_pnl`` stays intact.
    """
    if bot.final_capital_returned_at is not None:
        return None

    ccy = normalize_currency(bot_currency_of(bot))
    ikey = f"bot_final_return:{bot.id}"
    existing = (
        db.query(PaperWalletLedgerEntry)
        .filter(
            PaperWalletLedgerEntry.user_id == owner_id,
            PaperWalletLedgerEntry.idempotency_key == ikey,
        )
        .first()
    )
    if existing is not None:
        bot.final_capital_returned_at = existing.effective_at
        return existing

    # Ensure no open lots or pending entries remain unresolved
    if paper_engine.open_trades(db, bot) or paper_engine.pending_entries(db, bot):
        raise AccountingStateError(
            "Cannot execute final capital return while open positions or pending entries remain unresolved."
        )

    st = paper_engine.portfolio_state(db, bot, market_data)
    now = _now_utc()
    final_cash = max(0.0, st.current_cash)
    if final_cash < 1e-4:
        bot.final_capital_returned_at = now
        return None

    amt_minor = to_minor(final_cash)
    wallet = _lock_or_create_wallet(db, owner_id, ccy)
    _atomic_adjust_wallet_minor(db, wallet, amt_minor)
    if wallet.initialized_at is None:
        wallet.initialized_at = now
        wallet.initialization_source = "legacy_migration_zero"
        if wallet.performance_start_at is None:
            wallet.performance_start_at = now

    ret_float = from_minor(amt_minor)
    bot.currency = ccy
    bot.capital_returned = round(float(bot.capital_returned or 0.0) + ret_float, 4)
    bot.final_capital_returned_at = now

    entry = PaperWalletLedgerEntry(
        id=str(uuid.uuid4()),
        wallet_id=wallet.id,
        user_id=owner_id,
        event_type=EVT_BOT_FINAL_RETURN,
        currency=ccy,
        amount_minor=amt_minor,
        wallet_delta_minor=amt_minor,
        bot_delta_minor=-amt_minor,
        source_compartment="bot",
        destination_compartment="wallet",
        bot_id=bot.id,
        effective_at=now,
        idempotency_key=ikey,
        request_fingerprint=_fingerprint(EVT_BOT_FINAL_RETURN, ccy, amt_minor, bot.id),
        operation_ref=f"close_return:{bot.id}",
        reason=f"Final capital return on closure of bot {bot.name or bot.symbol}",
        metadata_json=json.dumps({
            "lifetime_realized_pnl": round(st.realized_pnl, 4),
            "original_starting_capital": round(st.starting_capital, 4),
            "resulting_wallet_cash": from_minor(wallet.unallocated_cash_minor),
        }),
    )
    db.add(entry)
    db.flush()
    from app.services import notifications as notif_svc
    notif_svc.emit_capital_event_in_tx(db, user_id=owner_id, bot=bot, ledger_entry=entry, event_type="capital.final_returned")
    return entry


def get_account_summary(db: Session, owner_id: str) -> Dict[str, Any]:
    """Authoritative consolidated paper-account financial summary, per currency compartment, with reconciliation."""
    wallets = (
        db.query(PaperWalletAccount)
        .filter(PaperWalletAccount.user_id == owner_id)
        .order_by(PaperWalletAccount.currency.asc())
        .all()
    )
    bots = (
        db.query(Bot)
        .filter(bot_scope_clause(owner_id))
        .order_by(Bot.created_at.desc())
        .all()
    )
    ledger_rows = (
        db.query(PaperWalletLedgerEntry)
        .filter(PaperWalletLedgerEntry.user_id == owner_id)
        .all()
    )

    # Index ledger sums by wallet_id and bot_id for live read-only reconciliation
    entry_by_id = {e.id: e for e in ledger_rows}
    wallet_ledger_sum: Dict[str, int] = {}
    ext_contrib_by_ccy: Dict[str, int] = {}
    bot_ledger_sum: Dict[str, int] = {}
    for e in ledger_rows:
        wallet_ledger_sum[e.wallet_id] = wallet_ledger_sum.get(e.wallet_id, 0) + int(e.wallet_delta_minor)
        is_ext = e.event_type in EXTERNAL_FLOW_EVENTS or (
            e.event_type == EVT_COMPENSATION_REVERSAL
            and e.corrects_entry_id in entry_by_id
            and entry_by_id[e.corrects_entry_id].event_type in EXTERNAL_FLOW_EVENTS
        )
        if is_ext:
            ext_contrib_by_ccy[e.currency] = ext_contrib_by_ccy.get(e.currency, 0) + int(e.wallet_delta_minor)
        if e.bot_id:
            bot_ledger_sum[e.bot_id] = bot_ledger_sum.get(e.bot_id, 0) + int(e.bot_delta_minor)

    wallets_by_ccy: Dict[str, PaperWalletAccount] = {w.currency: w for w in wallets}
    all_ccys = sorted(
        set(wallets_by_ccy.keys())
        | {bot_currency_of(b) for b in bots}
        | ({DEFAULT_WALLET_CURRENCY} if not wallets_by_ccy and not bots else set())
    )

    # Latest equity snapshot per bot (avoid live network fetches on summary read!)
    bot_ids = [b.id for b in bots]
    latest_snap_by_bot: Dict[str, BotEquitySnapshot] = {}
    if bot_ids:
        snap_rows = (
            db.query(BotEquitySnapshot)
            .filter(BotEquitySnapshot.bot_id.in_(bot_ids))
            .order_by(BotEquitySnapshot.as_of.desc(), BotEquitySnapshot.id.desc())
            .all()
        )
        for s in snap_rows:
            if s.bot_id not in latest_snap_by_bot:
                latest_snap_by_bot[s.bot_id] = s

    bot_allocations: List[Dict[str, Any]] = []
    compartments: List[Dict[str, Any]] = []
    reconciliation_discrepancies: List[str] = []

    for ccy in all_ccys:
        w = wallets_by_ccy.get(ccy)
        unallocated_minor = int(w.unallocated_cash_minor) if w else 0
        unallocated = from_minor(unallocated_minor)

        if w is not None:
            reconstructed = wallet_ledger_sum.get(w.id, 0)
            if abs(reconstructed - unallocated_minor) > 0:
                reconciliation_discrepancies.append(
                    f"{ccy} wallet persisted balance ({from_minor(unallocated_minor):,.4f}) differs from "
                    f"reconstructed ledger balance ({from_minor(reconstructed):,.4f})."
                )

        ccy_bots = [b for b in bots if bot_currency_of(b) == ccy]
        legacy_pre_d4_bots = [b for b in ccy_bots if getattr(b, "funding_source", None) != "paper_wallet"]

        active_bot_equity = 0.0
        allocated_bot_capital = 0.0
        bot_held_cash = 0.0
        reserved_bot_cash = 0.0
        invested_mv = 0.0
        lifetime_realized = 0.0
        unrealized_total = 0.0
        total_commissions = 0.0
        valuation_stale_count = 0

        for b in ccy_bots:
            ls = (b.lifecycle_state or "active").lower()
            is_closed_returned = (ls in ("closed", "archived")) and (b.final_capital_returned_at is not None)
            snap = latest_snap_by_bot.get(b.id)

            # Use authoritative D3 portfolio_state (passing empty bars when using persisted snapshot for open MV)
            st = paper_engine.portfolio_state(db, b, None)
            realized = st.realized_pnl
            lifetime_realized += realized
            total_commissions += st.total_commissions

            # Use latest persisted mark-to-market open value when bot has open lots and snapshot is available
            if st.open_positions_count > 0 and snap is not None and snap.open_market_value is not None:
                open_mv = float(snap.open_market_value)
                unreal = open_mv - st.invested_cost_open
                cur_eq = st.current_cash + open_mv
                stale = False
            else:
                open_mv = st.open_market_value
                unreal = st.unrealized_pnl
                cur_eq = st.current_equity
                stale = st.valuation_stale

            if stale and ls in ("active", "paused"):
                valuation_stale_count += 1

            # Closed/archived bots whose final cash has already returned hold 0 current economic equity
            if is_closed_returned:
                owned_eq = 0.0
                owned_cash = 0.0
                owned_reserved = 0.0
                owned_mv = 0.0
                owned_unreal = 0.0
                owned_net_contrib = 0.0
            else:
                owned_eq = max(0.0, cur_eq) if ls in ("closed", "archived") else cur_eq
                owned_cash = st.current_cash
                owned_reserved = st.reserved_cash
                owned_mv = open_mv
                owned_unreal = unreal
                owned_net_contrib = max(0.0, st.net_contributed_capital)

            active_bot_equity += owned_eq
            allocated_bot_capital += owned_net_contrib
            bot_held_cash += owned_cash
            reserved_bot_cash += owned_reserved
            invested_mv += owned_mv
            unrealized_total += owned_unreal

            # Reconcile wallet-funded bot capital flows against ledger
            if getattr(b, "funding_source", None) == "paper_wallet":
                expected_bot_minor = bot_ledger_sum.get(b.id, 0)
                persisted_bot_minor = int(
                    (Decimal(str(st.net_contributed_capital)).quantize(MINOR_QUANT, rounding=ROUND_HALF_UP))
                    * MINOR_SCALE
                )
                if abs(expected_bot_minor - persisted_bot_minor) > RECONCILIATION_TOLERANCE_MINOR:
                    reconciliation_discrepancies.append(
                        f"Bot '{b.name or b.symbol}' persisted net contributions ({st.net_contributed_capital:,.4f}) "
                        f"differ from ledger ({from_minor(expected_bot_minor):,.4f})."
                    )

            bot_allocations.append({
                "bot_id": b.id,
                "bot_name": b.name or b.symbol,
                "symbol": b.symbol,
                "currency": ccy,
                "lifecycle_state": ls,
                "funding_source": getattr(b, "funding_source", None) or "legacy_pre_d4",
                "original_starting_capital": round(st.starting_capital, 4),
                "additional_capital_contributed": round(st.additional_capital_contributed, 4),
                "capital_returned": round(st.capital_returned, 4),
                "net_contributed_capital": round(st.net_contributed_capital, 4),
                "current_equity": round(owned_eq, 4),
                "current_cash": round(owned_cash, 4),
                "available_cash": round(max(0.0, owned_cash - owned_reserved), 4),
                "reserved_cash": round(owned_reserved, 4),
                "returnable_cash": round(0.0 if is_closed_returned else st.returnable_cash, 4),
                "open_market_value": round(owned_mv, 4),
                "gross_exposure_pct": round((owned_mv / owned_eq * 100.0) if owned_eq > 1e-6 else 0.0, 2),
                "realized_pnl": round(realized, 4),
                "unrealized_pnl": round(owned_unreal, 4),
                "open_positions_count": st.open_positions_count,
                "pending_entries_count": st.pending_entries_count,
                "final_capital_returned_at": b.final_capital_returned_at.isoformat() if b.final_capital_returned_at else None,
                "valuation_stale": stale,
            })

        # Consolidated accounting identity: Account equity = Unallocated wallet cash + Sum(current bot equity)
        account_equity = unallocated + active_bot_equity
        net_external_contributions = from_minor(ext_contrib_by_ccy.get(ccy, 0))
        legacy_bot_opening_capital = sum(
            float(b.starting_capital or 0.0) for b in legacy_pre_d4_bots
        )
        # Net investment P&L = lifetime realised + current unrealised (exact even when legacy pre-D4 bots exist!)
        net_trading_pnl = lifetime_realized + unrealized_total
        # Check accounting identity when no legacy pre-D4 bots are mixed in
        if not legacy_pre_d4_bots:
            implied_pnl = account_equity - net_external_contributions
            if abs(implied_pnl - net_trading_pnl) > 0.05:
                reconciliation_discrepancies.append(
                    f"{ccy} equity identity check: (account_equity - net_external_contributions = {implied_pnl:,.2f}) "
                    f"differs from (realised + unrealised = {net_trading_pnl:,.2f})."
                )

        has_legacy = len(legacy_pre_d4_bots) > 0
        initialized = bool(w and w.initialized_at is not None)
        compartments.append({
            "currency": ccy,
            "initialized": initialized,
            "initialization_source": w.initialization_source if w else ("legacy_migration_zero" if has_legacy else None),
            "initialized_at": w.initialized_at.isoformat() if (w and w.initialized_at) else None,
            "performance_start_at": w.performance_start_at.isoformat() if (w and w.performance_start_at) else None,
            "unallocated_cash": round(unallocated, 4),
            "allocated_bot_capital": round(allocated_bot_capital, 4),
            "bot_held_cash": round(bot_held_cash, 4),
            "bot_idle_cash": round(max(0.0, bot_held_cash - reserved_bot_cash), 4),
            "reserved_bot_cash": round(reserved_bot_cash, 4),
            "invested_market_value": round(invested_mv, 4),
            "active_bots_equity": round(active_bot_equity, 4),
            "account_equity": round(account_equity, 4),
            "net_external_contributions": round(net_external_contributions, 4),
            "legacy_pre_d4_bot_capital": round(legacy_bot_opening_capital, 4),
            "legacy_pre_d4_bot_count": len(legacy_pre_d4_bots),
            "realized_pnl": round(lifetime_realized, 4),
            "unrealized_pnl": round(unrealized_total, 4),
            "net_trading_pnl": round(net_trading_pnl, 4),
            "total_commissions": round(total_commissions, 4),
            "bot_count": len(ccy_bots),
            "active_bot_count": sum(1 for b in ccy_bots if (b.lifecycle_state or "active") == "active"),
            "valuation_stale_count": valuation_stale_count,
        })

    multi_currency = len(compartments) > 1
    primary = next((c for c in compartments if c["currency"] == DEFAULT_WALLET_CURRENCY), compartments[0] if compartments else None)

    return {
        "virtual_funds_only": True,
        "disclosure": (
            "Simulated paper-trading wallet only. Virtual funds have no real monetary value, "
            "cannot be deposited from or withdrawn to a bank account, and are independent of Convolve billing."
        ),
        "primary_currency": primary["currency"] if primary else DEFAULT_WALLET_CURRENCY,
        "multi_currency": multi_currency,
        "multi_currency_note": (
            "Multiple currency compartments are present. Per-currency subtotals are shown separately "
            "to prevent adding incompatible currencies without authoritative FX conversion."
            if multi_currency
            else None
        ),
        "compartments": compartments,
        "bots": bot_allocations,
        "reconciliation": {
            "reconciled": len(reconciliation_discrepancies) == 0,
            "discrepancies": reconciliation_discrepancies,
            "checked_at": _now_utc().isoformat(),
        },
    }


def list_ledger(
    db: Session,
    owner_id: str,
    *,
    currency: Optional[str] = None,
    bot_id: Optional[str] = None,
    event_type: Optional[str] = None,
    limit: int = 50,
    offset: int = 0,
) -> Dict[str, Any]:
    """Return paginated, account-scoped append-only ledger history."""
    q = db.query(PaperWalletLedgerEntry).filter(PaperWalletLedgerEntry.user_id == owner_id)
    if currency:
        q = q.filter(PaperWalletLedgerEntry.currency == currency.strip().upper())
    if bot_id:
        q = q.filter(PaperWalletLedgerEntry.bot_id == bot_id)
    if event_type:
        q = q.filter(PaperWalletLedgerEntry.event_type == event_type.strip())

    total = int(q.count())
    lim = max(1, min(int(limit), 200))
    off = max(0, int(offset))
    rows = (
        q.order_by(PaperWalletLedgerEntry.effective_at.desc(), PaperWalletLedgerEntry.processed_at.desc())
        .offset(off)
        .limit(lim)
        .all()
    )
    bot_ids = list({r.bot_id for r in rows if r.bot_id})
    bot_names: Dict[str, str] = {}
    if bot_ids:
        for bid, nm, sym in db.query(Bot.id, Bot.name, Bot.symbol).filter(Bot.id.in_(bot_ids)):
            bot_names[bid] = nm or sym

    return {
        "total": total,
        "limit": lim,
        "offset": off,
        "entries": [_serialize_entry(r, bot_names) for r in rows],
    }
