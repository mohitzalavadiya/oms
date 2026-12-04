import {
  DomainServiceError,
  type TenantContext,
  type createProduct,
  type createProductVariant,
  type updateProduct,
  type updateProductVariant,
  type updateVariantCost,
} from "@oms/database";
import {
  createProductSchema,
  createProductVariantSchema,
  updateProductSchema,
  updateProductVariantSchema,
  updateVariantCostSchema,
  type CreateProductInput,
  type CreateProductVariantInput,
  type UpdateProductInput,
  type UpdateProductVariantInput,
  type UpdateVariantCostInput,
} from "@oms/shared";
import {
  serializeCostHistoryEntry,
  serializeProductVariant,
  serializeProductWithVariants,
  type SerializedProductCostHistory,
  type SerializedProductVariant,
  type SerializedProductWithVariants,
} from "./serializers";

export interface CatalogActionResult<T = unknown> {
  success: boolean;
  message?: string;
  error?: string;
  code?: string;
  data?: T;
}

export interface CatalogHandlerDeps {
  requireWorkspace: () => Promise<{ tenantContext: TenantContext }>;
  createProduct: typeof createProduct;
  updateProduct: typeof updateProduct;
  createProductVariant: typeof createProductVariant;
  updateProductVariant: typeof updateProductVariant;
  updateVariantCost: typeof updateVariantCost;
  revalidateCatalogPaths: (productId?: string) => void;
}

export function toCatalogActionError(
  err: unknown,
  fallbackMessage: string
): CatalogActionResult<never> {
  if (err instanceof DomainServiceError) {
    return {
      success: false,
      error: err.message,
      code: err.reason ?? err.code,
    };
  }
  if (
    err &&
    typeof err === "object" &&
    "errors" in err &&
    Array.isArray((err as { errors: unknown[] }).errors) &&
    typeof (err as { errors: unknown[] }).errors[0] === "string"
  ) {
    return {
      success: false,
      error: (err as { errors: string[] }).errors[0],
      code: "VALIDATION_ERROR",
    };
  }
  return {
    success: false,
    error: fallbackMessage,
    code: "INTERNAL_ERROR",
  };
}

export async function executeCreateProduct(
  input: CreateProductInput,
  deps: CatalogHandlerDeps
): Promise<CatalogActionResult<SerializedProductWithVariants>> {
  try {
    const session = await deps.requireWorkspace();
    const dto = (await createProductSchema.validate(input, {
      abortEarly: false,
      stripUnknown: false,
    })) as CreateProductInput;

    const product = await deps.createProduct(session.tenantContext, dto);
    deps.revalidateCatalogPaths(product.id);
    return {
      success: true,
      message: "Master product created.",
      data: serializeProductWithVariants({ ...product, variants: [] }),
    };
  } catch (err: unknown) {
    return toCatalogActionError(err, "Failed to create product.");
  }
}

export async function executeUpdateProduct(
  input: UpdateProductInput,
  deps: CatalogHandlerDeps
): Promise<CatalogActionResult<SerializedProductWithVariants>> {
  try {
    const session = await deps.requireWorkspace();
    const dto = (await updateProductSchema.validate(input, {
      abortEarly: false,
      stripUnknown: false,
    })) as UpdateProductInput;

    const product = await deps.updateProduct(session.tenantContext, dto);
    deps.revalidateCatalogPaths(product.id);
    return {
      success: true,
      message: "Product updated.",
      data: serializeProductWithVariants({ ...product, variants: [] }),
    };
  } catch (err: unknown) {
    return toCatalogActionError(err, "Failed to update product.");
  }
}

export async function executeCreateProductVariant(
  input: CreateProductVariantInput,
  deps: CatalogHandlerDeps
): Promise<CatalogActionResult<SerializedProductVariant>> {
  try {
    const session = await deps.requireWorkspace();
    const dto = (await createProductVariantSchema.validate(input, {
      abortEarly: false,
      stripUnknown: false,
    })) as CreateProductVariantInput;

    const variant = await deps.createProductVariant(session.tenantContext, dto);
    deps.revalidateCatalogPaths(variant.productId);
    return {
      success: true,
      message: "Product variant created.",
      data: serializeProductVariant(variant),
    };
  } catch (err: unknown) {
    return toCatalogActionError(err, "Failed to create product variant.");
  }
}

export async function executeUpdateProductVariant(
  input: UpdateProductVariantInput,
  deps: CatalogHandlerDeps
): Promise<CatalogActionResult<SerializedProductVariant>> {
  try {
    const session = await deps.requireWorkspace();
    const dto = (await updateProductVariantSchema.validate(input, {
      abortEarly: false,
      stripUnknown: false,
    })) as UpdateProductVariantInput;

    const variant = await deps.updateProductVariant(session.tenantContext, dto);
    deps.revalidateCatalogPaths(variant.productId);
    return {
      success: true,
      message: "Product variant updated.",
      data: serializeProductVariant(variant),
    };
  } catch (err: unknown) {
    return toCatalogActionError(err, "Failed to update product variant.");
  }
}

export async function executeUpdateVariantCost(
  input: UpdateVariantCostInput,
  deps: CatalogHandlerDeps
): Promise<CatalogActionResult<SerializedProductCostHistory>> {
  try {
    const session = await deps.requireWorkspace();
    const dto = (await updateVariantCostSchema.validate(input, {
      abortEarly: false,
      stripUnknown: false,
    })) as UpdateVariantCostInput;

    const result = await deps.updateVariantCost(session.tenantContext, dto);
    deps.revalidateCatalogPaths();
    return {
      success: true,
      message: "Variant cost history updated.",
      data: serializeCostHistoryEntry(result.activeCost),
    };
  } catch (err: unknown) {
    return toCatalogActionError(err, "Failed to update variant cost.");
  }
}
