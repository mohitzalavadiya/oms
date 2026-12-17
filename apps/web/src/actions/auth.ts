"use server";

import { cookies, headers } from "next/headers";
import { createClient } from "@/lib/supabase/server";
import {
  prisma,
  logAuditEvent,
  checkRateLimit,
  recordFailedAttempt,
  resetRateLimit,
  extractClientIp,
} from "@oms/database";

import {
  strictRegistrationSchema,
  validateStrictDto,
  forgotPasswordSchema,
  resetPasswordSchema,
  type RegistrationInput,
  type LoginInput,
  type ForgotPasswordInput,
  type ResetPasswordInput,
} from "@oms/shared";
import { provisionBusinessOwner } from "@/lib/auth/provisioning";
import { executeLogin } from "@/lib/auth/login-handler";
import {
  createSignedInactivityStamp,
  createSignedMfaOnboardingCookie,
  INACTIVITY_COOKIE_NAME,
  INACTIVITY_COOKIE_OPTIONS,
  MFA_ONBOARDING_COOKIE_NAME,
  MFA_ONBOARDING_COOKIE_OPTIONS,
} from "@/lib/auth/inactivity";

export interface ActionResult<T = unknown> {
  success: boolean;
  message?: string;
  error?: string;
  data?: T;
  redirectUrl?: string;
}

/**
 * Business Owner Registration Server Action.
 * Creates Supabase Auth identity, provisions User + Workspace in a single transaction,
 * and sets the session cookie.
 */
export async function registerAction(input: RegistrationInput): Promise<ActionResult> {
  try {
    // 1. Validate input strictly against shared Yup schema (reject unknown fields)
    const validated = await validateStrictDto(strictRegistrationSchema, input);

    // 2. Enforce IP-based registration abuse rate limit
    let clientIp = "unknown_source";
    try {
      const headerStore = await headers();
      clientIp = extractClientIp(headerStore);
    } catch {
      clientIp = "unknown_source";
    }

    const rateLimitCheck = await checkRateLimit({
      clientIp,
      type: "REGISTER",
    });

    if (!rateLimitCheck.allowed) {
      const retryMinutes = Math.max(1, Math.ceil((rateLimitCheck.retryAfterSeconds || 1800) / 60));
      return {
        success: false,
        error: `Too many registration attempts from your network. Please wait ${retryMinutes} minutes before trying again.`,
      };
    }

    await recordFailedAttempt({
      clientIp,
      type: "REGISTER",
    });

    const supabase = await createClient();

    // 3. Create the identity in Supabase Auth
    // Email confirmation is intentionally disabled for Phase 2 initial release
    const { data: authData, error: authError } = await supabase.auth.signUp({
      email: validated.email,
      password: validated.password,
      options: {
        data: {
          fullName: validated.fullName,
          businessName: validated.businessName,
          mobileNumber: validated.mobileNumber,
        },
      },
    });

    if (authError) {
      if (authError.message.toLowerCase().includes("already registered")) {
        return {
          success: false,
          error:
            "Unable to create account with the provided details. If you already have an account, please log in or reset your password.",
        };
      }
      return {
        success: false,
        error: "Failed to create account. Please verify your details and try again.",
      };
    }

    const authUser = authData.user;
    if (!authUser || (Array.isArray(authUser.identities) && authUser.identities.length === 0)) {
      return {
        success: false,
        error:
          "Unable to create account with the provided details. If you already have an account, please log in or reset your password.",
      };
    }

    // 3. Atomically provision the OMS User and Workspace
    await provisionBusinessOwner({
      authUserId: authUser.id,
      email: validated.email,
      fullName: validated.fullName,
      mobileNumber: validated.mobileNumber,
      businessName: validated.businessName,
      legalName: validated.legalName,
      address: validated.address,
      city: validated.city,
      pincode: validated.pincode,
      state: validated.state,
      gstin: validated.gstin,
    });

    // 4. Require email confirmation before any onboarding session or TOTP enrollment.
    // Even if a stale session existed or Supabase returned a session for an unconfirmed email,
    // clear local session state and route strictly to /verify-email.
    if (!authUser.email_confirmed_at || !authData.session) {
      try {
        await supabase.auth.signOut({ scope: "local" });
        const cookieStore = await cookies();
        cookieStore.delete(INACTIVITY_COOKIE_NAME);
        cookieStore.delete(MFA_ONBOARDING_COOKIE_NAME);
      } catch {
        // Ignored
      }
      return {
        success: true,
        message: "Verification code sent. Please verify your email to continue.",
        redirectUrl: `/verify-email?email=${encodeURIComponent(validated.email)}`,
      };
    }

    try {
      const cookieStore = await cookies();
      const [inactivityStamp, onboardingCookie] = await Promise.all([
        createSignedInactivityStamp(authUser.id),
        createSignedMfaOnboardingCookie(authUser.id),
      ]);
      cookieStore.set(INACTIVITY_COOKIE_NAME, inactivityStamp, INACTIVITY_COOKIE_OPTIONS);
      cookieStore.set(MFA_ONBOARDING_COOKIE_NAME, onboardingCookie, MFA_ONBOARDING_COOKIE_OPTIONS);
    } catch (cookieErr) {
      console.warn("Could not set initial inactivity stamp:", cookieErr);
    }

    return {
      success: true,
      message: "Account created. Please complete mandatory Two-Factor Authentication setup.",
      redirectUrl: "/mfa/enroll",
    };
  } catch (err: unknown) {
    // Never log raw Yup errors (err.value contains plaintext passwords)
    console.error("[Register Error]", err instanceof Error ? err.message : "Validation or registration error");
    if (err && typeof err === "object" && "errors" in err && Array.isArray((err as { errors: unknown[] }).errors)) {
      return {
        success: false,
        error: (err as { errors: string[] }).errors[0],
      };
    }
    return {
      success: false,
      error: "An unexpected error occurred during registration. Please verify your details and try again.",
    };
  }
}

