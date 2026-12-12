"use client";

import { cn } from "@/lib/utils";
import {
  AlertCircle,
  AlertTriangle,
  Ban,
  CheckCircle2,
  Clock,
  FileText,
  RotateCcw,
  Send,
  ShieldAlert,
  Sparkles,
  Truck,
  XCircle,
  type LucideIcon,
} from "lucide-react";

export type StatusType =
  | "PENDING"
  | "CONFIRMED"
  | "PROCESSING"
  | "PACKED"
  | "SHIPPED"
  | "IN_TRANSIT"
  | "DELIVERED"
  | "CANCELLED"
  | "RTO"
  | "RETURNED"
  | "IN_STOCK"
  | "LOW_STOCK"
  | "OUT_OF_STOCK"
  | "CONNECTED"
  | "DISCONNECTED"
  | "SYNCING"
  | "ERROR"
  | "ACTIVE"
  | "SUSPENDED"
  | "DRAFT"
  | "ARCHIVED"
  | "COMPLETED"
  | "FAILED"
  | "SUCCESS"
  | "THROTTLED"
  | "QUEUED"
  | "RUNNING"
  | "PARTIALLY_PACKED"
  | "READY_TO_DISPATCH"
  | "PARTIALLY_DISPATCHED"
  | "DISPATCHED"
  | "PARTIALLY_HANDED_OVER"
  | "DELIVERY_FAILED_AWAITING_RETRY"
  | "PARTIALLY_DELIVERED"
  | "RTO_IN_PROGRESS"
  | "RTO_DELIVERED"
  | "MIXED_DELIVERED_AND_RTO"
  | "PENDING_HANDOVER"
  | "HANDED_OVER"
  | "RETURNED_TO_SELLER"
  | "OPEN"
  | "PARTIALLY_RESOLVED"
  | "RESOLVED"
  | "IGNORED"
  | "UNRESOLVED_NO_DEDUP"
  | "NOT_APPLICABLE"
  | "UNVERIFIED"
  | "PARTIALLY_COLLECTED"
  | "COLLECTED"
  | string;

export interface StatusBadgeProps {
  status: StatusType | string;
  label?: string;
  variant?: "default" | "success" | "warning" | "destructive" | "info" | string;
  size?: "sm" | "md";
  className?: string;
}

interface BadgeConfig {
  icon: LucideIcon;
  bg: string;
  defaultLabel: string;
}

const STATUS_CONFIG: Record<string, BadgeConfig> = {
  // Success / Active / Confirmed
  ACTIVE: { icon: CheckCircle2, bg: "bg-emerald-50 text-emerald-700 border-emerald-200", defaultLabel: "Active" },
  SUCCESS: { icon: CheckCircle2, bg: "bg-emerald-50 text-emerald-700 border-emerald-200", defaultLabel: "Success" },
  CONNECTED: { icon: CheckCircle2, bg: "bg-emerald-50 text-emerald-700 border-emerald-200", defaultLabel: "Connected" },
  DELIVERED: { icon: CheckCircle2, bg: "bg-emerald-50 text-emerald-700 border-emerald-200", defaultLabel: "Delivered" },
  COMPLETED: { icon: CheckCircle2, bg: "bg-emerald-50 text-emerald-700 border-emerald-200", defaultLabel: "Completed" },
  CONFIRMED: { icon: CheckCircle2, bg: "bg-emerald-50 text-emerald-700 border-emerald-200", defaultLabel: "Confirmed" },
  IN_STOCK: { icon: CheckCircle2, bg: "bg-emerald-50 text-emerald-700 border-emerald-200", defaultLabel: "In Stock" },
  RESOLVED: { icon: CheckCircle2, bg: "bg-emerald-50 text-emerald-700 border-emerald-200", defaultLabel: "Resolved" },
  COLLECTED: { icon: CheckCircle2, bg: "bg-emerald-50 text-emerald-700 border-emerald-200", defaultLabel: "Collected" },
  HANDED_OVER: { icon: CheckCircle2, bg: "bg-emerald-50 text-emerald-700 border-emerald-200", defaultLabel: "Handed Over" },

  // Info / In-Flight / Shipping
  SHIPPED: { icon: Truck, bg: "bg-blue-50 text-blue-700 border-blue-200", defaultLabel: "Shipped" },
  IN_TRANSIT: { icon: Truck, bg: "bg-blue-50 text-blue-700 border-blue-200", defaultLabel: "In Transit" },
  DISPATCHED: { icon: Truck, bg: "bg-blue-50 text-blue-700 border-blue-200", defaultLabel: "Dispatched" },
  PARTIALLY_DISPATCHED: { icon: Truck, bg: "bg-blue-50 text-blue-700 border-blue-200", defaultLabel: "Partially Dispatched" },
  PARTIALLY_HANDED_OVER: { icon: Truck, bg: "bg-blue-50 text-blue-700 border-blue-200", defaultLabel: "Partially Handed Over" },
  PARTIALLY_DELIVERED: { icon: Truck, bg: "bg-emerald-50 text-emerald-700 border-emerald-200", defaultLabel: "Partially Delivered" },
  PROCESSING: { icon: Clock, bg: "bg-blue-50 text-blue-700 border-blue-200", defaultLabel: "Processing" },
  PACKED: { icon: Sparkles, bg: "bg-teal-50 text-teal-700 border-teal-200", defaultLabel: "Packed" },
  PARTIALLY_PACKED: { icon: Sparkles, bg: "bg-teal-50 text-teal-700 border-teal-200", defaultLabel: "Partially Packed" },
  READY_TO_DISPATCH: { icon: Send, bg: "bg-indigo-50 text-indigo-700 border-indigo-200", defaultLabel: "Ready to Dispatch" },
  RUNNING: { icon: Clock, bg: "bg-blue-50 text-blue-700 border-blue-200", defaultLabel: "Running" },
  SYNCING: { icon: Send, bg: "bg-blue-50 text-blue-700 border-blue-200", defaultLabel: "Syncing" },

  // Pending / Warnings
  PENDING: { icon: Clock, bg: "bg-indigo-50 text-indigo-700 border-indigo-200", defaultLabel: "Pending" },
  PENDING_HANDOVER: { icon: Clock, bg: "bg-indigo-50 text-indigo-700 border-indigo-200", defaultLabel: "Pending Handover" },
  QUEUED: { icon: Clock, bg: "bg-indigo-50 text-indigo-700 border-indigo-200", defaultLabel: "Queued" },
  TRIAL: { icon: Clock, bg: "bg-indigo-50 text-indigo-700 border-indigo-200", defaultLabel: "Trial" },
  LOW_STOCK: { icon: AlertTriangle, bg: "bg-amber-50 text-amber-700 border-amber-200", defaultLabel: "Low Stock" },
  OPEN: { icon: AlertCircle, bg: "bg-amber-50 text-amber-700 border-amber-200", defaultLabel: "Open" },
  PARTIALLY_RESOLVED: { icon: AlertCircle, bg: "bg-amber-50 text-amber-700 border-amber-200", defaultLabel: "Partially Resolved" },
  PARTIALLY_COLLECTED: { icon: AlertCircle, bg: "bg-amber-50 text-amber-700 border-amber-200", defaultLabel: "Partially Collected" },
  UNVERIFIED: { icon: AlertCircle, bg: "bg-amber-50 text-amber-700 border-amber-200", defaultLabel: "Unverified" },
  THROTTLED: { icon: AlertCircle, bg: "bg-amber-50 text-amber-700 border-amber-200", defaultLabel: "Throttled" },
  SUSPENDED: { icon: AlertTriangle, bg: "bg-amber-50 text-amber-700 border-amber-200", defaultLabel: "Suspended" },
  DELIVERY_FAILED_AWAITING_RETRY: { icon: AlertTriangle, bg: "bg-amber-50 text-amber-700 border-amber-200", defaultLabel: "Awaiting Retry" },
  MIXED_DELIVERED_AND_RTO: { icon: AlertTriangle, bg: "bg-amber-50 text-amber-700 border-amber-200", defaultLabel: "Mixed Delivered & RTO" },
  UNRESOLVED_NO_DEDUP: { icon: AlertTriangle, bg: "bg-amber-50 text-amber-700 border-amber-200", defaultLabel: "Unresolved" },
  OVERDUE: { icon: AlertCircle, bg: "bg-amber-50 text-amber-700 border-amber-200", defaultLabel: "Overdue" },

  // Destructive / Returns / Errors
  CANCELLED: { icon: XCircle, bg: "bg-rose-50 text-rose-700 border-rose-200", defaultLabel: "Cancelled" },
  FAILED: { icon: ShieldAlert, bg: "bg-rose-50 text-rose-700 border-rose-200", defaultLabel: "Failed" },
  ERROR: { icon: ShieldAlert, bg: "bg-rose-50 text-rose-700 border-rose-200", defaultLabel: "Error" },
  DISCONNECTED: { icon: Ban, bg: "bg-rose-50 text-rose-700 border-rose-200", defaultLabel: "Disconnected" },
  OUT_OF_STOCK: { icon: XCircle, bg: "bg-rose-50 text-rose-700 border-rose-200", defaultLabel: "Out of Stock" },
  RTO: { icon: RotateCcw, bg: "bg-rose-50 text-rose-700 border-rose-200", defaultLabel: "RTO" },
  RTO_IN_PROGRESS: { icon: RotateCcw, bg: "bg-amber-50 text-amber-700 border-amber-200", defaultLabel: "RTO In Progress" },
  RTO_DELIVERED: { icon: RotateCcw, bg: "bg-purple-50 text-purple-700 border-purple-200", defaultLabel: "RTO Delivered" },
  RETURNED: { icon: RotateCcw, bg: "bg-purple-50 text-purple-700 border-purple-200", defaultLabel: "Returned" },
  RETURNED_TO_SELLER: { icon: RotateCcw, bg: "bg-purple-50 text-purple-700 border-purple-200", defaultLabel: "Returned to Seller" },
  REFUNDED: { icon: RotateCcw, bg: "bg-purple-50 text-purple-700 border-purple-200", defaultLabel: "Refunded" },

  // Default / Draft
  DRAFT: { icon: FileText, bg: "bg-slate-100 text-slate-600 border-slate-200", defaultLabel: "Draft" },
  INACTIVE: { icon: FileText, bg: "bg-slate-100 text-slate-600 border-slate-200", defaultLabel: "Inactive" },
  ARCHIVED: { icon: Ban, bg: "bg-slate-100 text-slate-600 border-slate-200", defaultLabel: "Archived" },
  IGNORED: { icon: FileText, bg: "bg-slate-100 text-slate-600 border-slate-200", defaultLabel: "Ignored" },
  NOT_APPLICABLE: { icon: FileText, bg: "bg-slate-100 text-slate-600 border-slate-200", defaultLabel: "N/A" },
};

