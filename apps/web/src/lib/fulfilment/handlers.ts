import {
  DomainServiceError,
  type TenantContext,
  type allocateShipmentItems,
  type createShipment,
  type dispatchShipment,
  type initiateRto,
  type markShipmentReadyToDispatch,
  type packShipmentItems,
  type recordCarrierHandover,
  type recordDeliveryConfirmed,
  type recordDeliveryFailed,
  type recordDeliveryRetryAttempted,
  type recordRtoReceived,
  type removeShipmentItem,
  type reverseShipmentDispatch,
  type updateShipmentMetadata,
} from "@oms/database";
import {
  allocateShipmentItemsSchema,
  createShipmentSchema,
  dispatchShipmentSchema,
  initiateRtoSchema,
  markShipmentReadyToDispatchSchema,
  packShipmentItemsSchema,
  recordCarrierHandoverSchema,
  recordDeliveryConfirmedSchema,
  recordDeliveryFailedSchema,
  recordDeliveryRetrySchema,
  recordRtoReceivedSchema,
  removeShipmentItemSchema,
  reverseShipmentDispatchSchema,
  updateShipmentMetadataSchema,
  type AllocateShipmentItemsInput,
  type CreateShipmentInput,
  type DispatchShipmentInput,
  type InitiateRtoInput,
  type MarkShipmentReadyToDispatchInput,
  type PackShipmentItemsInput,
  type RecordCarrierHandoverInput,
  type RecordDeliveryConfirmedInput,
  type RecordDeliveryFailedInput,
  type RecordDeliveryRetryInput,
  type RecordRtoReceivedInput,
  type RemoveShipmentItemInput,
  type ReverseShipmentDispatchInput,
  type UpdateShipmentMetadataInput,
} from "@oms/shared";

export interface FulfilmentActionResult<T = unknown> {
  success: boolean;
  message?: string;
  error?: string;
  code?: string;
  data?: T;
}

export interface FulfilmentHandlerDeps {
  requireWorkspace: () => Promise<{ tenantContext: TenantContext }>;
  createShipment: typeof createShipment;
  allocateShipmentItems: typeof allocateShipmentItems;
  removeShipmentItem: typeof removeShipmentItem;
  packShipmentItems: typeof packShipmentItems;
  updateShipmentMetadata: typeof updateShipmentMetadata;
  markShipmentReadyToDispatch: typeof markShipmentReadyToDispatch;
  dispatchShipment: typeof dispatchShipment;
  reverseShipmentDispatch: typeof reverseShipmentDispatch;
  recordCarrierHandover: typeof recordCarrierHandover;
  recordDeliveryConfirmed: typeof recordDeliveryConfirmed;
  recordDeliveryFailed: typeof recordDeliveryFailed;
  recordDeliveryRetryAttempted: typeof recordDeliveryRetryAttempted;
  initiateRto: typeof initiateRto;
  recordRtoReceived: typeof recordRtoReceived;
  revalidateFulfilmentPaths: (params?: {
    shipmentId?: string;
    orderId?: string;
  }) => void;
}

