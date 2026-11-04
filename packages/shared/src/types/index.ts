export type UserRole = "PLATFORM_ADMIN" | "BUSINESS_OWNER";

export type UserStatus = "ACTIVE" | "SUSPENDED";

export interface User {
  id: string;
  authUserId: string;
  fullName: string;
  email: string;
  mobileNumber?: string | null;
  role: UserRole;
  status: UserStatus;
  workspace?: Workspace | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface Workspace {
  id: string;
  name: string;
  legalName?: string | null;
  email?: string | null;
  phone?: string | null;
  address?: string | null;
  city?: string | null;
  pincode?: string | null;
  state?: string | null;
  gstin?: string | null;
  currency: string;
  timezone: string;
  dateFormat: string;
  logoUrl?: string | null;
  ownerId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface AuditLog {
  id: string;
  workspaceId?: string | null;
  actorId?: string | null;
  action: string;
  resource: string;
  resourceId?: string | null;
  metadata?: Record<string, unknown> | null;
  ipAddress?: string | null;
  userAgent?: string | null;
  createdAt: Date;
}

export interface AuthSession {
  user: User;
  workspace: Workspace | null;
  supabaseUserId: string;
  email: string;
}

export interface RegistrationInput {
  fullName: string;
  businessName: string;
  email: string;
  mobileNumber: string;
  password: string;
  confirmPassword: string;
  legalName?: string;
  address?: string;
  city?: string;
  pincode?: string;
  state?: string;
  gstin?: string;
}

export interface LoginInput {
  email: string;
  password: string;
}

export interface ForgotPasswordInput {
  email: string;
}

export interface ResetPasswordInput {
  password: string;
  confirmPassword: string;
}

export interface UpdateAccountProfileInput {
  fullName: string;
  mobileNumber?: string;
}

export interface UpdateBusinessProfileInput {
  name: string;
  legalName?: string;
  email?: string;
  phone?: string;
  address?: string;
  city?: string;
  pincode?: string;
  state?: string;
  gstin?: string;
  timezone?: string;
  currency?: string;
  dateFormat?: string;
}

export interface ChangePasswordInput {
  currentPassword?: string;
  newPassword: string;
  confirmPassword: string;
}
