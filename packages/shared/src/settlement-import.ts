import ExcelJS from "exceljs";
import {
  NEGATIVE_FINANCIAL_TRANSACTION_TYPES,
  POSITIVE_FINANCIAL_TRANSACTION_TYPES,
  SETTLEMENT_SUPPORTED_CURRENCY,
} from "./constants";
import { CsvParseError, buildFormulaSafeCsv, parseMeeshoCsv, type ParsedCsvDocument } from "./meesho-csv";
import { normalizeMeeshoDateToIso } from "./meesho-import";

export const SETTLEMENT_IMPORT_LIMITS = {
  MAX_FILE_BYTES: 5 * 1024 * 1024, // 5 MB
  MAX_ROWS: 10_000,
  PREVIEW_TOKEN_TTL_MS: 15 * 60 * 1000, // 15 minutes
} as const;

export type PositiveFinancialTxType = (typeof POSITIVE_FINANCIAL_TRANSACTION_TYPES)[number];
export type NegativeFinancialTxType = (typeof NEGATIVE_FINANCIAL_TRANSACTION_TYPES)[number];
export type CanonicalFinancialTxType = PositiveFinancialTxType | NegativeFinancialTxType;

const POSITIVE_TX_SET = new Set<string>(POSITIVE_FINANCIAL_TRANSACTION_TYPES);
const NEGATIVE_TX_SET = new Set<string>(NEGATIVE_FINANCIAL_TRANSACTION_TYPES);
const ALL_CANONICAL_TX_SET = new Set<string>([
  ...POSITIVE_FINANCIAL_TRANSACTION_TYPES,
  ...NEGATIVE_FINANCIAL_TRANSACTION_TYPES,
]);

export interface SettlementColumnMapping {
  externalSettlementId: string;
  settlementDate: string;
  periodStart?: string | null;
  periodEnd?: string | null;
  externalTransactionId?: string | null;
  externalOrderId?: string | null;
  externalRefundId?: string | null;
  transactionType: string;
  amount?: string | null;
  currency?: string | null;
  occurredAt: string;
  status?: string | null;
}

export interface SettlementSignConvention {
  mode: "SIGNED_AMOUNT" | "TYPE_DRIVEN_ABSOLUTE" | "DEBIT_CREDIT_COLUMNS";
  creditColumn?: string | null;
  debitColumn?: string | null;
}

export interface SettlementRequiredFieldsConfig {
  requireExternalTransactionId: boolean;
  requireExternalOrderIdForOrderTypes: boolean;
  dateFormatMode: "AUTO_IST" | "DD_MM_YYYY_IST" | "ISO_ONLY";
}

export interface SettlementProfileConfig {
  fileFormat: "CSV" | "XLSX";
  columnMapping: SettlementColumnMapping;
  transactionTypeMapping: Record<string, CanonicalFinancialTxType>;
  signConvention: SettlementSignConvention;
  requiredFields: SettlementRequiredFieldsConfig;
}

export interface SettlementImportRowError {
  rowNumber: number;
  externalSettlementId: string | null;
  externalTransactionId: string | null;
  externalOrderId: string | null;
  code: string;
  message: string;
}

export interface NormalizedSettlementRow {
  rowNumber: number;
  externalSettlementId: string;
  settlementDateIso: string;
  periodStartIso: string;
  periodEndIso: string;
  externalTransactionId: string | null;
  externalOrderId: string | null;
  externalRefundId: string | null;
  transactionType: CanonicalFinancialTxType;
  status: "POSTED" | "SETTLED";
  amountPaise: number;
  amountDecimal: string;
  currency: "INR";
  occurredAtIso: string;
  rawRowJson: Record<string, string>;
}

export interface ExistingFinancialTxSnapshot {
  id: string;
  externalTransactionId: string;
  transactionType: CanonicalFinancialTxType;
  amountPaise: number;
  externalOrderId: string | null;
}

export type PreviewRowDisposition =
  | "VALID_NEW"
  | "EXACT_DUPLICATE"
  | "DUPLICATE_CONFLICT"
  | "ERROR";

