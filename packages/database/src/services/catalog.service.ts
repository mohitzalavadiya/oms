import { Prisma } from "@prisma/client";
import {
  CATALOG_INVENTORY_AUDIT_ACTIONS,
  WAREHOUSE_DEFAULTS,
  createProductSchema,
  createProductVariantSchema,
  ensureWarehouseSchema,
  mapMarketplaceListingSchema,
  updateProductSchema,
  updateProductVariantSchema,
  updateVariantCostSchema,
  upsertMarketplaceListingSchema,
  type CreateProductInput,
  type CreateProductVariantInput,
  type EnsureWarehouseInput,
  type MapMarketplaceListingInput,
  type ProductStatus,
  type UpdateProductInput,
  type UpdateProductVariantInput,
  type UpdateVariantCostInput,
  type UpsertMarketplaceListingInput,
} from "@oms/shared";
import { prisma } from "../client";
import { roundNonNegativeMoneyInr } from "../transactions/decimals";
import { withSerializableRetry } from "../transactions/retry";
import type { TenantContext } from "../transactions/tenant-context";
import {
  DomainConflictError,
  DomainNotFoundError,
  DomainValidationError,
  recordServiceAuditEvent,
  requireNonEmptyId,
  requireServiceTenantContext,
  translateServiceError,
  validateServiceDto,
} from "./errors";

function toNullableJsonInput(
  value: Record<string, unknown> | null | undefined
): Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput | undefined {
  if (value === undefined) return undefined;
  if (value === null) return Prisma.JsonNull;
  return value as Prisma.InputJsonValue;
}

/**
 * Ensures the single MVP warehouse exists for `ctx.workspaceId`.
 * Idempotent within a transaction; never returns or touches another workspace's warehouse.
 */
export async function ensureWorkspaceWarehouse(
  ctx: TenantContext,
  input: EnsureWarehouseInput = {}
) {
  const tenantCtx = requireServiceTenantContext(ctx);
  const dto = await validateServiceDto(ensureWarehouseSchema, input ?? {});

  try {
    return await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        const existing = await tx.warehouse.findUnique({
          where: { workspaceId: tenantCtx.workspaceId },
        });
        if (existing) {
          return { warehouse: existing, created: false as const };
        }

        const createdWarehouse = await tx.warehouse.create({
          data: {
            workspaceId: tenantCtx.workspaceId,
            code: dto.code ?? WAREHOUSE_DEFAULTS.CODE,
            name: dto.name ?? WAREHOUSE_DEFAULTS.NAME,
            address: dto.address ?? null,
            city: dto.city ?? null,
            state: dto.state ?? null,
            pincode: dto.pincode ?? null,
            isDefault: true,
            isActive: true,
          },
        });

        await recordServiceAuditEvent(tx, {
          context: tenantCtx,
          action: CATALOG_INVENTORY_AUDIT_ACTIONS.WAREHOUSE_ENSURED,
          resource: "Warehouse",
          resourceId: createdWarehouse.id,
          metadata: {
            code: createdWarehouse.code,
            name: createdWarehouse.name,
          },
        });

        return { warehouse: createdWarehouse, created: true as const };
      })
    );
  } catch (err) {
    translateServiceError(err);
  }
}

/**
 * Fetches the single warehouse scoped to `ctx.workspaceId`.
 */
export async function getWorkspaceWarehouse(ctx: TenantContext) {
  const tenantCtx = requireServiceTenantContext(ctx);
  const warehouse = await prisma.warehouse.findUnique({
    where: { workspaceId: tenantCtx.workspaceId },
  });
  if (!warehouse) {
    throw new DomainNotFoundError(
      "Workspace warehouse has not been provisioned",
      "WAREHOUSE_NOT_PROVISIONED"
    );
  }
  return warehouse;
}

/**
 * Creates a workspace-scoped product with strict runtime DTO and decimal validation.
 */
