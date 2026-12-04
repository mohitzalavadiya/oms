import type {
  Product,
  ProductCostHistory,
  ProductStatus,
  ProductVariant,
} from "@oms/database";

export interface SerializedProductVariant {
  id: string;
  productId: string;
  internalSku: string;
  title: string | null;
  attributesJson: Record<string, string> | null;
  barcode: string | null;
  weightGrams: number | null;
  mrp: string | null;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface SerializedProductWithVariants {
  id: string;
  workspaceId: string;
  title: string;
  brand: string | null;
  category: string | null;
  description: string | null;
  hsnCode: string | null;
  gstRate: string | null;
  status: ProductStatus;
  variants: SerializedProductVariant[];
  createdAt: string;
  updatedAt: string;
}

export interface SerializedProductCostHistory {
  id: string;
  productVariantId: string;
  costPrice: string;
  currency: string;
  effectiveFrom: string;
  reason: string | null;
  actorId: string | null;
  createdAt: string;
}

function serializeAttributes(
  raw: unknown
): Record<string, string> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (v !== undefined && v !== null) {
      out[k] = String(v);
    }
  }
  return Object.keys(out).length > 0 ? out : null;
}

export function serializeProductVariant(
  variant: ProductVariant
): SerializedProductVariant {
  return {
    id: variant.id,
    productId: variant.productId,
    internalSku: variant.internalSku,
    title: variant.title ?? null,
    attributesJson: serializeAttributes(variant.attributesJson),
    barcode: variant.barcode ?? null,
    weightGrams: variant.weightGrams ?? null,
    mrp: variant.mrp !== null && variant.mrp !== undefined ? variant.mrp.toString() : null,
    isActive: variant.isActive,
    createdAt: variant.createdAt.toISOString(),
    updatedAt: variant.updatedAt.toISOString(),
  };
}

export function serializeProductWithVariants(
  product: Product & { variants: ProductVariant[] }
): SerializedProductWithVariants {
  return {
    id: product.id,
    workspaceId: product.workspaceId,
    title: product.title,
    brand: product.brand ?? null,
    category: product.category ?? null,
    description: product.description ?? null,
    hsnCode: product.hsnCode ?? null,
    gstRate:
      product.gstRate !== null && product.gstRate !== undefined
        ? product.gstRate.toString()
        : null,
    status: product.status,
    variants: product.variants.map(serializeProductVariant),
    createdAt: product.createdAt.toISOString(),
    updatedAt: product.updatedAt.toISOString(),
  };
}

export function serializeCostHistoryEntry(
  entry: ProductCostHistory
): SerializedProductCostHistory {
  return {
    id: entry.id,
    productVariantId: entry.productVariantId,
    costPrice: entry.costPrice.toString(),
    currency: entry.currency,
    effectiveFrom: entry.effectiveFrom.toISOString(),
    reason: entry.reason ?? null,
    actorId: entry.actorId ?? null,
    createdAt: entry.createdAt.toISOString(),
  };
}
