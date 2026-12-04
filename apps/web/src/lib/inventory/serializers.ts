import type {
  InventoryMovement,
  InventoryStockStatus,
  MovementSourceType,
  StockBucket,
  WorkspaceInventoryBalanceRecord,
  WorkspaceWarehouseRecord,
} from "@oms/database";

export interface SerializedWarehouse {
  id: string;
  workspaceId: string;
  code: string;
  name: string;
  address: string | null;
  city: string | null;
  state: string | null;
  pincode: string | null;
  isDefault: boolean;
  isActive: boolean;
}

export interface SerializedInventoryBalance {
  id: string;
  workspaceId: string;
  warehouseId: string;
  warehouseCode: string;
  warehouseName: string;
  productVariantId: string;
  productId: string;
  internalSku: string;
  productTitle: string;
  variantTitle: string | null;
  productStatus: string;
  variantIsActive: boolean;
  onHandQty: number;
  reservedQty: number;
  damagedQty: number;
  safetyStockQty: number;
  sellableQty: number;
  internalReservableQty: number;
  marketplaceAvailableQty: number;
  stockStatus: InventoryStockStatus;
  updatedAt: string;
}

export interface SerializedInventoryMovement {
  id: string;
  workspaceId: string;
  warehouseId: string;
  productVariantId: string;
  stockBucket: StockBucket;
  qtyDelta: number;
  beforeQty: number;
  afterQty: number;
  sourceEventType: MovementSourceType;
  sourceEntityType: string | null;
  sourceEntityId: string | null;
  sourceEventId: string | null;
  notes: string | null;
  actorId: string | null;
  createdAt: string;
}

export function serializeWarehouse(
  warehouse: WorkspaceWarehouseRecord & {
    address?: string | null;
    city?: string | null;
    state?: string | null;
    pincode?: string | null;
  }
): SerializedWarehouse {
  return {
    id: warehouse.id,
    workspaceId: warehouse.workspaceId,
    code: warehouse.code,
    name: warehouse.name,
    address: warehouse.address ?? null,
    city: warehouse.city ?? null,
    state: warehouse.state ?? null,
    pincode: warehouse.pincode ?? null,
    isDefault: warehouse.isDefault,
    isActive: warehouse.isActive,
  };
}

export function serializeWorkspaceInventoryBalance(
  row: WorkspaceInventoryBalanceRecord
): SerializedInventoryBalance {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    warehouseId: row.warehouseId,
    warehouseCode: row.warehouse.code,
    warehouseName: row.warehouse.name,
    productVariantId: row.productVariantId,
    productId: row.productVariant.productId,
    internalSku: row.productVariant.internalSku,
    productTitle: row.productVariant.product.title,
    variantTitle: row.productVariant.title,
    productStatus: row.productVariant.product.status,
    variantIsActive: row.productVariant.isActive,
    onHandQty: row.onHandQty,
    reservedQty: row.reservedQty,
    damagedQty: row.damagedQty,
    safetyStockQty: row.safetyStockQty,
    sellableQty: row.sellableQty,
    internalReservableQty: row.internalReservableQty,
    marketplaceAvailableQty: row.marketplaceAvailableQty,
    stockStatus: row.stockStatus,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function serializeInventoryMovement(
  movement: InventoryMovement
): SerializedInventoryMovement {
  return {
    id: movement.id,
    workspaceId: movement.workspaceId,
    warehouseId: movement.warehouseId,
    productVariantId: movement.productVariantId,
    stockBucket: movement.stockBucket,
    qtyDelta: movement.qtyDelta,
    beforeQty: movement.beforeQty,
    afterQty: movement.afterQty,
    sourceEventType: movement.sourceEventType,
    sourceEntityType: movement.sourceEntityType ?? null,
    sourceEntityId: movement.sourceEntityId ?? null,
    sourceEventId: movement.sourceEventId ?? null,
    notes: movement.notes ?? null,
    actorId: movement.actorId ?? null,
    createdAt: movement.createdAt.toISOString(),
  };
}