/**
 * Login Server Action.
 * Authenticates credentials via Supabase Auth, resolves the OMS User,
 * rejects suspended accounts, enforces multi-layer PostgreSQL rate limiting,
 * and establishes the session cookie and inactivity window.
 */
export async function loginAction(input: LoginInput): Promise<ActionResult> {
  const supabase = await createClient();
  const cookieStore = await cookies();

  return executeLogin(input, {
    async getClientIp() {
      let clientIp = "unknown_source";
      try {
        const headerStore = await headers();
        clientIp = extractClientIp(headerStore);
      } catch {
        clientIp = "unknown_source";
      }
      return clientIp;
    },
    checkRateLimit: (params) => checkRateLimit(params),
    recordFailedAttempt: async (params) => {
      await recordFailedAttempt(params);
    },
    resetRateLimit: (params) => resetRateLimit(params),
    async signInWithPassword({ email, password }) {
      const { data, error } = await supabase.auth.signInWithPassword({ email, password });
      return {
        user: data.user ?? null,
        error: error
          ? {
              message: error.message,
              name: error.name,
              status: (error as { status?: number }).status,
              code: (error as { code?: string }).code,
            }
          : null,
      };
    },
    async signOutLocal() {
      await supabase.auth.signOut({ scope: "local" });
    },
    findUserByAuthId: (authUserId) =>
      prisma.user.findUnique({
        where: { authUserId },
        include: { workspace: true },
      }),
    findUserByEmail: (email) =>
      prisma.user.findUnique({
        where: { email },
        include: { workspace: true },
      }),
    provisionBusinessOwner: (params) => provisionBusinessOwner(params),
    async setInactivityCookie(authUserId) {
      const inactivityStamp = await createSignedInactivityStamp(authUserId);
      cookieStore.set(INACTIVITY_COOKIE_NAME, inactivityStamp, INACTIVITY_COOKIE_OPTIONS);
    },
    async deleteInactivityCookie() {
      cookieStore.delete(INACTIVITY_COOKIE_NAME);
    },
    async logAuditEvent(params) {
      await logAuditEvent(params);
    },
  });
  // Role redirect contract enforced in executeLogin: user?.role === "PLATFORM_ADMIN" ? "/admin" : "/"
}

/**
 * Forgot Password Server Action.
 * Dispatches a password recovery email via Supabase Auth.
 * Enforces rate limiting per email and per IP to prevent spamming.
 * Never leaks whether an account exists.
 */
