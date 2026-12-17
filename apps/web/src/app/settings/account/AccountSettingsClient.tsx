"use client";

import { useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { sanitizeInternalRedirectPath } from "@oms/shared";
import { useFormik } from "formik";
import { AppShell } from "@/components/layout/AppShell";
import { AdminShell } from "@/components/admin/AdminShell";
import { ContentContainer } from "@/components/shared/ContentContainer";
import { PageHeader } from "@/components/shared/PageHeader";
import { FormFieldWrapper } from "@/components/shared/FormFieldWrapper";
import { Input } from "@/components/ui/input";
import { Button, buttonVariants } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { Spinner } from "@/components/ui/spinner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import {
  updateAccountProfileSchema,
  changePasswordSchema,
  PASSWORD_REGEX,
  type UpdateAccountProfileInput,
  type ChangePasswordInput,
} from "@oms/shared";
import {
  updateAccountProfileAction,
  changePasswordAction,
  getMfaOverviewAction,
  enrollMfaTotpAction,
  verifyMfaTotpAction,
  unenrollMfaTotpAction,
} from "@/actions/account";
import { logoutAction, logoutAllDevicesAction } from "@/actions/auth";
import { toSafeQrImageDataUri, type MfaOverview } from "@/lib/auth/mfa-handler";
import type { AppShellContextData } from "@/lib/auth/shell-context";
import { toast } from "sonner";
import {
  User,
  ShieldCheck,
  Lock,
  LogOut,
  Smartphone,
  Check,
  Eye,
  EyeOff,
  AlertTriangle,
  KeyRound,
  Copy,
  Trash2,
  ArrowRight,
} from "lucide-react";
import { cn } from "@/lib/utils";

export interface AccountProfileInitialData {
  fullName: string;
  email: string;
  mobileNumber: string;
  role: "BUSINESS_OWNER" | "PLATFORM_ADMIN";
}

interface AccountSettingsClientProps {
  shellContext: AppShellContextData;
  initialProfile: AccountProfileInitialData;
  initialMfaOverview: MfaOverview | null;
  mfaRequiredBanner?: boolean;
  passwordExpiredBanner?: boolean;
}

interface PendingTotpEnrollment {
  factorId: string;
  friendlyName: string;
  qrCode: string;
  secret: string;
}

