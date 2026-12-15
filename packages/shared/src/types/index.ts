export type UserRole = "PLATFORM_ADMIN" | "BUSINESS_OWNER";

export type UserStatus = "ACTIVE" | "SUSPENDED";

export interface User {
  id: string;
  authUserId: string;
  fullName: string;
  email: string;
  mobileNumber?: string | null;
  role: UserRole;
  status: UserStatus;
  workspace?: Workspace | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface Workspace {
  id: string;
  name: string;
  legalName?: string | null;
  email?: string | null;
  phone?: string | null;
  address?: string | null;
  city?: string | null;
  pincode?: string | null;
  state?: string | null;
  gstin?: string | null;
  currency: string;
  timezone: string;
  dateFormat: string;
  logoUrl?: string | null;
  ownerId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface AuditLog {
  id: string;
  workspaceId?: string | null;
  actorId?: string | null;
  action: string;
  resource: string;
  resourceId?: string | null;
  idempotencyKey?: string | null;
  metadata?: Record<string, unknown> | null;
  ipAddress?: string | null;
  userAgent?: string | null;
  createdAt: Date;
}

export interface AuthSession {
  user: User;
  workspace: Workspace | null;
  supabaseUserId: string;
  email: string;
}

export interface RegistrationInput {
  fullName: string;
  businessName: string;
  email: string;
  mobileNumber: string;
  password: string;
  confirmPassword: string;
  legalName?: string;
  address?: string;
  city?: string;
  pincode?: string;
  state?: string;
  gstin?: string;
}

export interface LoginInput {
  email: string;
  password: string;
}

export interface ForgotPasswordInput {
  email: string;
}

export interface ResetPasswordInput {
  password: string;
  confirmPassword: string;
}

export interface UpdateAccountProfileInput {
  fullName: string;
  mobileNumber?: string | null;
}

export interface PartialUpdateAccountProfileInput {
  fullName?: string;
  mobileNumber?: string | null;
}

export interface UpdateBusinessProfileInput {
  name: string;
  legalName?: string | null;
  email?: string | null;
  phone?: string | null;
  address?: string | null;
  city?: string | null;
  pincode?: string | null;
  state?: string | null;
  gstin?: string | null;
  timezone?: string;
  currency?: string;
  dateFormat?: string;
}

export interface PartialUpdateBusinessProfileInput {
  name?: string;
  legalName?: string | null;
  email?: string | null;
  phone?: string | null;
  address?: string | null;
  city?: string | null;
  pincode?: string | null;
  state?: string | null;
  gstin?: string | null;
  timezone?: string;
  currency?: string;
  dateFormat?: string;
}

export interface ChangePasswordInput {
  currentPassword: string;
  newPassword: string;
  confirmPassword: string;
}

export type ContextKind = "TENANT" | "PLATFORM_ADMIN";

export type TenantContextSource = "SESSION" | "SYSTEM_VERIFIED_ACCOUNT";

export type IdempotencyTargetKind =
  | "AUDIT_LOG"
  | "SHIPMENT_DISPATCH_ITEM"
  | "INVENTORY_MOVEMENT"
  | "INVENTORY_RESERVATION"
  | "MARKETPLACE_SYNC_JOB"
  | "WEBHOOK_EVENT";

export type StockBucket = "ON_HAND" | "DAMAGED" | "RESERVED" | "SAFETY_STOCK";

export type DispatchEntryType = "DISPATCH" | "REVERSAL";

export type DeliveryCorrectionDestination = "CARRIER_IN_TRANSIT" | "RTO_INITIATED";

export type DeliverySourceState = "IN_TRANSIT" | "FAILED";

export type CodCollectionStatus =
  | "NOT_APPLICABLE"
  | "UNVERIFIED"
  | "PARTIALLY_COLLECTED"
  | "COLLECTED";

export type Phase32AuditAction =
  | "DISPATCH_RECORDED"
  | "CARRIER_HANDOVER_CONFIRMED"
  | "CARRIER_HANDOVER_CORRECTED"
  | "CARRIER_RETURN_TO_SELLER"
  | "HANDOVER_CONFLICT_REVIEW_REQUIRED"
  | "DELIVERY_CONFIRMED"
  | "DELIVERY_FAILED"
  | "DELIVERY_RETRY_ATTEMPTED"
  | "DELIVERY_CORRECTED"
  | "DELIVERY_ATTRIBUTION_REVIEW_REQUIRED"
  | "RTO_INITIATED"
  | "RTO_RECEIVED";

export interface TransactionalAuditInput {
  action: string;
  resource: string;
  resourceId: string;
  idempotencyKey?: string;
  metadata?: Record<string, unknown>;
}

export type MarketplaceChannel = "AMAZON" | "FLIPKART" | "MEESHO";

export type ProductStatus = "DRAFT" | "ACTIVE" | "INACTIVE" | "ARCHIVED";

export type MovementSourceType =
  | "OPENING_STOCK"
  | "STOCK_RECEIPT"
  | "MANUAL_ADJUSTMENT"
  | "ORDER_RESERVE"
  | "RESERVATION_RELEASE"
  | "SHIPMENT_DISPATCH"
  | "DISPATCH_REVERSAL"
  | "RETURN_RESTOCK"
  | "RETURN_DAMAGED"
  | "RETURN_INSPECTION_REVERSAL"
  | "DAMAGE_CORRECTION"
  | "DAMAGE_WRITEOFF"
  | "SAFETY_STOCK_ADJUSTMENT";

export type ShortageStatus = "OPEN" | "PARTIALLY_RESOLVED" | "RESOLVED" | "CANCELLED";

export type CatalogInventoryAuditAction =
  | "WAREHOUSE_ENSURED"
  | "PRODUCT_CREATED"
  | "PRODUCT_UPDATED"
  | "PRODUCT_VARIANT_CREATED"
  | "PRODUCT_VARIANT_UPDATED"
  | "PRODUCT_COST_UPDATED"
  | "MARKETPLACE_LISTING_UPSERTED"
  | "MARKETPLACE_LISTING_MAPPED"
  | "MARKETPLACE_LISTING_UNMAPPED"
  | "INVENTORY_MOVEMENT_RECORDED"
  | "INVENTORY_RESERVATION_CREATED"
  | "INVENTORY_RESERVATION_RELEASED"
  | "INVENTORY_RESERVATION_CONSUMED"
  | "INVENTORY_SHORTAGE_RECORDED"
  | "INVENTORY_SHORTAGE_RESOLVED"
  | "INVENTORY_SHORTAGE_CANCELLED";

export interface EnsureWarehouseInput {
  code?: string;
  name?: string;
  address?: string | null;
  city?: string | null;
  state?: string | null;
  pincode?: string | null;
}

export interface CreateProductInput {
  title: string;
  brand?: string | null;
  category?: string | null;
  description?: string | null;
  hsnCode?: string | null;
  gstRate?: string | null;
  status?: ProductStatus;
}

export interface UpdateProductInput {
  productId: string;
  title?: string;
  brand?: string | null;
  category?: string | null;
  description?: string | null;
  hsnCode?: string | null;
  gstRate?: string | null;
  status?: ProductStatus;
}

export interface CreateProductVariantInput {
  productId: string;
  internalSku: string;
  title?: string | null;
  attributesJson?: Record<string, unknown> | null;
  barcode?: string | null;
  weightGrams?: number | null;
  mrp?: string | null;
  isActive?: boolean;
}

export interface UpdateProductVariantInput {
  variantId: string;
  internalSku?: string;
  title?: string | null;
  attributesJson?: Record<string, unknown> | null;
  barcode?: string | null;
  weightGrams?: number | null;
  mrp?: string | null;
  isActive?: boolean;
}

export interface UpdateVariantCostInput {
  variantId: string;
  costPrice: string;
  effectiveFrom?: string | Date;
  reason?: string | null;
}

export interface UpsertMarketplaceListingInput {
  marketplaceAccountId: string;
  externalSku: string;
  externalListingId?: string | null;
  externalProductId?: string | null;
  listingTitle?: string | null;
  listingStatus?: string | null;
  productVariantId?: string | null;
  isActive?: boolean;
}

export interface MapMarketplaceListingInput {
  listingId: string;
  productVariantId: string | null;
}

export interface OpeningStockInput {
  warehouseId?: string;
  productVariantId: string;
  onHandQty: number;
  safetyStockQty?: number;
  idempotencyKey: string;
  sourceEventId?: string;
  notes?: string | null;
}

export interface StockReceiptInput {
  warehouseId?: string;
  productVariantId: string;
  qty: number;
  idempotencyKey: string;
  sourceEntityType?: string;
  sourceEntityId?: string;
  sourceEventId?: string;
  notes?: string | null;
}

export interface ManualStockAdjustmentInput {
  warehouseId?: string;
  productVariantId: string;
  qtyDelta: number;
  idempotencyKey: string;
  sourceEntityType?: string;
  sourceEntityId?: string;
  sourceEventId?: string;
  notes?: string | null;
}

export interface DamageCorrectionInput {
  warehouseId?: string;
  productVariantId: string;
  qtyDelta: number;
  idempotencyKey: string;
  sourceEntityType?: string;
  sourceEntityId?: string;
  sourceEventId?: string;
  notes?: string | null;
}

export interface DamageWriteoffInput {
  warehouseId?: string;
  productVariantId: string;
  qty: number;
  idempotencyKey: string;
  sourceEntityType?: string;
  sourceEntityId?: string;
  sourceEventId?: string;
  notes?: string | null;
}

export interface SafetyStockAdjustmentInput {
  warehouseId?: string;
  productVariantId: string;
  qtyDelta: number;
  idempotencyKey: string;
  sourceEntityType?: string;
  sourceEntityId?: string;
  sourceEventId?: string;
  notes?: string | null;
}

export interface ReserveOrderItemInput {
  warehouseId?: string;
  orderItemId: string;
  productVariantId?: string;
  requestedQty: number;
  idempotencyKey?: string;
  shortageIdempotencyKey?: string;
  sourceEventId?: string;
}

export interface ReserveOrderItemsBatchInput {
  warehouseId?: string;
  items: ReserveOrderItemInput[];
}

export interface ReleaseOrderItemReservationInput {
  warehouseId?: string;
  orderItemId: string;
  qty: number;
  idempotencyKey: string;
  sourceEventId?: string;
  notes?: string | null;
}

export interface ConsumeOrderItemReservationInput {
  warehouseId?: string;
  orderItemId: string;
  qty: number;
  idempotencyKey: string;
  sourceEntityType?: string;
  sourceEntityId?: string;
  sourceEventId?: string;
  notes?: string | null;
}

export interface ResolveShortagesInput {
  warehouseId?: string;
  productVariantId: string;
  maxUnitsToAllocate?: number;
  sourceEventId?: string;
}

export interface CancelShortageInput {
  shortageId?: string;
  orderItemId?: string;
  reason?: string | null;
}

export interface InventoryBalanceQuantities {
  onHandQty: number;
  damagedQty: number;
  reservedQty: number;
  safetyStockQty: number;
}

export interface DerivedInventoryQuantities extends InventoryBalanceQuantities {
  sellableQty: number;
  internalReservableQty: number;
  marketplaceAvailableQty: number;
}

export type PaymentMethod = "PREPAID" | "COD";
export type OrderStatus =
  | "PENDING"
  | "CONFIRMED"
  | "PROCESSING"
  | "PACKED"
  | "SHIPPED"
  | "DELIVERED"
  | "CANCELLED"
  | "RTO";
export type ShipmentInternalStatus =
  | "PENDING"
  | "PARTIALLY_PACKED"
  | "PACKED"
  | "READY_TO_DISPATCH"
  | "PARTIALLY_DISPATCHED"
  | "DISPATCHED"
  | "PARTIALLY_HANDED_OVER"
  | "IN_TRANSIT"
  | "DELIVERY_FAILED_AWAITING_RETRY"
  | "PARTIALLY_DELIVERED"
  | "DELIVERED"
  | "RTO_IN_PROGRESS"
  | "RTO_DELIVERED"
  | "MIXED_DELIVERED_AND_RTO"
  | "CANCELLED";
export type ShipmentHandoverStatus =
  | "PENDING_HANDOVER"
  | "PARTIALLY_HANDED_OVER"
  | "HANDED_OVER"
  | "RETURNED_TO_SELLER";
export type OrderIngestionSource = "MARKETPLACE_API" | "CSV_XLSX_IMPORT";

export interface OrderIngestItemInput {
  externalLineKey: string;
  externalSku: string;
  productVariantId?: string | null;
  title?: string | null;
  quantity: number;
  unitPrice: string;
  discountAmount?: string;
  taxAmount?: string;
  lineTotal: string;
  estimatedUnitCostSnapshot?: string | null;
  currency?: string;
  rawPayloadJson?: Record<string, unknown> | null;
}

export interface OrderIngestInput {
  marketplaceAccountId: string;
  ingestionSource?: OrderIngestionSource;
  externalOrderId: string;
  paymentMethod: PaymentMethod;
  codCollectionStatus?: CodCollectionStatus;
  currency?: string;
  subtotalAmount: string;
  discountAmount?: string;
  taxAmount?: string;
  shippingAmount?: string;
  totalAmount: string;
  codCollectedAmount?: string;
  customerName?: string | null;
  shippingAddressJson?: Record<string, unknown> | null;
  orderedAt: string | Date;
  rawPayloadJson?: Record<string, unknown> | null;
  items: OrderIngestItemInput[];
}

export interface OrderIngestBatchInput {
  marketplaceAccountId: string;
  ingestionSource: OrderIngestionSource;
  orders: Omit<OrderIngestInput, "marketplaceAccountId" | "ingestionSource">[];
}

export interface MapOrderItemSkuInput {
  orderItemId: string;
  productVariantId: string;
  marketplaceListingId?: string | null;
}

export interface UpdateOrderCodStatusInput {
  orderId: string;
  codCollectionStatus: CodCollectionStatus;
  codCollectedAmount: string;
  idempotencyKey?: string;
}

export interface CancelOrderItemQuantityInput {
  orderItemId: string;
  cancelQty: number;
}

export interface CancelOrderInput {
  orderId: string;
  warehouseId?: string;
  idempotencyKey?: string;
  reason?: string | null;
}

export interface CancelOrderItemsInput {
  orderId: string;
  warehouseId?: string;
  idempotencyKey?: string;
  reason?: string | null;
  items: CancelOrderItemQuantityInput[];
}

export interface ShipmentAllocationItemInput {
  orderItemId: string;
  allocatedQty: number;
}

export interface CreateShipmentInput {
  orderId: string;
  warehouseId?: string;
  externalShipmentId?: string | null;
  carrierName?: string | null;
  awbNumber?: string | null;
  trackingUrl?: string | null;
  labelUrl?: string | null;
  weightKg?: string | null;
  lengthCm?: string | null;
  widthCm?: string | null;
  heightCm?: string | null;
  items?: ShipmentAllocationItemInput[];
}

export interface AllocateShipmentItemsInput {
  shipmentId: string;
  idempotencyKey?: string;
  items: ShipmentAllocationItemInput[];
}

export interface RemoveShipmentItemInput {
  shipmentId: string;
  shipmentItemId: string;
  idempotencyKey?: string;
}

export interface PackShipmentItemQuantityInput {
  shipmentItemId: string;
  packedQty: number;
}

export interface PackShipmentItemsInput {
  shipmentId: string;
  idempotencyKey?: string;
  items: PackShipmentItemQuantityInput[];
}

export interface UpdateShipmentMetadataInput {
  shipmentId: string;
  externalShipmentId?: string | null;
  carrierName?: string | null;
  awbNumber?: string | null;
  trackingUrl?: string | null;
  labelUrl?: string | null;
  weightKg?: string | null;
  lengthCm?: string | null;
  widthCm?: string | null;
  heightCm?: string | null;
}

export interface MarkShipmentReadyToDispatchInput {
  shipmentId: string;
  idempotencyKey?: string;
}

export interface DispatchShipmentItemInput {
  shipmentItemId: string;
  dispatchQty: number;
  idempotencyKey?: string;
}

export interface DispatchShipmentInput {
  shipmentId: string;
  dispatchEventId: string;
  items: DispatchShipmentItemInput[];
}

export interface ReverseShipmentDispatchItemInput {
  parentDispatchItemId: string;
  reverseQty: number;
  idempotencyKey?: string;
}

export interface ReverseShipmentDispatchInput {
  shipmentId: string;
  reversalEventId: string;
  reason?: string | null;
  items: ReverseShipmentDispatchItemInput[];
}

export interface DispatchReservationAllocation {
  reservationId: string;
  orderItemId: string;
  productVariantId: string;
  workspaceId: string;
  consumedQty: number;
  attributedDispatchQty: number;
  allocationSeq: number;
}

export interface ReversalReservationAllocation {
  parentDispatchItemId: string;
  parentAllocationSeq: number;
  reservationId: string;
  orderItemId: string;
  productVariantId: string;
  workspaceId: string;
  reversedQty: number;
  reversalSeq: number;
}

export interface RecordCarrierHandoverInput {
  shipmentId: string;
  shipmentItemId: string;
  dispatchItemId?: string | null;
  eventId: string;
  qty: number;
  eventAt?: string | Date;
  idempotencyKey?: string;
  reason?: string | null;
}

export interface CorrectCarrierHandoverInput {
  shipmentId: string;
  shipmentItemId?: string | null;
  dispatchItemId?: string | null;
  targetAuditLogId: string;
  clientUuid: string;
  qtyDelta: number;
  eventAt?: string | Date;
  idempotencyKey?: string;
  reason?: string | null;
}

export interface RecordCarrierReturnToSellerInput {
  shipmentId: string;
  shipmentItemId: string;
  dispatchItemId?: string | null;
  eventId: string;
  qty: number;
  eventAt?: string | Date;
  idempotencyKey?: string;
  reason?: string | null;
}

export interface RecordDeliveryConfirmedInput {
  shipmentId: string;
  shipmentItemId: string;
  dispatchItemId?: string | null;
  eventId: string;
  qty: number;
  sourceState: DeliverySourceState;
  eventAt?: string | Date;
  idempotencyKey?: string;
  reason?: string | null;
}

export interface RecordDeliveryFailedInput {
  shipmentId: string;
  shipmentItemId: string;
  dispatchItemId?: string | null;
  eventId: string;
  qty: number;
  eventAt?: string | Date;
  idempotencyKey?: string;
  reason?: string | null;
}

export interface RecordDeliveryRetryInput {
  shipmentId: string;
  shipmentItemId: string;
  dispatchItemId?: string | null;
  eventId: string;
  qty: number;
  eventAt?: string | Date;
  idempotencyKey?: string;
  reason?: string | null;
}

export interface InitiateRtoInput {
  shipmentId: string;
  shipmentItemId: string;
  dispatchItemId?: string | null;
  eventId: string;
  qty: number;
  sourceState: DeliverySourceState;
  eventAt?: string | Date;
  idempotencyKey?: string;
  reason?: string | null;
}

export interface RecordRtoReceivedInput {
  shipmentId: string;
  shipmentItemId: string;
  dispatchItemId?: string | null;
  eventId: string;
  qty: number;
  eventAt?: string | Date;
  idempotencyKey?: string;
  reason?: string | null;
}

export interface CorrectDeliveryConfirmedInput {
  shipmentId: string;
  shipmentItemId?: string | null;
  dispatchItemId?: string | null;
  targetAuditLogId: string;
  clientUuid: string;
  qty: number;
  correctionDestination: DeliveryCorrectionDestination;
  eventAt?: string | Date;
  idempotencyKey?: string;
  reason?: string | null;
}

export interface DispatchCustodySnapshot {
  dispatchItemId: string;
  shipmentId: string;
  shipmentItemId: string;
  dispatchedQty: number;
  reversedQty: number;
  unreversedQty: number;
  confirmedHandoverQty: number;
  handoverCorrectionNetQty: number;
  returnedToSellerQty: number;
  effectiveHandedOverQty: number;
  awaitingHandoverQty: number;
  carrierInTransitQty: number;
  deliveredQty: number;
  deliveryFailedQty: number;
  rtoInitiatedQty: number;
  rtoReceivedQty: number;
  pendingRtoReceiptQty: number;
  maxReversibleQty: number;
}

export type AccountStatus = "CONNECTED" | "DISCONNECTED" | "ERROR" | "SUSPENDED";

export type SyncJobType =
  | "ORDER_SYNC"
  | "INVENTORY_PUSH"
  | "LISTING_SYNC"
  | "SHIPMENT_SYNC"
  | "TOKEN_REFRESH";

export type SyncJobStatus = "QUEUED" | "RUNNING" | "COMPLETED" | "FAILED" | "CANCELLED";

export type WebhookResolutionStatus =
  | "RESOLVED"
  | "IGNORED"
  | "FAILED"
  | "UNRESOLVED_NO_DEDUP";

export type WebhookTransport =
  | "SNS_HTTP"
  | "SNS_SQS"
  | "DIRECT_SQS"
  | "FLIPKART_WEBHOOK"
  | "UNSUPPORTED";

export interface EnqueueSyncJobInput {
  marketplaceAccountId: string;
  jobType: SyncJobType;
  payloadJson?: Record<string, unknown> | null;
  idempotencyKey?: string;
  maxAttempts?: number;
  scheduledAt?: string | Date;
}

export interface ClaimSyncJobsInput {
  workerId: string;
  marketplaceAccountId?: string;
  jobTypes?: SyncJobType[];
  limit?: number;
  leaseDurationMs?: number;
}

export interface HeartbeatSyncJobInput {
  syncJobId: string;
  workerId: string;
  leaseGeneration: number;
  leaseDurationMs?: number;
}

export interface AssertSyncJobExecutableInput {
  syncJobId: string;
  workerId: string;
  leaseGeneration: number;
}

export interface CompleteSyncJobInput {
  syncJobId: string;
  workerId: string;
  leaseGeneration: number;
  resultSummary?: Record<string, unknown> | null;
}

export interface FailSyncJobInput {
  syncJobId: string;
  workerId: string;
  leaseGeneration: number;
  errorMessage: string;
  retryable?: boolean;
  retryDelayMs?: number;
  markAccountError?: boolean;
}

export interface ExpireExhaustedSyncJobsInput {
  marketplaceAccountId?: string;
  limit?: number;
  reason?: string;
}

export interface AcquireTokenRefreshLockInput {
  marketplaceAccountId: string;
  lockOwner: string;
  lockDurationMs?: number;
}

export interface CompleteTokenRefreshInput {
  marketplaceAccountId: string;
  lockOwner: string;
  tokenRefreshGeneration: number;
  encryptedPayload: string;
  keyVersion: string;
  expiresAt?: string | Date | null;
}

export interface ReleaseTokenRefreshLockInput {
  marketplaceAccountId: string;
  lockOwner: string;
  tokenRefreshGeneration: number;
  errorMessage?: string | null;
}

export interface AmazonSnsEnvelopeInput {
  Type: string;
  MessageId: string;
  TopicArn: string;
  Message: string;
  Timestamp: string;
  SignatureVersion: string;
  Signature: string;
  SigningCertURL: string;
  Subject?: string;
  SubscribeURL?: string;
  Token?: string;
}

export interface IngestWebhookInput {
  channel: MarketplaceChannel;
  transport?: WebhookTransport;
  eventType?: string;
  externalEventId?: string | null;
  externalSellerId?: string | null;
  receivedUuid: string;
  rawBody?: string;
  headers?: Record<string, unknown> | null;
  snsEnvelope?: AmazonSnsEnvelopeInput;
  payloadJson?: Record<string, unknown> | null;
  enqueueOrderSync?: boolean;
}

export interface RetryFailedWebhookEventInput {
  webhookEventId: string;
  enqueueOrderSync?: boolean;
  idempotencyKey?: string;
  reason?: string | null;
}

export interface AdminListBusinessesInput {
  search?: string;
  ownerStatus?: UserStatus;
  limit?: number;
  offset?: number;
}

export interface AdminSetBusinessOwnerStatusInput {
  targetUserId: string;
  nextUserStatus: UserStatus;
  reason: string;
}

export interface AdminListMarketplaceAccountsInput {
  targetWorkspaceId?: string;
  channel?: MarketplaceChannel;
  accountStatus?: AccountStatus;
  limit?: number;
  offset?: number;
}

export interface AdminGovernMarketplaceAccountInput {
  marketplaceAccountId: string;
  nextAccountStatus?: AccountStatus;
  isActive?: boolean;
  syncEnabled?: boolean;
  reason: string;
}

export interface AdminListSyncJobsInput {
  targetWorkspaceId?: string;
  marketplaceAccountId?: string;
  jobType?: SyncJobType;
  jobStatus?: SyncJobStatus;
  limit?: number;
  offset?: number;
}

export interface AdminCancelSyncJobInput {
  syncJobId: string;
  reason: string;
}

export interface AdminRequeueSyncJobInput {
  syncJobId: string;
  scheduledAt?: string | Date;
  reason: string;
}

export interface AdminListWebhookEventsInput {
  targetWorkspaceId?: string;
  channel?: MarketplaceChannel;
  resolutionStatus?: WebhookResolutionStatus;
  limit?: number;
  offset?: number;
}

export interface AdminListAuditLogsInput {
  targetWorkspaceId?: string;
  action?: string;
  resource?: string;
  limit?: number;
  offset?: number;
}

export interface GetWorkspaceMarketplaceConnectionInput {
  marketplaceAccountId: string;
}

export interface ConnectOrReconnectMarketplaceAccountInput {
  channel: MarketplaceChannel;
  displayName?: string;
  externalSellerId?: string;
  externalShopId?: string | null;
}

export interface DisconnectMarketplaceAccountInput {
  marketplaceAccountId: string;
  reason?: string;
}

export interface SetMarketplaceAccountSyncEnabledInput {
  marketplaceAccountId: string;
  syncEnabled: boolean;
  reason?: string;
}

export type MeeshoLineKeyStrategy = "EXPLICIT_COLUMN" | "EXTERNAL_SKU_UNIQUE";
export type MeeshoDateFormatMode = "AUTO_IST" | "DD_MM_YYYY_IST" | "ISO_8601";

export interface MeeshoColumnMapping {
  externalOrderId: string;
  externalLineKey?: string | null;
  externalSku: string;
  title?: string | null;
  quantity: string;
  unitPrice?: string | null;
  lineTotal?: string | null;
  itemDiscountAmount?: string | null;
  itemTaxAmount?: string | null;
  subtotalAmount?: string | null;
  discountAmount?: string | null;
  taxAmount?: string | null;
  shippingAmount?: string | null;
  totalAmount?: string | null;
  paymentMethod: string;
  codCollectedAmount?: string | null;
  orderedAt: string;
  orderStatus?: string | null;
  customerName?: string | null;
  shippingAddress?: string | null;
  shippingCity?: string | null;
  shippingState?: string | null;
  shippingPincode?: string | null;
}

export interface MeeshoImportOptions {
  lineKeyStrategy: MeeshoLineKeyStrategy;
  dateFormat?: MeeshoDateFormatMode;
  paymentMethodMap?: Record<string, "PREPAID" | "COD">;
  statusMap?: Record<string, OrderStatus>;
}

export interface MeeshoManualImportMetadata {
  importMode: "MANUAL_FILE";
  profileVersion: number;
  mappingProfile: MeeshoColumnMapping;
  importOptions: MeeshoImportOptions;
  updatedAt?: string;
}

export interface EnsureMeeshoManualImportProfileInput {
  displayName?: string;
  expectedProfileVersion?: number;
  mappingProfile?: MeeshoColumnMapping;
  importOptions?: MeeshoImportOptions;
}

export interface MeeshoImportRowError {
  rowNumber: number;
  externalOrderId: string | null;
  externalLineKey: string | null;
  code: string;
  message: string;
}

export interface MeeshoNormalizedOrderItemPreview {
  externalLineKey: string;
  externalSku: string;
  title: string | null;
  quantity: number;
  unitPrice: string;
  discountAmount: string;
  taxAmount: string;
  lineTotal: string;
  currency: "INR";
  mappedMarketplaceStatus: OrderStatus | null;
}

export interface MeeshoNormalizedOrderPreview {
  externalOrderId: string;
  paymentMethod: PaymentMethod;
  codCollectionStatus: CodCollectionStatus;
  currency: "INR";
  subtotalAmount: string;
  discountAmount: string;
  taxAmount: string;
  shippingAmount: string;
  totalAmount: string;
  codCollectedAmount: string;
  customerName: string | null;
  shippingAddressJson: Record<string, string> | null;
  orderedAt: string;
  mappedMarketplaceStatus: OrderStatus | null;
  sourceRowNumbers: number[];
  deduplicatedRowCount: number;
  items: MeeshoNormalizedOrderItemPreview[];
}

export type MeeshoOrderCommitOutcomeStatus =
  | "CREATED"
  | "IDEMPOTENT_REPLAY"
  | "CONFLICT"
  | "INVALID_VARIANT"
  | "VALIDATION_ERROR";

export interface MeeshoOrderCommitOutcome {
  externalOrderId: string;
  status: MeeshoOrderCommitOutcomeStatus;
  orderId: string | null;
  itemCount: number;
  code: string | null;
  message: string;
}
