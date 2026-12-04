import { MEESHO_MANUAL_IMPORT_LIMITS } from "./constants";

export class CsvParseError extends Error {
  readonly code: string;

  constructor(message: string, code = "INVALID_CSV") {
    super(message);
    this.name = "CsvParseError";
    this.code = code;
  }
}

export interface ParsedCsvDocument {
  headers: string[];
  rows: Array<{
    rowNumber: number;
    values: Record<string, string>;
  }>;
}

const FORMULA_INJECTION_PREFIX_RE = /^[=+\-@\t\r]/;
const CONTROL_CHAR_EXCEPT_NEWLINE_TAB_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/;

/**
 * Neutralizes spreadsheet formula injection in exported CSV cells.
 * Any string beginning with `=`, `+`, `-`, `@`, `\t`, or `\r` (or leading spaces before `=+-@`)
 * is prefixed with `'`.
 */
export function sanitizeCsvCell(value: unknown): string {
  if (value === null || value === undefined) {
    return "";
  }
  const str = String(value);
  if (
    FORMULA_INJECTION_PREFIX_RE.test(str) ||
    /^\s+[=+\-@]/.test(str)
  ) {
    return `'${str}`;
  }
  return str;
}

function encodeCsvField(raw: string): string {
  const safe = sanitizeCsvCell(raw);
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replaceAll('"', '""')}"`;
  }
  return safe;
}

export function buildFormulaSafeCsv(
  headers: readonly string[],
  rows: readonly (readonly unknown[])[]
): string {
  const lines: string[] = [
    headers.map((h) => encodeCsvField(String(h))).join(","),
  ];
  for (const row of rows) {
    lines.push(
      row.map((cell) => encodeCsvField(sanitizeCsvCell(cell))).join(",")
    );
  }
  return lines.join("\r\n");
}

/**
 * Strict, bounded RFC-4180 CSV parser for Meesho manual file imports.
 * Enforces UTF-8 decoding (with optional BOM strip), NUL/control-char rejection,
 * 5 MB byte cap, 100 column cap, 5,000 data row cap, and unique non-empty headers.
 */
export function parseMeeshoCsv(bytes: Uint8Array): ParsedCsvDocument {
  if (!(bytes instanceof Uint8Array)) {
    throw new CsvParseError("Uploaded file bytes are required.", "INVALID_CSV");
  }
  if (bytes.byteLength === 0) {
    throw new CsvParseError("Uploaded CSV file is empty.", "EMPTY_CSV");
  }
  if (bytes.byteLength > MEESHO_MANUAL_IMPORT_LIMITS.MAX_FILE_BYTES) {
    throw new CsvParseError(
      `CSV file exceeds maximum size of ${MEESHO_MANUAL_IMPORT_LIMITS.MAX_FILE_BYTES} bytes (5 MB).`,
      "FILE_TOO_LARGE"
    );
  }

  for (let i = 0; i < bytes.byteLength; i++) {
    if (bytes[i] === 0) {
      throw new CsvParseError(
        "CSV file contains invalid NUL bytes or binary content.",
        "INVALID_CSV_ENCODING"
      );
    }
  }

  let text: string;
  try {
    const decoder = new TextDecoder("utf-8", { fatal: true });
    text = decoder.decode(bytes);
  } catch {
    throw new CsvParseError(
      "CSV file must be valid UTF-8 encoded text.",
      "INVALID_CSV_ENCODING"
    );
  }

  if (text.startsWith("\uFEFF")) {
    text = text.slice(1);
  }

  if (CONTROL_CHAR_EXCEPT_NEWLINE_TAB_RE.test(text)) {
    throw new CsvParseError(
      "CSV file contains unsupported control characters.",
      "INVALID_CSV_CHARACTERS"
    );
  }

  // Normalize CRLF and bare CR to LF while respecting quoted fields
  const records: string[][] = [];
  let currentField = "";
  let currentRow: string[] = [];
  let inQuotes = false;
  let fieldStarted = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;

    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          currentField += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        currentField += ch;
      }
      continue;
    }

    if (ch === '"') {
      if (fieldStarted) {
        throw new CsvParseError(
          `Malformed CSV quote at record ${records.length + 1}.`,
          "MALFORMED_CSV_QUOTES"
        );
      }
      inQuotes = true;
      fieldStarted = true;
      continue;
    }

    if (ch === ",") {
      currentRow.push(currentField);
      if (currentRow.length > MEESHO_MANUAL_IMPORT_LIMITS.MAX_COLUMNS) {
        throw new CsvParseError(
          `CSV exceeds maximum column limit of ${MEESHO_MANUAL_IMPORT_LIMITS.MAX_COLUMNS}.`,
          "TOO_MANY_COLUMNS"
        );
      }
      currentField = "";
      fieldStarted = false;
      continue;
    }

    if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text[i + 1] === "\n") {
        i += 1;
      }
      currentRow.push(currentField);
      if (currentRow.length > MEESHO_MANUAL_IMPORT_LIMITS.MAX_COLUMNS) {
        throw new CsvParseError(
          `CSV exceeds maximum column limit of ${MEESHO_MANUAL_IMPORT_LIMITS.MAX_COLUMNS}.`,
          "TOO_MANY_COLUMNS"
        );
      }
      // Skip completely empty trailing newline record
      const isBlankSingleCell =
        currentRow.length === 1 && currentRow[0]!.trim() === "" && i === text.length - 1;
      if (!isBlankSingleCell) {
        records.push(currentRow);
        if (records.length - 1 > MEESHO_MANUAL_IMPORT_LIMITS.MAX_DATA_ROWS) {
          throw new CsvParseError(
            `CSV exceeds maximum of ${MEESHO_MANUAL_IMPORT_LIMITS.MAX_DATA_ROWS} data rows.`,
            "TOO_MANY_ROWS"
          );
        }
      }
      currentRow = [];
      currentField = "";
      fieldStarted = false;
      continue;
    }

    currentField += ch;
    fieldStarted = true;
  }

  if (inQuotes) {
    throw new CsvParseError(
      "Malformed CSV: unterminated quoted field at end of file.",
      "MALFORMED_CSV_QUOTES"
    );
  }

  if (fieldStarted || currentRow.length > 0) {
    currentRow.push(currentField);
    if (currentRow.length > MEESHO_MANUAL_IMPORT_LIMITS.MAX_COLUMNS) {
      throw new CsvParseError(
        `CSV exceeds maximum column limit of ${MEESHO_MANUAL_IMPORT_LIMITS.MAX_COLUMNS}.`,
        "TOO_MANY_COLUMNS"
      );
    }
    records.push(currentRow);
    if (records.length - 1 > MEESHO_MANUAL_IMPORT_LIMITS.MAX_DATA_ROWS) {
      throw new CsvParseError(
        `CSV exceeds maximum of ${MEESHO_MANUAL_IMPORT_LIMITS.MAX_DATA_ROWS} data rows.`,
        "TOO_MANY_ROWS"
      );
    }
  }

  if (records.length === 0) {
    throw new CsvParseError("CSV file has no header row.", "EMPTY_CSV");
  }

  const rawHeaders = records[0]!;
  if (rawHeaders.length === 0 || rawHeaders.every((h) => h.trim() === "")) {
    throw new CsvParseError("CSV header row is empty.", "INVALID_CSV_HEADERS");
  }

  const headers: string[] = [];
  const seenExact = new Set<string>();
  const seenNormalized = new Set<string>();
  for (let colIdx = 0; colIdx < rawHeaders.length; colIdx++) {
    const header = rawHeaders[colIdx]!.trim();
    if (header.length === 0) {
      throw new CsvParseError(
        `CSV header at column ${colIdx + 1} cannot be empty.`,
        "INVALID_CSV_HEADERS"
      );
    }
    const lower = header.toLowerCase();
    if (seenExact.has(header) || seenNormalized.has(lower)) {
      throw new CsvParseError(
        `Duplicate or ambiguous CSV header "${header}".`,
        "DUPLICATE_CSV_HEADERS"
      );
    }
    seenExact.add(header);
    seenNormalized.add(lower);
    headers.push(header);
  }

  const dataRecords = records.slice(1);
  if (dataRecords.length === 0) {
    throw new CsvParseError(
      "CSV file contains a header row but no data rows.",
      "NO_DATA_ROWS"
    );
  }

  const rows: ParsedCsvDocument["rows"] = [];
  for (let i = 0; i < dataRecords.length; i++) {
    const rowCells = dataRecords[i]!;
    const rowNumber = i + 2; // 1-based including header
    // Ignore completely blank lines between/at end of rows
    if (rowCells.length === 1 && rowCells[0]!.trim() === "") {
      continue;
    }
    if (rowCells.length !== headers.length) {
      throw new CsvParseError(
        `Row ${rowNumber} has ${rowCells.length} column(s), expected ${headers.length}.`,
        "MALFORMED_CSV_ROW_LENGTH"
      );
    }
    const values: Record<string, string> = {};
    for (let c = 0; c < headers.length; c++) {
      values[headers[c]!] = rowCells[c]!.trim();
    }
    rows.push({ rowNumber, values });
  }

  if (rows.length === 0) {
    throw new CsvParseError(
      "CSV file contains no non-empty data rows.",
      "NO_DATA_ROWS"
    );
  }

  return { headers, rows };
}
