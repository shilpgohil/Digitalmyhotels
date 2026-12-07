"""Centralized GST calculation engine.

All tax math in the product flows through this module — never duplicate
GST rules in routes, services or the frontend. Amounts use Decimal with
half-up rounding to 2 places (standard Indian invoice rounding).
"""

from __future__ import annotations

from dataclasses import dataclass
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation

# Client requirement (2026-09-04): all monetary amounts are WHOLE RUPEES,
# system-wide (stored values included) — ₹200.49 → 200, ₹200.50 → 201.
# DB columns remain Numeric(12,2); whole-rupee values store cleanly.
WHOLE_RUPEE = Decimal("1")


def money(value: Decimal | int | str) -> Decimal:
    return Decimal(value).quantize(WHOLE_RUPEE, rounding=ROUND_HALF_UP)


def _indian_group_digits(int_str: str) -> str:
    """Insert Indian-style commas (1,23,456) into an unsigned integer digit string."""
    if len(int_str) <= 3:
        return int_str
    last3 = int_str[-3:]
    rest = int_str[:-3]
    groups: list[str] = []
    while len(rest) > 2:
        groups.append(rest[-2:])
        rest = rest[:-2]
    if rest:
        groups.append(rest)
    groups.reverse()
    return f"{','.join(groups)},{last3}"


def format_inr(value: object, *, prefix: str = "Rs. ") -> str:
    """Format INR for PDFs/emails: drop trailing .00 while keeping real paise."""
    try:
        dec = Decimal(str(value if value is not None else 0))
    except (InvalidOperation, ValueError):
        return f"{prefix}0"
    if not dec.is_finite():
        return f"{prefix}0"

    sign = "-" if dec < 0 else ""
    dec = abs(dec).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    whole = int(dec)
    frac = dec - whole
    grouped = _indian_group_digits(str(whole))
    if frac == Decimal("0.00"):
        return f"{sign}{prefix}{grouped}"
    frac_str = f"{frac:.2f}"[1:]
    return f"{sign}{prefix}{grouped}{frac_str}"


@dataclass(frozen=True, slots=True)
class GstRates:
    cgst: Decimal
    sgst: Decimal
    igst: Decimal
    version: int = 1


@dataclass(frozen=True, slots=True)
class GstBreakup:
    taxable_amount: Decimal
    cgst_amount: Decimal
    sgst_amount: Decimal
    igst_amount: Decimal
    total_tax: Decimal
    total_amount: Decimal
    is_interstate: bool
    rates_version: int


def calculate_gst(
    taxable_amount: Decimal,
    rates: GstRates,
    *,
    is_interstate: bool = False,
    is_registered: bool = True,
    inclusive: bool = False,
) -> GstBreakup:
    """Compute the GST breakup for an amount.

    Intra-state: CGST + SGST. Inter-state: IGST. Unregistered hotels
    charge no GST.

    inclusive=True ("GST Included by Hotel", client 09/2026): the given
    amount is the GROSS price the customer pays — GST is extracted from
    WITHIN it (total_amount stays equal to the given amount) instead of
    being added on top. The hotel absorbs the tax; the customer-facing
    total never changes.
    """
    if inclusive and is_registered:
        gross = money(taxable_amount)
        taxable = extract_taxable_from_inclusive(
            gross, rates, is_interstate=is_interstate
        )
        total_tax = money(gross - taxable)
        if is_interstate:
            igst, cgst, sgst = total_tax, Decimal("0.00"), Decimal("0.00")
        else:
            cgst = money(total_tax / 2)
            sgst = money(total_tax - cgst)
            igst = Decimal("0.00")
        return GstBreakup(
            taxable_amount=taxable,
            cgst_amount=cgst,
            sgst_amount=sgst,
            igst_amount=igst,
            total_tax=total_tax,
            total_amount=gross,  # customer pays exactly the listed price
            is_interstate=is_interstate,
            rates_version=rates.version,
        )

    taxable = money(taxable_amount)
    if not is_registered:
        return GstBreakup(
            taxable_amount=taxable,
            cgst_amount=Decimal("0.00"),
            sgst_amount=Decimal("0.00"),
            igst_amount=Decimal("0.00"),
            total_tax=Decimal("0.00"),
            total_amount=taxable,
            is_interstate=is_interstate,
            rates_version=rates.version,
        )

    if is_interstate:
        igst = money(taxable * rates.igst / Decimal("100"))
        cgst = sgst = Decimal("0.00")
    else:
        cgst = money(taxable * rates.cgst / Decimal("100"))
        sgst = money(taxable * rates.sgst / Decimal("100"))
        igst = Decimal("0.00")

    total_tax = money(cgst + sgst + igst)
    return GstBreakup(
        taxable_amount=taxable,
        cgst_amount=cgst,
        sgst_amount=sgst,
        igst_amount=igst,
        total_tax=total_tax,
        total_amount=money(taxable + total_tax),
        is_interstate=is_interstate,
        rates_version=rates.version,
    )


def extract_taxable_from_inclusive(
    gross_amount: Decimal, rates: GstRates, *, is_interstate: bool = False
) -> Decimal:
    """For tax-inclusive pricing: derive the taxable base from a gross price."""
    gross = money(gross_amount)
    rate = rates.igst if is_interstate else (rates.cgst + rates.sgst)
    divisor = Decimal("1") + (rate / Decimal("100"))
    return money(gross / divisor)
