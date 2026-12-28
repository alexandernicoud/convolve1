"""Authoritative server-side paper-trading wallet API (D4).

All endpoints are strictly scoped to the authenticated user via ``bot_scope_owner_id``.
Virtual paper funds only — completely independent of Stripe billing and credits.
"""

from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.db import get_db
from app.models import Bot
from app.ownership import bot_scope_clause, bot_scope_owner_id
from app.services import paper_wallet
from app.services.bot_execution import load_completed_bars
from datetime import datetime, timezone

router = APIRouter(prefix="/api/paper-wallet", tags=["paper-wallet"])


class WalletFundingRequest(BaseModel):
    currency: str = Field(default="USD", min_length=3, max_length=8)
    amount: float = Field(..., gt=0)
    idempotency_key: str = Field(..., min_length=4, max_length=160)
    reason: Optional[str] = Field(default=None, max_length=280)


class BotCapitalTransferRequest(BaseModel):
    amount: float = Field(..., gt=0)
    idempotency_key: str = Field(..., min_length=4, max_length=160)
    reason: Optional[str] = Field(default=None, max_length=280)


def _raise_wallet_http(exc: paper_wallet.WalletError) -> None:
    raise HTTPException(
        status_code=exc.status_code,
        detail={
            "code": exc.code,
            "message": exc.message,
            **exc.details,
        },
    )


@router.get("/summary")
def get_wallet_summary(
    db: Session = Depends(get_db),
    owner_id: str = Depends(bot_scope_owner_id),
):
    """Authoritative consolidated paper-account summary, per-currency compartments & ledger reconciliation."""
    return paper_wallet.get_account_summary(db, owner_id)