export async function createProduct(ctx: TenantContext, input: CreateProductInput) {
  const tenantCtx = requireServiceTenantContext(ctx);
  const dto = await validateServiceDto(createProductSchema, input);

  const gstRate =
    dto.gstRate !== undefined && dto.gstRate !== null
      ? roundNonNegativeMoneyInr(dto.gstRate, "gstRate")
      : dto.gstRate;

  try {
    return await prisma.$transaction(async (tx) => {
      const product = await tx.product.create({
        data: {
          workspaceId: tenantCtx.workspaceId,
          title: dto.title,
          brand: dto.brand ?? null,
          category: dto.category ?? null,
          description: dto.description ?? null,
          hsnCode: dto.hsnCode ?? null,
          ...(gstRate !== undefined ? { gstRate } : {}),
          status: (dto.status as ProductStatus | undefined) ?? "ACTIVE",
        },
      });

      await recordServiceAuditEvent(tx, {
        context: tenantCtx,
        action: CATALOG_INVENTORY_AUDIT_ACTIONS.PRODUCT_CREATED,
        resource: "Product",
        resourceId: product.id,
        metadata: {
          title: product.title,
          status: product.status,
        },
      });

      return product;
    });
  } catch (err) {
    translateServiceError(err);
  }
}

/**
 * Updates mutable catalog fields on an existing workspace-owned `Product`.
 */
export async function updateProduct(ctx: TenantContext, input: UpdateProductInput) {
  const tenantCtx = requireServiceTenantContext(ctx);
  const dto = await validateServiceDto(updateProductSchema, input);

  const gstRate =
    dto.gstRate !== undefined && dto.gstRate !== null
      ? roundNonNegativeMoneyInr(dto.gstRate, "gstRate")
      : dto.gstRate;

  try {
    return await prisma.$transaction(async (tx) => {
      const existing = await tx.product.findFirst({
        where: { id: dto.productId, workspaceId: tenantCtx.workspaceId },
      });
      if (!existing) {
        throw new DomainNotFoundError("Product not found in workspace", "PRODUCT_NOT_FOUND");
      }

      const updated = await tx.product.update({
        where: {
          workspaceId_id: {
            workspaceId: tenantCtx.workspaceId,
            id: existing.id,
          },
        },
        data: {
          ...(dto.title !== undefined ? { title: dto.title } : {}),
          ...(dto.brand !== undefined ? { brand: dto.brand } : {}),
          ...(dto.category !== undefined ? { category: dto.category } : {}),
          ...(dto.description !== undefined ? { description: dto.description } : {}),
          ...(dto.hsnCode !== undefined ? { hsnCode: dto.hsnCode } : {}),
          ...(gstRate !== undefined ? { gstRate } : {}),
          ...(dto.status !== undefined ? { status: dto.status as ProductStatus } : {}),
        },
      });

      await recordServiceAuditEvent(tx, {
        context: tenantCtx,
        action: CATALOG_INVENTORY_AUDIT_ACTIONS.PRODUCT_UPDATED,
        resource: "Product",
        resourceId: updated.id,
        metadata: {
          previousStatus: existing.status,
          status: updated.status,
        },
      });

      return updated;
    });
  } catch (err) {
    translateServiceError(err);
  }
}

/**
 * Fetches a single `Product` and its variants strictly scoped to `ctx.workspaceId`.
 */
export async function getProductById(ctx: TenantContext, productId: string) {
  const tenantCtx = requireServiceTenantContext(ctx);
  const normalizedProductId = requireNonEmptyId(productId, "productId");

  const product = await prisma.product.findFirst({
    where: { id: normalizedProductId, workspaceId: tenantCtx.workspaceId },
    include: {
      variants: {
        orderBy: { createdAt: "asc" },
      },
    },
  });
  if (!product) {
    throw new DomainNotFoundError("Product not found in workspace", "PRODUCT_NOT_FOUND");
  }
  return product;
}

/**
 * Lists products strictly belonging to `ctx.workspaceId`.
 */
export async function listProducts(
  ctx: TenantContext,
  options: { status?: ProductStatus; limit?: number } = {}
) {
  const tenantCtx = requireServiceTenantContext(ctx);
  const take = Math.min(Math.max(options.limit ?? 50, 1), 200);

  return prisma.product.findMany({
    where: {
      workspaceId: tenantCtx.workspaceId,
      ...(options.status ? { status: options.status } : {}),
    },
    include: {
      variants: {
        orderBy: { createdAt: "asc" },
      },
    },
    orderBy: [{ createdAt: "desc" }, { id: "asc" }],
    take,
  });
}

/**
 * Creates a `ProductVariant` after verifying the parent `Product` belongs to `ctx.workspaceId`.
 */