export function AccountSettingsClient({
  shellContext,
  initialProfile,
  initialMfaOverview,
  mfaRequiredBanner = false,
  passwordExpiredBanner = false,
}: AccountSettingsClientProps) {
  const router = useRouter();
  const [showCurrentPassword, setShowCurrentPassword] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [profileMessage, setProfileMessage] = useState<string | null>(null);
  const [passwordMessage, setPasswordMessage] = useState<string | null>(null);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [passwordRotated, setPasswordRotated] = useState(false);

  const [mfaOverview, setMfaOverview] = useState<MfaOverview | null>(initialMfaOverview);
  const [mfaBusy, setMfaBusy] = useState(false);
  const [mfaError, setMfaError] = useState<string | null>(null);
  const [mfaMessage, setMfaMessage] = useState<string | null>(null);
  const [friendlyNameInput, setFriendlyNameInput] = useState("SelloOMS Authenticator");
  const [pendingEnrollment, setPendingEnrollment] = useState<PendingTotpEnrollment | null>(null);
  const [showTotpSecret, setShowTotpSecret] = useState(false);
  const [totpCode, setTotpCode] = useState("");
  const [selectedChallengeFactorId, setSelectedChallengeFactorId] = useState<string>(
    initialMfaOverview?.verifiedTotpFactors[0]?.id ?? ""
  );
  const searchParams = useSearchParams();
  const safeNextParam = searchParams.get("next")
    ? sanitizeInternalRedirectPath(searchParams.get("next"), "")
    : "";
  const [verifiedRedirectUrl, setVerifiedRedirectUrl] = useState<string | null>(null);

  const isAdmin = initialProfile.role === "PLATFORM_ADMIN";

  const profileFormik = useFormik<UpdateAccountProfileInput>({
    enableReinitialize: true,
    initialValues: {
      fullName: initialProfile.fullName,
      mobileNumber: initialProfile.mobileNumber,
    },
    validationSchema: updateAccountProfileSchema,
    onSubmit: async (values, { setSubmitting }) => {
      setProfileMessage(null);
      try {
        const result = await updateAccountProfileAction(values);
        if (result.success) {
          toast.success("Profile updated successfully!");
          setProfileMessage("Your personal profile details have been saved.");
          router.refresh();
        } else {
          toast.error(result.error || "Failed to update profile.");
        }
      } catch {
        toast.error("Failed to update profile. Please try again.");
      } finally {
        setSubmitting(false);
      }
    },
  });

  const passwordFormik = useFormik<ChangePasswordInput>({
    initialValues: {
      currentPassword: "",
      newPassword: "",
      confirmPassword: "",
    },
    validationSchema: changePasswordSchema,
    onSubmit: async (values, { setSubmitting, resetForm }) => {
      setPasswordMessage(null);
      setPasswordError(null);
      try {
        const result = await changePasswordAction(values);
        if (result.success) {
          toast.success("Password changed successfully!", {
            description: "All other device sessions have been revoked.",
          });
          resetForm();
          setPasswordRotated(true);
          setPasswordMessage("Your password was updated. Other sessions are signed out.");
          router.refresh();
        } else {
          const message = result.error || "Failed to change password.";
          setPasswordError(message);
          toast.error(message);
        }
      } catch {
        setPasswordError("Failed to change password.");
        toast.error("Failed to change password.");
      } finally {
        setSubmitting(false);
      }
    },
  });

  const pwd = passwordFormik.values.newPassword;
  const passwordChecks = [
    { label: "12+ characters", met: pwd.length >= PASSWORD_REGEX.MIN_LENGTH },
    { label: "Uppercase letter", met: PASSWORD_REGEX.HAS_UPPERCASE.test(pwd) },
    { label: "Lowercase letter", met: PASSWORD_REGEX.HAS_LOWERCASE.test(pwd) },
    { label: "Numeric digit", met: PASSWORD_REGEX.HAS_NUMBER.test(pwd) },
    { label: "Special character", met: PASSWORD_REGEX.HAS_SPECIAL.test(pwd) },
  ];

  const refreshMfaState = async () => {
    const res = await getMfaOverviewAction();
    if (res.ok && res.overview) {
      setMfaOverview(res.overview);
      setSelectedChallengeFactorId((prev) =>
        res.overview?.verifiedTotpFactors.some((f) => f.id === prev)
          ? prev
          : res.overview?.verifiedTotpFactors[0]?.id ?? ""
      );
    } else if (!res.ok) {
      setMfaError(res.error || "Unable to refresh authenticator status.");
    }
  };

  const handleStartTotpEnrollment = async () => {
    setMfaBusy(true);
    setMfaError(null);
    setMfaMessage(null);
    setTotpCode("");
    setShowTotpSecret(false);
    try {
      const res = await enrollMfaTotpAction(friendlyNameInput);
      if (res.ok && res.factorId && res.qrCode && res.secret) {
        setPendingEnrollment({
          factorId: res.factorId,
          friendlyName: res.friendlyName || "SelloOMS Authenticator",
          qrCode: res.qrCode,
          secret: res.secret,
        });
        await refreshMfaState();
      } else {
        setMfaError(res.error || "Failed to initialize authenticator setup.");
      }
    } catch {
      setMfaError("Failed to initialize authenticator setup.");
    } finally {
      setMfaBusy(false);
    }
  };

  const handleCancelTotpEnrollment = async () => {
    if (!pendingEnrollment) return;
    const factorToCancel = pendingEnrollment.factorId;
    setMfaBusy(true);
    setMfaError(null);
    try {
      const res = await unenrollMfaTotpAction(factorToCancel);
      setPendingEnrollment(null);
      setTotpCode("");
      setShowTotpSecret(false);
      if (!res.ok) {
        setMfaError(res.error || "Could not clean up pending authenticator setup.");
      } else {
        setMfaMessage("Pending authenticator setup cancelled.");
      }
      await refreshMfaState();
    } catch {
      setMfaError("Could not clean up pending authenticator setup.");
    } finally {
      setMfaBusy(false);
    }
  };

  const handleVerifyTotp = async (factorId: string) => {
    setMfaBusy(true);
    setMfaError(null);
    setMfaMessage(null);
    try {
      const res = await verifyMfaTotpAction(factorId, totpCode);
      if (res.ok) {
        setPendingEnrollment(null);
        setTotpCode("");
        setShowTotpSecret(false);
        const nextTarget =
          safeNextParam && safeNextParam.startsWith("/")
            ? safeNextParam
            : res.redirectUrl || (isAdmin ? "/admin" : "/");
        setVerifiedRedirectUrl(nextTarget);
        if (safeNextParam && safeNextParam.startsWith("/api/integrations/amazon/login-uri/continue")) {
          window.location.assign(safeNextParam);
          return;
        }
        setMfaMessage("Two-factor authentication verified (AAL2 session active).");
        toast.success("MFA verified", {
          description: "Your session has been upgraded to AAL2.",
        });
        await refreshMfaState();
        router.refresh();
      } else {
        setMfaError(res.error || "Verification failed.");
      }
    } catch {
      setMfaError("Failed to verify authenticator code.");
    } finally {
      setMfaBusy(false);
    }
  };

  const handleRemoveFactor = async (factorId: string) => {
    setMfaBusy(true);
    setMfaError(null);
    setMfaMessage(null);
    try {
      const res = await unenrollMfaTotpAction(factorId);
      if (res.ok) {
        setMfaMessage("Authenticator factor removed.");
        toast.success("Authenticator factor removed");
        await refreshMfaState();
        router.refresh();
      } else {
        setMfaError(res.error || "Failed to remove authenticator factor.");
      }
    } catch {
      setMfaError("Failed to remove authenticator factor.");
    } finally {
      setMfaBusy(false);
    }
  };

  const handleCopySecret = async (secret: string) => {
    try {
      await navigator.clipboard.writeText(secret);
      toast.success("Setup key copied to clipboard");
    } catch {
      setMfaError("Clipboard copy unavailable. Reveal and copy the key manually.");
    }
  };

  const isAal2 = mfaOverview?.currentLevel === "aal2";
  const verifiedFactors = mfaOverview?.verifiedTotpFactors ?? [];
  const unverifiedFactors = mfaOverview?.unverifiedTotpFactors ?? [];
  const pendingQrDataUri = toSafeQrImageDataUri(pendingEnrollment?.qrCode);

  const handleLogout = async () => {
    try {
      const res = await logoutAction();
      router.push(res.redirectUrl || "/login");
      router.refresh();
    } catch {
      router.push("/login");
    }
  };

  const handleLogoutAll = async () => {
    try {
      const res = await logoutAllDevicesAction();
      toast.success("Signed out from all devices.");
      router.push(res.redirectUrl || "/login");
      router.refresh();
    } catch {
      router.push("/login");
    }
  };

  const innerContent = (
    <ContentContainer className="space-y-6">
      <PageHeader
        title="Account Settings"
        description="Manage your personal profile, credentials and active device sessions."
        badge={
          <Badge variant="outline" className="text-xs font-mono text-primary gap-1">
            <ShieldCheck className="size-3 text-emerald-600 inline" />
            {isAdmin ? "Platform Admin Account" : "Business Owner Account"}
          </Badge>
        }
      />

      {passwordExpiredBanner && !passwordRotated && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 p-3.5 text-xs text-amber-950 flex items-start gap-2.5">
          <AlertTriangle className="size-4 text-amber-700 shrink-0 mt-0.5" />
          <div>
            <p className="font-semibold">Password rotation required</p>
            <p className="mt-0.5 text-amber-900">
              Your password has expired or has not been recorded under the 365-day policy. Set a new 12+ character password below to restore access.
            </p>
          </div>
        </div>
      )}

      {mfaRequiredBanner && !isAal2 && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 p-3.5 text-xs text-amber-950 flex items-start gap-2.5">
          <AlertTriangle className="size-4 text-amber-700 shrink-0 mt-0.5" />
          <div>
            <p className="font-semibold">Two-factor authentication (AAL2) required</p>
            <p className="mt-0.5 text-amber-900">
              {verifiedFactors.length > 0
                ? "Enter a 6-digit verification code from your authenticator app below to upgrade this session to AAL2."
                : "Set up and verify a TOTP authenticator app below before accessing protected pages."}
            </p>
          </div>
        </div>
      )}

      {isAal2 && (mfaRequiredBanner || verifiedRedirectUrl) && (
        <div className="rounded-xl border border-emerald-300 bg-emerald-50 p-3.5 text-xs text-emerald-950 flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-2">
            <ShieldCheck className="size-4 text-emerald-700 shrink-0" />
            <span className="font-semibold">
              Multi-factor authentication is verified (AAL2). You can continue to your workspace.
            </span>
          </div>
          <Button
            type="button"
            size="sm"
            onClick={() => router.push(verifiedRedirectUrl || (isAdmin ? "/admin" : "/"))}
            className="gap-1.5 text-xs cursor-pointer"
          >
            <span>{isAdmin ? "Continue to Admin Console" : "Continue to Dashboard"}</span>
            <ArrowRight className="size-3.5" />
          </Button>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Left Column: Account Profile & Password */}
        <div className="lg:col-span-2 space-y-6">
          {/* Section 1: Personal Profile */}
          <Card>
            <CardHeader>
              <div className="flex items-center gap-3">
                <div className="h-8 w-8 rounded-md bg-primary/10 flex items-center justify-center text-primary shrink-0">
                  <User className="h-4 w-4" />
                </div>
                <div>
                  <CardTitle>Personal Information</CardTitle>
                  <CardDescription>
                    {isAdmin
                      ? "Your verified platform governance identity."
                      : "Your identity details associated with your business workspace ownership."}
                  </CardDescription>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              <form onSubmit={profileFormik.handleSubmit} className="space-y-4">
                {profileMessage && (
                  <div className="rounded-lg border border-emerald-500/30 bg-emerald-50/50 p-2.5 text-xs text-emerald-800 dark:bg-emerald-950/20 dark:text-emerald-300">
                    {profileMessage}
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <FormFieldWrapper
                    label="Full name"
                    required
                    htmlFor="fullName"
                    error={profileFormik.touched.fullName ? profileFormik.errors.fullName : undefined}
                  >
                    <Input
                      id="fullName"
                      name="fullName"
                      value={profileFormik.values.fullName}
                      onChange={profileFormik.handleChange}
                      onBlur={profileFormik.handleBlur}
                    />
                  </FormFieldWrapper>

                  <FormFieldWrapper
                    label="Mobile number"
                    htmlFor="mobileNumber"
                    error={
                      profileFormik.touched.mobileNumber
                        ? profileFormik.errors.mobileNumber
                        : undefined
                    }
                    helperText="Used for critical operational notifications"
                  >
                    <Input
                      id="mobileNumber"
                      name="mobileNumber"
                      value={profileFormik.values.mobileNumber ?? ""}
                      onChange={profileFormik.handleChange}
                      onBlur={profileFormik.handleBlur}
                    />
                  </FormFieldWrapper>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
                  <FormFieldWrapper
                    label="Email address"
                    htmlFor="email"
                    helperText="Primary login credential (managed by Supabase Auth)"
                  >
                    <Input
                      id="email"
                      value={initialProfile.email}
                      disabled
                      className="bg-muted/30 cursor-not-allowed border-dashed"
                    />
                  </FormFieldWrapper>

                  <FormFieldWrapper
                    label="Assigned System Role"
                    htmlFor="role"
                    helperText="Roles are strictly managed by system governance"
                  >
                    <div
                      id="role"
                      className="h-8.5 px-3 rounded-md border border-border bg-muted/30 flex items-center justify-between text-xs"
                    >
                      <span className="font-medium text-foreground">
                        {isAdmin ? "Platform Admin" : "Business Owner"}
                      </span>
                      <Badge variant="primary" className="text-[10px]">
                        {isAdmin ? "Platform Governance" : "1:1 Workspace Owner"}
                      </Badge>
                    </div>
                  </FormFieldWrapper>
                </div>

                <div className="flex justify-end pt-2">
                  <Button type="submit" size="sm" disabled={profileFormik.isSubmitting}>
                    {profileFormik.isSubmitting ? (
                      <span className="flex items-center gap-1.5">
                        <Spinner size="xs" />
                        Saving...
                      </span>
                    ) : (
                      "Save Profile Changes"
                    )}
                  </Button>
                </div>
              </form>
            </CardContent>
          </Card>

          {/* Section 2: Security & Password Change */}
          <Card>
            <CardHeader>
              <div className="flex items-center gap-3">
                <div className="h-8 w-8 rounded-md bg-primary/10 flex items-center justify-center text-primary shrink-0">
                  <Lock className="h-4 w-4" />
                </div>
                <div>
                  <CardTitle>Security & Password</CardTitle>
                  <CardDescription>
                    Verify your current password to set a new credential. Updating your password automatically invalidates other active device sessions.
                  </CardDescription>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              <form onSubmit={passwordFormik.handleSubmit} className="space-y-4">
                {passwordMessage && (
                  <div className="rounded-lg border border-emerald-500/30 bg-emerald-50/50 p-2.5 text-xs text-emerald-800 dark:bg-emerald-950/20 dark:text-emerald-300">
                    {passwordMessage}
                  </div>
                )}

                {passwordError && (
                  <div className="rounded-lg border border-rose-200 bg-rose-50 p-2.5 text-xs text-rose-800">
                    {passwordError}
                  </div>
                )}

                <FormFieldWrapper
                  label="Current password"
                  required
                  htmlFor="currentPassword"
                  error={
                    passwordFormik.touched.currentPassword
                      ? passwordFormik.errors.currentPassword
                      : undefined
                  }
                >
                  <div className="relative">
                    <Input
                      id="currentPassword"
                      name="currentPassword"
                      type={showCurrentPassword ? "text" : "password"}
                      autoComplete="current-password"
                      value={passwordFormik.values.currentPassword}
                      onChange={passwordFormik.handleChange}
                      onBlur={passwordFormik.handleBlur}
                      className="pr-9"
                    />
                    <button
                      type="button"
                      onClick={() => setShowCurrentPassword(!showCurrentPassword)}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground cursor-pointer"
                      aria-label={showCurrentPassword ? "Hide current password" : "Show current password"}
                    >
                      {showCurrentPassword ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
                    </button>
                  </div>
                </FormFieldWrapper>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <FormFieldWrapper
                    label="New password"
                    required
                    htmlFor="newPassword"
                    error={
                      passwordFormik.touched.newPassword
                        ? passwordFormik.errors.newPassword
                        : undefined
                    }
                  >
                    <div className="relative">
                      <Input
                        id="newPassword"
                        name="newPassword"
                        type={showNewPassword ? "text" : "password"}
                        autoComplete="new-password"
                        value={passwordFormik.values.newPassword}
                        onChange={passwordFormik.handleChange}
                        onBlur={passwordFormik.handleBlur}
                        className="pr-9"
                      />
                      <button
                        type="button"
                        onClick={() => setShowNewPassword(!showNewPassword)}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground cursor-pointer"
                        aria-label={showNewPassword ? "Hide new password" : "Show new password"}
                      >
                        {showNewPassword ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
                      </button>
                    </div>
                  </FormFieldWrapper>

                  <FormFieldWrapper
                    label="Confirm new password"
                    required
                    htmlFor="confirmPassword"
                    error={
                      passwordFormik.touched.confirmPassword
                        ? passwordFormik.errors.confirmPassword
                        : undefined
                    }
                  >
                    <Input
                      id="confirmPassword"
                      name="confirmPassword"
                      type={showNewPassword ? "text" : "password"}
                      autoComplete="new-password"
                      value={passwordFormik.values.confirmPassword}
                      onChange={passwordFormik.handleChange}
                      onBlur={passwordFormik.handleBlur}
                    />
                  </FormFieldWrapper>
                </div>

                {/* Password requirements indicators */}
                <div className="rounded-lg border border-border bg-muted/20 p-3 space-y-2">
                  <p className="text-[11px] font-semibold text-foreground">
                    Password Policy Standards
                  </p>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5 text-[10px]">
                    {passwordChecks.map((item) => (
                      <div
                        key={item.label}
                        className={`flex items-center gap-1.5 ${
                          item.met ? "text-emerald-600 font-medium" : "text-muted-foreground"
                        }`}
                      >
                        <div
                          className={`size-3.5 rounded-full flex items-center justify-center ${
                            item.met ? "bg-emerald-500/10 text-emerald-600" : "bg-muted text-muted-foreground"
                          }`}
                        >
                          {item.met ? <Check className="size-2.5 stroke-[3]" /> : "•"}
                        </div>
                        <span>{item.label}</span>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="flex justify-end pt-2">
                  <Button type="submit" size="sm" disabled={passwordFormik.isSubmitting}>
                    {passwordFormik.isSubmitting ? (
                      <span className="flex items-center gap-1.5">
                        <Spinner size="xs" />
                        Updating...
                      </span>
                    ) : (
                      "Update Password"
                    )}
                  </Button>
                </div>
              </form>
            </CardContent>
          </Card>

          {/* Section 3: Two-Factor Authentication (TOTP MFA) — Platform Admin only */}
          {isAdmin && (
            <Card>
            <CardHeader>
              <div className="flex items-center justify-between gap-3 flex-wrap">
                <div className="flex items-center gap-3">
                  <div className="h-8 w-8 rounded-md bg-primary/10 flex items-center justify-center text-primary shrink-0">
                    <KeyRound className="h-4 w-4" />
                  </div>
                  <div>
                    <CardTitle>Two-Factor Authentication (TOTP MFA)</CardTitle>
                    <CardDescription>
                      Protect your account with a time-based 6-digit authenticator app code. Verified AAL2 sessions are required for application access.
                    </CardDescription>
                  </div>
                </div>
                <Badge
                  variant={isAal2 ? "success" : "outline"}
                  className="text-[10px] font-mono"
                >
                  {isAal2
                    ? "AAL2 Verified"
                    : verifiedFactors.length > 0
                      ? "AAL1 — Code Required"
                      : "MFA Not Enrolled"}
                </Badge>
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              {mfaMessage && (
                <div className="rounded-lg border border-emerald-500/30 bg-emerald-50/50 p-2.5 text-xs text-emerald-800 dark:bg-emerald-950/20 dark:text-emerald-300">
                  {mfaMessage}
                </div>
              )}

              {mfaError && (
                <div className="rounded-lg border border-rose-200 bg-rose-50 p-2.5 text-xs text-rose-800">
                  {mfaError}
                </div>
              )}

              {/* State A: Already-enrolled verified factor(s) at AAL1 -> Challenge & Verify */}
              {!isAal2 && verifiedFactors.length > 0 && !pendingEnrollment && (
                <div className="rounded-lg border border-border bg-muted/20 p-4 space-y-3">
                  <p className="text-xs font-semibold text-foreground">
                    Verify Your Authenticator Code
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Select an enrolled authenticator and enter the current 6-digit code to elevate this session to AAL2.
                  </p>

                  {verifiedFactors.length > 1 && (
                    <FormFieldWrapper label="Authenticator Factor" htmlFor="mfaChallengeFactor">
                      <select
                        id="mfaChallengeFactor"
                        value={selectedChallengeFactorId}
                        onChange={(e) => setSelectedChallengeFactorId(e.target.value)}
                        className="h-9 w-full rounded-md border border-input bg-background px-3 text-xs"
                        disabled={mfaBusy}
                      >
                        {verifiedFactors.map((factor) => (
                          <option key={factor.id} value={factor.id}>
                            {factor.friendlyName}
                          </option>
                        ))}
                      </select>
                    </FormFieldWrapper>
                  )}

                  <div className="flex flex-col sm:flex-row gap-2 sm:items-end">
                    <div className="flex-1">
                      <FormFieldWrapper label="6-Digit Verification Code" htmlFor="totpChallengeCode">
                        <Input
                          id="totpChallengeCode"
                          inputMode="numeric"
                          autoComplete="one-time-code"
                          maxLength={6}
                          placeholder="000000"
                          value={totpCode}
                          onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                          disabled={mfaBusy}
                          className="font-mono tracking-widest"
                        />
                      </FormFieldWrapper>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      disabled={mfaBusy || totpCode.length !== 6 || !selectedChallengeFactorId}
                      onClick={() => handleVerifyTotp(selectedChallengeFactorId)}
                      className="cursor-pointer"
                    >
                      {mfaBusy ? "Verifying..." : "Verify & Unlock Session"}
                    </Button>
                  </div>
                </div>
              )}

              {/* State B: Pending enrollment QR + Secret + Required verification */}
              {pendingEnrollment && (
                <div className="rounded-lg border border-indigo-200 bg-indigo-50/40 dark:bg-indigo-950/10 p-4 space-y-4">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <p className="text-xs font-semibold text-foreground">
                        Complete Authenticator Setup ({pendingEnrollment.friendlyName})
                      </p>
                      <p className="text-[11px] text-muted-foreground">
                        Scan the QR code with your authenticator app, then enter the 6-digit verification code to activate MFA.
                      </p>
                    </div>
                    <Badge variant="outline" className="text-[10px]">
                      Unverified
                    </Badge>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-center">
                    <div className="flex justify-center p-3 rounded-lg bg-white border border-border">
                      {pendingQrDataUri ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={pendingQrDataUri}
                          alt="Authenticator setup QR code"
                          className="size-40 object-contain"
                        />
                      ) : (
                        <p className="text-xs text-muted-foreground">
                          QR preview unavailable; use the setup key.
                        </p>
                      )}
                    </div>

                    <div className="space-y-3">
                      <div className="space-y-1.5">
                        <label
                          htmlFor="totpManualSecret"
                          className="text-[11px] font-semibold text-foreground"
                        >
                          Manual Setup Key (Do not share)
                        </label>
                        <div className="flex gap-1.5">
                          <Input
                            id="totpManualSecret"
                            type={showTotpSecret ? "text" : "password"}
                            readOnly
                            value={pendingEnrollment.secret}
                            className="font-mono text-xs"
                          />
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => setShowTotpSecret((prev) => !prev)}
                            aria-label={showTotpSecret ? "Hide setup key" : "Reveal setup key"}
                          >
                            {showTotpSecret ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => handleCopySecret(pendingEnrollment.secret)}
                            aria-label="Copy setup key"
                          >
                            <Copy className="size-3.5" />
                          </Button>
                        </div>
                      </div>

                      <FormFieldWrapper label="Enter 6-Digit Verification Code" htmlFor="totpEnrollCode">
                        <Input
                          id="totpEnrollCode"
                          inputMode="numeric"
                          autoComplete="one-time-code"
                          maxLength={6}
                          placeholder="000000"
                          value={totpCode}
                          onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                          disabled={mfaBusy}
                          className="font-mono tracking-widest bg-background"
                        />
                      </FormFieldWrapper>

                      <div className="flex gap-2 justify-end">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={handleCancelTotpEnrollment}
                          disabled={mfaBusy}
                        >
                          Cancel Setup
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          disabled={mfaBusy || totpCode.length !== 6}
                          onClick={() => handleVerifyTotp(pendingEnrollment.factorId)}
                          className="cursor-pointer"
                        >
                          {mfaBusy ? "Verifying..." : "Verify & Activate MFA"}
                        </Button>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* State C: Recovery for stale unverified factors */}
              {!pendingEnrollment && unverifiedFactors.length > 0 && (
                <div className="rounded-lg border border-amber-200 bg-amber-50/50 p-3 space-y-2 text-xs">
                  <p className="font-semibold text-amber-950">
                    Incomplete Authenticator Setup Found
                  </p>
                  <p className="text-amber-900">
                    You have an unverified TOTP factor that was not completed. Remove the incomplete setup before enrolling again.
                  </p>
                  <div className="flex flex-wrap gap-2 pt-1">
                    {unverifiedFactors.map((factor) => (
                      <Button
                        key={factor.id}
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={mfaBusy}
                        onClick={() => handleRemoveFactor(factor.id)}
                        className="text-xs gap-1.5"
                      >
                        <Trash2 className="size-3.5" />
                        <span>Remove Incomplete ({factor.friendlyName})</span>
                      </Button>
                    ))}
                  </div>
                </div>
              )}

              {/* State D: Verified factors list (visible when AAL2 or summary) */}
              {verifiedFactors.length > 0 && (
                <div className="space-y-2">
                  <p className="text-xs font-semibold text-foreground">Enrolled Authenticators</p>
                  <div className="space-y-2">
                    {verifiedFactors.map((factor) => (
                      <div
                        key={factor.id}
                        className="flex items-center justify-between gap-3 rounded-lg border border-border p-3 text-xs"
                      >
                        <div>
                          <p className="font-medium text-foreground">{factor.friendlyName}</p>
                          <p className="text-[11px] text-muted-foreground">
                            TOTP Authenticator • Verified
                          </p>
                        </div>
                        {isAal2 && (
                          <AlertDialog>
                            <AlertDialogTrigger
                              className={cn(
                                buttonVariants({ variant: "outline", size: "sm" }),
                                "text-xs gap-1.5 cursor-pointer"
                              )}
                              disabled={mfaBusy}
                            >
                              <Trash2 className="size-3.5" />
                              <span>Remove</span>
                            </AlertDialogTrigger>
                            <AlertDialogContent className="max-w-md">
                              <AlertDialogHeader>
                                <AlertDialogTitle>Remove authenticator factor?</AlertDialogTitle>
                                <AlertDialogDescription className="text-xs text-muted-foreground">
                                  Removing {factor.friendlyName} will require another verified TOTP authenticator for future AAL2 sessions.
                                </AlertDialogDescription>
                              </AlertDialogHeader>
                              <AlertDialogFooter>
                                <AlertDialogCancel className="text-xs">Cancel</AlertDialogCancel>
                                <AlertDialogAction
                                  onClick={() => handleRemoveFactor(factor.id)}
                                  className="bg-destructive hover:bg-destructive/90 text-destructive-foreground text-xs"
                                >
                                  Remove Authenticator
                                </AlertDialogAction>
                              </AlertDialogFooter>
                            </AlertDialogContent>
                          </AlertDialog>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* State E: Start new enrollment (no verified factors OR adding backup factor at AAL2) */}
              {!pendingEnrollment && (verifiedFactors.length === 0 || isAal2) && (
                <div className="rounded-lg border border-border p-3.5 bg-muted/10 flex flex-col sm:flex-row gap-3 sm:items-end justify-between">
                  <div className="flex-1">
                    <FormFieldWrapper
                      label="Authenticator Label"
                      htmlFor="mfaFriendlyName"
                      helperText="Works with Google Authenticator, Authy, 1Password, or Microsoft Authenticator"
                    >
                      <Input
                        id="mfaFriendlyName"
                        value={friendlyNameInput}
                        onChange={(e) => setFriendlyNameInput(e.target.value)}
                        maxLength={64}
                        disabled={mfaBusy}
                      />
                    </FormFieldWrapper>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    disabled={mfaBusy}
                    onClick={handleStartTotpEnrollment}
                    className="cursor-pointer shrink-0"
                  >
                    {mfaBusy
                      ? "Preparing..."
                      : verifiedFactors.length === 0
                        ? "Set Up Authenticator App"
                        : "Add Backup Authenticator"}
                  </Button>
                </div>
              )}
            </CardContent>
            </Card>
          )}
        </div>

        {/* Right Column: Sessions & Logout */}
        <div className="space-y-6">
          <Card>
            <CardHeader>
              <div className="flex items-center gap-3">
                <div className="h-8 w-8 rounded-md bg-primary/10 flex items-center justify-center text-primary shrink-0">
                  <Smartphone className="h-4 w-4" />
                </div>
                <div>
                  <CardTitle>Active Sessions & Security</CardTitle>
                  <CardDescription>
                    Review and terminate active browser sessions.
                  </CardDescription>
                </div>
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="rounded-lg border border-border p-3 bg-muted/20 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-foreground">Current Session</span>
                  <Badge variant="success" className="text-[10px]">
                    Active Now
                  </Badge>
                </div>
                <p className="text-[11px] text-muted-foreground">
                  Authenticated as {initialProfile.email}
                </p>
                <p className="text-[10px] text-muted-foreground font-mono">
                  Session Policy: 7-day rolling inactivity timeout
                </p>
              </div>

              <Separator />

              <div className="space-y-2.5">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleLogout}
                  className="w-full justify-start text-xs cursor-pointer gap-2"
                >
                  <LogOut className="size-3.5 text-muted-foreground" />
                  Sign out of this device
                </Button>

                <AlertDialog>
                  <AlertDialogTrigger
                    className={cn(
                      buttonVariants({ variant: "destructive", size: "sm" }),
                      "w-full justify-start text-xs cursor-pointer gap-2"
                    )}
                  >
                    <AlertTriangle className="size-3.5" />
                    Sign out of all devices
                  </AlertDialogTrigger>
                  <AlertDialogContent className="max-w-md">
                    <AlertDialogHeader>
                      <AlertDialogTitle>Sign out of all devices?</AlertDialogTitle>
                      <AlertDialogDescription className="text-xs text-muted-foreground">
                        This will immediately revoke all active session refresh tokens across all browsers, tablets, and mobile devices. You will be required to sign in again.
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel className="text-xs">Cancel</AlertDialogCancel>
                      <AlertDialogAction
                        onClick={handleLogoutAll}
                        className="bg-destructive hover:bg-destructive/90 text-destructive-foreground text-xs"
                      >
                        Revoke All Sessions
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              </div>
            </CardContent>
          </Card>
        </div>
      </div>
    </ContentContainer>
  );

  if (isAdmin) {
    return <AdminShell shellContext={shellContext}>{innerContent}</AdminShell>;
  }

  return <AppShell shellContext={shellContext}>{innerContent}</AppShell>;
}
