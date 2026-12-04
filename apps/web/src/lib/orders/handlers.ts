import {
  DomainServiceError,
  type TenantContext,
  type cancelOrder,
  type cancelOrderItems,
  type mapOrderItemSku,
  type reserveInventoryForOrderItemsBatch,
  type updateOrderCodStatus,
} from "@oms/database";
import {
  cancelOrderItemsSchema,
  cancelOrderSchema,
  mapOrderItemSkuSchema,
  reserveOrderItemsBatchSchema,
  updateOrderCodStatusSchema,
  type CancelOrderInput,
  type CancelOrderItemsInput,
  type MapOrderItemSkuInput,
  type ReserveOrderItemsBatchInput,
  type UpdateOrderCodStatusInput,
} from "@oms/shared";

export interface OrderActionResult<T = unknown> {
  success: boolean;
  message?: string;
  error?: string;
  code?: string;
  data?: T;
}

export interface OrderHandlerDeps {
  requireWorkspace: () => Promise<{ tenantContext: TenantContext }>;
  mapOrderItemSku: typeof mapOrderItemSku;
  reserveInventoryForOrderItemsBatch: typeof reserveInventoryForOrderItemsBatch;
  updateOrderCodStatus: typeof updateOrderCodStatus;
  cancelOrder: typeof cancelOrder;
  cancelOrderItems: typeof cancelOrderItems;
  revalidateOrderPaths: (orderId?: string) => void;
}

export function toOrderActionError(
  err: unknown,
  fallbackMessage: string
): OrderActionResult<never> {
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

export async function executeMapOrderItemSku(
  input: MapOrderItemSkuInput,
  deps: OrderHandlerDeps
): Promise<OrderActionResult<{ orderItemId: string; productVariantId: string | null }>> {
  try {
    const session = await deps.requireWorkspace();
    const dto = (await mapOrderItemSkuSchema.validate(input, {
      abortEarly: false,
      stripUnknown: false,
    })) as MapOrderItemSkuInput;

    const res = await deps.mapOrderItemSku(session.tenantContext, dto);
    deps.revalidateOrderPaths(res.orderItem.orderId);
    return {
      success: true,
      message: "Order item SKU mapped.",
      data: {
        orderItemId: res.orderItem.id,
        productVariantId: res.orderItem.productVariantId ?? null,
      },
    };
  } catch (err: unknown) {
    return toOrderActionError(err, "Failed to map order item SKU.");
  }
}

export async function executeReserveOrderItems(
  input: ReserveOrderItemsBatchInput,
  deps: OrderHandlerDeps,
  orderId?: string
): Promise<OrderActionResult<{ reservedLineCount: number }>> {
  try {
    const session = await deps.requireWorkspace();
    const dto = (await reserveOrderItemsBatchSchema.validate(input, {
      abortEarly: false,
      stripUnknown: false,
    })) as ReserveOrderItemsBatchInput;

    const res = await deps.reserveInventoryForOrderItemsBatch(
      session.tenantContext,
      dto
    );
    deps.revalidateOrderPaths(orderId);
    return {
      success: true,
      message: "Inventory reservation processed.",
      data: { reservedLineCount: res.results.length },
    };
  } catch (err: unknown) {
    return toOrderActionError(err, "Failed to reserve inventory for order items.");
  }
}

export async function executeUpdateOrderCodStatus(
  input: UpdateOrderCodStatusInput,
  deps: OrderHandlerDeps
): Promise<OrderActionResult<{ orderId: string; codCollectionStatus: string }>> {
  try {
    const session = await deps.requireWorkspace();
    const dto = (await updateOrderCodStatusSchema.validate(input, {
      abortEarly: false,
      stripUnknown: false,
    })) as UpdateOrderCodStatusInput;

    const res = await deps.updateOrderCodStatus(session.tenantContext, dto);
    deps.revalidateOrderPaths(dto.orderId);
    return {
      success: true,
      message: "COD status updated.",
      data: {
        orderId: res.order.id,
        codCollectionStatus: res.order.codCollectionStatus,
      },
    };
  } catch (err: unknown) {
    return toOrderActionError(err, "Failed to update COD status.");
  }
}

export async function executeCancelOrder(
  input: CancelOrderInput,
  deps: OrderHandlerDeps
): Promise<OrderActionResult<{ orderId: string; orderStatus: string }>> {
  try {
    const session = await deps.requireWorkspace();
    const dto = (await cancelOrderSchema.validate(input, {
      abortEarly: false,
      stripUnknown: false,
    })) as CancelOrderInput;

    const res = await deps.cancelOrder(session.tenantContext, dto);
    deps.revalidateOrderPaths(dto.orderId);
    return {
      success: true,
      message: "Order cancelled.",
      data: {
        orderId: res.order.id,
        orderStatus: res.order.orderStatus,
      },
    };
  } catch (err: unknown) {
    return toOrderActionError(err, "Failed to cancel order.");
  }
}

export async function executeCancelOrderItems(
  input: CancelOrderItemsInput,
  deps: OrderHandlerDeps
): Promise<OrderActionResult<{ orderId: string; orderStatus: string }>> {
  try {
    const session = await deps.requireWorkspace();
    const dto = (await cancelOrderItemsSchema.validate(input, {
      abortEarly: false,
      stripUnknown: false,
    })) as CancelOrderItemsInput;

    const res = await deps.cancelOrderItems(session.tenantContext, dto);
    deps.revalidateOrderPaths(dto.orderId);
    return {
      success: true,
      message: "Order item cancellation applied.",
      data: {
        orderId: res.order.id,
        orderStatus: res.order.orderStatus,
      },
    };
  } catch (err: unknown) {
    return toOrderActionError(err, "Failed to cancel order items.");
  }
}