export async function createProductVariant(
  ctx: TenantContext,
  input: CreateProductVariantInput
) {
  const tenantCtx = requireServiceTenantContext(ctx);
  const dto = await validateServiceDto(createProductVariantSchema, input);

  const mrp =
    dto.mrp !== undefined && dto.mrp !== null
      ? roundNonNegativeMoneyInr(dto.mrp, "mrp")
      : dto.mrp;

  try {
    return await prisma.$transaction(async (tx) => {
      const parentProduct = await tx.product.findFirst({
        where: { id: dto.productId, workspaceId: tenantCtx.workspaceId },
        select: { id: true, workspaceId: true },
      });
      if (!parentProduct) {
        throw new DomainNotFoundError("Product not found in workspace", "PRODUCT_NOT_FOUND");
      }

      const duplicateSku = await tx.productVariant.findUnique({
        where: {
          workspaceId_internalSku: {
            workspaceId: tenantCtx.workspaceId,
            internalSku: dto.internalSku,
          },
        },
        select: { id: true },
      });
      if (duplicateSku) {
        throw new DomainConflictError(
          "Internal SKU already exists in workspace",
          "INTERNAL_SKU_ALREADY_EXISTS"
        );
      }

      const variant = await tx.productVariant.create({
        data: {
          workspaceId: tenantCtx.workspaceId,
          productId: parentProduct.id,
          internalSku: dto.internalSku,
          title: dto.title ?? null,
          ...(dto.attributesJson !== undefined
            ? { attributesJson: toNullableJsonInput(dto.attributesJson) }
            : {}),
          barcode: dto.barcode ?? null,
          ...(dto.weightGrams !== undefined ? { weightGrams: dto.weightGrams } : {}),
          ...(mrp !== undefined ? { mrp } : {}),
          isActive: dto.isActive ?? true,
        },
      });

      await recordServiceAuditEvent(tx, {
        context: tenantCtx,
        action: CATALOG_INVENTORY_AUDIT_ACTIONS.PRODUCT_VARIANT_CREATED,
        resource: "ProductVariant",
        resourceId: variant.id,
        metadata: {
          productId: parentProduct.id,
          internalSku: variant.internalSku,
          isActive: variant.isActive,
        },
      });

      return variant;
    });
  } catch (err) {
    translateServiceError(err);
  }
}

/**
 * Updates metadata on an existing workspace-owned `ProductVariant`.
 */
export async function updateProductVariant(
  ctx: TenantContext,
  input: UpdateProductVariantInput
) {
  const tenantCtx = requireServiceTenantContext(ctx);
  const dto = await validateServiceDto(updateProductVariantSchema, input);

  const mrp =
    dto.mrp !== undefined && dto.mrp !== null
      ? roundNonNegativeMoneyInr(dto.mrp, "mrp")
      : dto.mrp;

  try {
    return await prisma.$transaction(async (tx) => {
      const existing = await tx.productVariant.findFirst({
        where: { id: dto.variantId, workspaceId: tenantCtx.workspaceId },
      });
      if (!existing) {
        throw new DomainNotFoundError(
          "Product variant not found in workspace",
          "VARIANT_NOT_FOUND"
        );
      }

      if (dto.internalSku !== undefined && dto.internalSku !== existing.internalSku) {
        const collision = await tx.productVariant.findUnique({
          where: {
            workspaceId_internalSku: {
              workspaceId: tenantCtx.workspaceId,
              internalSku: dto.internalSku,
            },
          },
          select: { id: true },
        });
        if (collision && collision.id !== existing.id) {
          throw new DomainConflictError(
            "Internal SKU already exists in workspace",
            "INTERNAL_SKU_ALREADY_EXISTS"
          );
        }
      }

      const updated = await tx.productVariant.update({
        where: {
          workspaceId_id: {
            workspaceId: tenantCtx.workspaceId,
            id: existing.id,
          },
        },
        data: {
          ...(dto.internalSku !== undefined ? { internalSku: dto.internalSku } : {}),
          ...(dto.title !== undefined ? { title: dto.title } : {}),
          ...(dto.attributesJson !== undefined
            ? { attributesJson: toNullableJsonInput(dto.attributesJson) }
            : {}),
          ...(dto.barcode !== undefined ? { barcode: dto.barcode } : {}),
          ...(dto.weightGrams !== undefined ? { weightGrams: dto.weightGrams } : {}),
          ...(mrp !== undefined ? { mrp } : {}),
          ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
        },
      });

      await recordServiceAuditEvent(tx, {
        context: tenantCtx,
        action: CATALOG_INVENTORY_AUDIT_ACTIONS.PRODUCT_VARIANT_UPDATED,
        resource: "ProductVariant",
        resourceId: updated.id,
        metadata: {
          internalSku: updated.internalSku,
          isActive: updated.isActive,
        },
      });

      return updated;
    });
  } catch (err) {
    translateServiceError(err);
  }
}

