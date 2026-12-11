"""Add subscription_plan_hotel_visibility table for per-hotel plan show/hide.

Revision ID: v6w7x8y9z0a1
Revises: u5v6w7x8y9z0
Create Date: 2026-12-11
"""

from alembic import op

revision = "v6w7x8y9z0a1"
down_revision = "u5v6w7x8y9z0"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS subscription_plan_hotel_visibility (
            id UUID PRIMARY KEY,
            plan_id UUID NOT NULL REFERENCES subscription_plans(id) ON DELETE CASCADE,
            hotel_id UUID NOT NULL REFERENCES hotels(id) ON DELETE CASCADE,
            is_visible BOOLEAN NOT NULL DEFAULT TRUE,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            CONSTRAINT uq_plan_hotel_visibility UNIQUE (plan_id, hotel_id)
        )
        """
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS ix_subscription_plan_hotel_visibility_plan_id "
        "ON subscription_plan_hotel_visibility (plan_id)"
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS ix_subscription_plan_hotel_visibility_hotel_id "
        "ON subscription_plan_hotel_visibility (hotel_id)"
    )


def downgrade() -> None:
    op.execute("DROP TABLE IF EXISTS subscription_plan_hotel_visibility")
