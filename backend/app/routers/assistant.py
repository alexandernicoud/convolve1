"""A1-A2 — Authenticated AI Research Assistant REST & SSE Streaming API.

All routes enforce authenticated user ownership via ``bot_scope_owner_id``.
Cross-account artifact references are rejected with HTTP 403 BEFORE quota reservation
or external AI provider dispatch.
"""

from __future__ import annotations

import asyncio
import json
import uuid
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.orm import Session

from app import config
from app.db import SessionLocal, get_db
from app.models import AssistantConversation, AssistantMessage
from app.ownership import bot_scope_owner_id
from app.services import assistant as assistant_svc
from app.services.assistant_context import (
    CONTEXT_SCHEMA_VERSION,
    ContextAccessError,
    resolve_assistant_context,
)

router = APIRouter(prefix="/api/assistant", tags=["assistant"])


class AssistantContextIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    schema_version: str = CONTEXT_SCHEMA_VERSION
    route: Optional[str] = None
    tool: Optional[str] = None
    page: Optional[str] = None
    label: Optional[str] = None
    experiment_id: Optional[str] = None
    dataset_id: Optional[str] = None
    model_id: Optional[str] = None
    training_run_id: Optional[str] = None
    compare_run_id: Optional[str] = None
    parent_run_id: Optional[str] = None
    backtest_run_id: Optional[str] = None
    analysis_run_id: Optional[str] = None
    optimizer_run_id: Optional[str] = None
    bot_id: Optional[str] = None
    currency: Optional[str] = None
    reporting_period: Optional[str] = None
    config_draft: Optional[Dict[str, Any]] = None


class ChatStreamRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    conversation_id: Optional[str] = None
    message: str = Field(..., min_length=1, max_length=4000)
    context: Optional[AssistantContextIn] = None
    attach_context: bool = True


def _sse(event: str, payload: Dict[str, Any]) -> str:
    return f"event: {event}\ndata: {json.dumps(payload, ensure_ascii=False)}\n\n"


@router.get("/status")
def get_status(
    db: Session = Depends(get_db),
    owner_id: str = Depends(bot_scope_owner_id),
):
    return assistant_svc.get_assistant_status(db, owner_id)


@router.post("/disclosure/accept")
def accept_disclosure(
    db: Session = Depends(get_db),
    owner_id: str = Depends(bot_scope_owner_id),
):
    ts = assistant_svc.accept_disclosure(db, owner_id)
    return {"accepted": True, "accepted_at": ts}


