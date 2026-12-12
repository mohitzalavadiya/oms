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
  loginSchema,
  forgotPasswordSchema,
  resetPasswordSchema,
  type RegistrationInput,
  type LoginInput,
  type ForgotPasswordInput,
  type ResetPasswordInput,
} from "@oms/shared";
import { provisionBusinessOwner } from "@/lib/auth/provisioning";
import {
  createSignedInactivityStamp,
  INACTIVITY_COOKIE_NAME,
  INACTIVITY_COOKIE_OPTIONS,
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
    if (!authUser) {
      return {
        success: false,
        error: "Authentication service did not return a valid user identity.",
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

    // 4. Establish 7-day inactivity timestamp
    try {
      const cookieStore = await cookies();
      const inactivityStamp = await createSignedInactivityStamp(authUser.id);
      cookieStore.set(INACTIVITY_COOKIE_NAME, inactivityStamp, INACTIVITY_COOKIE_OPTIONS);
    } catch (cookieErr) {
      console.warn("Could not set initial inactivity stamp:", cookieErr);
    }

    return {
      success: true,
      message: "Registration successful. Welcome to OMS!",
      redirectUrl: "/",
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
  try {
    const validated = await loginSchema.validate(input);

    // 1. Identify client source using trusted proxy strategy
    let clientIp = "unknown_source";
    try {
      const headerStore = await headers();
      clientIp = extractClientIp(headerStore);
    } catch {
      clientIp = "unknown_source";
    }

    // 2. Check active rate-limiting cooldowns before contacting authentication service
    const rateLimitCheck = await checkRateLimit({
      email: validated.email,
      clientIp,
      type: "LOGIN",
    });

    if (!rateLimitCheck.allowed) {
      const retryMinutes = Math.max(1, Math.ceil((rateLimitCheck.retryAfterSeconds || 900) / 60));
      return {
        success: false,
        error: `Too many failed login attempts. Please wait ${retryMinutes} minutes before trying again.`,
      };
    }

    const supabase = await createClient();

    // 3. Attempt credential verification with Supabase Auth
    const { data, error } = await supabase.auth.signInWithPassword({
      email: validated.email,
      password: validated.password,
    });

    if (error || !data.user) {
      // Record failed authentication attempt atomically in PostgreSQL
      await recordFailedAttempt({
        email: validated.email,
        clientIp,
        type: "LOGIN",
      });

      // Generic error message to prevent account enumeration
      return {
        success: false,
        error: "Invalid email address or password.",
      };
    }

    // Resolve OMS User from database BEFORE clearing rate limit so suspended accounts
    // cannot bypass repeated login throttling
    let user = await prisma.user.findUnique({
      where: { authUserId: data.user.id },
      include: { workspace: true },
    });

    // Safe recovery for partial/incomplete provisioning (auth succeeded previously but db was missing)
    if (!user) {
      const meta = data.user.user_metadata || {};
      const fullName = (meta.fullName as string) || data.user.email?.split("@")[0] || "Business Owner";
      const businessName = (meta.businessName as string) || `${fullName}'s Workspace`;
      const mobileNumber = meta.mobileNumber as string | undefined;

      const prov = await provisionBusinessOwner({
        authUserId: data.user.id,
        email: data.user.email!,
        fullName,
        businessName,
        mobileNumber,
      });

      user = await prisma.user.findUnique({
        where: { id: prov.userId },
        include: { workspace: true },
      });
    }

    if (user && user.status === "SUSPENDED") {
      await supabase.auth.signOut({ scope: "local" });
      try {
        const cookieStore = await cookies();
        cookieStore.delete(INACTIVITY_COOKIE_NAME);
      } catch {
        // Ignored
      }
      return {
        success: false,
        error: "Your account has been suspended. Please contact platform support.",
      };
    }

    // 4. Active account verified: Reset failed attempt counters for this account/source
    await resetRateLimit({
      email: validated.email,
      clientIp,
      type: "LOGIN",
    });

    // Safe recovery: If Business Owner has no workspace yet, re-provision and reload workspace ID
    if (user && !user.workspace && user.role === "BUSINESS_OWNER") {
      const businessName = (data.user.user_metadata?.businessName as string) || `${user.fullName}'s Workspace`;
      await provisionBusinessOwner({
        authUserId: data.user.id,
        email: user.email,
        fullName: user.fullName,
        businessName,
      });
      user = await prisma.user.findUnique({
        where: { id: user.id },
        include: { workspace: true },
      });
    }

    // Establish fresh 7-day inactivity session stamp
    try {
      const cookieStore = await cookies();
      const inactivityStamp = await createSignedInactivityStamp(data.user.id);
      cookieStore.set(INACTIVITY_COOKIE_NAME, inactivityStamp, INACTIVITY_COOKIE_OPTIONS);
    } catch (cookieErr) {
      console.warn(
        "Could not set inactivity stamp on login:",
        cookieErr instanceof Error ? cookieErr.message : "Unknown error"
      );
    }

    if (user) {
      await logAuditEvent({
        actorId: user.id,
        workspaceId: user.workspace?.id,
        action: "USER_LOGGED_IN",
        resource: "User",
        resourceId: user.id,
      });
    }

    const defaultRedirect = user?.role === "PLATFORM_ADMIN" ? "/admin" : "/";

    return {
      success: true,
      message: "Authentication successful.",
      redirectUrl: defaultRedirect,
    };
  } catch (err: unknown) {
    // Never log raw Yup errors (err.value contains plaintext passwords)
    console.error("[Login Error]", err instanceof Error ? err.message : "Authentication error");
    return {
      success: false,
      error: "Invalid email address or password.",
    };
  }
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
        error: "Your password reset session has expired or is invalid. Please request a new link.",
      };
    }

    const { error: updateError } = await supabase.auth.updateUser({
      password: validated.password,
    });

    if (updateError) {
      return {
        success: false,
        error: "Failed to update password. Please verify your recovery session and try again.",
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

    // Refresh inactivity stamp on successful password reset
    try {
      const cookieStore = await cookies();
      const stamp = await createSignedInactivityStamp(userData.user.id);
      cookieStore.set(INACTIVITY_COOKIE_NAME, stamp, INACTIVITY_COOKIE_OPTIONS);
    } catch {
      // Ignored
    }

    return {
      success: true,
      message: "Your password has been reset successfully. You may now continue.",
      redirectUrl: omsUser?.role === "PLATFORM_ADMIN" ? "/admin" : "/",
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