export function toFulfilmentActionError(
  err: unknown,
  fallbackMessage: string
): FulfilmentActionResult<never> {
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

export async function executeCreateShipment(
  input: CreateShipmentInput,
  deps: FulfilmentHandlerDeps
): Promise<FulfilmentActionResult<{ shipmentId: string; internalStatus: string }>> {
  try {
    const session = await deps.requireWorkspace();
    const dto = (await createShipmentSchema.validate(input, {
      abortEarly: false,
      stripUnknown: false,
    })) as CreateShipmentInput;

    const res = await deps.createShipment(session.tenantContext, dto);
    deps.revalidateFulfilmentPaths({
      shipmentId: res.shipment.id,
      orderId: res.shipment.orderId,
    });
    return {
      success: true,
      message: "Shipment created.",
      data: {
        shipmentId: res.shipment.id,
        internalStatus: res.shipment.internalStatus,
      },
    };
  } catch (err: unknown) {
    return toFulfilmentActionError(err, "Failed to create shipment.");
  }
}

export async function executeAllocateShipmentItems(
  input: AllocateShipmentItemsInput,
  deps: FulfilmentHandlerDeps
): Promise<FulfilmentActionResult<{ shipmentId: string; internalStatus: string }>> {
  try {
    const session = await deps.requireWorkspace();
    const dto = (await allocateShipmentItemsSchema.validate(input, {
      abortEarly: false,
      stripUnknown: false,
    })) as AllocateShipmentItemsInput;

    const res = await deps.allocateShipmentItems(session.tenantContext, dto);
    deps.revalidateFulfilmentPaths({
      shipmentId: res.shipment.id,
      orderId: res.shipment.orderId,
    });
    return {
      success: true,
      message: "Shipment items allocated.",
      data: {
        shipmentId: res.shipment.id,
        internalStatus: res.shipment.internalStatus,
      },
    };
  } catch (err: unknown) {
    return toFulfilmentActionError(err, "Failed to allocate shipment items.");
  }
}

export async function executeRemoveShipmentItem(
  input: RemoveShipmentItemInput,
  deps: FulfilmentHandlerDeps
): Promise<FulfilmentActionResult<{ shipmentId: string; internalStatus: string }>> {
  try {
    const session = await deps.requireWorkspace();
    const dto = (await removeShipmentItemSchema.validate(input, {
      abortEarly: false,
      stripUnknown: false,
    })) as RemoveShipmentItemInput;

    const res = await deps.removeShipmentItem(session.tenantContext, dto);
    deps.revalidateFulfilmentPaths({
      shipmentId: res.shipment.id,
      orderId: res.shipment.orderId,
    });
    return {
      success: true,
      message: "Shipment item removed.",
      data: {
        shipmentId: res.shipment.id,
        internalStatus: res.shipment.internalStatus,
      },
    };
  } catch (err: unknown) {
    return toFulfilmentActionError(err, "Failed to remove shipment item.");
  }
}

export async function executePackShipmentItems(
  input: PackShipmentItemsInput,
  deps: FulfilmentHandlerDeps
): Promise<FulfilmentActionResult<{ shipmentId: string; internalStatus: string }>> {
  try {
    const session = await deps.requireWorkspace();
    const dto = (await packShipmentItemsSchema.validate(input, {
      abortEarly: false,
      stripUnknown: false,
    })) as PackShipmentItemsInput;

    const res = await deps.packShipmentItems(session.tenantContext, dto);
    deps.revalidateFulfilmentPaths({
      shipmentId: res.shipment.id,
      orderId: res.shipment.orderId,
    });
    return {
      success: true,
      message: "Packing quantities updated.",
      data: {
        shipmentId: res.shipment.id,
        internalStatus: res.shipment.internalStatus,
      },
    };
  } catch (err: unknown) {
    return toFulfilmentActionError(err, "Failed to pack shipment items.");
  }
}

export async function executeUpdateShipmentMetadata(
  input: UpdateShipmentMetadataInput,
  deps: FulfilmentHandlerDeps
): Promise<FulfilmentActionResult<{ shipmentId: string }>> {
  try {
    const session = await deps.requireWorkspace();
    const dto = (await updateShipmentMetadataSchema.validate(input, {
      abortEarly: false,
      stripUnknown: false,
    })) as UpdateShipmentMetadataInput;

    const shipment = await deps.updateShipmentMetadata(session.tenantContext, dto);
    deps.revalidateFulfilmentPaths({
      shipmentId: shipment.id,
      orderId: shipment.orderId,
    });
    return {
      success: true,
      message: "Shipment carrier metadata updated.",
      data: { shipmentId: shipment.id },
    };
  } catch (err: unknown) {
    return toFulfilmentActionError(err, "Failed to update shipment metadata.");
  }
}

export async function executeMarkShipmentReadyToDispatch(
  input: MarkShipmentReadyToDispatchInput,
  deps: FulfilmentHandlerDeps
): Promise<FulfilmentActionResult<{ shipmentId: string; internalStatus: string }>> {
  try {
    const session = await deps.requireWorkspace();
    const dto = (await markShipmentReadyToDispatchSchema.validate(input, {
      abortEarly: false,
      stripUnknown: false,
    })) as MarkShipmentReadyToDispatchInput;

    const res = await deps.markShipmentReadyToDispatch(session.tenantContext, dto);
    deps.revalidateFulfilmentPaths({
      shipmentId: res.shipment.id,
      orderId: res.shipment.orderId,
    });
    return {
      success: true,
      message: "Shipment marked ready to dispatch.",
      data: {
        shipmentId: res.shipment.id,
        internalStatus: res.shipment.internalStatus,
      },
    };
  } catch (err: unknown) {
    return toFulfilmentActionError(
      err,
      "Failed to mark shipment ready to dispatch."
    );
  }
}

export async function executeDispatchShipment(
  input: DispatchShipmentInput,
  deps: FulfilmentHandlerDeps
): Promise<FulfilmentActionResult<{ shipmentId: string; internalStatus: string }>> {
  try {
    const session = await deps.requireWorkspace();
    const dto = (await dispatchShipmentSchema.validate(input, {
      abortEarly: false,
      stripUnknown: false,
    })) as DispatchShipmentInput;

    const res = await deps.dispatchShipment(session.tenantContext, dto);
    deps.revalidateFulfilmentPaths({
      shipmentId: res.shipment.id,
      orderId: res.shipment.orderId,
    });
    return {
      success: true,
      message: res.idempotent
        ? "Shipment dispatch replayed idempotently."
        : "Shipment dispatched.",
      data: {
        shipmentId: res.shipment.id,
        internalStatus: res.shipment.internalStatus,
      },
    };
  } catch (err: unknown) {
    return toFulfilmentActionError(err, "Failed to dispatch shipment.");
  }
}

export async function executeReverseShipmentDispatch(
  input: ReverseShipmentDispatchInput,
  deps: FulfilmentHandlerDeps
): Promise<FulfilmentActionResult<{ shipmentId: string; internalStatus: string }>> {
  try {
    const session = await deps.requireWorkspace();
    const dto = (await reverseShipmentDispatchSchema.validate(input, {
      abortEarly: false,
      stripUnknown: false,
    })) as ReverseShipmentDispatchInput;

    const res = await deps.reverseShipmentDispatch(session.tenantContext, dto);
    deps.revalidateFulfilmentPaths({
      shipmentId: res.shipment.id,
      orderId: res.shipment.orderId,
    });
    return {
      success: true,
      message: "Shipment dispatch reversed.",
      data: {
        shipmentId: res.shipment.id,
        internalStatus: res.shipment.internalStatus,
      },
    };
  } catch (err: unknown) {
    return toFulfilmentActionError(err, "Failed to reverse shipment dispatch.");
  }
}

export async function executeRecordCarrierHandover(
  input: RecordCarrierHandoverInput,
  deps: FulfilmentHandlerDeps
): Promise<FulfilmentActionResult<{ shipmentId: string; handoverStatus: string }>> {
  try {
    const session = await deps.requireWorkspace();
    const dto = (await recordCarrierHandoverSchema.validate(input, {
      abortEarly: false,
      stripUnknown: false,
    })) as RecordCarrierHandoverInput;

    const res = await deps.recordCarrierHandover(session.tenantContext, dto);
    deps.revalidateFulfilmentPaths({ shipmentId: res.shipment.id });
    return {
      success: true,
      message: "Carrier handover recorded.",
      data: {
        shipmentId: res.shipment.id,
        handoverStatus: res.shipment.handoverStatus,
      },
    };
  } catch (err: unknown) {
    return toFulfilmentActionError(err, "Failed to record carrier handover.");
  }
}

export async function executeRecordDeliveryConfirmed(
  input: RecordDeliveryConfirmedInput,
  deps: FulfilmentHandlerDeps
): Promise<FulfilmentActionResult<{ shipmentId: string; internalStatus: string }>> {
  try {
    const session = await deps.requireWorkspace();
    const dto = (await recordDeliveryConfirmedSchema.validate(input, {
      abortEarly: false,
      stripUnknown: false,
    })) as RecordDeliveryConfirmedInput;

    const res = await deps.recordDeliveryConfirmed(session.tenantContext, dto);
    deps.revalidateFulfilmentPaths({ shipmentId: res.shipment.id });
    return {
      success: true,
      message: "Delivery confirmed.",
      data: {
        shipmentId: res.shipment.id,
        internalStatus: res.shipment.internalStatus,
      },
    };
  } catch (err: unknown) {
    return toFulfilmentActionError(err, "Failed to confirm delivery.");
  }
}

export async function executeRecordDeliveryFailed(
  input: RecordDeliveryFailedInput,
  deps: FulfilmentHandlerDeps
): Promise<FulfilmentActionResult<{ shipmentId: string; internalStatus: string }>> {
  try {
    const session = await deps.requireWorkspace();
    const dto = (await recordDeliveryFailedSchema.validate(input, {
      abortEarly: false,
      stripUnknown: false,
    })) as RecordDeliveryFailedInput;

    const res = await deps.recordDeliveryFailed(session.tenantContext, dto);
    deps.revalidateFulfilmentPaths({ shipmentId: res.shipment.id });
    return {
      success: true,
      message: "Delivery failure recorded.",
      data: {
        shipmentId: res.shipment.id,
        internalStatus: res.shipment.internalStatus,
      },
    };
  } catch (err: unknown) {
    return toFulfilmentActionError(err, "Failed to record delivery failure.");
  }
}

export async function executeRecordDeliveryRetry(
  input: RecordDeliveryRetryInput,
  deps: FulfilmentHandlerDeps
): Promise<FulfilmentActionResult<{ shipmentId: string; internalStatus: string }>> {
  try {
    const session = await deps.requireWorkspace();
    const dto = (await recordDeliveryRetrySchema.validate(input, {
      abortEarly: false,
      stripUnknown: false,
    })) as RecordDeliveryRetryInput;

    const res = await deps.recordDeliveryRetryAttempted(session.tenantContext, dto);
    deps.revalidateFulfilmentPaths({ shipmentId: res.shipment.id });
    return {
      success: true,
      message: "Delivery retry recorded.",
      data: {
        shipmentId: res.shipment.id,
        internalStatus: res.shipment.internalStatus,
      },
    };
  } catch (err: unknown) {
    return toFulfilmentActionError(err, "Failed to record delivery retry.");
  }
}

export async function executeInitiateRto(
  input: InitiateRtoInput,
  deps: FulfilmentHandlerDeps
): Promise<FulfilmentActionResult<{ shipmentId: string; internalStatus: string }>> {
  try {
    const session = await deps.requireWorkspace();
    const dto = (await initiateRtoSchema.validate(input, {
      abortEarly: false,
      stripUnknown: false,
    })) as InitiateRtoInput;

    const res = await deps.initiateRto(session.tenantContext, dto);
    deps.revalidateFulfilmentPaths({ shipmentId: res.shipment.id });
    return {
      success: true,
      message: "RTO initiated.",
      data: {
        shipmentId: res.shipment.id,
        internalStatus: res.shipment.internalStatus,
      },
    };
  } catch (err: unknown) {
    return toFulfilmentActionError(err, "Failed to initiate RTO.");
  }
}

export async function executeRecordRtoReceived(
  input: RecordRtoReceivedInput,
  deps: FulfilmentHandlerDeps
): Promise<FulfilmentActionResult<{ shipmentId: string; internalStatus: string }>> {
  try {
    const session = await deps.requireWorkspace();
    const dto = (await recordRtoReceivedSchema.validate(input, {
      abortEarly: false,
      stripUnknown: false,
    })) as RecordRtoReceivedInput;

    const res = await deps.recordRtoReceived(session.tenantContext, dto);
    deps.revalidateFulfilmentPaths({ shipmentId: res.shipment.id });
    return {
      success: true,
      message: "RTO receipt recorded.",
      data: {
        shipmentId: res.shipment.id,
        internalStatus: res.shipment.internalStatus,
      },
    };
  } catch (err: unknown) {
    return toFulfilmentActionError(err, "Failed to record RTO receipt.");
  }
}
