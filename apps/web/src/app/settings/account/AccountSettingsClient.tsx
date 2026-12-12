"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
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
import { updateAccountProfileAction, changePasswordAction } from "@/actions/account";
import { logoutAction, logoutAllDevicesAction } from "@/actions/auth";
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
}

export function AccountSettingsClient({
  shellContext,
  initialProfile,
}: AccountSettingsClientProps) {
  const router = useRouter();
  const [showCurrentPassword, setShowCurrentPassword] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [profileMessage, setProfileMessage] = useState<string | null>(null);
  const [passwordMessage, setPasswordMessage] = useState<string | null>(null);
  const [passwordError, setPasswordError] = useState<string | null>(null);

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
          setPasswordMessage("Your password was updated. Other sessions are signed out.");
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
    { label: "8+ characters", met: pwd.length >= PASSWORD_REGEX.MIN_LENGTH },
    { label: "Uppercase letter", met: PASSWORD_REGEX.HAS_UPPERCASE.test(pwd) },
    { label: "Lowercase letter", met: PASSWORD_REGEX.HAS_LOWERCASE.test(pwd) },
    { label: "Numeric digit", met: PASSWORD_REGEX.HAS_NUMBER.test(pwd) },
    { label: "Special character", met: PASSWORD_REGEX.HAS_SPECIAL.test(pwd) },
  ];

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