export interface SettlementPreviewRowOutcome {
  rowNumber: number;
  disposition: PreviewRowDisposition;
  normalized: NormalizedSettlementRow | null;
  error: SettlementImportRowError | null;
  existingTransactionId?: string;
}

export interface SettlementBatchPreviewSummary {
  externalSettlementId: string;
  grossCreditsPaise: number;
  totalDeductionsPaise: number;
  expectedPayablePaise: number;
  newRowCount: number;
  exactDuplicateCount: number;
  conflictCount: number;
}

export interface SettlementPreviewResult {
  summary: {
    totalRows: number;
    validNewCount: number;
    exactDuplicateCount: number;
    conflictCount: number;
    errorCount: number;
    grossCreditsPaise: number;
    totalDeductionsPaise: number;
    expectedPayablePaise: number;
  };
  batches: SettlementBatchPreviewSummary[];
  validRows: NormalizedSettlementRow[];
  exactDuplicates: NormalizedSettlementRow[];
  conflicts: Array<{
    row: NormalizedSettlementRow;
    existing: ExistingFinancialTxSnapshot;
    reason: string;
  }>;
  errors: SettlementImportRowError[];
}

const SIGNED_INR_RE = /^([+-])?(\d{1,10})(?:\.(\d{1,2}))?$/;
const EXT_ID_RE = /^[A-Za-z0-9._:/-]{1,128}$/;

export function parseSignedInrToPaise(raw: string, fieldName: string): number {
  const cleaned = raw.trim().replaceAll(",", "");
  const m = SIGNED_INR_RE.exec(cleaned);
  if (!m) {
    throw new Error(`${fieldName} must be a valid INR Decimal(12,2) amount (got "${raw}")`);
  }
  const sign = m[1] === "-" ? -1 : 1;
  const whole = Number(m[2]);
  const frac = Number((m[3] ?? "").padEnd(2, "0"));
  const absPaise = whole * 100 + frac;
  if (!Number.isSafeInteger(absPaise) || absPaise > 999_999_999_999) {
    throw new Error(`${fieldName} exceeds Decimal(12,2) range`);
  }
  return sign * absPaise;
}

export function formatPaiseToInrString(paise: number): string {
  const sign = paise < 0 ? "-" : "";
  const abs = Math.abs(Math.trunc(paise));
  const whole = Math.floor(abs / 100);
  const rem = abs % 100;
  return `${sign}${whole}.${String(rem).padStart(2, "0")}`;
}

export function validateSettlementProfileConfig(config: SettlementProfileConfig): void {
  const cm = config.columnMapping;
  const requiredMappings: Array<[string, string | null | undefined]> = [
    ["externalSettlementId", cm.externalSettlementId],
    ["settlementDate", cm.settlementDate],
    ["transactionType", cm.transactionType],
    ["occurredAt", cm.occurredAt],
  ];
  for (const [key, val] of requiredMappings) {
    if (!val || !val.trim()) {
      throw new Error(`SettlementImportProfile columnMapping.${key} is required`);
    }
  }

  if (config.signConvention.mode === "DEBIT_CREDIT_COLUMNS") {
    if (!config.signConvention.creditColumn?.trim() || !config.signConvention.debitColumn?.trim()) {
      throw new Error("DEBIT_CREDIT_COLUMNS requires both creditColumn and debitColumn");
    }
    if (
      config.signConvention.creditColumn.trim().toLowerCase() ===
      config.signConvention.debitColumn.trim().toLowerCase()
    ) {
      throw new Error("creditColumn and debitColumn must be distinct");
    }
  } else if (!cm.amount || !cm.amount.trim()) {
    throw new Error(`columnMapping.amount is required for mode ${config.signConvention.mode}`);
  }

  // Ensure mapped source column names do not collide ambiguously across distinct semantic fields
  const mappedFields: Array<[string, string | null | undefined]> = [
    ["externalSettlementId", cm.externalSettlementId],
    ["settlementDate", cm.settlementDate],
    ["periodStart", cm.periodStart],
    ["periodEnd", cm.periodEnd],
    ["externalTransactionId", cm.externalTransactionId],
    ["externalOrderId", cm.externalOrderId],
    ["externalRefundId", cm.externalRefundId],
    ["transactionType", cm.transactionType],
    ["amount", cm.amount],
    ["currency", cm.currency],
    ["occurredAt", cm.occurredAt],
    ["status", cm.status],
  ];
  const seenCols = new Map<string, string>();
  for (const [field, col] of mappedFields) {
    if (!col || !col.trim()) continue;
    const norm = col.trim().toLowerCase();
    // periodStart/periodEnd may share settlementDate when report only provides a single date
    if ((field === "periodStart" || field === "periodEnd") && norm === cm.settlementDate.trim().toLowerCase()) {
      continue;
    }
    const prev = seenCols.get(norm);
    if (prev) {
      throw new Error(`Ambiguous duplicate column mapping: "${col}" mapped to both ${prev} and ${field}`);
    }
    seenCols.set(norm, field);
  }

  const typeEntries = Object.entries(config.transactionTypeMapping);
  if (typeEntries.length === 0) {
    throw new Error("transactionTypeMapping must define at least one report-to-canonical transaction type");
  }
  for (const [rawType, canonical] of typeEntries) {
    if (!rawType.trim()) {
      throw new Error("transactionTypeMapping keys must be non-empty");
    }
    if (!ALL_CANONICAL_TX_SET.has(canonical)) {
      throw new Error(`Unsupported canonical FinancialTransactionType "${canonical}"`);
    }
  }
}

