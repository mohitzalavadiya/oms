"use server";

import { revalidatePath } from "next/cache";
import { requireWorkspace } from "@/lib/auth/session";
import {
  allocateShipmentItems,
  createShipment,
  dispatchShipment,
  initiateRto,
  markShipmentReadyToDispatch,
  packShipmentItems,
  recordCarrierHandover,
  recordDeliveryConfirmed,
  recordDeliveryFailed,
  recordDeliveryRetryAttempted,
  recordRtoReceived,
  removeShipmentItem,
  reverseShipmentDispatch,
  updateShipmentMetadata,
} from "@oms/database";
import type {
  AllocateShipmentItemsInput,
  CreateShipmentInput,
  DispatchShipmentInput,
  InitiateRtoInput,
  MarkShipmentReadyToDispatchInput,
  PackShipmentItemsInput,
  RecordCarrierHandoverInput,
  RecordDeliveryConfirmedInput,
  RecordDeliveryFailedInput,
  RecordDeliveryRetryInput,
  RecordRtoReceivedInput,
  RemoveShipmentItemInput,
  ReverseShipmentDispatchInput,
  UpdateShipmentMetadataInput,
} from "@oms/shared";
import {
  executeAllocateShipmentItems,
  executeCreateShipment,
  executeDispatchShipment,
  executeInitiateRto,
  executeMarkShipmentReadyToDispatch,
  executePackShipmentItems,
  executeRecordCarrierHandover,
  executeRecordDeliveryConfirmed,
  executeRecordDeliveryFailed,
  executeRecordDeliveryRetry,
  executeRecordRtoReceived,
  executeRemoveShipmentItem,
  executeReverseShipmentDispatch,
  executeUpdateShipmentMetadata,
  type FulfilmentActionResult,
  type FulfilmentHandlerDeps,
} from "@/lib/fulfilment/handlers";

export type { FulfilmentActionResult };

function revalidateFulfilmentPaths(params?: {
  shipmentId?: string;
  orderId?: string;
}): void {
  revalidatePath("/");
  revalidatePath("/orders");
  revalidatePath("/inventory");
  revalidatePath("/fulfilment/shipments");
  revalidatePath("/fulfilment/picklists");
  revalidatePath("/returns/rto");
  if (params?.orderId) {
    revalidatePath(`/orders/${params.orderId}`);
  }
  if (params?.shipmentId) {
    revalidatePath(`/fulfilment/shipments/${params.shipmentId}`);
  }
}

const SERVER_DEPS: FulfilmentHandlerDeps = {
  requireWorkspace,
  createShipment,
  allocateShipmentItems,
  removeShipmentItem,
  packShipmentItems,
  updateShipmentMetadata,
  markShipmentReadyToDispatch,
  dispatchShipment,
  reverseShipmentDispatch,
  recordCarrierHandover,
  recordDeliveryConfirmed,
  recordDeliveryFailed,
  recordDeliveryRetryAttempted,
  initiateRto,
  recordRtoReceived,
  revalidateFulfilmentPaths,
};

export async function createShipmentAction(
  input: CreateShipmentInput
): Promise<FulfilmentActionResult<{ shipmentId: string; internalStatus: string }>> {
  return executeCreateShipment(input, SERVER_DEPS);
}

export async function allocateShipmentItemsAction(
  input: AllocateShipmentItemsInput
): Promise<FulfilmentActionResult<{ shipmentId: string; internalStatus: string }>> {
  return executeAllocateShipmentItems(input, SERVER_DEPS);
}

export async function removeShipmentItemAction(
  input: RemoveShipmentItemInput
): Promise<FulfilmentActionResult<{ shipmentId: string; internalStatus: string }>> {
  return executeRemoveShipmentItem(input, SERVER_DEPS);
}

export async function packShipmentItemsAction(
  input: PackShipmentItemsInput
): Promise<FulfilmentActionResult<{ shipmentId: string; internalStatus: string }>> {
  return executePackShipmentItems(input, SERVER_DEPS);
}

export async function updateShipmentMetadataAction(
  input: UpdateShipmentMetadataInput
): Promise<FulfilmentActionResult<{ shipmentId: string }>> {
  return executeUpdateShipmentMetadata(input, SERVER_DEPS);
}

export async function markShipmentReadyToDispatchAction(
  input: MarkShipmentReadyToDispatchInput
): Promise<FulfilmentActionResult<{ shipmentId: string; internalStatus: string }>> {
  return executeMarkShipmentReadyToDispatch(input, SERVER_DEPS);
}

export async function dispatchShipmentAction(
  input: DispatchShipmentInput
): Promise<FulfilmentActionResult<{ shipmentId: string; internalStatus: string }>> {
  return executeDispatchShipment(input, SERVER_DEPS);
}

export async function reverseShipmentDispatchAction(
  input: ReverseShipmentDispatchInput
): Promise<FulfilmentActionResult<{ shipmentId: string; internalStatus: string }>> {
  return executeReverseShipmentDispatch(input, SERVER_DEPS);
}

export async function recordCarrierHandoverAction(
  input: RecordCarrierHandoverInput
): Promise<FulfilmentActionResult<{ shipmentId: string; handoverStatus: string }>> {
  return executeRecordCarrierHandover(input, SERVER_DEPS);
}

export async function recordDeliveryConfirmedAction(
  input: RecordDeliveryConfirmedInput
): Promise<FulfilmentActionResult<{ shipmentId: string; internalStatus: string }>> {
  return executeRecordDeliveryConfirmed(input, SERVER_DEPS);
}

export async function recordDeliveryFailedAction(
  input: RecordDeliveryFailedInput
): Promise<FulfilmentActionResult<{ shipmentId: string; internalStatus: string }>> {
  return executeRecordDeliveryFailed(input, SERVER_DEPS);
}

export async function recordDeliveryRetryAction(
  input: RecordDeliveryRetryInput
): Promise<FulfilmentActionResult<{ shipmentId: string; internalStatus: string }>> {
  return executeRecordDeliveryRetry(input, SERVER_DEPS);
}

export async function initiateRtoAction(
  input: InitiateRtoInput
): Promise<FulfilmentActionResult<{ shipmentId: string; internalStatus: string }>> {
  return executeInitiateRto(input, SERVER_DEPS);
}

export async function recordRtoReceivedAction(
  input: RecordRtoReceivedInput
): Promise<FulfilmentActionResult<{ shipmentId: string; internalStatus: string }>> {
  return executeRecordRtoReceived(input, SERVER_DEPS);
}
