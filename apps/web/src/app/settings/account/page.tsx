"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useFormik } from "formik";
import { AppShell } from "@/components/layout/AppShell";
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

export default function AccountSettingsPage() {
  const router = useRouter();
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [profileMessage, setProfileMessage] = useState<string | null>(null);
  const [passwordMessage, setPasswordMessage] = useState<string | null>(null);

  // Profile Formik
  const profileFormik = useFormik<UpdateAccountProfileInput>({
    initialValues: {
      fullName: "Mohit Patel",
      mobileNumber: "9876543210",
    },
    validationSchema: updateAccountProfileSchema,
    onSubmit: async (values, { setSubmitting }) => {
      setProfileMessage(null);
      try {
        const result = await updateAccountProfileAction(values);
        if (result.success) {
          toast.success("Profile updated successfully!");
          setProfileMessage("Your personal profile details have been saved.");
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

  // Password Change Formik
  const passwordFormik = useFormik<ChangePasswordInput>({
    initialValues: {
      newPassword: "",
      confirmPassword: "",
    },
    validationSchema: changePasswordSchema,
    onSubmit: async (values, { setSubmitting, resetForm }) => {
      setPasswordMessage(null);
      try {
        const result = await changePasswordAction(values);
        if (result.success) {
          toast.success("Password changed successfully!", {
            description: "All other device sessions have been revoked.",
          });
          resetForm();
          setPasswordMessage("Your password was updated. Other sessions are signed out.");
        } else {
          toast.error(result.error || "Failed to change password.");
        }
      } catch {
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

  return (
    <AppShell>
      <ContentContainer className="space-y-6">
        <PageHeader
          title="Account Settings"
          description="Manage your personal profile, credentials and active device sessions"
          badge={
            <Badge variant="outline" className="text-xs border-primary/30 text-primary gap-1">
              <ShieldCheck className="size-3 text-emerald-600 inline" />
              Business Owner Account
            </Badge>
          }
        />

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Left Column: Account Profile & Password */}
          <div className="lg:col-span-2 space-y-6">
            {/* Section 1: Personal Profile */}
            <Card className="rounded-2xl border-border/80 shadow-2xs bg-white">
              <CardHeader className="pb-4">
                <div className="flex items-center gap-3">
                  <div className="size-8 rounded-xl bg-blue-50 border border-blue-100/80 text-primary flex items-center justify-center shrink-0">
                    <User className="size-4" />
                  </div>
                  <div>
                    <CardTitle className="text-sm font-semibold">Personal Information</CardTitle>
                    <CardDescription className="text-xs">
                      Your identity details associated with your business workspace ownership.
                    </CardDescription>
                  </div>
                </div>
              </CardHeader>
              <CardContent>
                <form onSubmit={profileFormik.handleSubmit} className="space-y-4">
                  {profileMessage && (
                    <div className="rounded-xl border border-emerald-500/30 bg-emerald-50 p-2.5 text-xs text-emerald-800">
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
                        className="h-9 text-xs"
                      />
                    </FormFieldWrapper>

                    <FormFieldWrapper
                      label="Mobile number"
                      htmlFor="mobileNumber"
                      error={profileFormik.touched.mobileNumber ? profileFormik.errors.mobileNumber : undefined}
                      helperText="Used for critical operational notifications"
                    >
                      <Input
                        id="mobileNumber"
                        name="mobileNumber"
                        value={profileFormik.values.mobileNumber}
                        onChange={profileFormik.handleChange}
                        onBlur={profileFormik.handleBlur}
                        className="h-9 text-xs"
                      />
                    </FormFieldWrapper>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2">
                    <FormFieldWrapper
                      label="Email address"
                      htmlFor="email"
                      helperText="Primary login credential (managed by Supabase Auth)"
                    >
                      <Input
                        id="email"
                        value="mohit@merchant.com"
                        disabled
                        className="h-9 text-xs bg-slate-50/80 text-slate-500 cursor-not-allowed border-dashed"
                      />
                    </FormFieldWrapper>

                    <FormFieldWrapper
                      label="Assigned System Role"
                      htmlFor="role"
                      helperText="Roles are strictly managed by system governance"
                    >
                      <div className="h-9 px-3 rounded-xl border border-border/80 bg-slate-50/60 flex items-center justify-between text-xs">
                        <span className="font-semibold text-slate-800">Business Owner</span>
                        <Badge variant="primary" className="text-[10px]">
                          1:1 Workspace Owner
                        </Badge>
                      </div>
                    </FormFieldWrapper>
                  </div>

                  <div className="flex justify-end pt-2">
                    <Button
                      type="submit"
                      size="sm"
                      className="cursor-pointer font-semibold bg-primary hover:bg-[#1E40AF] text-white shadow-xs rounded-xl h-9 px-4 text-xs"
                      disabled={profileFormik.isSubmitting}
                    >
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
            <Card className="rounded-2xl border-border/80 shadow-2xs bg-white">
              <CardHeader className="pb-4">
                <div className="flex items-center gap-3">
                  <div className="size-8 rounded-xl bg-blue-50 border border-blue-100/80 text-primary flex items-center justify-center shrink-0">
                    <Lock className="size-4" />
                  </div>
                  <div>
                    <CardTitle className="text-sm font-semibold">Security & Password</CardTitle>
                    <CardDescription className="text-xs">
                      Change your password to maintain account security. Updating your password automatically invalidates other active device sessions.
                    </CardDescription>
                  </div>
                </div>
              </CardHeader>
              <CardContent>
                <form onSubmit={passwordFormik.handleSubmit} className="space-y-4">
                  {passwordMessage && (
                    <div className="rounded-xl border border-emerald-500/30 bg-emerald-50 p-2.5 text-xs text-emerald-800">
                      {passwordMessage}
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <FormFieldWrapper
                      label="New password"
                      required
                      htmlFor="newPassword"
                      error={passwordFormik.touched.newPassword ? passwordFormik.errors.newPassword : undefined}
                    >
                      <div className="relative">
                        <Input
                          id="newPassword"
                          name="newPassword"
                          type={showNewPassword ? "text" : "password"}
                          value={passwordFormik.values.newPassword}
                          onChange={passwordFormik.handleChange}
                          onBlur={passwordFormik.handleBlur}
                          className="h-9 text-xs pr-9"
                        />
                        <button
                          type="button"
                          onClick={() => setShowNewPassword(!showNewPassword)}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-foreground cursor-pointer"
                          aria-label={showNewPassword ? "Hide password" : "Show password"}
                        >
                          {showNewPassword ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
                        </button>
                      </div>
                    </FormFieldWrapper>

                    <FormFieldWrapper
                      label="Confirm new password"
                      required
                      htmlFor="confirmPassword"
                      error={passwordFormik.touched.confirmPassword ? passwordFormik.errors.confirmPassword : undefined}
                    >
                      <Input
                        id="confirmPassword"
                        name="confirmPassword"
                        type={showNewPassword ? "text" : "password"}
                        value={passwordFormik.values.confirmPassword}
                        onChange={passwordFormik.handleChange}
                        onBlur={passwordFormik.handleBlur}
                        className="h-9 text-xs"
                      />
                    </FormFieldWrapper>
                  </div>

                  {/* Password requirements indicators */}
                  <div className="rounded-xl border border-border/70 bg-slate-50/70 p-3 space-y-2">
                    <p className="text-[11px] font-semibold text-foreground">Password Policy Standards</p>
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5 text-[10px]">
                      {passwordChecks.map((item) => (
                        <div
                          key={item.label}
                          className={`flex items-center gap-1.5 ${
                            item.met ? "text-emerald-700 font-medium" : "text-slate-400"
                          }`}
                        >
                          <div
                            className={`size-3.5 rounded-full flex items-center justify-center ${
                              item.met ? "bg-emerald-100 text-emerald-700" : "bg-slate-200/80 text-slate-400"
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
                    <Button
                      type="submit"
                      size="sm"
                      className="cursor-pointer font-semibold bg-primary hover:bg-[#1E40AF] text-white shadow-xs rounded-xl h-9 px-4 text-xs"
                      disabled={passwordFormik.isSubmitting}
                    >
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
            <Card className="rounded-2xl border-border/80 shadow-2xs bg-white">
              <CardHeader className="pb-3">
                <div className="flex items-center gap-3">
                  <div className="size-8 rounded-xl bg-blue-50 border border-blue-100/80 text-primary flex items-center justify-center shrink-0">
                    <Smartphone className="size-4" />
                  </div>
                  <div>
                    <CardTitle className="text-sm font-semibold">Active Sessions & Security</CardTitle>
                    <CardDescription className="text-xs">
                      Review and terminate active browser sessions.
                    </CardDescription>
                  </div>
                </div>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="rounded-xl border border-border/80 p-3 bg-slate-50/70 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-foreground">Current Session</span>
                    <Badge variant="success" className="text-[10px]">
                      Active Now
                    </Badge>
                  </div>
                  <p className="text-[11px] text-muted-foreground">
                    Connected from Surat, India · Chrome on Windows
                  </p>
                  <p className="text-[10px] text-muted-foreground font-mono">
                    Session Policy: 7-day inactivity timeout
                  </p>
                </div>

                <Separator />

                <div className="space-y-3">
                  {/* Logout current device */}
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={handleLogout}
                    className="w-full justify-start text-xs cursor-pointer gap-2 rounded-xl h-9"
                  >
                    <LogOut className="size-3.5 text-slate-500" />
                    Sign out of this device
                  </Button>

                  {/* Logout all devices confirmation dialog */}
                  <AlertDialog>
                    <AlertDialogTrigger
                      className={cn(
                        buttonVariants({ variant: "destructive", size: "sm" }),
                        "w-full justify-start text-xs cursor-pointer gap-2 rounded-xl h-9"
                      )}
                    >
                      <AlertTriangle className="size-3.5" />
                      Sign out of all devices
                    </AlertDialogTrigger>
                    <AlertDialogContent className="max-w-md rounded-2xl">
                      <AlertDialogHeader>
                        <AlertDialogTitle>Sign out of all devices?</AlertDialogTitle>
                        <AlertDialogDescription className="text-xs text-muted-foreground">
                          This will immediately revoke all active session refresh tokens across all browsers, tablets, and mobile devices. You will be required to sign in again.
                        </AlertDialogDescription>
                      </AlertDialogHeader>
                      <AlertDialogFooter>
                        <AlertDialogCancel className="text-xs rounded-xl">Cancel</AlertDialogCancel>
                        <AlertDialogAction
                          onClick={handleLogoutAll}
                          className="bg-destructive hover:bg-destructive/90 text-destructive-foreground text-xs rounded-xl"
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
    </AppShell>
  );
}