const VARIANT_CONFIG: Record<string, { icon: LucideIcon; bg: string }> = {
  success: { icon: CheckCircle2, bg: "bg-emerald-50 text-emerald-700 border-emerald-200" },
  info: { icon: Send, bg: "bg-blue-50 text-blue-700 border-blue-200" },
  warning: { icon: AlertTriangle, bg: "bg-amber-50 text-amber-700 border-amber-200" },
  destructive: { icon: XCircle, bg: "bg-rose-50 text-rose-700 border-rose-200" },
  default: { icon: FileText, bg: "bg-slate-100 text-slate-600 border-slate-200" },
};

export function StatusBadge({
  status,
  label,
  variant,
  size = "sm",
  className = "",
}: StatusBadgeProps) {
  const norm = (status || "").toUpperCase().replace(/\s+/g, "_");

  const resolved = STATUS_CONFIG[norm] || {
    icon: FileText,
    bg: "bg-slate-100 text-slate-600 border-slate-200",
    defaultLabel: norm ? norm.replace(/_/g, " ") : "Unknown",
  };

  const finalIcon = variant && VARIANT_CONFIG[variant] ? VARIANT_CONFIG[variant].icon : resolved.icon;
  const finalBg = variant && VARIANT_CONFIG[variant] ? VARIANT_CONFIG[variant].bg : resolved.bg;
  const displayLabel = label || resolved.defaultLabel;
  const padding = size === "md" ? "px-3 py-1 text-xs" : "px-2.5 py-0.5 text-[11px]";
  const IconComponent = finalIcon;

  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full font-bold border tracking-wide select-none shadow-none whitespace-nowrap",
        padding,
        finalBg,
        className
      )}
    >
      <IconComponent className="h-3 w-3 shrink-0 stroke-[2]" />
      <span>{displayLabel}</span>
    </span>
  );
}
