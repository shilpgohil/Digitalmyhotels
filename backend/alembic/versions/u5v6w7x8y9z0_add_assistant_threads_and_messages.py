"""Add assistant_threads and assistant_messages tables.

Revision ID: u5v6w7x8y9z0
Revises: t4u5v6w7x8y9
Create Date: 2026-12-03
"""

from alembic import op

revision = "u5v6w7x8y9z0"
down_revision = "t4u5v6w7x8y9"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS assistant_threads (
            id UUID PRIMARY KEY,
            hotel_id UUID NOT NULL REFERENCES hotels(id) ON DELETE CASCADE,
            user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            title VARCHAR(160) NOT NULL DEFAULT 'New conversation',
            entity_memory_json JSONB NOT NULL DEFAULT '{}'::jsonb,
            last_message_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
        )
        """
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS ix_assistant_threads_hotel_id ON assistant_threads (hotel_id)"
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS ix_assistant_threads_user_id ON assistant_threads (user_id)"
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS ix_assistant_threads_hotel_user_recent "
        "ON assistant_threads (hotel_id, user_id, last_message_at)"
    )

    op.execute(
        """
        CREATE TABLE IF NOT EXISTS assistant_messages (
            id UUID PRIMARY KEY,
            thread_id UUID NOT NULL REFERENCES assistant_threads(id) ON DELETE CASCADE,
            hotel_id UUID NOT NULL REFERENCES hotels(id) ON DELETE CASCADE,
            role VARCHAR(16) NOT NULL,
            content TEXT NOT NULL DEFAULT '',
            cards_json JSONB,
            trace_json JSONB,
            suggestions_json JSONB,
            page_context_json JSONB,
            tokens_used INTEGER NOT NULL DEFAULT 0,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            CONSTRAINT ck_assistant_messages_assistant_message_role
                CHECK (role IN ('user', 'assistant'))
        )
        """
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS ix_assistant_messages_thread_id ON assistant_messages (thread_id)"
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS ix_assistant_messages_hotel_id ON assistant_messages (hotel_id)"
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS ix_assistant_messages_thread_created "
        "ON assistant_messages (thread_id, created_at)"
    )


def downgrade() -> None:
    op.execute("DROP TABLE IF EXISTS assistant_messages")
    op.execute("DROP TABLE IF EXISTS assistant_threads")