export function canonicalizeSettlementProfileConfig(config: SettlementProfileConfig): string {
  const sortedTypeMap = Object.fromEntries(
    Object.entries(config.transactionTypeMapping)
      .map(([k, v]) => [k.trim(), v] as const)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  );

  return JSON.stringify({
    fileFormat: config.fileFormat,
    columnMapping: {
      externalSettlementId: config.columnMapping.externalSettlementId.trim(),
      settlementDate: config.columnMapping.settlementDate.trim(),
      periodStart: config.columnMapping.periodStart?.trim() || null,
      periodEnd: config.columnMapping.periodEnd?.trim() || null,
      externalTransactionId: config.columnMapping.externalTransactionId?.trim() || null,
      externalOrderId: config.columnMapping.externalOrderId?.trim() || null,
      externalRefundId: config.columnMapping.externalRefundId?.trim() || null,
      transactionType: config.columnMapping.transactionType.trim(),
      amount: config.columnMapping.amount?.trim() || null,
      currency: config.columnMapping.currency?.trim() || null,
      occurredAt: config.columnMapping.occurredAt.trim(),
      status: config.columnMapping.status?.trim() || null,
    },
    transactionTypeMapping: sortedTypeMap,
    signConvention: {
      mode: config.signConvention.mode,
      creditColumn: config.signConvention.creditColumn?.trim() || null,
      debitColumn: config.signConvention.debitColumn?.trim() || null,
    },
    requiredFields: {
      requireExternalTransactionId: Boolean(config.requiredFields.requireExternalTransactionId),
      requireExternalOrderIdForOrderTypes: Boolean(config.requiredFields.requireExternalOrderIdForOrderTypes),
      dateFormatMode: config.requiredFields.dateFormatMode,
    },
  });
}

function isZipOrXlsxMagicBytes(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    bytes[2] === 0x03 &&
    bytes[3] === 0x04
  );
}

const MAX_XLSX_EXPANDED_BYTES = 25 * 1024 * 1024;
const MAX_XLSX_ZIP_ENTRIES = 500;

function findZipCentralDirSignature(bytes: Uint8Array, start: number): number {
  for (let i = start; i + 4 <= bytes.length; i++) {
    if (
      bytes[i] === 0x50 &&
      bytes[i + 1] === 0x4b &&
      bytes[i + 2] === 0x01 &&
      bytes[i + 3] === 0x02
    ) {
      return i;
    }
  }
  return -1;
}

function inspectZipArchiveSafety(bytes: Uint8Array): void {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder("utf-8", { fatal: false });
  let offset = 0;
  let entryCount = 0;
  let totalUncompressed = 0;

  while (offset + 46 <= bytes.length) {
    const idx = findZipCentralDirSignature(bytes, offset);
    if (idx === -1 || idx + 46 > bytes.length) break;

    entryCount += 1;
    if (entryCount > MAX_XLSX_ZIP_ENTRIES) {
      throw new CsvParseError(
        "XLSX archive exceeds maximum permitted entry count.",
        "XLSX_ARCHIVE_TOO_MANY_ENTRIES"
      );
    }

    const uncompressedSize = view.getUint32(idx + 24, true);
    totalUncompressed += uncompressedSize;
    if (totalUncompressed > MAX_XLSX_EXPANDED_BYTES) {
      throw new CsvParseError(
        "XLSX expanded archive size exceeds maximum permitted limit.",
        "XLSX_ARCHIVE_TOO_LARGE"
      );
    }

    const nameLen = view.getUint16(idx + 28, true);
    const extraLen = view.getUint16(idx + 30, true);
    const commentLen = view.getUint16(idx + 32, true);
    const nameEnd = idx + 46 + nameLen;
    if (nameEnd <= bytes.length) {
      const fileName = decoder
        .decode(bytes.subarray(idx + 46, nameEnd))
        .toLowerCase();
      if (fileName.endsWith("vbaproject.bin")) {
        throw new CsvParseError(
          "Macro-enabled workbooks are not permitted.",
          "XLSX_MACROS_NOT_ALLOWED"
        );
      }
    }
    offset = idx + 46 + nameLen + extraLen + commentLen;
  }
}

function isFormulaCell(cell: ExcelJS.Cell): boolean {
  if (cell.type === ExcelJS.ValueType.Formula) return true;
  const val = cell.value;
  if (val && typeof val === "object") {
    const obj = val as { formula?: unknown; sharedFormula?: unknown };
    if (typeof obj.formula === "string" || typeof obj.sharedFormula === "string") {
      return true;
    }
  }
  return false;
}

function normalizeXlsxCellValue(cell: ExcelJS.Cell): string {
  const val = cell.value;
  if (val === null || val === undefined) return "";
  if (val instanceof Date) {
    return val.toISOString();
  }
  if (typeof val === "string") return val.trim();
  if (typeof val === "number" || typeof val === "boolean") return String(val);
  if (typeof val === "object") {
    const obj = val as {
      richText?: Array<{ text?: string }>;
      text?: unknown;
      hyperlink?: unknown;
      error?: unknown;
    };
    if (Array.isArray(obj.richText)) {
      return obj.richText.map((part) => part.text ?? "").join("").trim();
    }
    if (typeof obj.text === "string") return obj.text.trim();
    if (obj.error !== undefined) {
      throw new CsvParseError(
        "Spreadsheet error values are not permitted in settlement cells.",
        "XLSX_CELL_ERROR"
      );
    }
  }
  return String(val).trim();
}