export async function forgotPasswordAction(input: ForgotPasswordInput): Promise<ActionResult> {
  try {
    const validated = await forgotPasswordSchema.validate(input);

    let clientIp = "unknown_source";
    try {
      const headerStore = await headers();
      clientIp = extractClientIp(headerStore);
    } catch {
      clientIp = "unknown_source";
    }

    // 1. Check recovery rate limits
    const rateLimitCheck = await checkRateLimit({
      email: validated.email,
      clientIp,
      type: "RECOVERY",
    });

    if (!rateLimitCheck.allowed) {
      // Generic response preserved even when throttled to prevent account enumeration
      return {
        success: true,
        message: "If an account exists with this email address, password recovery instructions have been sent.",
      };
    }

    // 2. Record the recovery request attempt
    await recordFailedAttempt({
      email: validated.email,
      clientIp,
      type: "RECOVERY",
    });

    const supabase = await createClient();
    const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || "http://localhost:3002";
    const redirectTo = `${siteUrl}/auth/callback?next=/reset-password`;

    await supabase.auth.resetPasswordForEmail(validated.email, {
      redirectTo,
    });

    return {
      success: true,
      message: "If an account exists with this email address, password recovery instructions have been sent.",
    };
  } catch (err: unknown) {
    console.error("[Forgot Password Error]", err instanceof Error ? err.message : "Recovery request error");
    // Generic response to avoid email enumeration
    return {
      success: true,
      message: "If an account exists with this email address, password recovery instructions have been sent.",
    };
  }
}


/**
 * Reset Password Server Action.
 * Updates password for an active recovery session and revokes other sessions.
 */
export async function resetPasswordAction(input: ResetPasswordInput): Promise<ActionResult> {
  try {
    const validated = await resetPasswordSchema.validate(input);

    const supabase = await createClient();

    const { data: userData, error: userError } = await supabase.auth.getUser();
    if (userError || !userData.user) {
      return {
        success: false,
        error: "Your password reset session has expired or is invalid. Please request a new code.",
      };
    }

    // Enforce MFA protection during password recovery: email OTP must not bypass enrolled TOTP
    const [{ data: factorData }, { data: aalData }] = await Promise.all([
      supabase.auth.mfa.listFactors(),
      supabase.auth.mfa.getAuthenticatorAssuranceLevel(),
    ]);
    const verifiedTotpFactors = (factorData?.totp ?? []).filter((f) => f.status === "verified");
    if (verifiedTotpFactors.length > 0 && aalData?.currentLevel !== "aal2") {
      return {
        success: false,
        error: "Two-factor authentication verification is required before resetting your password.",
      };
    }

    const { error: updateError } = await supabase.auth.updateUser({
      password: validated.password,
    });

    if (updateError) {
      const record =
        typeof updateError === "object" ? (updateError as unknown as Record<string, unknown>) : {};
      const safeError = {
        code: typeof record.code === "string" && record.code.trim() ? record.code.trim() : null,
        status:
          typeof record.status === "number" && Number.isFinite(record.status) ? record.status : null,
        message:
          typeof record.message === "string" && record.message.trim() ? record.message.trim() : null,
      };
      console.error("[Reset Password Update Error]", safeError);

      let mappedMessage = "Failed to update password. Please verify your recovery session and try again.";
      switch (safeError.code) {
        case "same_password":
          mappedMessage = "New password must be different from your current password.";
          break;
        case "weak_password":
          mappedMessage = "Password does not meet security requirements. Please choose a stronger password.";
          break;
        case "reauthentication_needed":
        case "session_not_found":
        case "session_expired":
          mappedMessage =
            "Your password reset session has expired or requires fresh verification. Please request a new recovery code.";
          break;
        default:
          break;
      }

      return {
        success: false,
        error: mappedMessage,
      };
    }

    // Invalidate existing sessions across other devices
    try {
      await supabase.auth.signOut({ scope: "others" });
    } catch {
      // Ignored if unsupported by provider version
    }

    // Log audit event
    const omsUser = await prisma.user.findUnique({
      where: { authUserId: userData.user.id },
      include: { workspace: true },
    });

    if (omsUser) {
      await prisma.user.update({
        where: { id: omsUser.id },
        data: { passwordChangedAt: new Date() },
      });
      await logAuditEvent({
        actorId: omsUser.id,
        workspaceId: omsUser.workspace?.id,
        action: "PASSWORD_RESET_COMPLETED",
        resource: "User",
        resourceId: omsUser.id,
      });
    }

    // Sign out recovery session so user must authenticate cleanly via /login (never dashboard direct access)
    try {
      await supabase.auth.signOut({ scope: "local" });
      const cookieStore = await cookies();
      cookieStore.delete(INACTIVITY_COOKIE_NAME);
    } catch {
      // Ignored
    }

    return {
      success: true,
      message: "Your password has been reset successfully. Please sign in with your new password.",
      redirectUrl: "/login?reset=success",
    };
  } catch (err: unknown) {
    // Never log raw Yup errors (err.value contains plaintext passwords)
    console.error("[Reset Password Error]", err instanceof Error ? err.message : "Password reset error");
    return {
      success: false,
      error: "Failed to reset password. Please verify the password requirements and try again.",
    };
  }
}