/**
 * Reads a `ProductVariant` strictly scoped to `ctx.workspaceId`.
 */
export async function getProductVariantById(ctx: TenantContext, variantId: string) {
  const tenantCtx = requireServiceTenantContext(ctx);
  const normalizedVariantId = requireNonEmptyId(variantId, "variantId");

  const variant = await prisma.productVariant.findFirst({
    where: { id: normalizedVariantId, workspaceId: tenantCtx.workspaceId },
    include: {
      product: true,
      costHistory: {
        where: { effectiveTo: null },
        take: 1,
      },
    },
  });
  if (!variant) {
    throw new DomainNotFoundError(
      "Product variant not found in workspace",
      "VARIANT_NOT_FOUND"
    );
  }
  return variant;
}

/**
 * Lists `ProductVariant` rows strictly belonging to `ctx.workspaceId`.
 */
export async function listProductVariants(
  ctx: TenantContext,
  options: { productId?: string; isActive?: boolean; limit?: number } = {}
) {
  const tenantCtx = requireServiceTenantContext(ctx);
  const take = Math.min(Math.max(options.limit ?? 50, 1), 200);
  const productId =
    options.productId !== undefined
      ? requireNonEmptyId(options.productId, "productId")
      : undefined;

  return prisma.productVariant.findMany({
    where: {
      workspaceId: tenantCtx.workspaceId,
      ...(productId ? { productId } : {}),
      ...(options.isActive !== undefined ? { isActive: options.isActive } : {}),
    },
    orderBy: [{ createdAt: "desc" }, { id: "asc" }],
    take,
  });
}

/**
 * Atomically closes any active `ProductCostHistory` (`effectiveTo IS NULL`) under a
 * `ProductVariant FOR UPDATE` row lock and inserts the new open cost record in INR.
 */
export async function updateVariantCost(
  ctx: TenantContext,
  input: UpdateVariantCostInput
) {
  const tenantCtx = requireServiceTenantContext(ctx);
  const dto = await validateServiceDto(updateVariantCostSchema, input);
  const roundedCost = roundNonNegativeMoneyInr(dto.costPrice, "costPrice");
  const effectiveFrom =
    dto.effectiveFrom !== undefined ? new Date(dto.effectiveFrom) : new Date();

  if (!Number.isFinite(effectiveFrom.getTime())) {
    throw new DomainValidationError("Invalid cost effectiveFrom date");
  }

  try {
    return await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        const lockedVariants = await tx.$queryRaw<
          Array<{ id: string; workspaceId: string; isActive: boolean }>
        >`
          SELECT "id", "workspaceId", "isActive"
          FROM "ProductVariant"
          WHERE "id" = ${dto.variantId} AND "workspaceId" = ${tenantCtx.workspaceId}
          FOR UPDATE
        `;

        if (lockedVariants.length === 0) {
          throw new DomainNotFoundError(
            "Product variant not found in workspace",
            "VARIANT_NOT_FOUND"
          );
        }

        const lockedOpenCosts = await tx.$queryRaw<
          Array<{ id: string; effectiveFrom: Date }>
        >`
          SELECT "id", "effectiveFrom"
          FROM "ProductCostHistory"
          WHERE "workspaceId" = ${tenantCtx.workspaceId}
            AND "productVariantId" = ${dto.variantId}
            AND "effectiveTo" IS NULL
          FOR UPDATE
        `;

        if (lockedOpenCosts.length > 0) {
          const priorOpen = lockedOpenCosts[0];
          if (effectiveFrom.getTime() < new Date(priorOpen.effectiveFrom).getTime()) {
            throw new DomainValidationError(
              "effectiveFrom cannot precede the currently active cost effectiveFrom timestamp",
              "INVALID_COST_EFFECTIVE_DATE"
            );
          }

          await tx.productCostHistory.update({
            where: {
              workspaceId_id: {
                workspaceId: tenantCtx.workspaceId,
                id: priorOpen.id,
              },
            },
            data: { effectiveTo: effectiveFrom },
          });
        }

        const newCost = await tx.productCostHistory.create({
          data: {
            workspaceId: tenantCtx.workspaceId,
            productVariantId: dto.variantId,
            costPrice: roundedCost,
            currency: "INR",
            effectiveFrom,
            effectiveTo: null,
            reason: dto.reason ?? null,
            actorId: tenantCtx.actorId,
          },
        });

        await recordServiceAuditEvent(tx, {
          context: tenantCtx,
          action: CATALOG_INVENTORY_AUDIT_ACTIONS.PRODUCT_COST_UPDATED,
          resource: "ProductCostHistory",
          resourceId: newCost.id,
          metadata: {
            productVariantId: dto.variantId,
            costPrice: roundedCost.toFixed(2),
            effectiveFrom: effectiveFrom.toISOString(),
            closedCostHistoryId: lockedOpenCosts[0]?.id ?? null,
          },
        });

        return {
          activeCost: newCost,
          closedCostHistoryId: lockedOpenCosts[0]?.id ?? null,
        };
      })
    );
  } catch (err) {
    translateServiceError(err);
  }
}