async function parseSettlementXlsxBytes(bytes: Uint8Array): Promise<ParsedCsvDocument> {
  if (!isZipOrXlsxMagicBytes(bytes)) {
    throw new CsvParseError(
      "Uploaded file does not have a valid XLSX/ZIP signature.",
      "FILE_SIGNATURE_MISMATCH"
    );
  }
  inspectZipArchiveSafety(bytes);

  const workbook = new ExcelJS.Workbook();
  try {
    const arrayBuffer = bytes.buffer.slice(
      bytes.byteOffset,
      bytes.byteOffset + bytes.byteLength
    );
    await workbook.xlsx.load(arrayBuffer as ExcelJS.Buffer);
  } catch (err) {
    if (err instanceof CsvParseError) throw err;
    throw new CsvParseError(
      "Unable to parse XLSX settlement workbook; file may be malformed or encrypted.",
      "MALFORMED_XLSX"
    );
  }

  if (workbook.worksheets.length === 0) {
    throw new CsvParseError("XLSX workbook contains no worksheets.", "EMPTY_WORKBOOK");
  }
  if (workbook.worksheets.length > 1) {
    throw new CsvParseError(
      "XLSX workbook contains multiple worksheets; submit a single-sheet XLSX file.",
      "AMBIGUOUS_WORKSHEET_COUNT"
    );
  }

  const sheet = workbook.worksheets[0]!;
  if (sheet.rowCount > SETTLEMENT_IMPORT_LIMITS.MAX_ROWS + 1) {
    throw new CsvParseError(
      `Uploaded settlement file exceeds the ${SETTLEMENT_IMPORT_LIMITS.MAX_ROWS} row limit.`,
      "TOO_MANY_ROWS"
    );
  }

  const headerRow = sheet.getRow(1);
  const headers: string[] = [];
  const seenHeaders = new Set<string>();
  const colCount = Math.max(headerRow.cellCount, sheet.columnCount);

  for (let c = 1; c <= colCount; c++) {
    const cell = headerRow.getCell(c);
    if (isFormulaCell(cell)) {
      throw new CsvParseError(
        "Formula cells are not permitted in settlement workbook headers.",
        "FORMULA_CELL_NOT_ALLOWED"
      );
    }
    const header = normalizeXlsxCellValue(cell);
    if (!header) {
      // Stop at trailing empty header columns
      if (c > headers.length && headers.length > 0) continue;
      throw new CsvParseError("XLSX header row contains an empty column name.", "EMPTY_HEADER");
    }
    const norm = header.toLowerCase();
    if (seenHeaders.has(norm)) {
      throw new CsvParseError(`Duplicate XLSX header column "${header}".`, "DUPLICATE_HEADER");
    }
    seenHeaders.add(norm);
    headers.push(header);
  }

  if (headers.length === 0) {
    throw new CsvParseError("XLSX workbook has no header columns.", "EMPTY_HEADER");
  }

  const rows: ParsedCsvDocument["rows"] = [];
  for (let r = 2; r <= sheet.rowCount; r++) {
    const row = sheet.getRow(r);
    const values: Record<string, string> = {};
    let hasAnyValue = false;

    for (let c = 1; c <= headers.length; c++) {
      const cell = row.getCell(c);
      if (isFormulaCell(cell)) {
        throw new CsvParseError(
          `Formula cell detected at row ${r}, column ${c}; formula cells are prohibited.`,
          "FORMULA_CELL_NOT_ALLOWED"
        );
      }
      const strVal = normalizeXlsxCellValue(cell);
      if (strVal.length > 0) hasAnyValue = true;
      values[headers[c - 1]!] = strVal;
    }

    if (!hasAnyValue) continue;
    rows.push({ rowNumber: r, values });
    if (rows.length > SETTLEMENT_IMPORT_LIMITS.MAX_ROWS) {
      throw new CsvParseError(
        `Uploaded settlement file exceeds the ${SETTLEMENT_IMPORT_LIMITS.MAX_ROWS} row limit.`,
        "TOO_MANY_ROWS"
      );
    }
  }

  if (rows.length === 0) {
    throw new CsvParseError("XLSX workbook contains no data rows.", "EMPTY_DATA_ROWS");
  }

  return { headers, rows };
}

/**
 * Parses uploaded settlement report bytes according to `fileFormat`.
 * Reuses hardened `parseMeeshoCsv` for CSV and `exceljs` with ZIP/formula guards for XLSX.
 */
export async function parseSettlementReportBytes(
  bytes: Uint8Array,
  fileFormat: "CSV" | "XLSX"
): Promise<ParsedCsvDocument> {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
    throw new CsvParseError("Uploaded settlement file is empty.", "EMPTY_FILE");
  }
  if (bytes.byteLength > SETTLEMENT_IMPORT_LIMITS.MAX_FILE_BYTES) {
    throw new CsvParseError("Uploaded settlement file exceeds the 5 MB limit.", "FILE_TOO_LARGE");
  }
  if (fileFormat === "XLSX") {
    return parseSettlementXlsxBytes(bytes);
  }
  if (isZipOrXlsxMagicBytes(bytes)) {
    throw new CsvParseError(
      "Uploaded file has ZIP/XLSX binary signature but profile requires UTF-8 CSV.",
      "FILE_SIGNATURE_MISMATCH"
    );
  }
  const parsed = parseMeeshoCsv(bytes);
  if (parsed.rows.length > SETTLEMENT_IMPORT_LIMITS.MAX_ROWS) {
    throw new CsvParseError(
      `Uploaded settlement file exceeds the ${SETTLEMENT_IMPORT_LIMITS.MAX_ROWS} row limit.`,
      "TOO_MANY_ROWS"
    );
  }
  return parsed;
}