@router.get("/conversations")
def list_conversations(
    limit: int = Query(default=30, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    db: Session = Depends(get_db),
    owner_id: str = Depends(bot_scope_owner_id),
):
    return assistant_svc.list_conversations(db, owner_id, limit=limit, offset=offset)


@router.get("/conversations/{conversation_id}")
def get_conversation(
    conversation_id: str,
    db: Session = Depends(get_db),
    owner_id: str = Depends(bot_scope_owner_id),
):
    detail = assistant_svc.get_conversation_detail(db, owner_id, conversation_id)
    if detail is None:
        raise HTTPException(status_code=404, detail="Conversation not found")
    return detail


@router.delete("/conversations/{conversation_id}")
def delete_conversation(
    conversation_id: str,
    db: Session = Depends(get_db),
    owner_id: str = Depends(bot_scope_owner_id),
):
    if not assistant_svc.delete_conversation(db, owner_id, conversation_id):
        raise HTTPException(status_code=404, detail="Conversation not found")
    return {"deleted": True, "id": conversation_id}


@router.post("/chat/stream")
async def stream_chat(
    body: ChatStreamRequest,
    request: Request,
    db: Session = Depends(get_db),
    owner_id: str = Depends(bot_scope_owner_id),
):
    clean_message = body.message.strip()
    if not clean_message:
        raise HTTPException(status_code=422, detail="Message cannot be empty.")
    if len(clean_message) > config.ASSISTANT_MAX_MESSAGE_CHARS:
        raise HTTPException(
            status_code=422,
            detail=f"Message exceeds maximum length of {config.ASSISTANT_MAX_MESSAGE_CHARS} characters.",
        )

    # 1. Enforce first-use external AI processing disclosure
    if assistant_svc.get_disclosure_accepted_at(db, owner_id) is None:
        raise HTTPException(
            status_code=403,
            detail={"code": "disclosure_required", "message": "Please acknowledge the AI assistant disclosure before sending a message."},
        )

    # 2. Validate ownership of EVERY referenced research artifact BEFORE quota or provider calls (Scenario D)
    raw_ctx = body.context.model_dump(exclude_none=True) if (body.attach_context and body.context is not None) else None
    try:
        resolved = resolve_assistant_context(db, owner_id, raw_ctx)
    except ContextAccessError as exc:
        raise HTTPException(
            status_code=403,
            detail={"code": "context_access_denied", "message": str(exc)},
        ) from exc

    # 3. Validate existing conversation ownership if continuing a conversation
    prior_messages: List[AssistantMessage] = []
    conv: Optional[AssistantConversation] = None
    if body.conversation_id:
        conv = (
            db.query(AssistantConversation)
            .filter(
                AssistantConversation.id == str(body.conversation_id),
                AssistantConversation.user_id == str(owner_id),
            )
            .first()
        )
        if conv is None:
            raise HTTPException(status_code=404, detail="Conversation not found")
        prior_messages = (
            db.query(AssistantMessage)
            .filter(AssistantMessage.conversation_id == conv.id, AssistantMessage.user_id == str(owner_id))
            .order_by(AssistantMessage.created_at.asc())
            .all()
        )

    # 4. Assemble prompt & bounded history to estimate input tokens
    instructions, input_messages, est_input_tokens = assistant_svc.build_prompt_inputs(
        question=clean_message,
        resolved_context=resolved,
        prior_messages=prior_messages,
    )

    # 5. Atomic server-authoritative admission, concurrency & quota reservation (Scenarios E & F)
    admission = assistant_svc.reserve_usage_slot(
        db,
        user_id=owner_id,
        conversation_id=conv.id if conv else None,
        estimated_input_tokens=est_input_tokens,
    )
    if not admission.ok or not admission.reservation_id:
        raise HTTPException(
            status_code=admission.http_status,
            detail={"code": admission.error_code, "message": admission.error_message},
        )

    # 6. Persist conversation + user message + placeholder assistant message in a short committed TX
    now = assistant_svc._now_utc()
    if conv is None:
        conv = AssistantConversation(
            id=str(uuid.uuid4()),
            user_id=str(owner_id),
            title=assistant_svc.derive_conversation_title(clean_message),
            initial_route=resolved.provenance.get("route"),
            last_context_label=resolved.label,
        )
        db.add(conv)
        db.flush()
    else:
        conv.last_context_label = resolved.label
        conv.updated_at = now

    ctx_json = json.dumps(resolved.provenance, ensure_ascii=False)
    user_msg = AssistantMessage(
        id=str(uuid.uuid4()),
        conversation_id=conv.id,
        user_id=str(owner_id),
        role="user",
        content=clean_message,
        status="completed",
        context_ref_json=ctx_json,
    )
    asst_msg = AssistantMessage(
        id=str(uuid.uuid4()),
        conversation_id=conv.id,
        user_id=str(owner_id),
        role="assistant",
        content="",
        status="streaming",
        context_ref_json=ctx_json,
        nav_links_json=json.dumps(resolved.nav_links, ensure_ascii=False) if resolved.nav_links else None,
        provider_name=config.ASSISTANT_PROVIDER,
        model_name=config.ASSISTANT_MODEL,
    )
    db.add(user_msg)
    db.add(asst_msg)
    db.commit()

    conv_id = conv.id
    conv_title = conv.title
    user_msg_id = user_msg.id
    asst_msg_id = asst_msg.id
    reservation_id = admission.reservation_id
    nav_links = resolved.nav_links
    context_label = resolved.label
    provider = assistant_svc.resolve_provider()

    async def event_generator():
        chunks: List[str] = []
        final_status = "interrupted"
        final_error_code: Optional[str] = None
        actual_in: Optional[int] = None
        actual_out: Optional[int] = None
        usage_state = "uncertain"

        yield _sse("meta", {
            "conversation_id": conv_id,
            "conversation_title": conv_title,
            "user_message_id": user_msg_id,
            "assistant_message_id": asst_msg_id,
            "context_label": context_label,
            "nav_links": nav_links,
        })

        try:
            async for chunk in provider.stream_response(
                instructions=instructions,
                input_messages=input_messages,
                max_output_tokens=config.ASSISTANT_MAX_OUTPUT_TOKENS,
                timeout_seconds=config.ASSISTANT_REQUEST_TIMEOUT_SECONDS,
                resolved_context=resolved,
            ):
                if await request.is_disconnected():
                    final_status = "cancelled"
                    usage_state = "cancelled"
                    break

                if chunk.kind == "delta" and chunk.text:
                    chunks.append(chunk.text)
                    yield _sse("delta", {"text": chunk.text})
                elif chunk.kind == "completed":
                    final_status = "completed"
                    usage_state = "completed"
                    actual_in = chunk.input_tokens
                    actual_out = chunk.output_tokens
                    yield _sse("done", {
                        "conversation_id": conv_id,
                        "assistant_message_id": asst_msg_id,
                        "status": "completed",
                        "nav_links": nav_links,
                    })
                    break
                elif chunk.kind == "incomplete":
                    final_status = "interrupted"
                    final_error_code = chunk.error_code
                    usage_state = "uncertain"
                    actual_in = chunk.input_tokens
                    actual_out = chunk.output_tokens
                    yield _sse("error", {
                        "code": chunk.error_code or "response_incomplete",
                        "message": chunk.error_message or "Response was interrupted before completion.",
                        "partial": bool(chunks),
                    })
                    break
                elif chunk.kind == "error":
                    final_status = "error" if not chunks else "interrupted"
                    final_error_code = chunk.error_code
                    usage_state = "timeout" if chunk.error_code == "provider_timeout" else "failed"
                    yield _sse("error", {
                        "code": chunk.error_code or "provider_error",
                        "message": chunk.error_message or "The assistant could not complete this response.",
                        "partial": bool(chunks),
                    })
                    break
        except asyncio.CancelledError:
            final_status = "cancelled"
            usage_state = "cancelled"
        except Exception:
            final_status = "error" if not chunks else "interrupted"
            final_error_code = "internal_stream_error"
            usage_state = "failed"
            yield _sse("error", {
                "code": "internal_stream_error",
                "message": "The assistant stream was interrupted.",
                "partial": bool(chunks),
            })
        finally:
            # Persist finalized assistant message & reconcile usage reservation in a fresh short session
            text_final = "".join(chunks)
            settle_db = SessionLocal()
            try:
                msg_row = settle_db.get(AssistantMessage, asst_msg_id)
                if msg_row is not None:
                    msg_row.content = text_final
                    msg_row.status = final_status
                    msg_row.input_tokens = actual_in
                    msg_row.output_tokens = actual_out
                    msg_row.error_code = final_error_code
                conv_row = settle_db.get(AssistantConversation, conv_id)
                if conv_row is not None:
                    conv_row.updated_at = assistant_svc._now_utc()
                settle_db.commit()
                assistant_svc.settle_usage_reservation(
                    settle_db,
                    reservation_id=reservation_id,
                    state=usage_state,
                    message_id=asst_msg_id,
                    actual_input_tokens=actual_in,
                    actual_output_tokens=actual_out,
                    partial_output_chars=len(text_final),
                )
            finally:
                settle_db.close()

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache, no-transform",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )
