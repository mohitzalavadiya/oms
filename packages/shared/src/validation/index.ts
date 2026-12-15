import * as Yup from "yup";
import { FORBIDDEN_CLIENT_TENANT_FIELDS, PASSWORD_REGEX } from "../constants";

export const passwordValidation = Yup.string()
  .required("Password is required")
  .min(PASSWORD_REGEX.MIN_LENGTH, `Password must be at least ${PASSWORD_REGEX.MIN_LENGTH} characters`)
  .matches(PASSWORD_REGEX.HAS_UPPERCASE, "Password must include at least one uppercase letter (A-Z)")
  .matches(PASSWORD_REGEX.HAS_LOWERCASE, "Password must include at least one lowercase letter (a-z)")
  .matches(PASSWORD_REGEX.HAS_NUMBER, "Password must include at least one numeric digit (0-9)")
  .matches(PASSWORD_REGEX.HAS_SPECIAL, "Password must include at least one special character");

export const mobileValidation = Yup.string()
  .required("Mobile number is required")
  .matches(/^[6-9]\d{9}$/, "Please enter a valid 10-digit Indian mobile number");

export const gstinValidation = Yup.string()
  .matches(
    /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/,
    "Invalid GSTIN format (e.g., 24AAACA1234A1Z5)"
  );

export const pincodeValidation = Yup.string()
  .matches(/^[1-9][0-9]{5}$/, "Pincode must be a 6-digit numeric code");

export const registrationSchema = Yup.object().shape({
  fullName: Yup.string()
    .trim()
    .required("Full name is required")
    .min(2, "Full name must be at least 2 characters")
    .max(100, "Full name must be at most 100 characters"),
  businessName: Yup.string()
    .trim()
    .required("Business name is required")
    .min(2, "Business name must be at least 2 characters")
    .max(120, "Business name must be at most 120 characters"),
  email: Yup.string()
    .trim()
    .lowercase()
    .required("Email address is required")
    .email("Please enter a valid email address"),
  mobileNumber: mobileValidation,
  password: passwordValidation,
  confirmPassword: Yup.string()
    .required("Please confirm your password")
    .oneOf([Yup.ref("password")], "Passwords do not match"),
  legalName: Yup.string().trim().max(150, "Legal name must be at most 150 characters").optional(),
  address: Yup.string().trim().max(250, "Address must be at most 250 characters").optional(),
  city: Yup.string().trim().max(60, "City must be at most 60 characters").optional(),
  pincode: Yup.string()
    .test("pincode-format", "Pincode must be 6 digits", (val) => !val || /^[1-9][0-9]{5}$/.test(val))
    .optional(),
  state: Yup.string().trim().optional(),
  gstin: Yup.string()
    .transform((val) => (typeof val === "string" ? val.trim().toUpperCase() : val))
    .test("gstin-format", "Invalid GSTIN format", (val) =>
      !val || /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/.test(val)
    )
    .optional(),
});

export const loginSchema = Yup.object().shape({
  email: Yup.string()
    .trim()
    .lowercase()
    .required("Email address is required")
    .email("Please enter a valid email address"),
  password: Yup.string().required("Password is required"),
});

export const forgotPasswordSchema = Yup.object().shape({
  email: Yup.string()
    .trim()
    .lowercase()
    .required("Email address is required")
    .email("Please enter a valid email address"),
});

export const resetPasswordSchema = Yup.object().shape({
  password: passwordValidation,
  confirmPassword: Yup.string()
    .required("Please confirm your password")
    .oneOf([Yup.ref("password")], "Passwords do not match"),
});

export const updateAccountProfileSchema = Yup.object().shape({
  fullName: Yup.string()
    .trim()
    .required("Full name is required")
    .min(2, "Full name must be at least 2 characters")
    .max(100, "Full name must be at most 100 characters"),
  mobileNumber: Yup.string()
    .test("mobile-format", "Please enter a valid 10-digit mobile number", (val) =>
      !val || /^[6-9]\d{9}$/.test(val)
    )
    .optional(),
});

export const updateBusinessProfileSchema = Yup.object().shape({
  name: Yup.string()
    .trim()
    .required("Business name is required")
    .min(2, "Business name must be at least 2 characters")
    .max(120, "Business name must be at most 120 characters"),
  legalName: Yup.string().trim().max(150, "Legal name must be at most 150 characters").optional(),
  email: Yup.string().trim().lowercase().email("Invalid contact email").optional(),
  phone: Yup.string()
    .test("phone-format", "Invalid phone number", (val) => !val || /^[6-9]\d{9}$/.test(val))
    .optional(),
  address: Yup.string().trim().max(250, "Address must be at most 250 characters").optional(),
  city: Yup.string().trim().max(60, "City must be at most 60 characters").optional(),
  pincode: Yup.string()
    .test("pincode-format", "Pincode must be 6 digits", (val) => !val || /^[1-9][0-9]{5}$/.test(val))
    .optional(),
  state: Yup.string().trim().optional(),
  gstin: Yup.string()
    .transform((val) => (typeof val === "string" ? val.trim().toUpperCase() : val))
    .test("gstin-format", "Invalid GSTIN format", (val) =>
      !val || /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/.test(val)
    )
    .optional(),
  timezone: Yup.string().optional(),
  currency: Yup.string().optional(),
  dateFormat: Yup.string().optional(),
});

export const changePasswordSchema = Yup.object().shape({
  currentPassword: Yup.string().required("Current password is required"),
  newPassword: passwordValidation,
  confirmPassword: Yup.string()
    .required("Please confirm your new password")
    .oneOf([Yup.ref("newPassword")], "Passwords do not match"),
});

export const strictChangePasswordSchema = changePasswordSchema
  .clone()
  .noUnknown(true, ({ unknown }: { unknown: string }) => `Unexpected or unauthorized fields provided: ${unknown}`);

const UNEXPECTED_FIELDS_MESSAGE = ({ unknown }: { unknown: string }) =>
  `Unexpected or unauthorized fields provided: ${unknown}`;

export function nonEmptyIdentifierValidation(label = "Identifier") {
  return Yup.string()
    .trim()
    .required(`${label} is required`)
    .min(1, `${label} cannot be empty`)
    .max(128, `${label} must be at most 128 characters`);
}

export const idempotencyKeyValidation = Yup.string()
  .trim()
  .required("Idempotency key is required")
  .min(8, "Idempotency key must be at least 8 characters")
  .max(255, "Idempotency key must be at most 255 characters")
  .matches(
    /^[\x21-\x7E]+$/,
    "Idempotency key must contain printable non-whitespace ASCII characters"
  );

export const nonNegativeInrAmountValidation = Yup.string()
  .trim()
  .required("Amount is required")
  .matches(
    /^\d{1,10}(?:\.\d{1,2})?$/,
    "Amount must be a non-negative INR decimal with up to 2 decimal places"
  );

export const signedInrAmountValidation = Yup.string()
  .trim()
  .required("Amount is required")
  .matches(
    /^-?\d{1,10}(?:\.\d{1,2})?$/,
    "Amount must be a valid signed INR decimal with up to 2 decimal places"
  );

export function createStrictDtoSchema<TShape extends Yup.ObjectShape>(shape: TShape) {
  return Yup.object().shape(shape).noUnknown(true, UNEXPECTED_FIELDS_MESSAGE);
}

export const strictUpdateBusinessProfileSchema = updateBusinessProfileSchema
  .clone()
  .noUnknown(true, UNEXPECTED_FIELDS_MESSAGE);

export const strictUpdateAccountProfileSchema = updateAccountProfileSchema
  .clone()
  .noUnknown(true, UNEXPECTED_FIELDS_MESSAGE);

export const strictRegistrationSchema = registrationSchema
  .clone()
  .noUnknown(true, UNEXPECTED_FIELDS_MESSAGE);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function assertNoForbiddenTenantFields(
  input: unknown,
  forbiddenFields: readonly string[] = FORBIDDEN_CLIENT_TENANT_FIELDS
): void {
  if (!isPlainRecord(input)) {
    throw new Yup.ValidationError("Request payload must be a plain JSON object", input, "");
  }

  const found = forbiddenFields.filter((field) =>
    Object.prototype.hasOwnProperty.call(input, field)
  );
  if (found.length > 0) {
    throw new Yup.ValidationError(
      `Forbidden client-supplied tenant or identity fields: ${found.join(", ")}`,
      input,
      found[0]
    );
  }
}

export async function validateStrictDto<TSchema extends Yup.ObjectSchema<Yup.AnyObject>>(
  schema: TSchema,
  input: unknown
): Promise<Yup.InferType<TSchema>> {
  if (!isPlainRecord(input)) {
    throw new Yup.ValidationError("Request payload must be a plain JSON object", input, "");
  }

  return (await schema
    .noUnknown(true, UNEXPECTED_FIELDS_MESSAGE)
    .validate(input, { abortEarly: false, stripUnknown: false })) as Yup.InferType<TSchema>;
}

export async function sanitizeKnownDto<TSchema extends Yup.ObjectSchema<Yup.AnyObject>>(
  schema: TSchema,
  input: unknown
): Promise<Yup.InferType<TSchema>> {
  if (!isPlainRecord(input)) {
    throw new Yup.ValidationError("Request payload must be a plain JSON object", input, "");
  }

  const sanitized = (await schema.validate(input, {
    abortEarly: false,
    stripUnknown: true,
  })) as Record<string, unknown>;

  const declaredFields = new Set(Object.keys(schema.fields ?? {}));
  for (const forbidden of FORBIDDEN_CLIENT_TENANT_FIELDS) {
    if (!declaredFields.has(forbidden) && forbidden in sanitized) {
      delete sanitized[forbidden];
    }
  }

  return sanitized as Yup.InferType<TSchema>;
}

export const transactionalAuditInputSchema = createStrictDtoSchema({
  action: nonEmptyIdentifierValidation("Audit action"),
  resource: nonEmptyIdentifierValidation("Audit resource"),
  resourceId: nonEmptyIdentifierValidation("Audit resourceId"),
  idempotencyKey: idempotencyKeyValidation.optional(),
  metadata: Yup.mixed<Record<string, unknown>>()
    .optional()
    .test(
      "plain-record-metadata",
      "Audit metadata must be a plain JSON object",
      (val) => val === undefined || isPlainRecord(val)
    ),
});

export const gstRateValidation = Yup.string()
  .trim()
  .matches(/^\d{1,3}(?:\.\d{1,2})?$/, "GST rate must be a decimal between 0 and 100 with up to 2 decimal places")
  .test("gst-rate-bounds", "GST rate must be between 0 and 100", (val) => {
    if (val === undefined) return true;
    const numeric = Number(val);
    return Number.isFinite(numeric) && numeric >= 0 && numeric <= 100;
  });

export const positiveSafeIntValidation = (label = "Quantity") =>
  Yup.number()
    .typeError(`${label} must be an integer`)
    .required(`${label} is required`)
    .integer(`${label} must be an integer`)
    .min(1, `${label} must be greater than 0`)
    .test("safe-int", `${label} exceeds safe integer bounds`, (v) =>
      v === undefined || Number.isSafeInteger(v)
    );

export const nonNegativeSafeIntValidation = (label = "Quantity") =>
  Yup.number()
    .typeError(`${label} must be an integer`)
    .integer(`${label} must be an integer`)
    .min(0, `${label} cannot be negative`)
    .test("safe-int", `${label} exceeds safe integer bounds`, (v) =>
      v === undefined || Number.isSafeInteger(v)
    );

export const nonZeroSignedSafeIntValidation = (label = "Quantity delta") =>
  Yup.number()
    .typeError(`${label} must be an integer`)
    .required(`${label} is required`)
    .integer(`${label} must be an integer`)
    .test(
      "non-zero-safe-int",
      `${label} must be a non-zero safe integer`,
      (v) => v !== undefined && Number.isSafeInteger(v) && v !== 0
    );

export const ensureWarehouseSchema = createStrictDtoSchema({
  code: Yup.string().trim().min(1).max(32).optional(),
  name: Yup.string().trim().min(2).max(120).optional(),
  address: Yup.string().trim().max(250).nullable().optional(),
  city: Yup.string().trim().max(60).nullable().optional(),
  state: Yup.string().trim().max(60).nullable().optional(),
  pincode: Yup.string()
    .test(
      "pincode-format",
      "Pincode must be a 6-digit Indian code",
      (val) => !val || /^[1-9][0-9]{5}$/.test(val)
    )
    .nullable()
    .optional(),
});

const productStatusField = Yup.string().oneOf(
  ["DRAFT", "ACTIVE", "INACTIVE", "ARCHIVED"],
  "Invalid product status"
);

export const createProductSchema = createStrictDtoSchema({
  title: Yup.string().trim().required("Product title is required").min(2).max(200),
  brand: Yup.string().trim().max(100).nullable().optional(),
  category: Yup.string().trim().max(100).nullable().optional(),
  description: Yup.string().trim().max(2000).nullable().optional(),
  hsnCode: Yup.string()
    .trim()
    .matches(/^[0-9]{4,8}$/, "HSN code must be 4 to 8 digits")
    .nullable()
    .optional(),
  gstRate: gstRateValidation.nullable().optional(),
  status: productStatusField.optional(),
});

export const updateProductSchema = createStrictDtoSchema({
  productId: nonEmptyIdentifierValidation("productId"),
  title: Yup.string().trim().min(2).max(200).optional(),
  brand: Yup.string().trim().max(100).nullable().optional(),
  category: Yup.string().trim().max(100).nullable().optional(),
  description: Yup.string().trim().max(2000).nullable().optional(),
  hsnCode: Yup.string()
    .trim()
    .matches(/^[0-9]{4,8}$/, "HSN code must be 4 to 8 digits")
    .nullable()
    .optional(),
  gstRate: gstRateValidation.nullable().optional(),
  status: productStatusField.optional(),
});

export const createProductVariantSchema = createStrictDtoSchema({
  productId: nonEmptyIdentifierValidation("productId"),
  internalSku: Yup.string().trim().required("Internal SKU is required").min(1).max(100),
  title: Yup.string().trim().max(200).nullable().optional(),
  attributesJson: Yup.mixed<Record<string, unknown>>()
    .nullable()
    .optional()
    .test(
      "plain-record-attrs",
      "Variant attributes must be a plain JSON object",
      (val) => val === undefined || val === null || isPlainRecord(val)
    ),
  barcode: Yup.string().trim().max(64).nullable().optional(),
  weightGrams: nonNegativeSafeIntValidation("weightGrams").nullable().optional(),
  mrp: nonNegativeInrAmountValidation.nullable().optional(),
  isActive: Yup.boolean().optional(),
});

export const updateProductVariantSchema = createStrictDtoSchema({
  variantId: nonEmptyIdentifierValidation("variantId"),
  internalSku: Yup.string().trim().min(1).max(100).optional(),
  title: Yup.string().trim().max(200).nullable().optional(),
  attributesJson: Yup.mixed<Record<string, unknown>>()
    .nullable()
    .optional()
    .test(
      "plain-record-attrs",
      "Variant attributes must be a plain JSON object",
      (val) => val === undefined || val === null || isPlainRecord(val)
    ),
  barcode: Yup.string().trim().max(64).nullable().optional(),
  weightGrams: nonNegativeSafeIntValidation("weightGrams").nullable().optional(),
  mrp: nonNegativeInrAmountValidation.nullable().optional(),
  isActive: Yup.boolean().optional(),
});

export const updateVariantCostSchema = createStrictDtoSchema({
  variantId: nonEmptyIdentifierValidation("variantId"),
  costPrice: nonNegativeInrAmountValidation,
  effectiveFrom: Yup.mixed<string | Date>()
    .optional()
    .test("valid-effective-date", "effectiveFrom must be a valid Date or ISO string", (v) => {
      if (v === undefined) return true;
      const d = v instanceof Date ? v : new Date(String(v));
      return Number.isFinite(d.getTime());
    }),
  reason: Yup.string().trim().max(250).nullable().optional(),
});

export const upsertMarketplaceListingSchema = createStrictDtoSchema({
  marketplaceAccountId: nonEmptyIdentifierValidation("marketplaceAccountId"),
  externalSku: Yup.string().trim().required("externalSku is required").min(1).max(128),
  externalListingId: Yup.string().trim().min(1).max(128).nullable().optional(),
  externalProductId: Yup.string().trim().min(1).max(128).nullable().optional(),
  listingTitle: Yup.string().trim().max(250).nullable().optional(),
  listingStatus: Yup.string().trim().max(64).nullable().optional(),
  productVariantId: nonEmptyIdentifierValidation("productVariantId").nullable().optional(),
  isActive: Yup.boolean().optional(),
});

export const mapMarketplaceListingSchema = createStrictDtoSchema({
  listingId: nonEmptyIdentifierValidation("listingId"),
  productVariantId: Yup.string()
    .nullable()
    .defined()
    .test(
      "nullable-variant-id",
      "productVariantId must be null or a non-empty identifier",
      (val) => val === null || (typeof val === "string" && val.trim().length > 0 && val.trim().length <= 128)
    ),
});

export const openingStockInputSchema = createStrictDtoSchema({
  warehouseId: nonEmptyIdentifierValidation("warehouseId").optional(),
  productVariantId: nonEmptyIdentifierValidation("productVariantId"),
  onHandQty: positiveSafeIntValidation("onHandQty"),
  safetyStockQty: nonNegativeSafeIntValidation("safetyStockQty").optional(),
  idempotencyKey: idempotencyKeyValidation,
  sourceEventId: nonEmptyIdentifierValidation("sourceEventId").optional(),
  notes: Yup.string().trim().max(500).nullable().optional(),
});

export const stockReceiptInputSchema = createStrictDtoSchema({
  warehouseId: nonEmptyIdentifierValidation("warehouseId").optional(),
  productVariantId: nonEmptyIdentifierValidation("productVariantId"),
  qty: positiveSafeIntValidation("qty"),
  idempotencyKey: idempotencyKeyValidation,
  sourceEntityType: nonEmptyIdentifierValidation("sourceEntityType").optional(),
  sourceEntityId: nonEmptyIdentifierValidation("sourceEntityId").optional(),
  sourceEventId: nonEmptyIdentifierValidation("sourceEventId").optional(),
  notes: Yup.string().trim().max(500).nullable().optional(),
});

export const manualStockAdjustmentInputSchema = createStrictDtoSchema({
  warehouseId: nonEmptyIdentifierValidation("warehouseId").optional(),
  productVariantId: nonEmptyIdentifierValidation("productVariantId"),
  qtyDelta: nonZeroSignedSafeIntValidation("qtyDelta"),
  idempotencyKey: idempotencyKeyValidation,
  sourceEntityType: nonEmptyIdentifierValidation("sourceEntityType").optional(),
  sourceEntityId: nonEmptyIdentifierValidation("sourceEntityId").optional(),
  sourceEventId: nonEmptyIdentifierValidation("sourceEventId").optional(),
  notes: Yup.string().trim().max(500).nullable().optional(),
});

export const damageCorrectionInputSchema = createStrictDtoSchema({
  warehouseId: nonEmptyIdentifierValidation("warehouseId").optional(),
  productVariantId: nonEmptyIdentifierValidation("productVariantId"),
  qtyDelta: nonZeroSignedSafeIntValidation("qtyDelta"),
  idempotencyKey: idempotencyKeyValidation,
  sourceEntityType: nonEmptyIdentifierValidation("sourceEntityType").optional(),
  sourceEntityId: nonEmptyIdentifierValidation("sourceEntityId").optional(),
  sourceEventId: nonEmptyIdentifierValidation("sourceEventId").optional(),
  notes: Yup.string().trim().max(500).nullable().optional(),
});

export const damageWriteoffInputSchema = createStrictDtoSchema({
  warehouseId: nonEmptyIdentifierValidation("warehouseId").optional(),
  productVariantId: nonEmptyIdentifierValidation("productVariantId"),
  qty: positiveSafeIntValidation("qty"),
  idempotencyKey: idempotencyKeyValidation,
  sourceEntityType: nonEmptyIdentifierValidation("sourceEntityType").optional(),
  sourceEntityId: nonEmptyIdentifierValidation("sourceEntityId").optional(),
  sourceEventId: nonEmptyIdentifierValidation("sourceEventId").optional(),
  notes: Yup.string().trim().max(500).nullable().optional(),
});

export const safetyStockAdjustmentInputSchema = createStrictDtoSchema({
  warehouseId: nonEmptyIdentifierValidation("warehouseId").optional(),
  productVariantId: nonEmptyIdentifierValidation("productVariantId"),
  qtyDelta: nonZeroSignedSafeIntValidation("qtyDelta"),
  idempotencyKey: idempotencyKeyValidation,
  sourceEntityType: nonEmptyIdentifierValidation("sourceEntityType").optional(),
  sourceEntityId: nonEmptyIdentifierValidation("sourceEntityId").optional(),
  sourceEventId: nonEmptyIdentifierValidation("sourceEventId").optional(),
  notes: Yup.string().trim().max(500).nullable().optional(),
});

export const reserveOrderItemInputSchema = createStrictDtoSchema({
  warehouseId: nonEmptyIdentifierValidation("warehouseId").optional(),
  orderItemId: nonEmptyIdentifierValidation("orderItemId"),
  productVariantId: nonEmptyIdentifierValidation("productVariantId").optional(),
  requestedQty: positiveSafeIntValidation("requestedQty"),
  idempotencyKey: idempotencyKeyValidation.optional(),
  shortageIdempotencyKey: idempotencyKeyValidation.optional(),
  sourceEventId: nonEmptyIdentifierValidation("sourceEventId").optional(),
});

export const reserveOrderItemsBatchSchema = createStrictDtoSchema({
  warehouseId: nonEmptyIdentifierValidation("warehouseId").optional(),
  items: Yup.array()
    .of(reserveOrderItemInputSchema.clone())
    .required("items are required")
    .min(1, "At least one order item is required")
    .max(200, "Cannot reserve more than 200 items per batch"),
});

export const releaseOrderItemReservationSchema = createStrictDtoSchema({
  warehouseId: nonEmptyIdentifierValidation("warehouseId").optional(),
  orderItemId: nonEmptyIdentifierValidation("orderItemId"),
  qty: positiveSafeIntValidation("qty"),
  idempotencyKey: idempotencyKeyValidation,
  sourceEventId: nonEmptyIdentifierValidation("sourceEventId").optional(),
  notes: Yup.string().trim().max(500).nullable().optional(),
});

export const consumeOrderItemReservationSchema = createStrictDtoSchema({
  warehouseId: nonEmptyIdentifierValidation("warehouseId").optional(),
  orderItemId: nonEmptyIdentifierValidation("orderItemId"),
  qty: positiveSafeIntValidation("qty"),
  idempotencyKey: idempotencyKeyValidation,
  sourceEntityType: nonEmptyIdentifierValidation("sourceEntityType").optional(),
  sourceEntityId: nonEmptyIdentifierValidation("sourceEntityId").optional(),
  sourceEventId: nonEmptyIdentifierValidation("sourceEventId").optional(),
  notes: Yup.string().trim().max(500).nullable().optional(),
});

export const resolveShortagesSchema = createStrictDtoSchema({
  warehouseId: nonEmptyIdentifierValidation("warehouseId").optional(),
  productVariantId: nonEmptyIdentifierValidation("productVariantId"),
  maxUnitsToAllocate: positiveSafeIntValidation("maxUnitsToAllocate").optional(),
  sourceEventId: nonEmptyIdentifierValidation("sourceEventId").optional(),
});

export const cancelShortageSchema = createStrictDtoSchema({
  shortageId: nonEmptyIdentifierValidation("shortageId").optional(),
  orderItemId: nonEmptyIdentifierValidation("orderItemId").optional(),
  reason: Yup.string().trim().max(500).nullable().optional(),
}).test(
  "shortage-or-order-item",
  "Either shortageId or orderItemId must be supplied",
  (val) => Boolean(val && (val.shortageId || val.orderItemId))
);

const paymentMethodField = Yup.string()
  .required("paymentMethod is required")
  .oneOf(["PREPAID", "COD"], "paymentMethod must be PREPAID or COD");

const codCollectionStatusField = Yup.string().oneOf(
  ["NOT_APPLICABLE", "UNVERIFIED", "PARTIALLY_COLLECTED", "COLLECTED"],
  "Invalid codCollectionStatus"
);

const orderIngestionSourceField = Yup.string().oneOf(
  ["MARKETPLACE_API", "CSV_XLSX_IMPORT"],
  "ingestionSource must be MARKETPLACE_API or CSV_XLSX_IMPORT"
);

const inrCurrencyOptionalField = Yup.string()
  .trim()
  .uppercase()
  .oneOf(["INR"], "currency must be INR")
  .optional();

const nonNegativeWeightKgValidation = Yup.string()
  .trim()
  .matches(
    /^\d{1,7}(?:\.\d{1,3})?$/,
    "weightKg must be a non-negative decimal with up to 3 decimal places"
  );

const nonNegativeDimensionCmValidation = Yup.string()
  .trim()
  .matches(
    /^\d{1,8}(?:\.\d{1,2})?$/,
    "Dimension must be a non-negative decimal with up to 2 decimal places"
  );

const optionalPlainRecordField = (label: string) =>
  Yup.mixed<Record<string, unknown>>()
    .nullable()
    .optional()
    .test(
      `plain-record-${label}`,
      `${label} must be a plain JSON object`,
      (val) => val === undefined || val === null || isPlainRecord(val)
    );

const requiredDateField = (label: string) =>
  Yup.mixed<string | Date>()
    .required(`${label} is required`)
    .test(`valid-date-${label}`, `${label} must be a valid Date or ISO string`, (v) => {
      if (v === undefined || v === null) return false;
      const d = v instanceof Date ? v : new Date(String(v));
      return Number.isFinite(d.getTime());
    });

const optionalNullableIdentifierField = (label: string) =>
  Yup.string()
    .nullable()
    .optional()
    .test(
      `nullable-id-${label}`,
      `${label} must be null or a non-empty identifier`,
      (val) =>
        val === undefined ||
        val === null ||
        (typeof val === "string" && val.trim().length > 0 && val.trim().length <= 128)
    );

export const ingestOrderItemInputSchema = createStrictDtoSchema({
  externalLineKey: nonEmptyIdentifierValidation("externalLineKey"),
  externalSku: nonEmptyIdentifierValidation("externalSku"),
  productVariantId: optionalNullableIdentifierField("productVariantId"),
  title: Yup.string().trim().max(250).nullable().optional(),
  quantity: positiveSafeIntValidation("quantity"),
  unitPrice: nonNegativeInrAmountValidation,
  discountAmount: nonNegativeInrAmountValidation.optional(),
  taxAmount: nonNegativeInrAmountValidation.optional(),
  lineTotal: nonNegativeInrAmountValidation,
  estimatedUnitCostSnapshot: nonNegativeInrAmountValidation.nullable().optional(),
  currency: inrCurrencyOptionalField,
  rawPayloadJson: optionalPlainRecordField("rawPayloadJson"),
});

export const ingestMarketplaceOrderSchema = createStrictDtoSchema({
  marketplaceAccountId: nonEmptyIdentifierValidation("marketplaceAccountId"),
  ingestionSource: orderIngestionSourceField.optional(),
  externalOrderId: nonEmptyIdentifierValidation("externalOrderId"),
  paymentMethod: paymentMethodField,
  codCollectionStatus: codCollectionStatusField.optional(),
  currency: inrCurrencyOptionalField,
  subtotalAmount: nonNegativeInrAmountValidation,
  discountAmount: nonNegativeInrAmountValidation.optional(),
  taxAmount: nonNegativeInrAmountValidation.optional(),
  shippingAmount: nonNegativeInrAmountValidation.optional(),
  totalAmount: nonNegativeInrAmountValidation,
  codCollectedAmount: nonNegativeInrAmountValidation.optional(),
  customerName: Yup.string().trim().max(200).nullable().optional(),
  shippingAddressJson: optionalPlainRecordField("shippingAddressJson"),
  orderedAt: requiredDateField("orderedAt"),
  rawPayloadJson: optionalPlainRecordField("rawPayloadJson"),
  items: Yup.array()
    .of(ingestOrderItemInputSchema.clone())
    .required("items are required")
    .min(1, "Order must contain at least one line item")
    .max(500, "Cannot ingest more than 500 items per order"),
});

export const ingestMarketplaceOrderBatchEntrySchema = createStrictDtoSchema({
  externalOrderId: nonEmptyIdentifierValidation("externalOrderId"),
  paymentMethod: paymentMethodField,
  codCollectionStatus: codCollectionStatusField.optional(),
  currency: inrCurrencyOptionalField,
  subtotalAmount: nonNegativeInrAmountValidation,
  discountAmount: nonNegativeInrAmountValidation.optional(),
  taxAmount: nonNegativeInrAmountValidation.optional(),
  shippingAmount: nonNegativeInrAmountValidation.optional(),
  totalAmount: nonNegativeInrAmountValidation,
  codCollectedAmount: nonNegativeInrAmountValidation.optional(),
  customerName: Yup.string().trim().max(200).nullable().optional(),
  shippingAddressJson: optionalPlainRecordField("shippingAddressJson"),
  orderedAt: requiredDateField("orderedAt"),
  rawPayloadJson: optionalPlainRecordField("rawPayloadJson"),
  items: Yup.array()
    .of(ingestOrderItemInputSchema.clone())
    .required("items are required")
    .min(1, "Order must contain at least one line item")
    .max(500, "Cannot ingest more than 500 items per order"),
});

export const ingestMarketplaceOrderBatchSchema = createStrictDtoSchema({
  marketplaceAccountId: nonEmptyIdentifierValidation("marketplaceAccountId"),
  ingestionSource: orderIngestionSourceField.required("ingestionSource is required"),
  orders: Yup.array()
    .of(ingestMarketplaceOrderBatchEntrySchema.clone())
    .required("orders are required")
    .min(1, "At least one order is required")
    .max(200, "Cannot ingest more than 200 orders per batch"),
});

export const mapOrderItemSkuSchema = createStrictDtoSchema({
  orderItemId: nonEmptyIdentifierValidation("orderItemId"),
  productVariantId: nonEmptyIdentifierValidation("productVariantId"),
  marketplaceListingId: optionalNullableIdentifierField("marketplaceListingId"),
});

export const updateOrderCodStatusSchema = createStrictDtoSchema({
  orderId: nonEmptyIdentifierValidation("orderId"),
  codCollectionStatus: codCollectionStatusField.required("codCollectionStatus is required"),
  codCollectedAmount: nonNegativeInrAmountValidation,
  idempotencyKey: idempotencyKeyValidation.optional(),
});

export const cancelOrderItemQuantitySchema = createStrictDtoSchema({
  orderItemId: nonEmptyIdentifierValidation("orderItemId"),
  cancelQty: positiveSafeIntValidation("cancelQty"),
});

export const cancelOrderSchema = createStrictDtoSchema({
  orderId: nonEmptyIdentifierValidation("orderId"),
  warehouseId: nonEmptyIdentifierValidation("warehouseId").optional(),
  idempotencyKey: idempotencyKeyValidation.optional(),
  reason: Yup.string().trim().max(500).nullable().optional(),
});

export const cancelOrderItemsSchema = createStrictDtoSchema({
  orderId: nonEmptyIdentifierValidation("orderId"),
  warehouseId: nonEmptyIdentifierValidation("warehouseId").optional(),
  idempotencyKey: idempotencyKeyValidation.optional(),
  reason: Yup.string().trim().max(500).nullable().optional(),
  items: Yup.array()
    .of(cancelOrderItemQuantitySchema.clone())
    .required("items are required")
    .min(1, "At least one order item must be provided")
    .max(500, "Cannot cancel more than 500 items per request"),
});

export const shipmentAllocationItemSchema = createStrictDtoSchema({
  orderItemId: nonEmptyIdentifierValidation("orderItemId"),
  allocatedQty: positiveSafeIntValidation("allocatedQty"),
});

export const createShipmentSchema = createStrictDtoSchema({
  orderId: nonEmptyIdentifierValidation("orderId"),
  warehouseId: nonEmptyIdentifierValidation("warehouseId").optional(),
  externalShipmentId: optionalNullableIdentifierField("externalShipmentId"),
  carrierName: Yup.string().trim().max(120).nullable().optional(),
  awbNumber: Yup.string().trim().max(120).nullable().optional(),
  trackingUrl: Yup.string().trim().max(500).nullable().optional(),
  labelUrl: Yup.string().trim().max(500).nullable().optional(),
  weightKg: nonNegativeWeightKgValidation.nullable().optional(),
  lengthCm: nonNegativeDimensionCmValidation.nullable().optional(),
  widthCm: nonNegativeDimensionCmValidation.nullable().optional(),
  heightCm: nonNegativeDimensionCmValidation.nullable().optional(),
  items: Yup.array()
    .of(shipmentAllocationItemSchema.clone())
    .max(500, "Cannot allocate more than 500 items per shipment")
    .optional(),
});

export const allocateShipmentItemsSchema = createStrictDtoSchema({
  shipmentId: nonEmptyIdentifierValidation("shipmentId"),
  idempotencyKey: idempotencyKeyValidation.optional(),
  items: Yup.array()
    .of(shipmentAllocationItemSchema.clone())
    .required("items are required")
    .min(1, "At least one allocation item is required")
    .max(500, "Cannot allocate more than 500 items per request"),
});

export const removeShipmentItemSchema = createStrictDtoSchema({
  shipmentId: nonEmptyIdentifierValidation("shipmentId"),
  shipmentItemId: nonEmptyIdentifierValidation("shipmentItemId"),
  idempotencyKey: idempotencyKeyValidation.optional(),
});

export const packShipmentItemQuantitySchema = createStrictDtoSchema({
  shipmentItemId: nonEmptyIdentifierValidation("shipmentItemId"),
  packedQty: nonNegativeSafeIntValidation("packedQty").required("packedQty is required"),
});

export const packShipmentItemsSchema = createStrictDtoSchema({
  shipmentId: nonEmptyIdentifierValidation("shipmentId"),
  idempotencyKey: idempotencyKeyValidation.optional(),
  items: Yup.array()
    .of(packShipmentItemQuantitySchema.clone())
    .required("items are required")
    .min(1, "At least one packing item is required")
    .max(500, "Cannot pack more than 500 items per request"),
});

export const updateShipmentMetadataSchema = createStrictDtoSchema({
  shipmentId: nonEmptyIdentifierValidation("shipmentId"),
  externalShipmentId: optionalNullableIdentifierField("externalShipmentId"),
  carrierName: Yup.string().trim().max(120).nullable().optional(),
  awbNumber: Yup.string().trim().max(120).nullable().optional(),
  trackingUrl: Yup.string().trim().max(500).nullable().optional(),
  labelUrl: Yup.string().trim().max(500).nullable().optional(),
  weightKg: nonNegativeWeightKgValidation.nullable().optional(),
  lengthCm: nonNegativeDimensionCmValidation.nullable().optional(),
  widthCm: nonNegativeDimensionCmValidation.nullable().optional(),
  heightCm: nonNegativeDimensionCmValidation.nullable().optional(),
});

export const markShipmentReadyToDispatchSchema = createStrictDtoSchema({
  shipmentId: nonEmptyIdentifierValidation("shipmentId"),
  idempotencyKey: idempotencyKeyValidation.optional(),
});

export const dispatchShipmentItemInputSchema = createStrictDtoSchema({
  shipmentItemId: nonEmptyIdentifierValidation("shipmentItemId"),
  dispatchQty: positiveSafeIntValidation("dispatchQty"),
  idempotencyKey: idempotencyKeyValidation.optional(),
});

export const dispatchShipmentSchema = createStrictDtoSchema({
  shipmentId: nonEmptyIdentifierValidation("shipmentId"),
  dispatchEventId: nonEmptyIdentifierValidation("dispatchEventId"),
  items: Yup.array()
    .of(dispatchShipmentItemInputSchema.clone())
    .required("items are required")
    .min(1, "At least one dispatch item is required")
    .max(500, "Cannot dispatch more than 500 items per request"),
});

export const reverseShipmentDispatchItemInputSchema = createStrictDtoSchema({
  parentDispatchItemId: nonEmptyIdentifierValidation("parentDispatchItemId"),
  reverseQty: positiveSafeIntValidation("reverseQty"),
  idempotencyKey: idempotencyKeyValidation.optional(),
});

export const reverseShipmentDispatchSchema = createStrictDtoSchema({
  shipmentId: nonEmptyIdentifierValidation("shipmentId"),
  reversalEventId: nonEmptyIdentifierValidation("reversalEventId"),
  reason: Yup.string().trim().max(500).nullable().optional(),
  items: Yup.array()
    .of(reverseShipmentDispatchItemInputSchema.clone())
    .required("items are required")
    .min(1, "At least one dispatch reversal item is required")
    .max(500, "Cannot reverse more than 500 dispatch rows per request"),
});

const deliverySourceStateField = Yup.string()
  .required("sourceState is required")
  .oneOf(["IN_TRANSIT", "FAILED"], "sourceState must be IN_TRANSIT or FAILED");

const deliveryCorrectionDestinationField = Yup.string()
  .required("correctionDestination is required")
  .oneOf(
    ["CARRIER_IN_TRANSIT", "RTO_INITIATED"],
    "correctionDestination must be CARRIER_IN_TRANSIT or RTO_INITIATED"
  );

const keySegmentIdentifierValidation = (label: string) =>
  Yup.string()
    .trim()
    .required(`${label} is required`)
    .min(1, `${label} cannot be empty`)
    .max(96, `${label} must be at most 96 characters`)
    .matches(
      /^[\x21-\x7E]+$/,
      `${label} must contain printable non-whitespace ASCII characters`
    );

const optionalEventAtField = (label = "eventAt") =>
  Yup.mixed<string | Date>()
    .optional()
    .test(`valid-optional-date-${label}`, `${label} must be a valid Date or ISO string`, (v) => {
      if (v === undefined) return true;
      if (v === null) return false;
      if (v instanceof Date) {
        return Number.isFinite(v.getTime());
      }
      if (typeof v !== "string" || v.trim().length === 0) {
        return false;
      }
      return Number.isFinite(new Date(v).getTime());
    });

const optionalReasonField = Yup.string().trim().max(500).nullable().optional();

const baseDeliveryDispatchEventFields = {
  shipmentId: nonEmptyIdentifierValidation("shipmentId"),
  shipmentItemId: nonEmptyIdentifierValidation("shipmentItemId"),
  dispatchItemId: optionalNullableIdentifierField("dispatchItemId"),
  eventId: keySegmentIdentifierValidation("eventId"),
  qty: positiveSafeIntValidation("qty"),
  eventAt: optionalEventAtField("eventAt"),
  idempotencyKey: idempotencyKeyValidation.optional(),
  reason: optionalReasonField,
};

export const recordCarrierHandoverSchema = createStrictDtoSchema({
  ...baseDeliveryDispatchEventFields,
});

export const correctCarrierHandoverSchema = createStrictDtoSchema({
  shipmentId: nonEmptyIdentifierValidation("shipmentId"),
  shipmentItemId: optionalNullableIdentifierField("shipmentItemId"),
  dispatchItemId: optionalNullableIdentifierField("dispatchItemId"),
  targetAuditLogId: nonEmptyIdentifierValidation("targetAuditLogId"),
  clientUuid: keySegmentIdentifierValidation("clientUuid"),
  qtyDelta: nonZeroSignedSafeIntValidation("qtyDelta"),
  eventAt: optionalEventAtField("eventAt"),
  idempotencyKey: idempotencyKeyValidation.optional(),
  reason: optionalReasonField,
});

export const recordCarrierReturnToSellerSchema = createStrictDtoSchema({
  ...baseDeliveryDispatchEventFields,
});

export const recordDeliveryConfirmedSchema = createStrictDtoSchema({
  ...baseDeliveryDispatchEventFields,
  sourceState: deliverySourceStateField,
});

export const recordDeliveryFailedSchema = createStrictDtoSchema({
  ...baseDeliveryDispatchEventFields,
});

export const recordDeliveryRetrySchema = createStrictDtoSchema({
  ...baseDeliveryDispatchEventFields,
});

export const initiateRtoSchema = createStrictDtoSchema({
  ...baseDeliveryDispatchEventFields,
  sourceState: deliverySourceStateField,
});

export const recordRtoReceivedSchema = createStrictDtoSchema({
  ...baseDeliveryDispatchEventFields,
});

export const correctDeliveryConfirmedSchema = createStrictDtoSchema({
  shipmentId: nonEmptyIdentifierValidation("shipmentId"),
  shipmentItemId: optionalNullableIdentifierField("shipmentItemId"),
  dispatchItemId: optionalNullableIdentifierField("dispatchItemId"),
  targetAuditLogId: nonEmptyIdentifierValidation("targetAuditLogId"),
  clientUuid: keySegmentIdentifierValidation("clientUuid"),
  qty: positiveSafeIntValidation("qty"),
  correctionDestination: deliveryCorrectionDestinationField,
  eventAt: optionalEventAtField("eventAt"),
  idempotencyKey: idempotencyKeyValidation.optional(),
  reason: optionalReasonField,
});

const marketplaceChannelField = Yup.string().oneOf(
  ["AMAZON", "FLIPKART", "MEESHO"],
  "Invalid marketplace channel"
);

const syncJobTypeField = Yup.string().oneOf(
  ["ORDER_SYNC", "INVENTORY_PUSH", "LISTING_SYNC", "SHIPMENT_SYNC", "TOKEN_REFRESH"],
  "Invalid sync jobType"
);

const syncJobStatusField = Yup.string().oneOf(
  ["QUEUED", "RUNNING", "COMPLETED", "FAILED", "CANCELLED"],
  "Invalid sync jobStatus"
);

const accountStatusField = Yup.string().oneOf(
  ["CONNECTED", "DISCONNECTED", "ERROR", "SUSPENDED"],
  "Invalid accountStatus"
);

const userStatusField = Yup.string().oneOf(
  ["ACTIVE", "SUSPENDED"],
  "Invalid userStatus"
);

const webhookResolutionStatusField = Yup.string().oneOf(
  ["RESOLVED", "IGNORED", "FAILED", "UNRESOLVED_NO_DEDUP"],
  "Invalid webhook resolutionStatus"
);

const boundedPositiveIntField = (label: string, min: number, max: number) =>
  Yup.number()
    .integer(`${label} must be an integer`)
    .min(min, `${label} must be at least ${min}`)
    .max(max, `${label} must be at most ${max}`);

const paginationLimitField = boundedPositiveIntField("limit", 1, 100).optional();
const paginationOffsetField = boundedPositiveIntField("offset", 0, 100_000).optional();

export const enqueueSyncJobSchema = createStrictDtoSchema({
  marketplaceAccountId: nonEmptyIdentifierValidation("marketplaceAccountId"),
  jobType: syncJobTypeField.required("jobType is required"),
  payloadJson: optionalPlainRecordField("payloadJson"),
  idempotencyKey: idempotencyKeyValidation.optional(),
  maxAttempts: boundedPositiveIntField("maxAttempts", 1, 20).optional(),
  scheduledAt: optionalEventAtField("scheduledAt"),
});

export const claimSyncJobsSchema = createStrictDtoSchema({
  workerId: keySegmentIdentifierValidation("workerId"),
  marketplaceAccountId: nonEmptyIdentifierValidation("marketplaceAccountId").optional(),
  jobTypes: Yup.array().of(syncJobTypeField.required()).min(1).max(5).optional(),
  limit: boundedPositiveIntField("limit", 1, 50).optional(),
  leaseDurationMs: boundedPositiveIntField("leaseDurationMs", 1_000, 3_600_000).optional(),
});

export const heartbeatSyncJobSchema = createStrictDtoSchema({
  syncJobId: nonEmptyIdentifierValidation("syncJobId"),
  workerId: keySegmentIdentifierValidation("workerId"),
  leaseGeneration: nonNegativeSafeIntValidation("leaseGeneration").required("leaseGeneration is required"),
  leaseDurationMs: boundedPositiveIntField("leaseDurationMs", 1_000, 3_600_000).optional(),
});

export const assertSyncJobExecutableSchema = createStrictDtoSchema({
  syncJobId: nonEmptyIdentifierValidation("syncJobId"),
  workerId: keySegmentIdentifierValidation("workerId"),
  leaseGeneration: nonNegativeSafeIntValidation("leaseGeneration").required("leaseGeneration is required"),
});

export const completeSyncJobSchema = createStrictDtoSchema({
  syncJobId: nonEmptyIdentifierValidation("syncJobId"),
  workerId: keySegmentIdentifierValidation("workerId"),
  leaseGeneration: nonNegativeSafeIntValidation("leaseGeneration").required("leaseGeneration is required"),
  resultSummary: optionalPlainRecordField("resultSummary"),
});

export const failSyncJobSchema = createStrictDtoSchema({
  syncJobId: nonEmptyIdentifierValidation("syncJobId"),
  workerId: keySegmentIdentifierValidation("workerId"),
  leaseGeneration: nonNegativeSafeIntValidation("leaseGeneration").required("leaseGeneration is required"),
  errorMessage: Yup.string().trim().required("errorMessage is required").min(1).max(1000),
  retryable: Yup.boolean().optional(),
  retryDelayMs: boundedPositiveIntField("retryDelayMs", 0, 86_400_000).optional(),
  markAccountError: Yup.boolean().optional(),
});

export const expireExhaustedSyncJobsSchema = createStrictDtoSchema({
  marketplaceAccountId: nonEmptyIdentifierValidation("marketplaceAccountId").optional(),
  limit: boundedPositiveIntField("limit", 1, 100).optional(),
  reason: Yup.string().trim().max(500).optional(),
});

export const acquireTokenRefreshLockSchema = createStrictDtoSchema({
  marketplaceAccountId: nonEmptyIdentifierValidation("marketplaceAccountId"),
  lockOwner: keySegmentIdentifierValidation("lockOwner"),
  lockDurationMs: boundedPositiveIntField("lockDurationMs", 1_000, 300_000).optional(),
});

export const completeTokenRefreshSchema = createStrictDtoSchema({
  marketplaceAccountId: nonEmptyIdentifierValidation("marketplaceAccountId"),
  lockOwner: keySegmentIdentifierValidation("lockOwner"),
  tokenRefreshGeneration: nonNegativeSafeIntValidation("tokenRefreshGeneration").required(
    "tokenRefreshGeneration is required"
  ),
  encryptedPayload: Yup.string()
    .required("encryptedPayload is required")
    .test("non-empty-payload", "encryptedPayload cannot be empty", (v) => typeof v === "string" && v.length > 0),
  keyVersion: Yup.string()
    .trim()
    .required("keyVersion is required")
    .min(1, "keyVersion cannot be empty")
    .max(64),
  expiresAt: Yup.mixed<string | Date>()
    .nullable()
    .optional()
    .test("valid-optional-nullable-expiresAt", "expiresAt must be null or a valid Date/ISO string", (v) => {
      if (v === undefined || v === null) return true;
      const d = v instanceof Date ? v : new Date(String(v));
      return Number.isFinite(d.getTime());
    }),
});

export const releaseTokenRefreshLockSchema = createStrictDtoSchema({
  marketplaceAccountId: nonEmptyIdentifierValidation("marketplaceAccountId"),
  lockOwner: keySegmentIdentifierValidation("lockOwner"),
  tokenRefreshGeneration: nonNegativeSafeIntValidation("tokenRefreshGeneration").required(
    "tokenRefreshGeneration is required"
  ),
  errorMessage: optionalReasonField,
});

export const amazonSnsEnvelopeSchema = createStrictDtoSchema({
  Type: Yup.string().trim().required("Type is required").min(1).max(64),
  MessageId: Yup.string().trim().required("MessageId is required").min(1).max(128),
  TopicArn: Yup.string().trim().required("TopicArn is required").min(1).max(512),
  Message: Yup.string().required("Message is required").max(262_144),
  Timestamp: Yup.string().trim().required("Timestamp is required").min(1).max(64),
  SignatureVersion: Yup.string().trim().required("SignatureVersion is required").min(1).max(8),
  Signature: Yup.string().trim().required("Signature is required").min(1).max(4096),
  SigningCertURL: Yup.string().trim().required("SigningCertURL is required").min(1).max(1024),
  Subject: Yup.string().max(256).optional(),
  SubscribeURL: Yup.string().max(1024).optional(),
  Token: Yup.string().max(2048).optional(),
});

export const ingestWebhookSchema = createStrictDtoSchema({
  channel: marketplaceChannelField.required("channel is required"),
  transport: Yup.string()
    .oneOf(["SNS_HTTP", "SNS_SQS", "DIRECT_SQS", "FLIPKART_WEBHOOK", "UNSUPPORTED"])
    .optional(),
  eventType: Yup.string().trim().min(1).max(128).optional(),
  externalEventId: optionalNullableIdentifierField("externalEventId"),
  externalSellerId: optionalNullableIdentifierField("externalSellerId"),
  receivedUuid: keySegmentIdentifierValidation("receivedUuid"),
  rawBody: Yup.string().max(524_288).optional(),
  headers: optionalPlainRecordField("headers"),
  snsEnvelope: amazonSnsEnvelopeSchema.default(undefined).optional(),
  payloadJson: optionalPlainRecordField("payloadJson"),
  enqueueOrderSync: Yup.boolean().optional(),
});

export const retryFailedWebhookEventSchema = createStrictDtoSchema({
  webhookEventId: nonEmptyIdentifierValidation("webhookEventId"),
  enqueueOrderSync: Yup.boolean().optional(),
  idempotencyKey: idempotencyKeyValidation.optional(),
  reason: optionalReasonField,
});

export const adminListBusinessesSchema = createStrictDtoSchema({
  search: Yup.string().trim().max(128).optional(),
  ownerStatus: userStatusField.optional(),
  limit: paginationLimitField,
  offset: paginationOffsetField,
});

export const adminSetBusinessOwnerStatusSchema = createStrictDtoSchema({
  targetUserId: nonEmptyIdentifierValidation("targetUserId"),
  nextUserStatus: userStatusField.required("nextUserStatus is required"),
  reason: Yup.string().trim().required("reason is required").min(3).max(500),
});

export const adminListMarketplaceAccountsSchema = createStrictDtoSchema({
  targetWorkspaceId: nonEmptyIdentifierValidation("targetWorkspaceId").optional(),
  channel: marketplaceChannelField.optional(),
  accountStatus: accountStatusField.optional(),
  limit: paginationLimitField,
  offset: paginationOffsetField,
});

export const adminGovernMarketplaceAccountSchema = createStrictDtoSchema({
  marketplaceAccountId: nonEmptyIdentifierValidation("marketplaceAccountId"),
  nextAccountStatus: accountStatusField.optional(),
  isActive: Yup.boolean().optional(),
  syncEnabled: Yup.boolean().optional(),
  reason: Yup.string().trim().required("reason is required").min(3).max(500),
});

export const adminListSyncJobsSchema = createStrictDtoSchema({
  targetWorkspaceId: nonEmptyIdentifierValidation("targetWorkspaceId").optional(),
  marketplaceAccountId: nonEmptyIdentifierValidation("marketplaceAccountId").optional(),
  jobType: syncJobTypeField.optional(),
  jobStatus: syncJobStatusField.optional(),
  limit: paginationLimitField,
  offset: paginationOffsetField,
});

export const adminCancelSyncJobSchema = createStrictDtoSchema({
  syncJobId: nonEmptyIdentifierValidation("syncJobId"),
  reason: Yup.string().trim().required("reason is required").min(3).max(500),
});

export const adminRequeueSyncJobSchema = createStrictDtoSchema({
  syncJobId: nonEmptyIdentifierValidation("syncJobId"),
  scheduledAt: optionalEventAtField("scheduledAt"),
  reason: Yup.string().trim().required("reason is required").min(3).max(500),
});

export const adminListWebhookEventsSchema = createStrictDtoSchema({
  targetWorkspaceId: nonEmptyIdentifierValidation("targetWorkspaceId").optional(),
  channel: marketplaceChannelField.optional(),
  resolutionStatus: webhookResolutionStatusField.optional(),
  limit: paginationLimitField,
  offset: paginationOffsetField,
});

export const adminListAuditLogsSchema = createStrictDtoSchema({
  targetWorkspaceId: nonEmptyIdentifierValidation("targetWorkspaceId").optional(),
  action: Yup.string().trim().min(1).max(128).optional(),
  resource: Yup.string().trim().min(1).max(128).optional(),
  limit: paginationLimitField,
  offset: paginationOffsetField,
});

export const getMarketplaceConnectionSchema = createStrictDtoSchema({
  marketplaceAccountId: nonEmptyIdentifierValidation("marketplaceAccountId"),
});

export const connectMarketplaceAccountSchema = createStrictDtoSchema({
  channel: marketplaceChannelField,
  displayName: Yup.string().trim().min(1).max(120).optional(),
  externalSellerId: Yup.string().trim().min(1).max(128).optional(),
  externalShopId: Yup.string().trim().min(1).max(128).nullable().optional(),
});

export const disconnectMarketplaceAccountSchema = createStrictDtoSchema({
  marketplaceAccountId: nonEmptyIdentifierValidation("marketplaceAccountId"),
  reason: Yup.string().trim().min(1).max(300).optional(),
});

export const setMarketplaceSyncEnabledSchema = createStrictDtoSchema({
  marketplaceAccountId: nonEmptyIdentifierValidation("marketplaceAccountId"),
  syncEnabled: Yup.boolean().strict(true).required("syncEnabled is required"),
  reason: Yup.string().trim().min(1).max(300).optional(),
});

// ------------------------------------------------------------------------------
// Pre-3.3 Hardening: Safe Internal Redirects & Partial Settings Update Contracts
// ------------------------------------------------------------------------------

export const GSTIN_FORMAT_REGEX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;

/**
 * Sanitizes an application redirect path so post-auth / callback navigation
 * can only target same-origin relative routes (never external hosts, protocol-relative URLs,
 * backslash normalizations, credentialed authorities, or control characters).
 */
export function sanitizeInternalRedirectPath(candidate: unknown, fallback = "/"): string {
  const safeFallback =
    typeof fallback === "string" && fallback.startsWith("/") && !fallback.startsWith("//")
      ? fallback
      : "/";

  if (typeof candidate !== "string") {
    return safeFallback;
  }

  const trimmed = candidate.trim();
  if (!trimmed || !trimmed.startsWith("/") || trimmed.startsWith("//")) {
    return safeFallback;
  }

  if (/[\u0000-\u001F\u007F\\]/.test(trimmed)) {
    return safeFallback;
  }

  const lowerPrefix = trimmed.slice(0, 6).toLowerCase();
  if (lowerPrefix.startsWith("/%2f") || lowerPrefix.startsWith("/%5c")) {
    return safeFallback;
  }

  try {
    const parsed = new URL(trimmed, "https://oms.local");
    if (parsed.origin !== "https://oms.local" || parsed.username || parsed.password) {
      return safeFallback;
    }

    const normalized = `${parsed.pathname}${parsed.search}${parsed.hash}`;
    if (!normalized.startsWith("/") || normalized.startsWith("//")) {
      return safeFallback;
    }

    return normalized;
  } catch {
    return safeFallback;
  }
}

export const partialUpdateAccountProfileSchema = createStrictDtoSchema({
  fullName: Yup.string()
    .nonNullable("Full name cannot be null")
    .trim()
    .test(
      "full-name-valid-when-present",
      "Full name must be between 2 and 100 characters",
      (val) =>
        val === undefined ||
        (typeof val === "string" && val.length >= 2 && val.length <= 100)
    )
    .optional(),
  mobileNumber: Yup.string()
    .nullable()
    .trim()
    .test(
      "mobile-format",
      "Please enter a valid 10-digit mobile number",
      (val) => val === undefined || val === null || val === "" || /^[6-9]\d{9}$/.test(val)
    )
    .optional(),
});

export const partialUpdateBusinessProfileSchema = createStrictDtoSchema({
  name: Yup.string()
    .nonNullable("Business name cannot be null")
    .trim()
    .test(
      "business-name-valid-when-present",
      "Business name must be between 2 and 120 characters",
      (val) =>
        val === undefined ||
        (typeof val === "string" && val.length >= 2 && val.length <= 120)
    )
    .optional(),
  legalName: Yup.string()
    .nullable()
    .trim()
    .max(150, "Legal name must be at most 150 characters")
    .optional(),
  email: Yup.string()
    .nullable()
    .trim()
    .lowercase()
    .test("email-valid-when-nonempty", "Invalid contact email", (val) =>
      val === undefined || val === null || val === "" || Yup.string().email().isValidSync(val)
    )
    .optional(),
  phone: Yup.string()
    .nullable()
    .trim()
    .test(
      "phone-format",
      "Invalid phone number",
      (val) => val === undefined || val === null || val === "" || /^[6-9]\d{9}$/.test(val)
    )
    .optional(),
  address: Yup.string()
    .nullable()
    .trim()
    .max(250, "Address must be at most 250 characters")
    .optional(),
  city: Yup.string()
    .nullable()
    .trim()
    .max(60, "City must be at most 60 characters")
    .optional(),
  pincode: Yup.string()
    .nullable()
    .trim()
    .test(
      "pincode-format",
      "Pincode must be 6 digits",
      (val) => val === undefined || val === null || val === "" || /^[1-9][0-9]{5}$/.test(val)
    )
    .optional(),
  state: Yup.string()
    .nullable()
    .trim()
    .max(80, "State must be at most 80 characters")
    .optional(),
  gstin: Yup.string()
    .nullable()
    .transform((val) => (typeof val === "string" ? val.trim().toUpperCase() : val))
    .test(
      "gstin-format",
      "Invalid GSTIN format",
      (val) => val === undefined || val === null || val === "" || GSTIN_FORMAT_REGEX.test(val)
    )
    .optional(),
  timezone: Yup.string()
    .nonNullable("Timezone cannot be null")
    .trim()
    .test(
      "timezone-valid-when-present",
      "Timezone cannot be empty",
      (val) => val === undefined || (typeof val === "string" && val.length >= 2 && val.length <= 64)
    )
    .optional(),
  currency: Yup.string()
    .nonNullable("Currency cannot be null")
    .trim()
    .transform((val) => (typeof val === "string" ? val.toUpperCase() : val))
    .test(
      "currency-valid-when-present",
      "Currency must be a valid 3-letter ISO code",
      (val) => val === undefined || (typeof val === "string" && /^[A-Z]{3}$/.test(val))
    )
    .optional(),
  dateFormat: Yup.string()
    .nonNullable("Date format cannot be null")
    .trim()
    .test(
      "date-format-valid-when-present",
      "Date format must be DD/MM/YYYY, MM/DD/YYYY, or YYYY-MM-DD",
      (val) =>
        val === undefined ||
        val === "DD/MM/YYYY" ||
        val === "MM/DD/YYYY" ||
        val === "YYYY-MM-DD"
    )
    .optional(),
});

const NULLABLE_BUSINESS_FIELDS = [
  "legalName",
  "email",
  "phone",
  "address",
  "city",
  "pincode",
  "state",
  "gstin",
] as const;

const REQUIRED_BUSINESS_FIELDS = ["name", "timezone", "currency", "dateFormat"] as const;

export async function extractPartialAccountProfileUpdate(rawInput: unknown): Promise<{
  fullName?: string;
  mobileNumber?: string | null;
}> {
  if (!isPlainRecord(rawInput)) {
    throw new Yup.ValidationError("Account update input must be a plain object", rawInput, "");
  }

  const validated = await validateStrictDto(partialUpdateAccountProfileSchema, rawInput);

  const data: { fullName?: string; mobileNumber?: string | null } = {};

  if (Object.prototype.hasOwnProperty.call(rawInput, "fullName") && rawInput.fullName !== undefined) {
    if (!validated.fullName) {
      throw new Yup.ValidationError("Full name cannot be empty", rawInput.fullName, "fullName");
    }
    data.fullName = validated.fullName;
  }

  if (
    Object.prototype.hasOwnProperty.call(rawInput, "mobileNumber") &&
    rawInput.mobileNumber !== undefined
  ) {
    data.mobileNumber =
      typeof validated.mobileNumber === "string" && validated.mobileNumber.length > 0
        ? validated.mobileNumber
        : null;
  }

  if (Object.keys(data).length === 0) {
    throw new Yup.ValidationError("At least one account field must be provided", rawInput, "");
  }

  return data;
}

export async function extractPartialBusinessProfileUpdate(rawInput: unknown): Promise<{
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
}> {
  if (!isPlainRecord(rawInput)) {
    throw new Yup.ValidationError("Business update input must be a plain object", rawInput, "");
  }

  const validated = await validateStrictDto(partialUpdateBusinessProfileSchema, rawInput);

  const data: Record<string, string | null> = {};

  for (const field of REQUIRED_BUSINESS_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(rawInput, field) && rawInput[field] !== undefined) {
      const value = validated[field];
      if (typeof value !== "string" || value.length === 0) {
        throw new Yup.ValidationError(`${field} cannot be empty`, rawInput[field], field);
      }
      data[field] = value;
    }
  }

  for (const field of NULLABLE_BUSINESS_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(rawInput, field) && rawInput[field] !== undefined) {
      const value = validated[field];
      data[field] = typeof value === "string" && value.length > 0 ? value : null;
    }
  }

  if (Object.keys(data).length === 0) {
    throw new Yup.ValidationError("At least one business profile field must be provided", rawInput, "");
  }

  return data as {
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
  };
}

const optionalCsvHeaderField = Yup.string().trim().min(1).max(120).nullable().optional();
const requiredCsvHeaderField = (label: string) =>
  Yup.string().trim().min(1, `${label} column mapping is required`).max(120).required(`${label} column mapping is required`);

const stringRecordOfEnum = <T extends string>(
  allowedValues: readonly T[],
  label: string
) =>
  Yup.mixed<Record<string, T>>()
    .optional()
    .test(
      `${label}-record`,
      `${label} must be a plain object mapping strings to ${allowedValues.join(", ")}`,
      (val) => {
        if (val === undefined) return true;
        if (!isPlainRecord(val)) return false;
        const entries = Object.entries(val);
        if (entries.length > 50) return false;
        return entries.every(
          ([k, v]) =>
            typeof k === "string" &&
            k.trim().length > 0 &&
            k.length <= 100 &&
            typeof v === "string" &&
            (allowedValues as readonly string[]).includes(v)
        );
      }
    );

export const meeshoColumnMappingSchema = createStrictDtoSchema({
  externalOrderId: requiredCsvHeaderField("externalOrderId"),
  externalLineKey: optionalCsvHeaderField,
  externalSku: requiredCsvHeaderField("externalSku"),
  title: optionalCsvHeaderField,
  quantity: requiredCsvHeaderField("quantity"),
  unitPrice: optionalCsvHeaderField,
  lineTotal: optionalCsvHeaderField,
  itemDiscountAmount: optionalCsvHeaderField,
  itemTaxAmount: optionalCsvHeaderField,
  subtotalAmount: optionalCsvHeaderField,
  discountAmount: optionalCsvHeaderField,
  taxAmount: optionalCsvHeaderField,
  shippingAmount: optionalCsvHeaderField,
  totalAmount: optionalCsvHeaderField,
  paymentMethod: requiredCsvHeaderField("paymentMethod"),
  codCollectedAmount: optionalCsvHeaderField,
  orderedAt: requiredCsvHeaderField("orderedAt"),
  orderStatus: optionalCsvHeaderField,
  customerName: optionalCsvHeaderField,
  shippingAddress: optionalCsvHeaderField,
  shippingCity: optionalCsvHeaderField,
  shippingState: optionalCsvHeaderField,
  shippingPincode: optionalCsvHeaderField,
}).test(
  "price-or-total-mapped",
  "Either unitPrice or lineTotal column must be mapped",
  (val) => val === undefined || Boolean(val && (val.unitPrice || val.lineTotal))
);

export const meeshoImportOptionsSchema = createStrictDtoSchema({
  lineKeyStrategy: Yup.string()
    .oneOf(["EXPLICIT_COLUMN", "EXTERNAL_SKU_UNIQUE"], "Invalid lineKeyStrategy")
    .required("lineKeyStrategy is required"),
  dateFormat: Yup.string()
    .oneOf(["AUTO_IST", "DD_MM_YYYY_IST", "ISO_8601"], "Invalid dateFormat")
    .optional(),
  paymentMethodMap: stringRecordOfEnum(["PREPAID", "COD"] as const, "paymentMethodMap"),
  statusMap: stringRecordOfEnum(
    [
      "PENDING",
      "CONFIRMED",
      "PROCESSING",
      "PACKED",
      "SHIPPED",
      "DELIVERED",
      "CANCELLED",
      "RTO",
    ] as const,
    "statusMap"
  ),
});

export const meeshoAccountMetadataSchema = createStrictDtoSchema({
  importMode: Yup.string().oneOf(["MANUAL_FILE"], "Invalid importMode").required(),
  profileVersion: positiveSafeIntValidation("profileVersion"),
  mappingProfile: meeshoColumnMappingSchema.required(),
  importOptions: meeshoImportOptionsSchema.required(),
  updatedAt: Yup.string().trim().max(64).optional(),
}).test(
  "metadata-max-bytes",
  "Meesho profile metadata exceeds 16 KB limit",
  (val) => {
    if (!val) return false;
    return new TextEncoder().encode(JSON.stringify(val)).byteLength <= 16 * 1024;
  }
);

export const ensureMeeshoManualImportProfileInputSchema = createStrictDtoSchema({
  displayName: Yup.string().trim().min(2).max(120).optional(),
  expectedProfileVersion: positiveSafeIntValidation("expectedProfileVersion").optional(),
  mappingProfile: meeshoColumnMappingSchema.notRequired().default(undefined),
  importOptions: meeshoImportOptionsSchema.notRequired().default(undefined),
});

// =============================================================================
// Phase 3.5 Batch 2: Returns Intake, Parcels & Physical Receipt Schemas
// =============================================================================

export const createReturnRequestItemSchema = createStrictDtoSchema({
  orderItemId: nonEmptyIdentifierValidation("orderItemId"),
  expectedQty: positiveSafeIntValidation("expectedQty"),
  reasonNotes: Yup.string().trim().max(500).nullable().optional(),
});

export const createReturnRequestInputSchema = createStrictDtoSchema({
  orderId: nonEmptyIdentifierValidation("orderId"),
  returnNumber: Yup.string().trim().min(1).max(80).optional(),
  marketplaceAccountId: Yup.string().trim().min(1).max(128).nullable().optional(),
  externalReturnId: Yup.string().trim().min(1).max(128).nullable().optional(),
  reasonCode: Yup.string().trim().min(1).max(64).nullable().optional(),
  reasonNotes: Yup.string().trim().max(1000).nullable().optional(),
  autoApprove: Yup.boolean().optional(),
  items: Yup.array()
    .of(createReturnRequestItemSchema)
    .min(1, "At least one return item is required")
    .max(500, "Too many return items")
    .required("items is required"),
  idempotencyKey: idempotencyKeyValidation.required("idempotencyKey is required"),
});

