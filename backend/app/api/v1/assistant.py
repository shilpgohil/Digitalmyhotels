"""Partner Hotel Owner Read-Only Concierge AI router."""

from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, Depends, Query, Request, Response
from fastapi.responses import StreamingResponse
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import require_permissions
from app.core.errors import ForbiddenError
from app.core.permissions import Permission, RoleCode
from app.core.rate_limit import check_assistant_rate
from app.core.tenant import TenantContext
from app.db.session import get_db
from app.schemas.assistant import (
    AssistantMessageOut,
    AssistantStreamRequest,
    AssistantThreadDetailOut,
    AssistantThreadListOut,
    AssistantThreadOut,
)
from app.services.assistant import memory, orchestrator

router = APIRouter(prefix="/assistant", tags=["assistant"])


def _require_hotel_owner(
    tenant: TenantContext = Depends(require_permissions(Permission.ASSISTANT_USE)),
) -> TenantContext:
    """Strictly limit assistant access to the Partner Hotel Owner role only."""
    if tenant.is_super_admin or tenant.role != RoleCode.OWNER:
        raise ForbiddenError(
            "DMH Intelligence is restricted to the Hotel Owner.",
            code="owner_only",
        )
    return tenant


@router.get("/threads", response_model=AssistantThreadListOut)
async def list_threads(
    limit: int = Query(default=30, ge=1, le=50),
    offset: int = Query(default=0, ge=0),
    tenant: TenantContext = Depends(_require_hotel_owner),
    db: AsyncSession = Depends(get_db),
) -> AssistantThreadListOut:
    items, total = await memory.list_threads(db, tenant, limit=limit, offset=offset)
    return AssistantThreadListOut(
        items=[AssistantThreadOut.model_validate(t) for t in items],
        total=total,
    )


@router.get("/threads/{thread_id}", response_model=AssistantThreadDetailOut)
async def get_thread(
    thread_id: UUID,
    tenant: TenantContext = Depends(_require_hotel_owner),
    db: AsyncSession = Depends(get_db),
) -> AssistantThreadDetailOut:
    thread, messages = await memory.get_thread_detail(db, tenant, thread_id)
    return AssistantThreadDetailOut(
        thread=AssistantThreadOut.model_validate(thread),
        messages=[AssistantMessageOut.model_validate(m) for m in messages],
    )


@router.delete("/threads/{thread_id}", status_code=204)
async def delete_thread(
    thread_id: UUID,
    tenant: TenantContext = Depends(_require_hotel_owner),
    db: AsyncSession = Depends(get_db),
) -> Response:
    await memory.delete_thread(db, tenant, thread_id)
    return Response(status_code=204)


@router.post("/stream")
async def stream_chat(
    body: AssistantStreamRequest,
    request: Request,
    tenant: TenantContext = Depends(_require_hotel_owner),
    db: AsyncSession = Depends(get_db),
) -> StreamingResponse:
    check_assistant_rate(str(tenant.user_id))
    return StreamingResponse(
        orchestrator.stream_assistant_turn(
            db,
            tenant,
            body,
            is_disconnected=request.is_disconnected,
        ),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache, no-transform",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )
