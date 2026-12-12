"use server";

import { revalidatePath } from "next/cache";
import { requireWorkspace } from "@/lib/auth/session";
import {
  cancelOrder,
  cancelOrderItems,
  mapOrderItemSku,
  reserveInventoryForOrderItemsBatch,
  updateOrderCodStatus,
} from "@oms/database";
import type {
  CancelOrderInput,
  CancelOrderItemsInput,
  MapOrderItemSkuInput,
  ReserveOrderItemsBatchInput,
  UpdateOrderCodStatusInput,
} from "@oms/shared";
import {
  executeCancelOrder,
  executeCancelOrderItems,
  executeMapOrderItemSku,
  executeReserveOrderItems,
  executeUpdateOrderCodStatus,
  type OrderActionResult,
  type OrderHandlerDeps,
} from "@/lib/orders/handlers";

export type { OrderActionResult };

function revalidateOrderPaths(orderId?: string): void {
  revalidatePath("/");
  revalidatePath("/orders");
  revalidatePath("/inventory");
  revalidatePath("/fulfilment/shipments");
  revalidatePath("/fulfilment/picklists");
  if (orderId) {
    revalidatePath(`/orders/${orderId}`);
  }
}

const SERVER_DEPS: OrderHandlerDeps = {
  requireWorkspace,
  mapOrderItemSku,
  reserveInventoryForOrderItemsBatch,
  updateOrderCodStatus,
  cancelOrder,
  cancelOrderItems,
  revalidateOrderPaths,
};

export async function mapOrderItemSkuAction(
  input: MapOrderItemSkuInput
): Promise<OrderActionResult<{ orderItemId: string; productVariantId: string | null }>> {
  return executeMapOrderItemSku(input, SERVER_DEPS);
}

export async function reserveOrderItemsAction(
  input: ReserveOrderItemsBatchInput,
  orderId?: string
): Promise<OrderActionResult<{ reservedLineCount: number }>> {
  return executeReserveOrderItems(input, SERVER_DEPS, orderId);
}

export async function updateOrderCodStatusAction(
  input: UpdateOrderCodStatusInput
): Promise<OrderActionResult<{ orderId: string; codCollectionStatus: string }>> {
  return executeUpdateOrderCodStatus(input, SERVER_DEPS);
}

export async function cancelOrderAction(
  input: CancelOrderInput
): Promise<OrderActionResult<{ orderId: string; orderStatus: string }>> {
  return executeCancelOrder(input, SERVER_DEPS);
}

export async function cancelOrderItemsAction(
  input: CancelOrderItemsInput
): Promise<OrderActionResult<{ orderId: string; orderStatus: string }>> {
  return executeCancelOrderItems(input, SERVER_DEPS);
}