@router.get("/ledger")
def get_wallet_ledger(
    currency: Optional[str] = Query(default=None),
    bot_id: Optional[str] = Query(default=None),
    event_type: Optional[str] = Query(default=None),
    limit: int = Query(default=40, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    db: Session = Depends(get_db),
    owner_id: str = Depends(bot_scope_owner_id),
):
    """Paginated append-only ledger history for the authenticated account."""
    return paper_wallet.list_ledger(
        db,
        owner_id,
        currency=currency,
        bot_id=bot_id,
        event_type=event_type,
        limit=limit,
        offset=offset,
    )


@router.get("/bots/{bot_id}/transferable")
def get_bot_transferable(
    bot_id: str,
    db: Session = Depends(get_db),
    owner_id: str = Depends(bot_scope_owner_id),
):
    """Authoritative preview of returnable idle cash and transfer constraints for a bot."""
    bot = db.query(Bot).filter(Bot.id == bot_id, bot_scope_clause(owner_id)).first()
    if bot is None:
        raise HTTPException(status_code=404, detail="Bot not found")
    market_data = None
    try:
        market_data = load_completed_bars(db, bot, datetime.now(timezone.utc))
    except Exception:
        market_data = None
    return paper_wallet.get_bot_transferable_state(db, owner_id, bot, market_data=market_data)


@router.post("/fund")
def post_fund_wallet(
    body: WalletFundingRequest,
    db: Session = Depends(get_db),
    owner_id: str = Depends(bot_scope_owner_id),
):
    """Explicitly initialize or add virtual paper funds to the user's wallet compartment."""
    try:
        wallet, entry, replayed = paper_wallet.fund_wallet(
            db,
            owner_id,
            currency=body.currency,
            amount=body.amount,
            idempotency_key=body.idempotency_key,
            reason=body.reason,
        )
    except paper_wallet.WalletError as exc:
        _raise_wallet_http(exc)
    return {
        "replayed": replayed,
        "currency": wallet.currency,
        "unallocated_cash": paper_wallet.from_minor(wallet.unallocated_cash_minor),
        "entry": paper_wallet._serialize_entry(entry),
        "summary": paper_wallet.get_account_summary(db, owner_id),
    }


@router.post("/withdraw")
def post_withdraw_wallet(
    body: WalletFundingRequest,
    db: Session = Depends(get_db),
    owner_id: str = Depends(bot_scope_owner_id),
):
    """Remove eligible unallocated virtual paper funds from the wallet (never touches bots)."""
    try:
        wallet, entry, replayed = paper_wallet.withdraw_wallet(
            db,
            owner_id,
            currency=body.currency,
            amount=body.amount,
            idempotency_key=body.idempotency_key,
            reason=body.reason,
        )
    except paper_wallet.WalletError as exc:
        _raise_wallet_http(exc)
    return {
        "replayed": replayed,
        "currency": wallet.currency,
        "unallocated_cash": paper_wallet.from_minor(wallet.unallocated_cash_minor),
        "entry": paper_wallet._serialize_entry(entry),
        "summary": paper_wallet.get_account_summary(db, owner_id),
    }


@router.post("/bots/{bot_id}/add-capital")
def post_add_bot_capital(
    bot_id: str,
    body: BotCapitalTransferRequest,
    db: Session = Depends(get_db),
    owner_id: str = Depends(bot_scope_owner_id),
):
    """Allocate additional unallocated wallet cash into an existing active or paused bot."""
    bot = db.query(Bot).filter(Bot.id == bot_id, bot_scope_clause(owner_id)).first()
    if bot is None:
        raise HTTPException(status_code=404, detail="Bot not found")
    market_data = None
    try:
        market_data = load_completed_bars(db, bot, datetime.now(timezone.utc))
    except Exception:
        market_data = None
    try:
        wallet, updated_bot, entry, replayed = paper_wallet.add_capital_to_bot(
            db,
            owner_id,
            bot_id=bot_id,
            amount=body.amount,
            idempotency_key=body.idempotency_key,
            reason=body.reason,
            market_data=market_data,
        )
    except paper_wallet.WalletError as exc:
        _raise_wallet_http(exc)
    return {
        "replayed": replayed,
        "currency": wallet.currency,
        "unallocated_cash": paper_wallet.from_minor(wallet.unallocated_cash_minor),
        "entry": paper_wallet._serialize_entry(entry, {updated_bot.id: updated_bot.name or updated_bot.symbol}),
        "transferable": paper_wallet.get_bot_transferable_state(db, owner_id, updated_bot, market_data=market_data),
        "summary": paper_wallet.get_account_summary(db, owner_id),
    }


@router.post("/bots/{bot_id}/return-capital")
def post_return_bot_capital(
    bot_id: str,
    body: BotCapitalTransferRequest,
    db: Session = Depends(get_db),
    owner_id: str = Depends(bot_scope_owner_id),
):
    """Return eligible idle unreserved bot cash back to the user's paper wallet."""
    bot = db.query(Bot).filter(Bot.id == bot_id, bot_scope_clause(owner_id)).first()
    if bot is None:
        raise HTTPException(status_code=404, detail="Bot not found")
    market_data = None
    try:
        market_data = load_completed_bars(db, bot, datetime.now(timezone.utc))
    except Exception:
        market_data = None
    try:
        wallet, updated_bot, entry, replayed = paper_wallet.return_capital_from_bot(
            db,
            owner_id,
            bot_id=bot_id,
            amount=body.amount,
            idempotency_key=body.idempotency_key,
            reason=body.reason,
            market_data=market_data,
        )
    except paper_wallet.WalletError as exc:
        _raise_wallet_http(exc)
    return {
        "replayed": replayed,
        "currency": wallet.currency,
        "unallocated_cash": paper_wallet.from_minor(wallet.unallocated_cash_minor),
        "entry": paper_wallet._serialize_entry(entry, {updated_bot.id: updated_bot.name or updated_bot.symbol}),
        "transferable": paper_wallet.get_bot_transferable_state(db, owner_id, updated_bot, market_data=market_data),
        "summary": paper_wallet.get_account_summary(db, owner_id),
    }