/**
 * Returns the active open cost entry (`effectiveTo IS NULL`) for a workspace variant.
 */
export async function getActiveVariantCost(ctx: TenantContext, variantId: string) {
  const tenantCtx = requireServiceTenantContext(ctx);
  const normalizedVariantId = requireNonEmptyId(variantId, "variantId");

  const variant = await prisma.productVariant.findFirst({
    where: { id: normalizedVariantId, workspaceId: tenantCtx.workspaceId },
    select: { id: true },
  });
  if (!variant) {
    throw new DomainNotFoundError(
      "Product variant not found in workspace",
      "VARIANT_NOT_FOUND"
    );
  }

  return prisma.productCostHistory.findFirst({
    where: {
      workspaceId: tenantCtx.workspaceId,
      productVariantId: normalizedVariantId,
      effectiveTo: null,
    },
  });
}

/**
 * Lists cost history rows for a workspace variant ordered newest-first.
 */
export async function listVariantCostHistory(ctx: TenantContext, variantId: string) {
  const tenantCtx = requireServiceTenantContext(ctx);
  const normalizedVariantId = requireNonEmptyId(variantId, "variantId");

  const variant = await prisma.productVariant.findFirst({
    where: { id: normalizedVariantId, workspaceId: tenantCtx.workspaceId },
    select: { id: true },
  });
  if (!variant) {
    throw new DomainNotFoundError(
      "Product variant not found in workspace",
      "VARIANT_NOT_FOUND"
    );
  }

  return prisma.productCostHistory.findMany({
    where: {
      workspaceId: tenantCtx.workspaceId,
      productVariantId: normalizedVariantId,
    },
    orderBy: [{ effectiveFrom: "desc" }, { createdAt: "desc" }],
  });
}

async function assertActiveWorkspaceVariantInTx(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  variantId: string
): Promise<{ id: string; internalSku: string }> {
  const variant = await tx.productVariant.findFirst({
    where: { id: variantId, workspaceId },
    select: { id: true, isActive: true, internalSku: true },
  });
  if (!variant) {
    throw new DomainNotFoundError(
      "Product variant not found in workspace",
      "VARIANT_NOT_FOUND"
    );
  }
  if (!variant.isActive) {
    throw new DomainConflictError(
      "Cannot map marketplace listing to an inactive product variant",
      "INACTIVE_VARIANT_MAPPING"
    );
  }
  return { id: variant.id, internalSku: variant.internalSku };
}

/**
 * Internal tx-aware F.4 eligibility validation requiring a workspace-owned active
 * `ProductVariant` whose parent `Product` is also in `ProductStatus.ACTIVE`.
 */
