import type {
  Channel,
  CodCollectionStatus,
  InventoryReservation,
  Order,
  OrderItem,
  OrderStatus,
  PaymentMethod,
  Shipment,
  ShipmentHandoverStatus,
  ShipmentInternalStatus,
  ShipmentItem,
} from "@oms/database";

export interface SerializedOrderItem {
  id: string;
  orderId: string;
  productVariantId: string | null;
  externalLineKey: string;
  externalSku: string;
  title: string | null;
  quantity: number;
  cancelledQty: number;
  unitPrice: string;
  discountAmount: string;
  taxAmount: string;
  lineTotal: string;
  currency: string;
}

export interface SerializedOrderShipmentSummary {
  id: string;
  internalStatus: ShipmentInternalStatus;
  handoverStatus: ShipmentHandoverStatus;
  carrierName: string | null;
  awbNumber: string | null;
  isReady: boolean;
  createdAt: string;
  items: Array<{
    id: string;
    orderItemId: string;
    allocatedQty: number;
    packedQty: number;
    dispatchedQty: number;
  }>;
}

export interface SerializedOrderSummary {
  id: string;
  workspaceId: string;
  marketplaceAccountId: string;
  channel: Channel;
  externalOrderId: string;
  orderStatus: OrderStatus;
  paymentMethod: PaymentMethod;
  codCollectionStatus: CodCollectionStatus;
  currency: string;
  subtotalAmount: string;
  discountAmount: string;
  taxAmount: string;
  shippingAmount: string;
  totalAmount: string;
  codCollectedAmount: string;
  customerName: string | null;
  orderedAt: string;
  itemCount: number;
  totalQty: number;
  unmappedSkuCount: number;
}

export interface SerializedOrderDetail extends SerializedOrderSummary {
  shippingAddressJson: Record<string, unknown> | null;
  items: SerializedOrderItem[];
  shipments: SerializedOrderShipmentSummary[];
}

export interface SerializedOrderReservation {
  id: string;
  orderItemId: string;
  productVariantId: string;
  warehouseId: string;
  reservedQty: number;
  consumedQty: number;
  releasedQty: number;
  createdAt: string;
}

function toPlainRecord(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  return raw as Record<string, unknown>;
}

export function serializeOrderItem(item: OrderItem): SerializedOrderItem {
  return {
    id: item.id,
    orderId: item.orderId,
    productVariantId: item.productVariantId ?? null,
    externalLineKey: item.externalLineKey,
    externalSku: item.externalSku,
    title: item.title ?? null,
    quantity: item.quantity,
    cancelledQty: item.cancelledQty,
    unitPrice: item.unitPrice.toString(),
    discountAmount: item.discountAmount.toString(),
    taxAmount: item.taxAmount.toString(),
    lineTotal: item.lineTotal.toString(),
    currency: item.currency,
  };
}

export function serializeOrderSummary(
  order: Order & { items: OrderItem[] }
): SerializedOrderSummary {
  return {
    id: order.id,
    workspaceId: order.workspaceId,
    marketplaceAccountId: order.marketplaceAccountId,
    channel: order.channel,
    externalOrderId: order.externalOrderId,
    orderStatus: order.orderStatus,
    paymentMethod: order.paymentMethod,
    codCollectionStatus: order.codCollectionStatus,
    currency: order.currency,
    subtotalAmount: order.subtotalAmount.toString(),
    discountAmount: order.discountAmount.toString(),
    taxAmount: order.taxAmount.toString(),
    shippingAmount: order.shippingAmount.toString(),
    totalAmount: order.totalAmount.toString(),
    codCollectedAmount: order.codCollectedAmount.toString(),
    customerName: order.customerName ?? null,
    orderedAt: order.orderedAt.toISOString(),
    itemCount: order.items.length,
    totalQty: order.items.reduce((sum, i) => sum + i.quantity, 0),
    unmappedSkuCount: order.items.filter((i) => !i.productVariantId).length,
  };
}

export function serializeOrderDetail(
  order: Order & {
    items: OrderItem[];
    shipments: Array<Shipment & { items: ShipmentItem[] }>;
  }
): SerializedOrderDetail {
  return {
    ...serializeOrderSummary(order),
    shippingAddressJson: toPlainRecord(order.shippingAddressJson),
    items: order.items.map(serializeOrderItem),
    shipments: order.shipments.map((s) => ({
      id: s.id,
      internalStatus: s.internalStatus,
      handoverStatus: s.handoverStatus,
      carrierName: s.carrierName ?? null,
      awbNumber: s.awbNumber ?? null,
      isReady:
        s.readyAt !== null &&
        s.readyVersion !== null &&
        s.readyVersion === s.readinessVersion,
      createdAt: s.createdAt.toISOString(),
      items: s.items.map((si) => ({
        id: si.id,
        orderItemId: si.orderItemId,
        allocatedQty: si.allocatedQty,
        packedQty: si.packedQty,
        dispatchedQty: si.dispatchedQty,
      })),
    })),
  };
}

export function serializeOrderReservation(
  res: InventoryReservation
): SerializedOrderReservation {
  return {
    id: res.id,
    orderItemId: res.orderItemId,
    productVariantId: res.productVariantId,
    warehouseId: res.warehouseId,
    reservedQty: res.reservedQty,
    consumedQty: res.consumedQty,
    releasedQty: res.releasedQty,
    createdAt: res.createdAt.toISOString(),
  };
}
