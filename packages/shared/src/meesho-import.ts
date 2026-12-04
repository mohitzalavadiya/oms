import { MEESHO_MANUAL_IMPORT_LIMITS } from "./constants";
import type { ParsedCsvDocument } from "./meesho-csv";
import type {
  MeeshoColumnMapping,
  MeeshoDateFormatMode,
  MeeshoImportOptions,
  MeeshoImportRowError,
  MeeshoNormalizedOrderItemPreview,
  MeeshoNormalizedOrderPreview,
  OrderStatus,
  PaymentMethod,
} from "./types";

const INR_AMOUNT_RE = /^\d{1,10}(?:\.\d{1,2})?$/;
const POSITIVE_INT_RE = /^[1-9]\d*$/;
const DD_MM_YYYY_RE =
  /^(\d{2})[/-](\d{2})[/-](\d{4})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/;

const DEFAULT_DIRECT_STATUS_MAP: Readonly<Record<string, OrderStatus>> = {
  PENDING: "PENDING",
  CONFIRMED: "CONFIRMED",
  PROCESSING: "PROCESSING",
  PACKED: "PACKED",
  SHIPPED: "SHIPPED",
  DELIVERED: "DELIVERED",
  CANCELLED: "CANCELLED",
  RTO: "RTO",
};

function parsePaiseStrict(raw: string, fieldName: string): bigint {
  const cleaned = raw.trim().replaceAll(",", "");
  if (!INR_AMOUNT_RE.test(cleaned)) {
    throw new Error(`${fieldName} must be a valid non-negative INR Decimal(12,2) amount`);
  }
  const [whole, frac = ""] = cleaned.split(".");
  const paise = BigInt(whole!) * 100n + BigInt(frac.padEnd(2, "0"));
  if (paise > 999999999999n) {
    throw new Error(`${fieldName} exceeds Decimal(12,2) maximum`);
  }
  return paise;
}

function formatPaise(paise: bigint): string {
  const whole = paise / 100n;
  const frac = (paise % 100n).toString().padStart(2, "0");
  return `${whole.toString()}.${frac}`;
}

/**
 * Normalizes date strings using Asia/Kolkata (+05:30) for DD/MM/YYYY and DD-MM-YYYY formats.
 */
export function normalizeMeeshoDateToIso(
  raw: string,
  mode: MeeshoDateFormatMode = "AUTO_IST"
): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error("orderedAt is required");
  }

  if (mode === "AUTO_IST" || mode === "DD_MM_YYYY_IST") {
    const match = DD_MM_YYYY_RE.exec(trimmed);
    if (match) {
      const day = Number(match[1]);
      const month = Number(match[2]);
      const year = Number(match[3]);
      const hour = Number(match[4] ?? "0");
      const minute = Number(match[5] ?? "0");
      const second = Number(match[6] ?? "0");
      if (
        month < 1 ||
        month > 12 ||
        day < 1 ||
        day > 31 ||
        hour > 23 ||
        minute > 59 ||
        second > 59
      ) {
        throw new Error(`Invalid date components in orderedAt "${trimmed}"`);
      }
      const isoIst = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:${String(second).padStart(2, "0")}+05:30`;
      const parsed = new Date(isoIst);
      if (
        !Number.isFinite(parsed.getTime()) ||
        parsed.getUTCFullYear() < 2000 ||
        parsed.getUTCFullYear() > 2100
      ) {
        throw new Error(`Invalid orderedAt timestamp "${trimmed}"`);
      }
      // Verify calendar rollover did not occur (e.g. Feb 30)
      const checkIst = new Date(parsed.getTime() + 330 * 60 * 1000);
      if (
        checkIst.getUTCFullYear() !== year ||
        checkIst.getUTCMonth() + 1 !== month ||
        checkIst.getUTCDate() !== day
      ) {
        throw new Error(`Invalid calendar date in orderedAt "${trimmed}"`);
      }
      return parsed.toISOString();
    }
    if (mode === "DD_MM_YYYY_IST") {
      throw new Error(`orderedAt "${trimmed}" does not match DD/MM/YYYY format`);
    }
  }

  const parsed = new Date(trimmed);
  if (!Number.isFinite(parsed.getTime())) {
    throw new Error(`Invalid orderedAt timestamp "${trimmed}"`);
  }
  return parsed.toISOString();
}

function normalizePaymentMethod(
  raw: string,
  customMap?: Record<string, "PREPAID" | "COD">
): PaymentMethod {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error("paymentMethod is required");
  }
  if (customMap && Object.prototype.hasOwnProperty.call(customMap, trimmed)) {
    return customMap[trimmed]!;
  }
  const upper = trimmed.toUpperCase();
  if (upper === "PREPAID" || upper === "COD") {
    return upper;
  }
  throw new Error(
    `Unsupported paymentMethod "${trimmed}". Map it explicitly to PREPAID or COD.`
  );
}

function normalizeMarketplaceStatus(
  raw: string | undefined,
  statusMap?: Record<string, OrderStatus>
): OrderStatus | null {
  if (raw === undefined) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (statusMap && Object.prototype.hasOwnProperty.call(statusMap, trimmed)) {
    return statusMap[trimmed]!;
  }
  const upper = trimmed.toUpperCase();
  if (Object.prototype.hasOwnProperty.call(DEFAULT_DIRECT_STATUS_MAP, upper)) {
    return DEFAULT_DIRECT_STATUS_MAP[upper]!;
  }
  throw new Error(
    `Unmapped marketplace orderStatus "${trimmed}". Map it explicitly in statusMap.`
  );
}

function canonicalizeObject(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeObject);
  }
  if (value && typeof value === "object") {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v !== undefined) {
        sorted[key] = canonicalizeObject(v);
      }
    }
    return sorted;
  }
  return value;
}

export function canonicalizeImportOptionsJson(
  mappingProfile: MeeshoColumnMapping,
  importOptions: MeeshoImportOptions
): string {
  return JSON.stringify(
    canonicalizeObject({ mappingProfile, importOptions })
  );
}

export interface MeeshoPreviewResult {
  totalRows: number;
  validOrderCount: number;
  errorCount: number;
  deduplicatedRowCount: number;
  validOrders: MeeshoNormalizedOrderPreview[];
  errors: MeeshoImportRowError[];
}

interface ParsedRowIntermediate {
  rowNumber: number;
  externalOrderId: string;
  explicitOrDerivedLineKey: string | null;
  externalSku: string;
  title: string | null;
  quantity: number;
  unitPricePaise: bigint;
  itemDiscountPaise: bigint;
  itemTaxPaise: bigint;
  lineTotalPaise: bigint;
  orderSubtotalPaise: bigint | null;
  orderDiscountPaise: bigint;
  orderTaxPaise: bigint;
  orderShippingPaise: bigint;
  orderTotalPaise: bigint | null;
  paymentMethod: PaymentMethod;
  codCollectedPaise: bigint;
  orderedAtIso: string;
  mappedStatus: OrderStatus | null;
  customerName: string | null;
  shippingAddressJson: Record<string, string> | null;
}

function getCell(
  row: Record<string, string>,
  columnName: string | null | undefined
): string | undefined {
  if (!columnName) return undefined;
  return row[columnName];
}

function stableItemSignature(item: MeeshoNormalizedOrderItemPreview): string {
  return JSON.stringify([
    item.externalLineKey,
    item.externalSku,
    item.title,
    item.quantity,
    item.unitPrice,
    item.discountAmount,
    item.taxAmount,
    item.lineTotal,
    item.mappedMarketplaceStatus,
  ]);
}

function stableOrderLevelSignature(order: {
  paymentMethod: PaymentMethod;
  orderedAt: string;
  customerName: string | null;
  shippingAddressJson: Record<string, string> | null;
  orderSubtotalPaise: bigint | null;
  orderDiscountPaise: bigint;
  orderTaxPaise: bigint;
  orderShippingPaise: bigint;
  orderTotalPaise: bigint | null;
  codCollectedPaise: bigint;
  mappedStatus: OrderStatus | null;
}): string {
  return JSON.stringify(
    canonicalizeObject({
      paymentMethod: order.paymentMethod,
      orderedAt: order.orderedAt,
      customerName: order.customerName,
      shippingAddressJson: order.shippingAddressJson,
      orderSubtotalPaise:
        order.orderSubtotalPaise !== null ? order.orderSubtotalPaise.toString() : null,
      orderDiscountPaise: order.orderDiscountPaise.toString(),
      orderTaxPaise: order.orderTaxPaise.toString(),
      orderShippingPaise: order.orderShippingPaise.toString(),
      orderTotalPaise:
        order.orderTotalPaise !== null ? order.orderTotalPaise.toString() : null,
      codCollectedPaise: order.codCollectedPaise.toString(),
      mappedStatus: order.mappedStatus,
    })
  );
}

/**
 * Validates CSV headers against the mapping profile, normalizes each row using exact
 * Decimal(12,2) paise math and Asia/Kolkata dates, and groups rows by externalOrderId.
 */
export function previewMeeshoCsvImport(
  doc: ParsedCsvDocument,
  mapping: MeeshoColumnMapping,
  options: MeeshoImportOptions
): MeeshoPreviewResult {
  const headerSet = new Set(doc.headers);
  const mappedColumns: Array<[string, string | null | undefined]> = [
    ["externalOrderId", mapping.externalOrderId],
    ["externalLineKey", mapping.externalLineKey],
    ["externalSku", mapping.externalSku],
    ["title", mapping.title],
    ["quantity", mapping.quantity],
    ["unitPrice", mapping.unitPrice],
    ["lineTotal", mapping.lineTotal],
    ["itemDiscountAmount", mapping.itemDiscountAmount],
    ["itemTaxAmount", mapping.itemTaxAmount],
    ["subtotalAmount", mapping.subtotalAmount],
    ["discountAmount", mapping.discountAmount],
    ["taxAmount", mapping.taxAmount],
    ["shippingAmount", mapping.shippingAmount],
    ["totalAmount", mapping.totalAmount],
    ["paymentMethod", mapping.paymentMethod],
    ["codCollectedAmount", mapping.codCollectedAmount],
    ["orderedAt", mapping.orderedAt],
    ["orderStatus", mapping.orderStatus],
    ["customerName", mapping.customerName],
    ["shippingAddress", mapping.shippingAddress],
    ["shippingCity", mapping.shippingCity],
    ["shippingState", mapping.shippingState],
    ["shippingPincode", mapping.shippingPincode],
  ];

  const missingHeaders = mappedColumns
    .filter(([, col]) => Boolean(col) && !headerSet.has(col!))
    .map(([field, col]) => `${field} -> "${col}"`);

  if (missingHeaders.length > 0) {
    return {
      totalRows: doc.rows.length,
      validOrderCount: 0,
      errorCount: 1,
      deduplicatedRowCount: 0,
      validOrders: [],
      errors: [
        {
          rowNumber: 1,
          externalOrderId: null,
          externalLineKey: null,
          code: "MISSING_MAPPED_COLUMNS",
          message: `CSV is missing mapped column(s): ${missingHeaders.join(", ")}`,
        },
      ],
    };
  }

  const errors: MeeshoImportRowError[] = [];
  const rowsByOrderId = new Map<string, ParsedRowIntermediate[]>();
  const rejectedOrderIds = new Set<string>();

  for (const row of doc.rows) {
    const rawOrderId = (getCell(row.values, mapping.externalOrderId) ?? "").trim();
    const rawLineKey = mapping.externalLineKey
      ? (getCell(row.values, mapping.externalLineKey) ?? "").trim()
      : null;

    try {
      if (!rawOrderId || rawOrderId.length > 100) {
        throw new Error("externalOrderId must be 1–100 characters");
      }

      if (
        options.lineKeyStrategy === "EXPLICIT_COLUMN" &&
        (!mapping.externalLineKey || !rawLineKey)
      ) {
        throw new Error(
          "externalLineKey is required when lineKeyStrategy is EXPLICIT_COLUMN"
        );
      }

      const externalSku = (getCell(row.values, mapping.externalSku) ?? "").trim();
      if (!externalSku || externalSku.length > 100) {
        throw new Error("externalSku must be 1–100 characters");
      }

      const rawQty = (getCell(row.values, mapping.quantity) ?? "").trim();
      if (!POSITIVE_INT_RE.test(rawQty)) {
        throw new Error("quantity must be a positive integer >= 1");
      }
      const quantity = Number(rawQty);
      if (!Number.isSafeInteger(quantity) || quantity < 1) {
        throw new Error("quantity must be a safe integer >= 1");
      }

      const rawUnitPrice = getCell(row.values, mapping.unitPrice);
      const rawLineTotal = getCell(row.values, mapping.lineTotal);
      let unitPricePaise: bigint;
      let lineTotalPaise: bigint;

      if (rawUnitPrice !== undefined && rawUnitPrice !== "") {
        unitPricePaise = parsePaiseStrict(rawUnitPrice, "unitPrice");
        if (rawLineTotal !== undefined && rawLineTotal !== "") {
          lineTotalPaise = parsePaiseStrict(rawLineTotal, "lineTotal");
        } else {
          lineTotalPaise = unitPricePaise * BigInt(quantity);
        }
      } else if (rawLineTotal !== undefined && rawLineTotal !== "") {
        lineTotalPaise = parsePaiseStrict(rawLineTotal, "lineTotal");
        if (lineTotalPaise % BigInt(quantity) !== 0n) {
          throw new Error(
            `lineTotal (${formatPaise(lineTotalPaise)}) is not evenly divisible by quantity (${quantity}); map unitPrice explicitly`
          );
        }
        unitPricePaise = lineTotalPaise / BigInt(quantity);
      } else {
        throw new Error("Either unitPrice or lineTotal must be provided");
      }

      const itemDiscountRaw = getCell(row.values, mapping.itemDiscountAmount);
      const itemDiscountPaise =
        itemDiscountRaw && itemDiscountRaw !== ""
          ? parsePaiseStrict(itemDiscountRaw, "itemDiscountAmount")
          : 0n;

      const itemTaxRaw = getCell(row.values, mapping.itemTaxAmount);
      const itemTaxPaise =
        itemTaxRaw && itemTaxRaw !== ""
          ? parsePaiseStrict(itemTaxRaw, "itemTaxAmount")
          : 0n;

      const subRaw = getCell(row.values, mapping.subtotalAmount);
      const orderSubtotalPaise =
        subRaw !== undefined && subRaw !== ""
          ? parsePaiseStrict(subRaw, "subtotalAmount")
          : null;

      const discRaw = getCell(row.values, mapping.discountAmount);
      const orderDiscountPaise =
        discRaw !== undefined && discRaw !== ""
          ? parsePaiseStrict(discRaw, "discountAmount")
          : 0n;

      const taxRaw = getCell(row.values, mapping.taxAmount);
      const orderTaxPaise =
        taxRaw !== undefined && taxRaw !== ""
          ? parsePaiseStrict(taxRaw, "taxAmount")
          : 0n;

      const shipRaw = getCell(row.values, mapping.shippingAmount);
      const orderShippingPaise =
        shipRaw !== undefined && shipRaw !== ""
          ? parsePaiseStrict(shipRaw, "shippingAmount")
          : 0n;

      const totRaw = getCell(row.values, mapping.totalAmount);
      const orderTotalPaise =
        totRaw !== undefined && totRaw !== ""
          ? parsePaiseStrict(totRaw, "totalAmount")
          : null;

      const paymentMethod = normalizePaymentMethod(
        getCell(row.values, mapping.paymentMethod) ?? "",
        options.paymentMethodMap
      );

      const codRaw = getCell(row.values, mapping.codCollectedAmount);
      const codCollectedPaise =
        codRaw !== undefined && codRaw !== ""
          ? parsePaiseStrict(codRaw, "codCollectedAmount")
          : 0n;
      if (paymentMethod === "PREPAID" && codCollectedPaise > 0n) {
        throw new Error("PREPAID order cannot have positive codCollectedAmount");
      }

      const orderedAtIso = normalizeMeeshoDateToIso(
        getCell(row.values, mapping.orderedAt) ?? "",
        options.dateFormat ?? "AUTO_IST"
      );

      const mappedStatus = normalizeMarketplaceStatus(
        getCell(row.values, mapping.orderStatus),
        options.statusMap
      );

      const titleRaw = getCell(row.values, mapping.title)?.trim() ?? "";
      const customerRaw = getCell(row.values, mapping.customerName)?.trim() ?? "";
      const addrLine = getCell(row.values, mapping.shippingAddress)?.trim() ?? "";
      const addrCity = getCell(row.values, mapping.shippingCity)?.trim() ?? "";
      const addrState = getCell(row.values, mapping.shippingState)?.trim() ?? "";
      const addrPin = getCell(row.values, mapping.shippingPincode)?.trim() ?? "";

      const addrObj: Record<string, string> = {};
      if (addrLine) addrObj.address = addrLine;
      if (addrCity) addrObj.city = addrCity;
      if (addrState) addrObj.state = addrState;
      if (addrPin) addrObj.pincode = addrPin;

      const existingGroup = rowsByOrderId.get(rawOrderId) ?? [];
      existingGroup.push({
        rowNumber: row.rowNumber,
        externalOrderId: rawOrderId,
        explicitOrDerivedLineKey:
          options.lineKeyStrategy === "EXPLICIT_COLUMN" ? rawLineKey : externalSku,
        externalSku,
        title: titleRaw ? titleRaw.slice(0, 250) : null,
        quantity,
        unitPricePaise,
        itemDiscountPaise,
        itemTaxPaise,
        lineTotalPaise,
        orderSubtotalPaise,
        orderDiscountPaise,
        orderTaxPaise,
        orderShippingPaise,
        orderTotalPaise,
        paymentMethod,
        codCollectedPaise,
        orderedAtIso,
        mappedStatus,
        customerName: customerRaw ? customerRaw.slice(0, 200) : null,
        shippingAddressJson: Object.keys(addrObj).length > 0 ? addrObj : null,
      });
      rowsByOrderId.set(rawOrderId, existingGroup);
    } catch (err: unknown) {
      if (rawOrderId) {
        rejectedOrderIds.add(rawOrderId);
      }
      errors.push({
        rowNumber: row.rowNumber,
        externalOrderId: rawOrderId || null,
        externalLineKey: rawLineKey,
        code: "ROW_VALIDATION_ERROR",
        message: err instanceof Error ? err.message : "Invalid CSV row",
      });
    }
  }

  const validOrders: MeeshoNormalizedOrderPreview[] = [];
  let deduplicatedRowCount = 0;

  for (const [externalOrderId, rows] of rowsByOrderId.entries()) {
    if (rejectedOrderIds.has(externalOrderId)) {
      continue;
    }

    const first = rows[0]!;
    const firstOrderSig = stableOrderLevelSignature({
      paymentMethod: first.paymentMethod,
      orderedAt: first.orderedAtIso,
      customerName: first.customerName,
      shippingAddressJson: first.shippingAddressJson,
      orderSubtotalPaise: first.orderSubtotalPaise,
      orderDiscountPaise: first.orderDiscountPaise,
      orderTaxPaise: first.orderTaxPaise,
      orderShippingPaise: first.orderShippingPaise,
      orderTotalPaise: first.orderTotalPaise,
      codCollectedPaise: first.codCollectedPaise,
      mappedStatus: first.mappedStatus,
    });

    let groupRejected = false;
    const itemByLineKey = new Map<
      string,
      { item: MeeshoNormalizedOrderItemPreview; sig: string }
    >();
    let groupDeduplicated = 0;

    for (const r of rows) {
      const orderSig = stableOrderLevelSignature({
        paymentMethod: r.paymentMethod,
        orderedAt: r.orderedAtIso,
        customerName: r.customerName,
        shippingAddressJson: r.shippingAddressJson,
        orderSubtotalPaise: r.orderSubtotalPaise,
        orderDiscountPaise: r.orderDiscountPaise,
        orderTaxPaise: r.orderTaxPaise,
        orderShippingPaise: r.orderShippingPaise,
        orderTotalPaise: r.orderTotalPaise,
        codCollectedPaise: r.codCollectedPaise,
        mappedStatus: r.mappedStatus,
      });

      if (orderSig !== firstOrderSig) {
        errors.push({
          rowNumber: r.rowNumber,
          externalOrderId,
          externalLineKey: r.explicitOrDerivedLineKey,
          code: "CONFLICTING_ORDER_FIELDS",
          message: `Order-level fields for "${externalOrderId}" conflict with row ${first.rowNumber}.`,
        });
        groupRejected = true;
        break;
      }

      const lineKey = r.explicitOrDerivedLineKey;
      if (!lineKey) {
        errors.push({
          rowNumber: r.rowNumber,
          externalOrderId,
          externalLineKey: null,
          code: "AMBIGUOUS_LINE_KEY",
          message: `Missing or ambiguous line key for order "${externalOrderId}".`,
        });
        groupRejected = true;
        break;
      }

      const itemPreview: MeeshoNormalizedOrderItemPreview = {
        externalLineKey: lineKey,
        externalSku: r.externalSku,
        title: r.title,
        quantity: r.quantity,
        unitPrice: formatPaise(r.unitPricePaise),
        discountAmount: formatPaise(r.itemDiscountPaise),
        taxAmount: formatPaise(r.itemTaxPaise),
        lineTotal: formatPaise(r.lineTotalPaise),
        currency: "INR",
        mappedMarketplaceStatus: r.mappedStatus,
      };
      const itemSig = stableItemSignature(itemPreview);
      const existing = itemByLineKey.get(lineKey);

      if (existing) {
        if (existing.sig === itemSig) {
          groupDeduplicated += 1;
        } else {
          errors.push({
            rowNumber: r.rowNumber,
            externalOrderId,
            externalLineKey: lineKey,
            code:
              options.lineKeyStrategy === "EXTERNAL_SKU_UNIQUE"
                ? "AMBIGUOUS_LINE_KEY"
                : "DUPLICATE_CONFLICTING_LINE_KEY",
            message:
              options.lineKeyStrategy === "EXTERNAL_SKU_UNIQUE"
                ? `Multiple differing lines share SKU "${lineKey}" in order "${externalOrderId}". Map a distinct externalLineKey column.`
                : `Conflicting item payloads share externalLineKey "${lineKey}" in order "${externalOrderId}".`,
          });
          groupRejected = true;
          break;
        }
      } else {
        itemByLineKey.set(lineKey, { item: itemPreview, sig: itemSig });
      }
    }

    if (groupRejected) {
      continue;
    }

    const items = Array.from(itemByLineKey.values()).map((entry) => entry.item);
    if (items.length === 0 || items.length > MEESHO_MANUAL_IMPORT_LIMITS.MAX_ITEMS_PER_ORDER) {
      errors.push({
        rowNumber: first.rowNumber,
        externalOrderId,
        externalLineKey: null,
        code: "INVALID_ORDER_ITEM_COUNT",
        message: `Order "${externalOrderId}" has ${items.length} item(s); allowed range is 1–${MEESHO_MANUAL_IMPORT_LIMITS.MAX_ITEMS_PER_ORDER}.`,
      });
      continue;
    }

    const computedSubtotalPaise = rows
      .filter((_, idx) => idx >= 0)
      .reduce<bigint>((sum, r, idx) => {
        // Sum only unique line items
        const firstIdx = rows.findIndex(
          (candidate) => candidate.explicitOrDerivedLineKey === r.explicitOrDerivedLineKey
        );
        return firstIdx === idx ? sum + r.lineTotalPaise : sum;
      }, 0n);

    const subtotalPaise =
      first.orderSubtotalPaise !== null
        ? first.orderSubtotalPaise
        : computedSubtotalPaise;

    let totalPaise: bigint;
    if (first.orderTotalPaise !== null) {
      totalPaise = first.orderTotalPaise;
    } else {
      const gross =
        subtotalPaise -
        first.orderDiscountPaise +
        first.orderTaxPaise +
        first.orderShippingPaise;
      totalPaise = gross >= 0n ? gross : 0n;
    }

    const codStatus =
      first.paymentMethod === "PREPAID"
        ? "NOT_APPLICABLE"
        : first.codCollectedPaise === 0n
          ? "UNVERIFIED"
          : first.codCollectedPaise >= totalPaise
            ? "COLLECTED"
            : "PARTIALLY_COLLECTED";

    deduplicatedRowCount += groupDeduplicated;
    validOrders.push({
      externalOrderId,
      paymentMethod: first.paymentMethod,
      codCollectionStatus: codStatus,
      currency: "INR",
      subtotalAmount: formatPaise(subtotalPaise),
      discountAmount: formatPaise(first.orderDiscountPaise),
      taxAmount: formatPaise(first.orderTaxPaise),
      shippingAmount: formatPaise(first.orderShippingPaise),
      totalAmount: formatPaise(totalPaise),
      codCollectedAmount: formatPaise(first.codCollectedPaise),
      customerName: first.customerName,
      shippingAddressJson: first.shippingAddressJson,
      orderedAt: first.orderedAtIso,
      mappedMarketplaceStatus: first.mappedStatus,
      sourceRowNumbers: rows.map((r) => r.rowNumber),
      deduplicatedRowCount: groupDeduplicated,
      items,
    });
  }

  return {
    totalRows: doc.rows.length,
    validOrderCount: validOrders.length,
    errorCount: errors.length,
    deduplicatedRowCount,
    validOrders,
    errors,
  };
}