export async function assertEligibleVariantForOrderMappingInTx(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  variantId: string
): Promise<{ id: string; productId: string; internalSku: string }> {
  const variant = await tx.productVariant.findFirst({
    where: { id: variantId, workspaceId },
    select: {
      id: true,
      productId: true,
      internalSku: true,
      isActive: true,
      product: {
        select: {
          id: true,
          workspaceId: true,
          status: true,
        },
      },
    },
  });

  if (!variant || variant.product.workspaceId !== workspaceId) {
    throw new DomainNotFoundError(
      "Product variant not found in workspace",
      "VARIANT_NOT_FOUND"
    );
  }
  if (!variant.isActive) {
    throw new DomainConflictError(
      "Cannot map order item to an inactive product variant",
      "INACTIVE_VARIANT_MAPPING"
    );
  }
  if (variant.product.status !== "ACTIVE") {
    throw new DomainConflictError(
      `Cannot map order item to variant whose product status is ${variant.product.status}`,
      "INACTIVE_PRODUCT_MAPPING"
    );
  }

  return {
    id: variant.id,
    productId: variant.productId,
    internalSku: variant.internalSku,
  };
}

/**
 * Internal tx-aware F.7 point-in-time cost lookup:
 * `effectiveFrom <= effectiveAt AND (effectiveTo IS NULL OR effectiveTo > effectiveAt)`.
 * Fails closed on multiple matching records rather than choosing arbitrarily.
 */
export async function resolvePointInTimeVariantCostInTx(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  productVariantId: string,
  effectiveAt: Date
): Promise<{ id: string; costPrice: Prisma.Decimal } | null> {
  if (!(effectiveAt instanceof Date) || !Number.isFinite(effectiveAt.getTime())) {
    throw new DomainValidationError("effectiveAt must be a valid timestamp");
  }

  const matches = await tx.productCostHistory.findMany({
    where: {
      workspaceId,
      productVariantId,
      effectiveFrom: { lte: effectiveAt },
      OR: [{ effectiveTo: null }, { effectiveTo: { gt: effectiveAt } }],
    },
    select: {
      id: true,
      costPrice: true,
    },
    orderBy: [{ effectiveFrom: "desc" }, { createdAt: "desc" }],
  });

  if (matches.length > 1) {
    throw new DomainConflictError(
      "Multiple qualifying ProductCostHistory entries match dispatch timestamp",
      "COST_SNAPSHOT_AMBIGUOUS"
    );
  }

  return matches[0] ?? null;
}

/**
 * Creates or updates a `MarketplaceListing` strictly within the verified owner workspace,
 * enforcing active-variant mapping validation when `productVariantId` is non-null.
 */
export async function upsertMarketplaceListing(
  ctx: TenantContext,
  input: UpsertMarketplaceListingInput
) {
  const tenantCtx = requireServiceTenantContext(ctx);
  const dto = await validateServiceDto(upsertMarketplaceListingSchema, input);

  try {
    return await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        const account = await tx.marketplaceAccount.findFirst({
          where: {
            id: dto.marketplaceAccountId,
            workspaceId: tenantCtx.workspaceId,
          },
          select: { id: true, workspaceId: true },
        });
        if (!account) {
          throw new DomainNotFoundError(
            "Marketplace account not found in workspace",
            "MARKETPLACE_ACCOUNT_NOT_FOUND"
          );
        }

        if (dto.productVariantId !== undefined && dto.productVariantId !== null) {
          await assertActiveWorkspaceVariantInTx(
            tx,
            tenantCtx.workspaceId,
            dto.productVariantId
          );
        }

        const existing = await tx.marketplaceListing.findUnique({
          where: {
            marketplaceAccountId_externalSku: {
              marketplaceAccountId: account.id,
              externalSku: dto.externalSku,
            },
          },
        });

        if (existing && existing.workspaceId !== tenantCtx.workspaceId) {
          throw new DomainNotFoundError(
            "Marketplace account not found in workspace",
            "MARKETPLACE_ACCOUNT_NOT_FOUND"
          );
        }

        const listing = existing
          ? await tx.marketplaceListing.update({
              where: {
                workspaceId_id: {
                  workspaceId: tenantCtx.workspaceId,
                  id: existing.id,
                },
              },
              data: {
                ...(dto.externalListingId !== undefined
                  ? { externalListingId: dto.externalListingId }
                  : {}),
                ...(dto.externalProductId !== undefined
                  ? { externalProductId: dto.externalProductId }
                  : {}),
                ...(dto.listingTitle !== undefined
                  ? { listingTitle: dto.listingTitle }
                  : {}),
                ...(dto.listingStatus !== undefined
                  ? { listingStatus: dto.listingStatus }
                  : {}),
                ...(dto.productVariantId !== undefined
                  ? { productVariantId: dto.productVariantId }
                  : {}),
                ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
              },
            })
          : await tx.marketplaceListing.create({
              data: {
                workspaceId: tenantCtx.workspaceId,
                marketplaceAccountId: account.id,
                externalSku: dto.externalSku,
                externalListingId: dto.externalListingId ?? null,
                externalProductId: dto.externalProductId ?? null,
                listingTitle: dto.listingTitle ?? null,
                listingStatus: dto.listingStatus ?? null,
                productVariantId: dto.productVariantId ?? null,
                isActive: dto.isActive ?? true,
              },
            });

        await recordServiceAuditEvent(tx, {
          context: tenantCtx,
          action: CATALOG_INVENTORY_AUDIT_ACTIONS.MARKETPLACE_LISTING_UPSERTED,
          resource: "MarketplaceListing",
          resourceId: listing.id,
          metadata: {
            marketplaceAccountId: account.id,
            externalSku: listing.externalSku,
            productVariantId: listing.productVariantId,
          },
        });

        return listing;
      })
    );
  } catch (err) {
    translateServiceError(err);
  }
}

