"use server";

import { revalidatePath } from "next/cache";
import { requireWorkspace } from "@/lib/auth/session";
import {
  createProduct,
  createProductVariant,
  updateProduct,
  updateProductVariant,
  updateVariantCost,
} from "@oms/database";
import type {
  CreateProductInput,
  CreateProductVariantInput,
  UpdateProductInput,
  UpdateProductVariantInput,
  UpdateVariantCostInput,
} from "@oms/shared";
import {
  executeCreateProduct,
  executeCreateProductVariant,
  executeUpdateProduct,
  executeUpdateProductVariant,
  executeUpdateVariantCost,
  type CatalogActionResult,
  type CatalogHandlerDeps,
} from "@/lib/catalog/handlers";
import type {
  SerializedProductCostHistory,
  SerializedProductVariant,
  SerializedProductWithVariants,
} from "@/lib/catalog/serializers";

export type { CatalogActionResult };

function revalidateCatalogPaths(productId?: string): void {
  revalidatePath("/");
  revalidatePath("/products");
  revalidatePath("/inventory");
  if (productId) {
    revalidatePath(`/products/${productId}`);
    revalidatePath(`/products/${productId}/edit`);
  }
}

const SERVER_DEPS: CatalogHandlerDeps = {
  requireWorkspace,
  createProduct,
  updateProduct,
  createProductVariant,
  updateProductVariant,
  updateVariantCost,
  revalidateCatalogPaths,
};

export async function createProductAction(
  input: CreateProductInput
): Promise<CatalogActionResult<SerializedProductWithVariants>> {
  return executeCreateProduct(input, SERVER_DEPS);
}

export async function updateProductAction(
  input: UpdateProductInput
): Promise<CatalogActionResult<SerializedProductWithVariants>> {
  return executeUpdateProduct(input, SERVER_DEPS);
}

export async function createProductVariantAction(
  input: CreateProductVariantInput
): Promise<CatalogActionResult<SerializedProductVariant>> {
  return executeCreateProductVariant(input, SERVER_DEPS);
}

export async function updateProductVariantAction(
  input: UpdateProductVariantInput
): Promise<CatalogActionResult<SerializedProductVariant>> {
  return executeUpdateProductVariant(input, SERVER_DEPS);
}

export async function updateVariantCostAction(
  input: UpdateVariantCostInput
): Promise<CatalogActionResult<SerializedProductCostHistory>> {
  return executeUpdateVariantCost(input, SERVER_DEPS);
}