/**
 * Logout Server Action (Current Device).
 */
export async function logoutAction(): Promise<ActionResult> {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();

    if (user) {
      const omsUser = await prisma.user.findUnique({ where: { authUserId: user.id } });
      if (omsUser) {
        await logAuditEvent({
          actorId: omsUser.id,
          action: "USER_LOGGED_OUT",
          resource: "Session",
          resourceId: user.id,
        });
      }
    }

    await supabase.auth.signOut({ scope: "local" });

    try {
      const cookieStore = await cookies();
      cookieStore.delete(INACTIVITY_COOKIE_NAME);
      cookieStore.delete(MFA_ONBOARDING_COOKIE_NAME);
    } catch {
      // Ignored
    }

    return {
      success: true,
      redirectUrl: "/login",
    };
  } catch (err) {
    console.error("[Logout Error]", err);
    return {
      success: true,
      redirectUrl: "/login",
    };
  }
}

/**
 * Logout All Devices Server Action.
 */
export async function logoutAllDevicesAction(): Promise<ActionResult> {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();

    if (user) {
      const omsUser = await prisma.user.findUnique({ where: { authUserId: user.id } });
      if (omsUser) {
        await logAuditEvent({
          actorId: omsUser.id,
          action: "SESSION_REVOKED_ALL",
          resource: "Session",
          resourceId: user.id,
        });
      }
    }

    await supabase.auth.signOut({ scope: "global" });

    try {
      const cookieStore = await cookies();
      cookieStore.delete(INACTIVITY_COOKIE_NAME);
      cookieStore.delete(MFA_ONBOARDING_COOKIE_NAME);
    } catch {
      // Ignored
    }

    return {
      success: true,
      redirectUrl: "/login",
    };
  } catch (err) {
    console.error("[Logout All Error]", err);
    return {
      success: true,
      redirectUrl: "/login",
    };
  }
}

/**
 * Verifies a 6-digit signup email OTP via Supabase Auth, establishes the inactivity stamp,
 * and routes Business Owners to mandatory TOTP enrollment.
 */
export async function verifyEmailOtpAction(input: {
  email: string;
  code: string;
}): Promise<ActionResult> {
  try {
    const email = String(input.email ?? "").trim().toLowerCase();
    const token = String(input.code ?? "").replace(/\D/g, "");
    if (!email || token.length !== 6) {
      return { success: false, error: "Please enter a valid 6-digit verification code." };
    }

    let clientIp = "unknown_source";
    try {
      clientIp = extractClientIp(await headers());
    } catch {
      clientIp = "unknown_source";
    }

    const rateLimitCheck = await checkRateLimit({ email, clientIp, type: "LOGIN" });
    if (!rateLimitCheck.allowed) {
      const retryMinutes = Math.max(1, Math.ceil((rateLimitCheck.retryAfterSeconds || 900) / 60));
      return {
        success: false,
        error: `Too many verification attempts. Please wait ${retryMinutes} minutes and try again.`,
      };
    }

    const supabase = await createClient();
    const { data, error } = await supabase.auth.verifyOtp({
      email,
      token,
      type: "signup",
    });

    if (error || !data.user) {
      await recordFailedAttempt({ email, clientIp, type: "LOGIN" });
      const msg = (error?.message ?? "").toLowerCase();
      if (msg.includes("expired")) {
        return { success: false, error: "This verification code has expired. Please request a new code." };
      }
      return { success: false, error: "Invalid or already-used verification code. Please try again." };
    }

    const omsUser = await prisma.user.findUnique({
      where: { authUserId: data.user.id },
      select: { id: true, role: true, status: true },
    });
    if (!omsUser || omsUser.status === "SUSPENDED" || omsUser.role !== "BUSINESS_OWNER") {
      await supabase.auth.signOut({ scope: "local" });
      return { success: false, error: "Account is not eligible for Business Owner onboarding." };
    }

    try {
      const cookieStore = await cookies();
      const [stamp, onboardingCookie] = await Promise.all([
        createSignedInactivityStamp(data.user.id),
        createSignedMfaOnboardingCookie(data.user.id),
      ]);
      cookieStore.set(INACTIVITY_COOKIE_NAME, stamp, INACTIVITY_COOKIE_OPTIONS);
      cookieStore.set(MFA_ONBOARDING_COOKIE_NAME, onboardingCookie, MFA_ONBOARDING_COOKIE_OPTIONS);
    } catch {
      // Ignored
    }

    return {
      success: true,
      message: "Email verified. Complete two-factor authentication setup to continue.",
      redirectUrl: "/mfa/enroll",
    };
  } catch (err) {
    console.error("[Verify Email OTP Error]", err instanceof Error ? err.message : "OTP error");
    return { success: false, error: "Unable to verify email code. Please try again." };
  }
}

