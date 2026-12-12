import type { StatusType } from "@/components/shared/StatusBadge";

export function formatInr(value: string | number | { toString(): string } | null | undefined): string {
  const num = Number(value?.toString() ?? "0");
  if (!Number.isFinite(num)) return "₹0.00";
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(num);
}

export function formatIstDateTime(value: string | Date | null | undefined): string {
  if (!value) return "—";
  const d = typeof value === "string" ? new Date(value) : value;
  if (Number.isNaN(d.getTime())) return "—";
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(d);
}

export function toBadgeStatus(status: string): StatusType {
  switch (status) {
    case "COMPLETED":
    case "DELIVERED":
    case "RECEIVED":
    case "QC_COMPLETED":
    case "CLOSED":
    case "RESTOCK":
    case "FULLY_RECOVERED":
      return "COMPLETED";
    case "APPROVED":
    case "ACTIVE":
    case "PARTIALLY_RECOVERED":
      return "ACTIVE";
    case "IN_TRANSIT":
    case "PICKUP_PENDING":
    case "QC_IN_PROGRESS":
    case "INITIATED":
      return "IN_TRANSIT";
    case "FAILED":
    case "LOST":
    case "SCRAP":
    case "DAMAGED":
    case "CLAIM_REJECTED":
    case "DISPUTED":
      return "FAILED";
    case "CANCELLED":
    case "REJECTED":
    case "REVERSED":
    case "CLOSED_UNRECEIVED":
      return "CANCELLED";
    default:
      return "PENDING";
  }
}

export function serializeDecimal(value: { toString(): string } | string | number | null | undefined): string {
  return value === null || value === undefined ? "0.00" : value.toString();
}

export function serializeDate(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  return typeof value === "string" ? value : value.toISOString();
}
