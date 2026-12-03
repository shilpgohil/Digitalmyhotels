from __future__ import annotations

from datetime import datetime
from typing import Any
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field


class ORMModel(BaseModel):
    model_config = ConfigDict(from_attributes=True)


class PageContextIn(BaseModel):
    route: str | None = Field(default=None, max_length=200)
    booking_id: UUID | None = None
    room_id: UUID | None = None
    guest_id: UUID | None = None


class AssistantStreamRequest(BaseModel):
    thread_id: UUID | None = None
    message: str = Field(min_length=1, max_length=2000)
    page_context: PageContextIn | None = None


class AssistantThreadOut(ORMModel):
    id: UUID
    title: str
    entity_memory_json: dict[str, Any] = Field(default_factory=dict)
    last_message_at: datetime
    created_at: datetime


class AssistantThreadListOut(BaseModel):
    items: list[AssistantThreadOut]
    total: int


class AssistantMessageOut(ORMModel):
    id: UUID
    role: str
    content: str
    cards_json: list[dict[str, Any]] | None = None
    trace_json: list[dict[str, Any]] | None = None
    suggestions_json: list[str] | None = None
    created_at: datetime


class AssistantThreadDetailOut(BaseModel):
    thread: AssistantThreadOut
    messages: list[AssistantMessageOut]