/**
 * Maps a workspace listing to an active workspace `ProductVariant` or unmaps it (`null`).
 */
export async function mapMarketplaceListing(
  ctx: TenantContext,
  input: MapMarketplaceListingInput
) {
  const tenantCtx = requireServiceTenantContext(ctx);
  const dto = await validateServiceDto(mapMarketplaceListingSchema, input);

  try {
    return await prisma.$transaction(async (tx) => {
      const listing = await tx.marketplaceListing.findFirst({
        where: { id: dto.listingId, workspaceId: tenantCtx.workspaceId },
      });
      if (!listing) {
        throw new DomainNotFoundError(
          "Marketplace listing not found in workspace",
          "LISTING_NOT_FOUND"
        );
      }

      if (dto.productVariantId !== null) {
        await assertActiveWorkspaceVariantInTx(
          tx,
          tenantCtx.workspaceId,
          dto.productVariantId
        );
      }

      const updated = await tx.marketplaceListing.update({
        where: {
          workspaceId_id: {
            workspaceId: tenantCtx.workspaceId,
            id: listing.id,
          },
        },
        data: {
          productVariantId: dto.productVariantId,
        },
      });

      await recordServiceAuditEvent(tx, {
        context: tenantCtx,
        action:
          dto.productVariantId === null
            ? CATALOG_INVENTORY_AUDIT_ACTIONS.MARKETPLACE_LISTING_UNMAPPED
            : CATALOG_INVENTORY_AUDIT_ACTIONS.MARKETPLACE_LISTING_MAPPED,
        resource: "MarketplaceListing",
        resourceId: updated.id,
        metadata: {
          previousProductVariantId: listing.productVariantId,
          productVariantId: updated.productVariantId,
        },
      });

      return updated;
    });
  } catch (err) {
    translateServiceError(err);
  }
}

/**
 * Lists `MarketplaceListing` rows strictly scoped to `ctx.workspaceId`.
 */
export async function listMarketplaceListings(
  ctx: TenantContext,
  options: { marketplaceAccountId?: string; mappedOnly?: boolean; unmappedOnly?: boolean; limit?: number } = {}
) {
  const tenantCtx = requireServiceTenantContext(ctx);
  const take = Math.min(Math.max(options.limit ?? 50, 1), 200);
  const marketplaceAccountId =
    options.marketplaceAccountId !== undefined
      ? requireNonEmptyId(options.marketplaceAccountId, "marketplaceAccountId")
      : undefined;

  return prisma.marketplaceListing.findMany({
    where: {
      workspaceId: tenantCtx.workspaceId,
      ...(marketplaceAccountId ? { marketplaceAccountId } : {}),
      ...(options.mappedOnly ? { productVariantId: { not: null } } : {}),
      ...(options.unmappedOnly ? { productVariantId: null } : {}),
    },
    orderBy: [{ createdAt: "desc" }, { id: "asc" }],
    take,
  });
}
