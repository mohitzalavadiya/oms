import { prisma, logAuditEvent } from "@oms/database";

export interface ProvisionBusinessOwnerParams {
  authUserId: string;
  email: string;
  fullName: string;
  businessName: string;
  mobileNumber?: string;
  legalName?: string;
  address?: string;
  city?: string;
  pincode?: string;
  state?: string;
  gstin?: string;
  ipAddress?: string;
  userAgent?: string;
}

export interface ProvisioningResult {
  userId: string;
  workspaceId: string;
  isNewUser: boolean;
  isNewWorkspace: boolean;
}

/**
 * Idempotent Business Owner and Workspace provisioning service.
 * Executed in a database transaction to ensure atomicity.
 * If retried, will never duplicate User or Workspace records.
 */
export async function provisionBusinessOwner(
  params: ProvisionBusinessOwnerParams
): Promise<ProvisioningResult> {
  const {
    authUserId,
    email,
    fullName,
    mobileNumber,
    businessName,
    legalName,
    address,
    city,
    pincode,
    state,
    gstin,
    ipAddress,
    userAgent,
  } = params;

  const normalizedEmail = email.trim().toLowerCase();

  return await prisma.$transaction(async (tx) => {
    let isNewUser = false;
    let isNewWorkspace = false;

    // 1. Locate or create the OMS User
    let user = await tx.user.findUnique({
      where: { authUserId },
      include: { workspace: true },
    });

    if (user && user.role === "PLATFORM_ADMIN") {
      throw new Error("Security Violation: Cannot provision business workspace for a Platform Admin account.");
    }

    if (!user) {
      // Check if user exists by email (safe recovery / re-link)
      const existingByEmail = await tx.user.findUnique({
        where: { email: normalizedEmail },
        include: { workspace: true },
      });

      if (existingByEmail) {
        if (existingByEmail.role === "PLATFORM_ADMIN") {
          throw new Error("Security Violation: Cannot provision business workspace for a Platform Admin account.");
        }

        user = await tx.user.update({
          where: { id: existingByEmail.id },
          data: {
            authUserId,
            fullName: fullName.trim(),
            mobileNumber: mobileNumber?.trim() || existingByEmail.mobileNumber,
          },
          include: { workspace: true },
        });
      } else {
        user = await tx.user.create({
          data: {
            authUserId,
            email: normalizedEmail,
            fullName: fullName.trim(),
            mobileNumber: mobileNumber?.trim(),
            role: "BUSINESS_OWNER",
            status: "ACTIVE",
            passwordChangedAt: new Date(),
          },
          include: { workspace: true },
        });
        isNewUser = true;
      }
    }

    // 2. Locate or create the Workspace for this Business Owner (1:1 Rule)
    let workspace = user.workspace;

    if (!workspace) {
      // Double check if workspace exists by ownerId
      workspace = await tx.workspace.findUnique({
        where: { ownerId: user.id },
      });

      if (!workspace) {
        workspace = await tx.workspace.create({
          data: {
            name: businessName.trim(),
            legalName: legalName?.trim() || null,
            email: normalizedEmail,
            phone: mobileNumber?.trim() || null,
            address: address?.trim() || null,
            city: city?.trim() || null,
            pincode: pincode?.trim() || null,
            state: state?.trim() || null,
            gstin: gstin?.trim() || null,
            currency: "INR",
            timezone: "Asia/Kolkata",
            dateFormat: "DD/MM/YYYY",
            ownerId: user.id,
          },
        });
        isNewWorkspace = true;
      }
    }

    // 3. Record audit logs atomically within the transaction
    if (isNewUser) {
      await logAuditEvent({
        actorId: user.id,
        action: "USER_REGISTERED",
        resource: "User",
        resourceId: user.id,
        metadata: { email: normalizedEmail, role: user.role },
        ipAddress,
        userAgent,
        prismaClient: tx,
      });
    }

    if (isNewWorkspace && workspace) {
      await logAuditEvent({
        workspaceId: workspace.id,
        actorId: user.id,
        action: "WORKSPACE_CREATED",
        resource: "Workspace",
        resourceId: workspace.id,
        metadata: { name: workspace.name, ownerId: user.id },
        ipAddress,
        userAgent,
        prismaClient: tx,
      });
    }

    return {
      userId: user.id,
      workspaceId: workspace.id,
      isNewUser,
      isNewWorkspace,
    };
  });
}