export const createReturnFromRtoInputSchema = createStrictDtoSchema({
  shipmentId: nonEmptyIdentifierValidation("shipmentId"),
  shipmentItemId: nonEmptyIdentifierValidation("shipmentItemId"),
  sourceDeliveryAuditLogId: nonEmptyIdentifierValidation("sourceDeliveryAuditLogId"),
  returnNumber: Yup.string().trim().min(1).max(80).optional(),
  reasonNotes: Yup.string().trim().max(1000).nullable().optional(),
  idempotencyKey: idempotencyKeyValidation.required("idempotencyKey is required"),
});

export const upsertReturnShipmentItemSchema = createStrictDtoSchema({
  returnItemId: nonEmptyIdentifierValidation("returnItemId"),
  expectedQty: positiveSafeIntValidation("expectedQty"),
  shippedQty: nonNegativeSafeIntValidation("shippedQty").optional(),
});

export const upsertReturnShipmentInputSchema = createStrictDtoSchema({
  returnRequestId: nonEmptyIdentifierValidation("returnRequestId"),
  returnShipmentId: Yup.string().trim().min(1).max(128).nullable().optional(),
  carrierName: Yup.string().trim().min(1).max(120).required("carrierName is required"),
  awbNumber: Yup.string().trim().min(1).max(120).nullable().optional(),
  trackingUrl: Yup.string().trim().url("trackingUrl must be a valid URL").max(500).nullable().optional(),
  status: Yup.string()
    .oneOf(["PENDING", "IN_TRANSIT", "DELIVERED", "LOST", "CANCELLED"], "Invalid return shipment status")
    .optional(),
  notes: Yup.string().trim().max(1000).nullable().optional(),
  items: Yup.array().of(upsertReturnShipmentItemSchema).max(500).optional(),
  idempotencyKey: idempotencyKeyValidation.required("idempotencyKey is required"),
});

export const recordReturnReceiptLineSchema = createStrictDtoSchema({
  returnShipmentItemId: nonEmptyIdentifierValidation("returnShipmentItemId"),
  receivedQtyDelta: positiveSafeIntValidation("receivedQtyDelta"),
});

export const recordReturnReceiptInputSchema = createStrictDtoSchema({
  returnRequestId: nonEmptyIdentifierValidation("returnRequestId"),
  lines: Yup.array()
    .of(recordReturnReceiptLineSchema)
    .min(1, "At least one receipt line is required")
    .max(500, "Too many receipt lines")
    .required("lines is required"),
  notes: Yup.string().trim().max(1000).nullable().optional(),
  idempotencyKey: idempotencyKeyValidation.required("idempotencyKey is required"),
});

export const closeShortReceiptLineSchema = createStrictDtoSchema({
  returnShipmentItemId: nonEmptyIdentifierValidation("returnShipmentItemId"),
  shortReceivedQtyDelta: positiveSafeIntValidation("shortReceivedQtyDelta").optional(),
});

export const closeShortReceiptInputSchema = createStrictDtoSchema({
  returnRequestId: nonEmptyIdentifierValidation("returnRequestId"),
  returnShipmentId: nonEmptyIdentifierValidation("returnShipmentId"),
  lines: Yup.array().of(closeShortReceiptLineSchema).max(500).optional(),
  reason: Yup.string().trim().max(1000).nullable().optional(),
  idempotencyKey: idempotencyKeyValidation.required("idempotencyKey is required"),
});

export type CreateReturnRequestInput = Yup.InferType<typeof createReturnRequestInputSchema>;
export type CreateReturnFromRtoInput = Yup.InferType<typeof createReturnFromRtoInputSchema>;
export type UpsertReturnShipmentInput = Yup.InferType<typeof upsertReturnShipmentInputSchema>;
export type RecordReturnReceiptInput = Yup.InferType<typeof recordReturnReceiptInputSchema>;
export type CloseShortReceiptInput = Yup.InferType<typeof closeShortReceiptInputSchema>;

// =============================================================================
// Phase 3.5 Batch 3: QC Inspection, Evidence & Refund Schemas
// =============================================================================

export const recordReturnInspectionInputSchema = createStrictDtoSchema({
  returnItemId: nonEmptyIdentifierValidation("returnItemId"),
  warehouseId: nonEmptyIdentifierValidation("warehouseId").optional(),
  disposition: Yup.string()
    .oneOf(
      ["RESTOCK", "DAMAGED", "REPAIR", "QUARANTINE", "SCRAP", "CLAIM_REJECTED"],
      "Invalid QC disposition"
    )
    .required("disposition is required"),
  inspectedQty: positiveSafeIntValidation("inspectedQty"),
  rejectedCustodyStatus: Yup.string()
    .oneOf(["HELD_REJECTED_CUSTODY"], "Initial rejectedCustodyStatus must be HELD_REJECTED_CUSTODY")
    .nullable()
    .optional(),
  notes: Yup.string().trim().max(1000).nullable().optional(),
  idempotencyKey: idempotencyKeyValidation.required("idempotencyKey is required"),
});

export const reverseReturnInspectionInputSchema = createStrictDtoSchema({
  returnInspectionId: nonEmptyIdentifierValidation("returnInspectionId"),
  reason: Yup.string().trim().max(1000).nullable().optional(),
  idempotencyKey: idempotencyKeyValidation.required("idempotencyKey is required"),
});

export const recordRejectedClaimCustodyOutcomeInputSchema = createStrictDtoSchema({
  returnInspectionId: nonEmptyIdentifierValidation("returnInspectionId"),
  rejectedCustodyStatus: Yup.string()
    .oneOf(
      ["RETURNED_TO_BUYER", "RETURNED_TO_MARKETPLACE", "DISPOSED_BY_SELLER"],
      "Invalid rejectedCustodyStatus outcome"
    )
    .required("rejectedCustodyStatus is required"),
  notes: Yup.string().trim().max(1000).nullable().optional(),
  idempotencyKey: idempotencyKeyValidation.required("idempotencyKey is required"),
});

export const uploadQcEvidenceInputSchema = createStrictDtoSchema({
  returnInspectionId: nonEmptyIdentifierValidation("returnInspectionId"),
  mimeType: Yup.string()
    .oneOf(["image/jpeg", "image/png", "image/webp", "application/pdf"], "Unsupported MIME type")
    .required("mimeType is required"),
  fileSizeBytes: Yup.number()
    .integer("fileSizeBytes must be an integer")
    .min(1, "fileSizeBytes must be positive")
    .max(5 * 1024 * 1024, "QC evidence file exceeds 5 MB limit")
    .required("fileSizeBytes is required"),
  caption: Yup.string().trim().max(500).nullable().optional(),
  idempotencyKey: idempotencyKeyValidation.required("idempotencyKey is required"),
});

export const getQcEvidenceSignedUrlInputSchema = createStrictDtoSchema({
  qcEvidenceId: nonEmptyIdentifierValidation("qcEvidenceId"),
  expiresInSeconds: Yup.number()
    .integer("expiresInSeconds must be an integer")
    .min(30, "expiresInSeconds must be at least 30")
    .max(900, "expiresInSeconds must be at most 900")
    .optional(),
});

export const createRefundItemInputSchema = createStrictDtoSchema({
  orderItemId: nonEmptyIdentifierValidation("orderItemId"),
  returnItemId: Yup.string().trim().min(1).max(128).nullable().optional(),
  quantity: positiveSafeIntValidation("quantity"),
  amount: nonNegativeInrAmountValidation.test(
    "positive-inr",
    "amount must be greater than 0.00",
    (v) => v !== undefined && Number(v) > 0
  ),
});

export const createRefundTransactionInputSchema = createStrictDtoSchema({
  orderId: nonEmptyIdentifierValidation("orderId"),
  returnRequestId: Yup.string().trim().min(1).max(128).nullable().optional(),
  marketplaceAccountId: Yup.string().trim().min(1).max(128).nullable().optional(),
  externalRefundId: Yup.string().trim().min(1).max(128).nullable().optional(),
  permittedHeaderAdjustmentAmount: nonNegativeInrAmountValidation.optional(),
  headerAdjustmentReason: Yup.string().trim().max(500).nullable().optional(),
  prepaidCaptureVerified: Yup.boolean().optional(),
  prepaidCaptureReference: Yup.string().trim().min(1).max(200).nullable().optional(),
  marketplaceContractualEvidence: Yup.string().trim().min(1).max(200).nullable().optional(),
  items: Yup.array()
    .of(createRefundItemInputSchema)
    .min(1, "At least one refund item is required")
    .max(500, "Too many refund items")
    .required("items is required"),
  idempotencyKey: idempotencyKeyValidation.required("idempotencyKey is required"),
});

export const updateRefundStatusInputSchema = createStrictDtoSchema({
  refundTransactionId: nonEmptyIdentifierValidation("refundTransactionId"),
  nextStatus: Yup.string()
    .oneOf(["APPROVED", "REJECTED", "PENDING", "INITIATED", "COMPLETED", "FAILED"], "Invalid refund status")
    .required("nextStatus is required"),
  failureReason: Yup.string().trim().max(500).nullable().optional(),
  idempotencyKey: idempotencyKeyValidation.required("idempotencyKey is required"),
});

export const updateRefundDisputeStatusInputSchema = createStrictDtoSchema({
  refundTransactionId: nonEmptyIdentifierValidation("refundTransactionId"),
  disputeStatus: Yup.string()
    .oneOf(["NONE", "DISPUTED"], "disputeStatus must be NONE or DISPUTED")
    .required("disputeStatus is required"),
  disputedAmount: nonNegativeInrAmountValidation,
  reason: Yup.string().trim().max(500).nullable().optional(),
  idempotencyKey: idempotencyKeyValidation.required("idempotencyKey is required"),
});

export const recordRefundRecoveryAllocationSchema = createStrictDtoSchema({
  refundItemId: nonEmptyIdentifierValidation("refundItemId"),
  amount: nonNegativeInrAmountValidation,
});

export const recordRefundRecoveryInputSchema = createStrictDtoSchema({
  refundTransactionId: nonEmptyIdentifierValidation("refundTransactionId"),
  recoveryReference: Yup.string().trim().min(1).max(128).required("recoveryReference is required"),
  recoveryAmount: nonNegativeInrAmountValidation.test(
    "positive-inr",
    "recoveryAmount must be greater than 0.00",
    (v) => v !== undefined && Number(v) > 0
  ),
  headerAdjustmentRecoveryAmount: nonNegativeInrAmountValidation.optional(),
  itemAllocations: Yup.array()
    .of(recordRefundRecoveryAllocationSchema)
    .max(500, "Too many recovery allocations")
    .optional(),
  nextDisputedAmount: nonNegativeInrAmountValidation.optional(),
  notes: Yup.string().trim().max(500).nullable().optional(),
  idempotencyKey: idempotencyKeyValidation.required("idempotencyKey is required"),
});

