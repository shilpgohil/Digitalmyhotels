"use client";
/**
 * RevealIdButton — audited reveal of the full decrypted ID number for a
 * returning guest (client 9-08 item 8). Only rendered for roles holding
 * guests.view_full_id; every click is written to the audit log server-side.
 */
import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Eye, EyeOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { InlineSpinner } from "@/components/ui/inline-spinner";
import { useApi } from "@/lib/api/use-api";
import { useAuth } from "@/lib/auth/auth-context";
import { ApiError } from "@/lib/api/client";
import { PERMISSIONS } from "@/lib/permissions";

interface RevealIdButtonProps {
  guestId: string | null | undefined;
  onRevealed: (idNumber: string) => void;
  size?: "xs" | "sm";
}

export function RevealIdButton({ guestId, onRevealed, size = "sm" }: RevealIdButtonProps) {
  const t = useTranslations("checkin");
  const tc = useTranslations("common");
  const api = useApi();
  const { can } = useAuth();
  const [busy, setBusy] = useState(false);

  if (!guestId || !can(PERMISSIONS.guestsViewFullId)) return null;

  const reveal = async () => {
    setBusy(true);
    try {
      const res = await api<{ id_number: string | null }>(
        `/api/v1/guests/${guestId}/reveal-id`,
        { method: "POST" },
      );
      if (res.id_number) {
        onRevealed(res.id_number);
        toast.success(t("savedIdLoaded"));
      } else {
        toast.info(t("noSavedId"));
      }
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : tc("error"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Button
      type="button"
      size={size}
      variant="outline"
      className="shrink-0 print:hidden"
      disabled={busy}
      onClick={() => void reveal()}
      title={t("revealSavedIdHint")}
    >
      {busy ? <InlineSpinner size={14} /> : <Eye className="size-3.5" aria-hidden />}
      {t("revealSavedId")}
    </Button>
  );
}

/**
 * Masked guest ID number (`••••1234`) with audited reveal/hide toggle for
 * read-only booking/stay detail views. Full number is never returned by list APIs.
 */
export function GuestIdNumberDisplay({
  guestId,
  idLast4,
  idProofType,
}: {
  guestId: string;
  idLast4?: string | null;
  idProofType?: string | null;
}) {
  const t = useTranslations("checkin");
  const [revealedId, setRevealedId] = useState<string | null>(null);

  useEffect(() => {
    setRevealedId(null);
  }, [guestId]);

  if (revealedId) {
    return (
      <span className="inline-flex flex-wrap items-center gap-2">
        <span className="font-mono font-medium tabular-nums">{revealedId}</span>
        <Button
          type="button"
          size="xs"
          variant="outline"
          className="shrink-0 print:hidden"
          onClick={() => setRevealedId(null)}
        >
          <EyeOff className="size-3" aria-hidden />
          {t("hideSavedId")}
        </Button>
      </span>
    );
  }

  const masked = idLast4 ? `••••${idLast4}` : "—";
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <span className="font-mono font-medium tabular-nums">{masked}</span>
      {(idLast4 || idProofType) && (
        <RevealIdButton guestId={guestId} size="xs" onRevealed={setRevealedId} />
      )}
    </span>
  );
}
