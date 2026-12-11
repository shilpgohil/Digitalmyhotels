"""Unit tests for password reuse check, payment method labels, and active/trial filtering."""

from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
import uuid

import pytest

from app.core.errors import ValidationAppError
from app.core.security import hash_password
from app.services.auth import change_password
from app.services.payments import payment_method_label
from app.services.super_admin import _hotel_status_counts, list_hotels


class TestChangePasswordReuseGuard:
    @pytest.mark.asyncio
    async def test_rejects_same_password(self) -> None:
        user = SimpleNamespace(
            id=uuid.uuid4(),
            password_hash=hash_password("Admin@123"),
            must_reset_password=True,
        )
        db = AsyncMock()
        with pytest.raises(ValidationAppError) as exc_info:
            await change_password(db, user, "Admin@123", "Admin@123")  # type: ignore[arg-type]
        assert exc_info.value.code == "password_reuse"


class TestPaymentMethodLabel:
    @pytest.mark.parametrize(
        ("raw", "expected"),
        [
            ("cash", "Cash"),
            ("upi", "UPI"),
            ("card", "Card"),
            ("credit_card", "Credit Card"),
            ("debit_card", "Debit Card"),
            ("bank_transfer", "Net Banking"),
            ("net_banking", "Net Banking"),
            ("other", "Other"),
            ("manual", "Other"),
        ],
    )
    def test_known_methods(self, raw: str, expected: str) -> None:
        assert payment_method_label(raw) == expected


class TestSuperAdminActiveHotelsIncludesTrial:
    @pytest.mark.asyncio
    async def test_list_hotels_active_includes_trial_in_sql(self) -> None:
        from sqlalchemy.dialects import postgresql

        captured: list[str] = []

        class FakeScalars:
            def all(self):
                return []

        class FakeResult:
            def scalars(self):
                return FakeScalars()

            def scalar_one_or_none(self):
                return None

            def one(self):
                return SimpleNamespace(total=0, active=0, suspended=0, trial=0, expired=0)

        async def fake_execute(stmt):
            captured.append(
                str(stmt.compile(dialect=postgresql.dialect(), compile_kwargs={"literal_binds": True}))
            )
            return FakeResult()

        async def fake_scalar(_stmt):
            return 0

        db = MagicMock()
        db.execute = AsyncMock(side_effect=fake_execute)
        db.scalar = AsyncMock(side_effect=fake_scalar)

        await list_hotels(db, status="active", limit=10, offset=0)
        assert any("'active'" in sql and "'trial'" in sql for sql in captured)

    @pytest.mark.asyncio
    async def test_counts_active_includes_trial(self) -> None:
        from sqlalchemy.dialects import postgresql

        captured: list[str] = []

        class FakeResult:
            def one(self):
                return SimpleNamespace(total=2, active=2, suspended=0, trial=1, expired=0)

        async def fake_execute(stmt):
            captured.append(
                str(stmt.compile(dialect=postgresql.dialect(), compile_kwargs={"literal_binds": True}))
            )
            return FakeResult()

        db = MagicMock()
        db.execute = AsyncMock(side_effect=fake_execute)
        counts = await _hotel_status_counts(db)
        assert counts["active"] == 2
        assert any("'active'" in sql and "'trial'" in sql for sql in captured)