function parseDateIso(
  raw: string,
  mode: SettlementRequiredFieldsConfig["dateFormatMode"],
  fieldName: string
): string {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error(`${fieldName} is required`);
  if (mode === "ISO_ONLY") {
    const parsed = new Date(trimmed);
    if (!Number.isFinite(parsed.getTime())) {
      throw new Error(`${fieldName} must be a valid ISO-8601 timestamp (got "${trimmed}")`);
    }
    return parsed.toISOString();
  }
  return normalizeMeeshoDateToIso(trimmed, mode);
}

export function previewSettlementCsvImport(params: {
  parsedCsv: ParsedCsvDocument;
  config: SettlementProfileConfig;
  existingTransactionsByExtId?: ReadonlyMap<string, ExistingFinancialTxSnapshot>;
}): SettlementPreviewResult {
  const { parsedCsv, config, existingTransactionsByExtId } = params;
  validateSettlementProfileConfig(config);

  const cm = config.columnMapping;
  const headerSet = new Set(parsedCsv.headers);
  const neededCols = [
    cm.externalSettlementId,
    cm.settlementDate,
    cm.periodStart,
    cm.periodEnd,
    cm.externalTransactionId,
    cm.externalOrderId,
    cm.externalRefundId,
    cm.transactionType,
    cm.amount,
    cm.currency,
    cm.occurredAt,
    cm.status,
    config.signConvention.mode === "DEBIT_CREDIT_COLUMNS" ? config.signConvention.creditColumn : null,
    config.signConvention.mode === "DEBIT_CREDIT_COLUMNS" ? config.signConvention.debitColumn : null,
  ].filter((c): c is string => Boolean(c && c.trim()));

  for (const col of neededCols) {
    if (!headerSet.has(col.trim())) {
      throw new CsvParseError(
        `Required mapped column "${col}" is missing from CSV headers.`,
        "MISSING_MAPPED_COLUMN"
      );
    }
  }

  const normalizedTypeLookup = new Map<string, CanonicalFinancialTxType>();
  for (const [k, v] of Object.entries(config.transactionTypeMapping)) {
    normalizedTypeLookup.set(k.trim().toLowerCase(), v);
  }

  const validRows: NormalizedSettlementRow[] = [];
  const exactDuplicates: NormalizedSettlementRow[] = [];
  const conflicts: SettlementPreviewResult["conflicts"] = [];
  const errors: SettlementImportRowError[] = [];
  const seenInFileByExtId = new Map<string, ExistingFinancialTxSnapshot>();

  for (const row of parsedCsv.rows) {
    const getCell = (col?: string | null): string =>
      col && col.trim() ? (row.values[col.trim()] ?? "").trim() : "";

    const extSettlementId = getCell(cm.externalSettlementId);
    const extTxId = getCell(cm.externalTransactionId) || null;
    const extOrderId = getCell(cm.externalOrderId) || null;
    const extRefundId = getCell(cm.externalRefundId) || null;

    const pushErr = (code: string, message: string) => {
      errors.push({
        rowNumber: row.rowNumber,
        externalSettlementId: extSettlementId || null,
        externalTransactionId: extTxId,
        externalOrderId: extOrderId,
        code,
        message,
      });
    };

    try {
      if (!extSettlementId || !EXT_ID_RE.test(extSettlementId)) {
        pushErr("INVALID_SETTLEMENT_ID", "externalSettlementId is required and must be 1–128 safe characters.");
        continue;
      }
      if (config.requiredFields.requireExternalTransactionId && !extTxId) {
        pushErr("MISSING_EXTERNAL_TRANSACTION_ID", "externalTransactionId is required by profile.");
        continue;
      }
      if (extTxId && !EXT_ID_RE.test(extTxId)) {
        pushErr("INVALID_EXTERNAL_TRANSACTION_ID", "externalTransactionId contains invalid characters or exceeds 128 chars.");
        continue;
      }

      const rawCurrency = cm.currency ? getCell(cm.currency) : SETTLEMENT_SUPPORTED_CURRENCY;
      if ((rawCurrency || "").toUpperCase() !== SETTLEMENT_SUPPORTED_CURRENCY) {
        pushErr("UNSUPPORTED_CURRENCY", `Unsupported currency "${rawCurrency}"; Phase 3.6 supports INR only.`);
        continue;
      }

      const rawType = getCell(cm.transactionType);
      const canonicalType = normalizedTypeLookup.get(rawType.toLowerCase());
      if (!canonicalType) {
        pushErr("UNSUPPORTED_TRANSACTION_TYPE", `Unmapped transaction type "${rawType}".`);
        continue;
      }

      if (
        config.requiredFields.requireExternalOrderIdForOrderTypes &&
        (canonicalType === "ORDER_SALE" || canonicalType === "REFUND_DEDUCTION") &&
        !extOrderId
      ) {
        pushErr("MISSING_EXTERNAL_ORDER_ID", `externalOrderId is required for ${canonicalType}.`);
        continue;
      }

      const settlementDateIso = parseDateIso(
        getCell(cm.settlementDate),
        config.requiredFields.dateFormatMode,
        "settlementDate"
      );
      const periodStartIso = cm.periodStart
        ? parseDateIso(getCell(cm.periodStart), config.requiredFields.dateFormatMode, "periodStart")
        : settlementDateIso;
      const periodEndIso = cm.periodEnd
        ? parseDateIso(getCell(cm.periodEnd), config.requiredFields.dateFormatMode, "periodEnd")
        : settlementDateIso;
      const occurredAtIso = parseDateIso(
        getCell(cm.occurredAt),
        config.requiredFields.dateFormatMode,
        "occurredAt"
      );

      let amountPaise = 0;
      if (config.signConvention.mode === "DEBIT_CREDIT_COLUMNS") {
        const creditRaw = getCell(config.signConvention.creditColumn);
        const debitRaw = getCell(config.signConvention.debitColumn);
        const creditPaise = creditRaw ? parseSignedInrToPaise(creditRaw, "creditColumn") : 0;
        const debitPaise = debitRaw ? parseSignedInrToPaise(debitRaw, "debitColumn") : 0;
        if (creditPaise < 0 || debitPaise < 0) {
          pushErr("INVALID_DEBIT_CREDIT_VALUE", "creditColumn and debitColumn must be non-negative.");
          continue;
        }
        if (creditPaise > 0 && debitPaise > 0) {
          pushErr("AMBIGUOUS_DEBIT_CREDIT_ROW", "Both creditColumn and debitColumn cannot be positive on the same row.");
          continue;
        }
        amountPaise = creditPaise > 0 ? creditPaise : -debitPaise;
      } else if (config.signConvention.mode === "TYPE_DRIVEN_ABSOLUTE") {
        const rawAmt = parseSignedInrToPaise(getCell(cm.amount), "amount");
        const absPaise = Math.abs(rawAmt);
        amountPaise = POSITIVE_TX_SET.has(canonicalType) ? absPaise : -absPaise;
      } else {
        amountPaise = parseSignedInrToPaise(getCell(cm.amount), "amount");
      }

      if (amountPaise === 0) {
        pushErr("ZERO_AMOUNT_NOT_ALLOWED", "Zero-amount financial transactions are prohibited.");
        continue;
      }
      if (POSITIVE_TX_SET.has(canonicalType) && amountPaise <= 0) {
        pushErr("INVALID_TRANSACTION_SIGN", `${canonicalType} requires a positive amount (> 0).`);
        continue;
      }
      if (NEGATIVE_TX_SET.has(canonicalType) && amountPaise >= 0) {
        pushErr("INVALID_TRANSACTION_SIGN", `${canonicalType} requires a negative amount (< 0).`);
        continue;
      }

      const rawStatus = cm.status ? getCell(cm.status).toUpperCase() : "POSTED";
      const status: "POSTED" | "SETTLED" = rawStatus === "SETTLED" ? "SETTLED" : "POSTED";
      if (cm.status && rawStatus !== "" && rawStatus !== "POSTED" && rawStatus !== "SETTLED") {
        pushErr("INVALID_TRANSACTION_STATUS", `Unsupported status "${rawStatus}"; expected POSTED or SETTLED.`);
        continue;
      }

      const normalizedRow: NormalizedSettlementRow = {
        rowNumber: row.rowNumber,
        externalSettlementId: extSettlementId,
        settlementDateIso,
        periodStartIso,
        periodEndIso,
        externalTransactionId: extTxId,
        externalOrderId: extOrderId,
        externalRefundId: extRefundId,
        transactionType: canonicalType,
        status,
        amountPaise,
        amountDecimal: formatPaiseToInrString(amountPaise),
        currency: SETTLEMENT_SUPPORTED_CURRENCY,
        occurredAtIso,
        rawRowJson: { ...row.values },
      };

      if (extTxId) {
        const existing =
          existingTransactionsByExtId?.get(extTxId) ?? seenInFileByExtId.get(extTxId);
        if (existing) {
          const isEquivalent =
            existing.transactionType === normalizedRow.transactionType &&
            existing.amountPaise === normalizedRow.amountPaise &&
            (existing.externalOrderId ?? null) === (normalizedRow.externalOrderId ?? null);
          if (isEquivalent) {
            exactDuplicates.push(normalizedRow);
          } else {
            conflicts.push({
              row: normalizedRow,
              existing,
              reason: `Changed payload for existing externalTransactionId "${extTxId}" (existing: ${existing.transactionType} ${formatPaiseToInrString(existing.amountPaise)}; incoming: ${normalizedRow.transactionType} ${normalizedRow.amountDecimal})`,
            });
          }
          continue;
        }
        seenInFileByExtId.set(extTxId, {
          id: `in-file-row-${row.rowNumber}`,
          externalTransactionId: extTxId,
          transactionType: normalizedRow.transactionType,
          amountPaise: normalizedRow.amountPaise,
          externalOrderId: normalizedRow.externalOrderId,
        });
      }

      validRows.push(normalizedRow);
    } catch (err) {
      pushErr("ROW_PARSE_ERROR", err instanceof Error ? err.message : "Invalid settlement row");
    }
  }

  const batchMap = new Map<string, SettlementBatchPreviewSummary>();
  let grossCreditsPaise = 0;
  let totalDeductionsPaise = 0;

  for (const r of validRows) {
    let b = batchMap.get(r.externalSettlementId);
    if (!b) {
      b = {
        externalSettlementId: r.externalSettlementId,
        grossCreditsPaise: 0,
        totalDeductionsPaise: 0,
        expectedPayablePaise: 0,
        newRowCount: 0,
        exactDuplicateCount: 0,
        conflictCount: 0,
      };
      batchMap.set(r.externalSettlementId, b);
    }
    b.newRowCount += 1;
    if (r.amountPaise > 0) {
      b.grossCreditsPaise += r.amountPaise;
      grossCreditsPaise += r.amountPaise;
    } else {
      b.totalDeductionsPaise += r.amountPaise;
      totalDeductionsPaise += r.amountPaise;
    }
    b.expectedPayablePaise = b.grossCreditsPaise + b.totalDeductionsPaise;
  }

  for (const d of exactDuplicates) {
    const b = batchMap.get(d.externalSettlementId);
    if (b) b.exactDuplicateCount += 1;
  }
  for (const c of conflicts) {
    const b = batchMap.get(c.row.externalSettlementId);
    if (b) b.conflictCount += 1;
  }

  return {
    summary: {
      totalRows: parsedCsv.rows.length,
      validNewCount: validRows.length,
      exactDuplicateCount: exactDuplicates.length,
      conflictCount: conflicts.length,
      errorCount: errors.length,
      grossCreditsPaise,
      totalDeductionsPaise,
      expectedPayablePaise: grossCreditsPaise + totalDeductionsPaise,
    },
    batches: Array.from(batchMap.values()),
    validRows,
    exactDuplicates,
    conflicts,
    errors,
  };
}

export function buildSettlementErrorCsv(
  errors: readonly SettlementImportRowError[]
): string | null {
  if (errors.length === 0) return null;
  return buildFormulaSafeCsv(
    ["rowNumber", "externalSettlementId", "externalTransactionId", "externalOrderId", "code", "message"],
    errors.map((e) => [
      e.rowNumber,
      e.externalSettlementId ?? "",
      e.externalTransactionId ?? "",
      e.externalOrderId ?? "",
      e.code,
      e.message,
    ])
  );
}
