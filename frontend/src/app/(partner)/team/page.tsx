"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Plus, MoreVertical, KeyRound, Ban, CheckCircle2, Eye, EyeOff, Pencil, Users, User, Lock } from "lucide-react";
import { PartnerHeader } from "@/components/layout/partner-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PasswordInput } from "@/components/ui/password-input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/ui/empty-state";
import { PaginationFooter, paginate } from "@/components/ui/pagination-footer";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { StatusBadge } from "@/components/feedback/status-badge";
import { useApi } from "@/lib/api/use-api";
import { useAuth } from "@/lib/auth/auth-context";
import { ApiError } from "@/lib/api/client";
import { fmtDateTime } from "@/lib/formatting";
import type { ListOut, TeamMemberOut } from "@/types/hotel";
import { RequirePermission } from "@/components/auth/require-permission";
import { PERMISSIONS } from "@/lib/permissions";
import { liveNameCase, sanitizePhone } from "@/lib/input-discipline";
import {
  STAFF_ACCESS_ROLES,
  STAFF_DEPARTMENTS,
  defaultDepartmentForRole,
  defaultRoleForDepartment,
  type StaffDepartment,
} from "@/types/staff";

function TeamContent() {
  const router = useRouter();
  const t = useTranslations("team");
  const ts = useTranslations("staff");
  const tn = useTranslations("nav");
  const tc = useTranslations("common");
  const api = useApi();
  const queryClient = useQueryClient();
  const { activeHotelId, user, activeRoleCode } = useAuth();
  const canEditOwner = Boolean(user?.is_super_admin || activeRoleCode === "owner");

  const team = useQuery({
    queryKey: ["team", activeHotelId],
    queryFn: () =>
      api<ListOut<TeamMemberOut> & { member_limit: number; active_members: number }>(
        "/api/v1/team?limit=100",
      ),
    enabled: !!activeHotelId,
  });
  // Team size cap (client 15/09, plan §7.1).
  const memberLimit = team.data?.member_limit ?? 5;
  const activeMembers = team.data?.active_members ?? 0;
  const limitReached = activeMembers >= memberLimit;

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ["team", activeHotelId] });
    queryClient.invalidateQueries({ queryKey: ["staff", activeHotelId] });
  };

  const statusMutation = useMutation({
    mutationFn: ({ membershipId, enabled }: { membershipId: string; enabled: boolean }) =>
      api<TeamMemberOut>(`/api/v1/team/${membershipId}/status`, {
        method: "PUT",
        body: { enabled },
      }),
    onSuccess: () => {
      toast.success(t("memberUpdated"));
      invalidate();
    },
    onError: (error) =>
      toast.error(error instanceof ApiError ? error.message : tc("error")),
  });

  const [resetTarget, setResetTarget] = useState<TeamMemberOut | null>(null);
  const [editTarget, setEditTarget] = useState<TeamMemberOut | null>(null);
  const [page, setPage] = useState(1);

  // Pending staff password-reset requests (hierarchical flow, item 34).
  const passwordRequests = useQuery({
    queryKey: ["team-password-requests", activeHotelId],
    queryFn: () =>
      api<{ id: string; user_id: string; full_name: string; email: string | null; phone: string | null; requested_at: string }[]>(
        "/api/v1/team/password-requests",
      ),
    enabled: !!activeHotelId,
    refetchInterval: 60_000,
  });

  const dismissRequest = useMutation({
    mutationFn: (requestId: string) =>
      api(`/api/v1/team/password-requests/${requestId}/dismiss`, { method: "POST" }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["team-password-requests", activeHotelId] });
      queryClient.invalidateQueries({ queryKey: ["notifications"] });
    },
    onError: (error) =>
      toast.error(error instanceof ApiError ? error.message : tc("error")),
  });

  return (
    <>
      <PartnerHeader title={t("title")} subtitle={tn("settings")} />
      <main className="flex-1 overflow-y-auto p-4 sm:p-6">
        {/* Pending reset requests — staff asked for help signing in. */}
        {(passwordRequests.data?.length ?? 0) > 0 && (
          <div className="mb-4 rounded-xl border border-warning/30 bg-warning-bg p-4">
            <p className="flex items-center gap-2 text-sm font-semibold text-warning">
              <KeyRound className="size-4" aria-hidden />
              {t("pendingResetRequests", { count: passwordRequests.data!.length })}
            </p>
            <ul className="mt-2 space-y-2">
              {passwordRequests.data!.map((req) => {
                const member = team.data?.items.find((m) => m.user_id === req.user_id);
                return (
                  <li key={req.id} className="flex flex-wrap items-center gap-3 text-sm">
                    <span className="font-medium">{req.full_name}</span>
                    {req.email && <span className="text-muted-foreground">{req.email}</span>}
                    {/* New password goes to this number (client 09/2026) */}
                    {req.phone && (
                      <a href={`tel:${req.phone}`} className="font-semibold text-gold-700 hover:underline">
                        {req.phone}
                      </a>
                    )}
                    <span className="text-xs text-muted-foreground">
                      {fmtDateTime(req.requested_at)}
                    </span>
                    <span className="ml-auto flex gap-2">
                      {member && (
                        <Button size="sm" onClick={() => setResetTarget(member)}>
                          {t("resetPassword")}
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={dismissRequest.isPending}
                        onClick={() => dismissRequest.mutate(req.id)}
                      >
                        {t("dismissRequest")}
                      </Button>
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          {/* Cap indicator "X of Y" (client 15/09, plan §7.1) */}
          <div className="text-sm text-muted-foreground">
            {team.data && (
              <span
                className={
                  limitReached ? "font-semibold text-warning" : undefined
                }
              >
                {t("memberQuota", { used: activeMembers, limit: memberLimit })}
              </span>
            )}
            {limitReached && (
              <p className="mt-0.5 text-xs text-warning">{t("memberLimitReached")}</p>
            )}
          </div>
          {!limitReached && <CreateMemberDialog onCreated={invalidate} />}
        </div>
        <div className="rounded-lg border bg-card">
          {team.isLoading && (
            <div className="space-y-2 p-4">
              {Array.from({ length: 4 }).map((_, i) => (
                <Skeleton key={i} className="h-10 w-full" />
              ))}
            </div>
          )}
          {team.isError && (
            <div className="p-8 text-center text-sm text-danger">
              {tc("error")}{" "}
              <button className="underline" onClick={() => team.refetch()}>
                {tc("retry")}
              </button>
            </div>
          )}
          {team.data && team.data.items.length === 0 && (
            <EmptyState icon={Users} title={t("noMembers")} subtitle={t("noMembersHint")} />
          )}
          {team.data && team.data.items.length > 0 && (
            <Table>
              <TableHeader>
                <TableRow className="bg-navy-900 hover:bg-navy-900">
                  <TableHead className="text-white">{t("name")}</TableHead>
                  <TableHead className="text-white">{t("phone")}</TableHead>
                  <TableHead className="text-white">{t("email")}</TableHead>
                  <TableHead className="text-white">{t("role")}</TableHead>
                  <TableHead className="text-white">{t("department")}</TableHead>
                  <TableHead className="text-white">{t("status")}</TableHead>
                  <TableHead className="text-white">{t("lastLogin")}</TableHead>
                  <TableHead className="text-right text-white">{tc("actions")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {paginate(team.data.items, page, 20).map((member) => (
                  <TableRow key={member.membership_id}>
                    <TableCell className="font-medium">
                      {member.staff_profile_id ? (
                        <button
                          type="button"
                          onClick={() => router.push(`/staff/${member.staff_profile_id}?from=team`)}
                          className="text-left font-medium text-navy-900 hover:text-navy-700 hover:underline inline-flex items-center gap-1.5 focus:outline-none focus:ring-1 focus:ring-navy-500 rounded-sm"
                        >
                          {member.full_name}
                        </button>
                      ) : (
                        member.full_name
                      )}
                    </TableCell>
                    <TableCell className="text-muted-foreground">{member.phone || "—"}</TableCell>
                    <TableCell className="text-muted-foreground">{member.email || "—"}</TableCell>
                    <TableCell>
                      {(() => {
                        const rk = `role_${member.role_code}` as Parameters<typeof t>[0];
                        return t.has(rk) ? t(rk) : member.role_name;
                      })()}
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      {(() => {
                        if (!member.department) return "—";
                        const dk = `dept_${member.department}` as Parameters<typeof ts>[0];
                        return ts.has(dk) ? ts(dk) : member.department;
                      })()}
                    </TableCell>
                    <TableCell>
                      <StatusBadge tone={member.is_active ? "success" : "danger"}>
                        {member.is_active ? t("active") : t("disabled")}
                      </StatusBadge>
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      {member.last_login_at
                        ? fmtDateTime(member.last_login_at)
                        : "—"}
                    </TableCell>
                    <TableCell className="text-right">
                      {member.role_code === "owner" && !canEditOwner && !member.staff_profile_id ? (
                        <span
                          className="inline-flex size-8 items-center justify-center text-muted-foreground"
                          title={t("ownerRoleLockedHint")}
                        >
                          <Lock className="size-4" aria-hidden />
                        </span>
                      ) : (
                      <DropdownMenu>
                        <DropdownMenuTrigger
                          className="inline-flex size-8 items-center justify-center rounded-md hover:bg-muted"
                          aria-label={tc("actions")}
                        >
                          <MoreVertical className="size-4" aria-hidden />
                        </DropdownMenuTrigger>
                        {/* Wider so "Edit Profile" / "Reset Password" never
                            wrap (client 15/09: "Need increase width") */}
                        <DropdownMenuContent align="end" className="min-w-[210px]">
                          {(member.role_code !== "owner" || canEditOwner) && (
                            <DropdownMenuItem onClick={() => setEditTarget(member)}>
                              <Pencil className="size-4" aria-hidden />
                              {t("editProfile")}
                            </DropdownMenuItem>
                          )}
                          {member.staff_profile_id && (
                            <DropdownMenuItem
                              onClick={() => router.push(`/staff/${member.staff_profile_id}?from=team`)}
                            >
                              <User className="size-4" aria-hidden />
                              {t("viewProfileAttendance")}
                            </DropdownMenuItem>
                          )}
                          {member.role_code !== "owner" && (
                            <>
                              <DropdownMenuItem onClick={() => setResetTarget(member)}>
                                <KeyRound className="size-4" aria-hidden />
                                {t("resetPassword")}
                              </DropdownMenuItem>
                              {member.is_active ? (
                                <DropdownMenuItem
                                  variant="destructive"
                                  onClick={() =>
                                    statusMutation.mutate({
                                      membershipId: member.membership_id,
                                      enabled: false,
                                    })
                                  }
                                >
                                  <Ban className="size-4" aria-hidden />
                                  {t("disable")}
                                </DropdownMenuItem>
                              ) : (
                                <DropdownMenuItem
                                  onClick={() =>
                                    statusMutation.mutate({
                                      membershipId: member.membership_id,
                                      enabled: true,
                                    })
                                  }
                                >
                                  <CheckCircle2 className="size-4" aria-hidden />
                                  {t("enable")}
                                </DropdownMenuItem>
                              )}
                            </>
                          )}
                        </DropdownMenuContent>
                      </DropdownMenu>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          {team.data && team.data.items.length > 0 && (
            <PaginationFooter
              page={page}
              total={team.data.items.length}
              pageSize={20}
              onPageChange={setPage}
            />
          )}
        </div>
        <ResetPasswordDialog
          member={resetTarget}
          onClose={() => setResetTarget(null)}
          onDone={() => {
            invalidate();
            // A completed reset resolves the pending request server-side.
            queryClient.invalidateQueries({
              queryKey: ["team-password-requests", activeHotelId],
            });
            queryClient.invalidateQueries({ queryKey: ["notifications"] });
          }}
        />
        <EditMemberDialog
          member={editTarget}
          onClose={() => setEditTarget(null)}
          onDone={invalidate}
        />
      </main>
    </>
  );
}

function CreateMemberDialog({ onCreated }: { onCreated: () => void }) {
  const t = useTranslations("team");
  const ts = useTranslations("staff");
  const tc = useTranslations("common");
  const api = useApi();
  const [open, setOpen] = useState(false);
  const [formKey, setFormKey] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [showPassword, setShowPassword] = useState(false);
  const [roleCode, setRoleCode] = useState<string>("manager");
  const [department, setDepartment] = useState<StaffDepartment>("management");

  const mutation = useMutation({
    mutationFn: (form: FormData) =>
      api<TeamMemberOut>("/api/v1/team", {
        method: "POST",
        body: {
          full_name: String(form.get("full_name")).trim(),
          email: String(form.get("email") || "").trim() || null,
          phone: String(form.get("phone") || "").trim() || null,
          role_code: roleCode,
          department,
          password: String(form.get("password")),
        },
      }),
    onSuccess: () => {
      toast.success(t("memberCreated"));
      setOpen(false);
      setFormKey((k) => k + 1);
      setError(null);
      setRoleCode("manager");
      setDepartment("management");
      onCreated();
    },
    onError: (err) => setError(err instanceof ApiError ? err.message : tc("error")),
  });

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          setFormKey((k) => k + 1);
          setError(null);
          setRoleCode("manager");
          setDepartment("management");
        }
      }}
    >
      <DialogTrigger className="inline-flex h-[42px] items-center gap-1.5 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground hover:bg-primary/80">
        <Plus className="size-4" aria-hidden />
        {t("addMember")}
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("addMember")}</DialogTitle>
        </DialogHeader>
        <form
          key={formKey}
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            mutation.mutate(new FormData(e.currentTarget));
          }}
        >
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="sm:col-span-2 space-y-1.5">
              <Label htmlFor="tm-name">{t("name")}</Label>
              <Input id="tm-name" name="full_name" required minLength={2} maxLength={200} onChange={(e) => { e.target.value = liveNameCase(e.target.value); }} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="tm-phone">{t("phone")}</Label>
              <Input id="tm-phone" name="phone" type="tel" required maxLength={10} inputMode="tel" onChange={(e) => { e.target.value = sanitizePhone(e.target.value); }} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="tm-email">{t("email")}</Label>
              <Input id="tm-email" name="email" type="email" placeholder={t("emailOptional")} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="tm-role">{t("role")}</Label>
              <select
                id="tm-role"
                name="role_code"
                required
                value={roleCode}
                onChange={(e) => {
                  const nextRole = e.target.value;
                  setRoleCode(nextRole);
                  setDepartment((prev) => defaultDepartmentForRole(nextRole, prev));
                }}
                className="h-[42px] w-full rounded-lg border border-input bg-background px-2.5 text-sm"
              >
                {STAFF_ACCESS_ROLES.map((role) => (
                  <option key={role} value={role}>
                    {t(`role_${role}`)}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="tm-dept">{t("department")}</Label>
              <select
                id="tm-dept"
                name="department"
                required
                value={department}
                onChange={(e) => {
                  const nextDept = e.target.value as StaffDepartment;
                  setDepartment(nextDept);
                  setRoleCode(defaultRoleForDepartment(nextDept));
                }}
                className="h-[42px] w-full rounded-lg border border-input bg-background px-2.5 text-sm"
              >
                {STAFF_DEPARTMENTS.map((dept) => (
                  <option key={dept} value={dept}>
                    {ts(`dept_${dept}`)}
                  </option>
                ))}
              </select>
            </div>
            <p className="sm:col-span-2 text-label text-muted-foreground">{t("deptAutoSyncHint")}</p>
            <div className="sm:col-span-2 space-y-1.5">
              <Label htmlFor="tm-password">{t("newPassword")}</Label>
              <div className="relative">
                <Input
                  id="tm-password"
                  name="password"
                  type={showPassword ? "text" : "password"}
                  required
                  minLength={8}
                  className="pr-9"
                />
                <button
                  type="button"
                  tabIndex={-1}
                  onClick={() => setShowPassword(!showPassword)}
                  aria-label={showPassword ? "Hide password" : "Show password"}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground transition-colors"
                >
                  {showPassword ? (
                    <EyeOff className="size-4" aria-hidden />
                  ) : (
                    <Eye className="size-4" aria-hidden />
                  )}
                </button>
              </div>
            </div>
          </div>
          <p className="text-xs text-muted-foreground">{t("temporaryPasswordHint")}</p>
          {error && (
            <p className="text-sm text-danger" role="alert">
              {error}
            </p>
          )}
          <DialogFooter>
            <DialogClose className="inline-flex h-[42px] items-center rounded-lg bg-[#d1d1d1] px-5 text-sm font-medium text-foreground hover:bg-[#bebebe] transition-colors">
              {tc("cancel")}
            </DialogClose>
            <Button type="submit" disabled={mutation.isPending}>
              {mutation.isPending ? tc("saving") : tc("save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ResetPasswordDialog({
  member,
  onClose,
  onDone,
}: {
  member: TeamMemberOut | null;
  onClose: () => void;
  onDone: () => void;
}) {
  const t = useTranslations("team");
  const tc = useTranslations("common");
  const api = useApi();
  const [error, setError] = useState<string | null>(null);

  const mutation = useMutation({
    mutationFn: ({ membershipId, password }: { membershipId: string; password: string }) =>
      api(`/api/v1/team/${membershipId}/reset-password`, {
        method: "POST",
        body: { new_password: password },
      }),
    onSuccess: () => {
      toast.success(t("passwordWasReset"));
      setError(null);
      onClose();
      onDone();
    },
    onError: (err) => setError(err instanceof ApiError ? err.message : tc("error")),
  });

  return (
    <Dialog open={member !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {t("resetPassword")} — {member?.full_name}
          </DialogTitle>
        </DialogHeader>
        <form
          key={member?.membership_id ?? "none"}
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!member) return;
            const form = new FormData(e.currentTarget);
            mutation.mutate({
              membershipId: member.membership_id,
              password: String(form.get("password")),
            });
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor="rp-password">{t("newPassword")}</Label>
            <PasswordInput id="rp-password" name="password" required minLength={8} />
            <p className="text-xs text-muted-foreground">{t("temporaryPasswordHint")}</p>
          </div>
          {error && (
            <p className="text-sm text-danger" role="alert">
              {error}
            </p>
          )}
          <DialogFooter>
            <DialogClose className="inline-flex h-[42px] items-center rounded-lg bg-[#d1d1d1] px-5 text-sm font-medium text-foreground hover:bg-[#bebebe] transition-colors">
              {tc("cancel")}
            </DialogClose>
            <Button type="submit" disabled={mutation.isPending}>
              {mutation.isPending ? tc("saving") : tc("save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function EditMemberDialog({
  member,
  onClose,
  onDone,
}: {
  member: TeamMemberOut | null;
  onClose: () => void;
  onDone: () => void;
}) {
  const t = useTranslations("team");
  const ts = useTranslations("staff");
  const tc = useTranslations("common");
  const api = useApi();
  const [error, setError] = useState<string | null>(null);

  const isOwner = member?.role_code === "owner";
  const isLegacyAdmin = member?.role_code === "admin";
  const editableRoles = isLegacyAdmin
    ? (["admin", ...STAFF_ACCESS_ROLES] as const)
    : STAFF_ACCESS_ROLES;

  const [fullName, setFullName] = useState(member?.full_name ?? "");
  const [phone, setPhone] = useState(member?.phone ?? "");
  const [email, setEmail] = useState(member?.email ?? "");
  const [roleCode, setRoleCode] = useState(member?.role_code ?? "manager");
  const [department, setDepartment] = useState<StaffDepartment>(
    (member?.department as StaffDepartment | undefined) ??
      defaultDepartmentForRole(member?.role_code ?? "manager"),
  );

  useEffect(() => {
    if (member) {
      const nextRole = member.role_code || "manager";
      setFullName(member.full_name || "");
      setPhone(member.phone || "");
      setEmail(member.email || "");
      setRoleCode(nextRole);
      setDepartment(
        (member.department as StaffDepartment | undefined) ??
          defaultDepartmentForRole(nextRole),
      );
      setError(null);
    }
  }, [member]);

  const mutation = useMutation({
    mutationFn: () =>
      api<TeamMemberOut>(`/api/v1/team/${member?.membership_id}`, {
        method: "PATCH",
        body: {
          full_name: fullName.trim(),
          phone: phone.trim(),
          email: email.trim() || null,
          ...(isOwner ? {} : { role_code: roleCode }),
          department,
        },
      }),
    onSuccess: () => {
      toast.success(t("memberUpdated"));
      setError(null);
      onClose();
      onDone();
    },
    onError: (err) => setError(err instanceof ApiError ? err.message : tc("error")),
  });

  return (
    <Dialog open={member !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {t("editMember")} — {member?.full_name}
          </DialogTitle>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!member) return;
            mutation.mutate();
          }}
        >
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="sm:col-span-2 space-y-1.5">
              <Label htmlFor="em-name">{t("name")}</Label>
              <Input
                id="em-name"
                name="full_name"
                value={fullName}
                required
                minLength={2}
                maxLength={200}
                onChange={(e) => setFullName(liveNameCase(e.target.value))}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="em-phone">{t("phone")}</Label>
              <Input
                id="em-phone"
                name="phone"
                type="tel"
                value={phone}
                required
                maxLength={10}
                inputMode="tel"
                onChange={(e) => setPhone(sanitizePhone(e.target.value))}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="em-email">{t("email")}</Label>
              <Input
                id="em-email"
                name="email"
                type="email"
                value={email}
                placeholder={t("emailOptional")}
                onChange={(e) => setEmail(e.target.value)}
              />
            </div>
            <div className="sm:col-span-2 space-y-1.5">
              <Label htmlFor="em-role">{t("role")}</Label>
              {isOwner ? (
                <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-muted/50 px-3 py-2 text-sm text-foreground">
                  <Lock className="size-4 shrink-0 text-amber-600" aria-hidden />
                  <span className="font-semibold text-amber-900">{t("role_owner")}</span>
                  <span className="text-xs text-muted-foreground sm:ml-auto">
                    {t("ownerRoleLockedHint")}
                  </span>
                </div>
              ) : (
                <select
                  id="em-role"
                  name="role_code"
                  value={roleCode}
                  onChange={(e) => {
                    const nextRole = e.target.value;
                    setRoleCode(nextRole);
                    setDepartment((prev) => defaultDepartmentForRole(nextRole, prev));
                  }}
                  required
                  className="h-[42px] w-full rounded-lg border border-input bg-background px-2.5 text-sm"
                >
                  {editableRoles.map((role) => (
                    <option key={role} value={role}>
                      {t(`role_${role}`)}
                    </option>
                  ))}
                </select>
              )}
            </div>
            <div className="sm:col-span-2 space-y-1.5">
              <Label htmlFor="em-dept">{t("department")}</Label>
              <select
                id="em-dept"
                name="department"
                value={department}
                onChange={(e) => setDepartment(e.target.value as StaffDepartment)}
                required
                className="h-[42px] w-full rounded-lg border border-input bg-background px-2.5 text-sm"
              >
                {STAFF_DEPARTMENTS.map((dept) => (
                  <option key={dept} value={dept}>
                    {ts(`dept_${dept}`)}
                  </option>
                ))}
              </select>
              <p className="text-label text-muted-foreground">{t("deptAutoSyncHint")}</p>
            </div>
          </div>
          {error && (
            <p className="text-sm text-danger" role="alert">
              {error}
            </p>
          )}
          <DialogFooter>
            <DialogClose className="inline-flex h-[42px] items-center rounded-lg bg-[#d1d1d1] px-5 text-sm font-medium text-foreground hover:bg-[#bebebe] transition-colors">
              {tc("cancel")}
            </DialogClose>
            <Button type="submit" disabled={mutation.isPending}>
              {mutation.isPending ? tc("saving") : tc("save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export default function TeamPage() {
  return (
    <RequirePermission permission={PERMISSIONS.hotelManageTeam}>
      <TeamContent />
    </RequirePermission>
  );
}