/**
 * Resends the 6-digit signup email verification OTP with rate limiting and non-enumeration.
 */
export async function resendSignupOtpAction(input: { email: string }): Promise<ActionResult> {
  const genericMsg =
    "If an unverified account exists for this email, a new 6-digit verification code has been sent.";
  try {
    const email = String(input.email ?? "").trim().toLowerCase();
    if (!email) {
      return { success: false, error: "Email address is required." };
    }

    let clientIp = "unknown_source";
    try {
      clientIp = extractClientIp(await headers());
    } catch {
      clientIp = "unknown_source";
    }

    const rateLimitCheck = await checkRateLimit({ email, clientIp, type: "RECOVERY" });
    if (!rateLimitCheck.allowed) {
      return { success: true, message: genericMsg };
    }

    await recordFailedAttempt({ email, clientIp, type: "RECOVERY" });
    const supabase = await createClient();
    await supabase.auth.resend({ type: "signup", email });
    return { success: true, message: genericMsg };
  } catch {
    return { success: true, message: genericMsg };
  }
}

/**
 * Verifies a 6-digit password-recovery OTP and checks whether TOTP MFA verification is required.
 */
export async function verifyRecoveryOtpAction(input: {
  email: string;
  code: string;
}): Promise<
  ActionResult & { mfaRequired?: boolean; factorId?: string | null }
> {
  try {
    const email = String(input.email ?? "").trim().toLowerCase();
    const token = String(input.code ?? "").replace(/\D/g, "");
    if (!email || token.length !== 6) {
      return { success: false, error: "Please enter a valid 6-digit recovery code." };
    }

    let clientIp = "unknown_source";
    try {
      clientIp = extractClientIp(await headers());
    } catch {
      clientIp = "unknown_source";
    }

    const rateLimitCheck = await checkRateLimit({ email, clientIp, type: "RECOVERY" });
    if (!rateLimitCheck.allowed) {
      const retryMinutes = Math.max(1, Math.ceil((rateLimitCheck.retryAfterSeconds || 900) / 60));
      return {
        success: false,
        error: `Too many recovery attempts. Please wait ${retryMinutes} minutes and try again.`,
      };
    }

    const supabase = await createClient();
    const { data, error } = await supabase.auth.verifyOtp({
      email,
      token,
      type: "recovery",
    });

    if (error || !data.user) {
      await recordFailedAttempt({ email, clientIp, type: "RECOVERY" });
      return { success: false, error: "Invalid or expired recovery code. Please request a new code." };
    }

    // Establish a fresh inactivity stamp for the recovery session so MFA challenge
    // and password reset actions do not reject a stale or missing inactivity cookie.
    try {
      const cookieStore = await cookies();
      const [stamp, onboardingCookie] = await Promise.all([
        createSignedInactivityStamp(data.user.id),
        createSignedMfaOnboardingCookie(data.user.id),
      ]);
      cookieStore.set(INACTIVITY_COOKIE_NAME, stamp, INACTIVITY_COOKIE_OPTIONS);
      cookieStore.set(MFA_ONBOARDING_COOKIE_NAME, onboardingCookie, MFA_ONBOARDING_COOKIE_OPTIONS);
    } catch {
      // Ignored
    }

    const [{ data: factorData }, { data: aalData }] = await Promise.all([
      supabase.auth.mfa.listFactors(),
      supabase.auth.mfa.getAuthenticatorAssuranceLevel(),
    ]);
    const verifiedTotpFactors = (factorData?.totp ?? []).filter((f) => f.status === "verified");
    const mfaRequired = verifiedTotpFactors.length > 0 && aalData?.currentLevel !== "aal2";

    return {
      success: true,
      mfaRequired,
      factorId: verifiedTotpFactors[0]?.id ?? null,
    };
  } catch (err) {
    console.error("[Verify Recovery OTP Error]", err instanceof Error ? err.message : "Recovery OTP error");
    return { success: false, error: "Unable to verify recovery code. Please try again." };
  }
}