class TestInvoiceAndExpenseSearch:
    """Verify server-side `q` search joins related tables & searches expected columns."""

    @staticmethod
    def _mock_db(captured: list[str]) -> MagicMock:
        from sqlalchemy.dialects import postgresql

        class FakeScalars:
            def all(self):
                return []

        class FakeResult:
            def scalars(self):
                return FakeScalars()

            def scalar_one(self):
                return 0

        async def fake_execute(stmt):
            captured.append(
                str(
                    stmt.compile(
                        dialect=postgresql.dialect(),
                        compile_kwargs={"literal_binds": True},
                    )
                )
            )
            return FakeResult()

        db = MagicMock()
        db.execute = AsyncMock(side_effect=fake_execute)
        return db

    @staticmethod
    def _tenant():
        from uuid import uuid4

        from app.core.permissions import RoleCode
        from app.core.tenant import TenantContext

        return TenantContext(
            user_id=uuid4(),
            hotel_id=uuid4(),
            role=RoleCode.OWNER,
            is_super_admin=False,
        )

    @pytest.mark.asyncio
    async def test_list_invoices_search_matches_invoice_booking_guest_and_phone(self) -> None:
        from app.services.invoices import list_invoices

        captured: list[str] = []
        db = self._mock_db(captured)
        items, total = await list_invoices(db, self._tenant(), query="  BK-0100  ")
        assert items == []
        assert total == 0
        sql = "\n".join(captured)
        assert "invoices.invoice_number ILIKE '%%BK-0100%%'" in sql
        assert "invoices.guest_name ILIKE '%%BK-0100%%'" in sql
        assert "bookings.booking_number ILIKE '%%BK-0100%%'" in sql
        assert "guests.normalized_phone ILIKE '%%BK-0100%%'" in sql

    @pytest.mark.asyncio
    async def test_list_expenses_search_matches_description_vendor_category_bill_and_mode(
        self,
    ) -> None:
        from app.services.expenses import list_expenses

        captured: list[str] = []
        db = self._mock_db(captured)
        items, total = await list_expenses(db, self._tenant(), query="  Sharma  ")
        assert items == []
        assert total == 0
        sql = "\n".join(captured)
        assert "expenses.description ILIKE '%%Sharma%%'" in sql
        assert "expenses.bill_number ILIKE '%%Sharma%%'" in sql
        assert "vendors.name ILIKE '%%Sharma%%'" in sql
        assert "expense_categories.name ILIKE '%%Sharma%%'" in sql
        assert "expenses.payment_method ILIKE '%%Sharma%%'" in sql
        assert "expenses.status ILIKE '%%Sharma%%'" in sql


class TestPlanHotelVisibility:
    """Verify per-hotel plan visibility filtering and renewal-request guard."""

    @pytest.mark.asyncio
    async def test_list_plans_with_hotel_id_filters_hidden_overrides(self) -> None:
        from uuid import uuid4

        from sqlalchemy.dialects import postgresql

        from app.services.subscriptions import list_plans

        captured: list[str] = []

        class FakeScalars:
            def all(self):
                return []

        class FakeResult:
            def scalars(self):
                return FakeScalars()

        async def fake_execute(stmt):
            captured.append(
                str(
                    stmt.compile(
                        dialect=postgresql.dialect(),
                        compile_kwargs={"literal_binds": True},
                    )
                )
            )
            return FakeResult()

        db = MagicMock()
        db.execute = AsyncMock(side_effect=fake_execute)
        hotel_id = uuid4()
        items = await list_plans(db, hotel_id=hotel_id)
        assert items == []
        sql = "\n".join(captured)
        assert "subscription_plan_hotel_visibility" in sql
        assert str(hotel_id) in sql
        assert "coalesce" in sql.lower()

    @pytest.mark.asyncio
    async def test_create_renewal_request_rejects_hidden_plan_for_hotel(self) -> None:
        from decimal import Decimal
        from uuid import uuid4

        from app.core.errors import ForbiddenError
        from app.models.platform import SubscriptionPlan
        from app.services.subscriptions import create_renewal_request

        db = MagicMock()
        db.scalar = AsyncMock(return_value=False)

        plan = SubscriptionPlan(
            id=uuid4(),
            code="monthly",
            name="1 Month",
            price=Decimal("999.00"),
            duration_days=30,
            trial_days=14,
            is_active=True,
        )
        with pytest.raises(ForbiddenError) as exc:
            await create_renewal_request(
                db,
                hotel_id=uuid4(),
                plan=plan,
                requested_by_id=uuid4(),
            )
        assert exc.value.code == "plan_hidden_for_hotel"