export type RecordReturnInspectionInput = Yup.InferType<typeof recordReturnInspectionInputSchema>;
export type ReverseReturnInspectionInput = Yup.InferType<typeof reverseReturnInspectionInputSchema>;
export type RecordRejectedClaimCustodyOutcomeInput = Yup.InferType<
  typeof recordRejectedClaimCustodyOutcomeInputSchema
>;
export type UploadQcEvidenceInput = Yup.InferType<typeof uploadQcEvidenceInputSchema>;
export type GetQcEvidenceSignedUrlInput = Yup.InferType<typeof getQcEvidenceSignedUrlInputSchema>;
export type CreateRefundTransactionInput = Yup.InferType<typeof createRefundTransactionInputSchema>;
export type UpdateRefundStatusInput = Yup.InferType<typeof updateRefundStatusInputSchema>;
export type UpdateRefundDisputeStatusInput = Yup.InferType<
  typeof updateRefundDisputeStatusInputSchema
>;
export type RecordRefundRecoveryInput = Yup.InferType<typeof recordRefundRecoveryInputSchema>;

// =============================================================================
// Phase 3.6 Batch 2: Settlement Import Profile Schemas
// =============================================================================

const canonicalTxTypeSchema = Yup.string()
  .oneOf([
    "ORDER_SALE",
    "SHIPPING_CREDIT",
    "TAX_CREDIT",
    "COMPENSATION",
    "ADJUSTMENT_CREDIT",
    "COMMISSION",
    "CLOSING_FEE",
    "SHIPPING_FEE",
    "REVERSE_SHIPPING_FEE",
    "REFUND_DEDUCTION",
    "RTO_DEDUCTION",
    "PENALTY",
    "ADJUSTMENT_DEBIT",
    "TAX_WITHHOLDING_TCS",
    "TAX_WITHHOLDING_TDS",
  ])
  .required();

export const settlementColumnMappingSchema = createStrictDtoSchema({
  externalSettlementId: Yup.string().trim().min(1).max(120).required(),
  settlementDate: Yup.string().trim().min(1).max(120).required(),
  periodStart: Yup.string().trim().min(1).max(120).nullable().optional(),
  periodEnd: Yup.string().trim().min(1).max(120).nullable().optional(),
  externalTransactionId: Yup.string().trim().min(1).max(120).nullable().optional(),
  externalOrderId: Yup.string().trim().min(1).max(120).nullable().optional(),
  externalRefundId: Yup.string().trim().min(1).max(120).nullable().optional(),
  transactionType: Yup.string().trim().min(1).max(120).required(),
  amount: Yup.string().trim().min(1).max(120).nullable().optional(),
  currency: Yup.string().trim().min(1).max(120).nullable().optional(),
  occurredAt: Yup.string().trim().min(1).max(120).required(),
  status: Yup.string().trim().min(1).max(120).nullable().optional(),
});

export const settlementSignConventionSchema = createStrictDtoSchema({
  mode: Yup.string()
    .oneOf(["SIGNED_AMOUNT", "TYPE_DRIVEN_ABSOLUTE", "DEBIT_CREDIT_COLUMNS"])
    .required(),
  creditColumn: Yup.string().trim().min(1).max(120).nullable().optional(),
  debitColumn: Yup.string().trim().min(1).max(120).nullable().optional(),
});

export const settlementRequiredFieldsSchema = createStrictDtoSchema({
  requireExternalTransactionId: Yup.boolean().required(),
  requireExternalOrderIdForOrderTypes: Yup.boolean().required(),
  dateFormatMode: Yup.string()
    .oneOf(["AUTO_IST", "DD_MM_YYYY_IST", "ISO_ONLY"])
    .required(),
});

export const createSettlementImportProfileInputSchema = createStrictDtoSchema({
  marketplaceAccountId: nonEmptyIdentifierValidation("marketplaceAccountId"),
  profileName: Yup.string().trim().min(1).max(100).required("profileName is required"),
  fileFormat: Yup.string().oneOf(["CSV", "XLSX"]).default("CSV"),
  columnMapping: settlementColumnMappingSchema.required("columnMapping is required"),
  transactionTypeMapping: Yup.object()
    .test(
      "valid-tx-type-map",
      "transactionTypeMapping must map non-empty keys to valid FinancialTransactionType values",
      (obj) => {
        if (!obj || typeof obj !== "object" || Array.isArray(obj)) return false;
        const entries = Object.entries(obj);
        if (entries.length === 0) return false;
        return entries.every(
          ([k, v]) =>
            k.trim().length > 0 &&
            typeof v === "string" &&
            canonicalTxTypeSchema.isValidSync(v)
        );
      }
    )
    .required("transactionTypeMapping is required"),
  signConvention: settlementSignConventionSchema.required("signConvention is required"),
  requiredFields: settlementRequiredFieldsSchema.required("requiredFields is required"),
  archivePrevious: Yup.boolean().optional(),
  idempotencyKey: idempotencyKeyValidation.required("idempotencyKey is required"),
});

export const archiveSettlementImportProfileInputSchema = createStrictDtoSchema({
  profileId: nonEmptyIdentifierValidation("profileId"),
  idempotencyKey: idempotencyKeyValidation.required("idempotencyKey is required"),
});

export type CreateSettlementImportProfileInput = Yup.InferType<
  typeof createSettlementImportProfileInputSchema
>;
export type ArchiveSettlementImportProfileInput = Yup.InferType<
  typeof archiveSettlementImportProfileInputSchema
>;

// ============================================================================
// Phase 3.6 Batch 3 — Bank Payouts, Reconciliation & Discrepancy Schemas
// ============================================================================

const positiveInrDecimalStringSchema = Yup.string()
  .trim()
  .required("amount is required")
  .matches(/^\d{1,10}(\.\d{1,2})?$/, "amount must be a positive INR Decimal(12,2)");

export const recordBankPayoutInputSchema = Yup.object({
  marketplaceAccountId: Yup.string().trim().required("marketplaceAccountId is required"),
  utrNumber: Yup.string()
    .trim()
    .min(6, "utrNumber must be at least 6 characters")
    .max(64, "utrNumber must not exceed 64 characters")
    .required("utrNumber is required"),
  amountReceived: positiveInrDecimalStringSchema,
  currency: Yup.string().trim().oneOf(["INR"], "Only INR currency is supported").default("INR"),
  receivedAt: Yup.date().required("receivedAt is required"),
  bankAccountLast4: Yup.string()
    .trim()
    .matches(/^\d{4}$/, "bankAccountLast4 must be 4 digits")
    .nullable()
    .optional(),
  notes: Yup.string().trim().max(500).nullable().optional(),
  idempotencyKey: Yup.string().trim().min(1).max(128).required("idempotencyKey is required"),
}).noUnknown(true);

export type RecordBankPayoutInput = Yup.InferType<typeof recordBankPayoutInputSchema>;

export const attachBankPayoutEvidenceInputSchema = Yup.object({
  bankPayoutId: Yup.string().trim().required("bankPayoutId is required"),
  evidenceBucket: Yup.string().trim().min(1).max(128).required("evidenceBucket is required"),
  evidencePath: Yup.string().trim().min(1).max(512).required("evidencePath is required"),
  evidenceNotes: Yup.string().trim().max(500).nullable().optional(),
  idempotencyKey: Yup.string().trim().min(1).max(128).required("idempotencyKey is required"),
}).noUnknown(true);

export type AttachBankPayoutEvidenceInput = Yup.InferType<typeof attachBankPayoutEvidenceInputSchema>;

export const verifyBankPayoutInputSchema = Yup.object({
  bankPayoutId: Yup.string().trim().required("bankPayoutId is required"),
  verificationNotes: Yup.string().trim().max(500).nullable().optional(),
  idempotencyKey: Yup.string().trim().min(1).max(128).required("idempotencyKey is required"),
}).noUnknown(true);

export type VerifyBankPayoutInput = Yup.InferType<typeof verifyBankPayoutInputSchema>;

export const allocateBankPayoutInputSchema = Yup.object({
  bankPayoutId: Yup.string().trim().required("bankPayoutId is required"),
  allocations: Yup.array()
    .of(
      Yup.object({
        settlementBatchId: Yup.string().trim().required("settlementBatchId is required"),
        matchedAmount: positiveInrDecimalStringSchema,
      }).noUnknown(true)
    )
    .min(1, "At least one allocation is required")
    .max(50, "At most 50 allocations per request")
    .required("allocations is required"),
  idempotencyKey: Yup.string().trim().min(1).max(128).required("idempotencyKey is required"),
}).noUnknown(true);

export type AllocateBankPayoutInput = Yup.InferType<typeof allocateBankPayoutInputSchema>;

export const reverseBankReconciliationMatchInputSchema = Yup.object({
  matchId: Yup.string().trim().required("matchId is required"),
  reversalReason: Yup.string().trim().min(3).max(500).required("reversalReason is required"),
  idempotencyKey: Yup.string().trim().min(1).max(128).required("idempotencyKey is required"),
}).noUnknown(true);

export type ReverseBankReconciliationMatchInput = Yup.InferType<
  typeof reverseBankReconciliationMatchInputSchema
>;

export const reconcileSettlementBatchInputSchema = Yup.object({
  marketplaceAccountId: Yup.string().trim().required("marketplaceAccountId is required"),
  settlementBatchId: Yup.string().trim().required("settlementBatchId is required"),
  idempotencyKey: Yup.string().trim().min(1).max(128).required("idempotencyKey is required"),
}).noUnknown(true);

export type ReconcileSettlementBatchInput = Yup.InferType<
  typeof reconcileSettlementBatchInputSchema
>;

export const reverseFinancialTransactionInputSchema = Yup.object({
  financialTransactionId: Yup.string().trim().required("financialTransactionId is required"),
  targetSettlementBatchId: Yup.string().trim().nullable().optional(),
  reason: Yup.string().trim().min(3).max(500).required("reason is required"),
  idempotencyKey: Yup.string().trim().min(1).max(128).required("idempotencyKey is required"),
}).noUnknown(true);

export type ReverseFinancialTransactionInput = Yup.InferType<
  typeof reverseFinancialTransactionInputSchema
>;

export const updateDiscrepancyStatusInputSchema = Yup.object({
  discrepancyId: Yup.string().trim().required("discrepancyId is required"),
  status: Yup.string()
    .oneOf(["UNDER_REVIEW", "RESOLVED", "WRITTEN_OFF", "DISPUTED"])
    .required("status is required"),
  resolutionType: Yup.string().trim().max(64).nullable().optional(),
  resolutionNotes: Yup.string().trim().min(3).max(1000).required("resolutionNotes is required"),
  idempotencyKey: Yup.string().trim().min(1).max(128).required("idempotencyKey is required"),
}).noUnknown(true);

export type UpdateDiscrepancyStatusInput = Yup.InferType<
  typeof updateDiscrepancyStatusInputSchema
>;

export const reopenDiscrepancyInputSchema = Yup.object({
  discrepancyId: Yup.string().trim().required("discrepancyId is required"),
  reopenReason: Yup.string().trim().min(3).max(500).required("reopenReason is required"),
  idempotencyKey: Yup.string().trim().min(1).max(128).required("idempotencyKey is required"),
}).noUnknown(true);

export type ReopenDiscrepancyInput = Yup.InferType<typeof reopenDiscrepancyInputSchema>;
