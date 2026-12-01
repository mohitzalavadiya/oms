import React from "react";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { ArrowRight, CheckCircle2, Store } from "lucide-react";
import { cn } from "@/lib/utils";

export interface CapabilityItem {
  title: string;
  description?: string;
}

interface ActionConfig {
  label: string;
  href: string;
}

interface ModulePlaceholderStateProps {
  icon: React.ComponentType<{ className?: string }>;
  title: string;
  description: string;
  phaseBadge?: string;
  badgeText?: string;
  capabilitiesTitle?: string;
  capabilities?: (CapabilityItem | string)[];
  features?: (CapabilityItem | string)[];
  primaryAction?: ActionConfig;
  actionLabel?: string;
  actionHref?: string;
  secondaryAction?: ActionConfig;
  secondaryActionLabel?: string;
  secondaryActionHref?: string;
  className?: string;
}

export function ModulePlaceholderState({
  icon: Icon,
  title,
  description,
  phaseBadge,
  badgeText,
  capabilitiesTitle = "Module Capabilities in Active Rollout",
  capabilities,
  features,
  primaryAction,
  actionLabel,
  actionHref,
  secondaryAction,
  secondaryActionLabel,
  secondaryActionHref,
  className,
}: ModulePlaceholderStateProps) {
  const displayBadge = badgeText || phaseBadge || "Phase Foundation Active";

  // Normalize capabilities list
  const rawList = capabilities || features || [];
  const normalizedList: CapabilityItem[] = rawList.map((item) => {
    if (typeof item === "string") {
      return { title: item, description: "" };
    }
    return item;
  });

  // Normalize primary action
  const resolvedPrimaryAction: ActionConfig | undefined = primaryAction || (
    actionLabel && actionHref ? { label: actionLabel, href: actionHref } : {
      label: "Configure Marketplace Connections",
      href: "/integrations",
    }
  );

  // Normalize secondary action
  const resolvedSecondaryAction: ActionConfig | undefined = secondaryAction || (
    secondaryActionLabel && secondaryActionHref ? { label: secondaryActionLabel, href: secondaryActionHref } : undefined
  );

  return (
    <div className={cn("rounded-2xl border border-slate-200/80 bg-white p-5 sm:p-6 shadow-xs space-y-5", className)}>
      {/* Header Section */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-slate-100">
        <div className="flex items-start gap-3">
          <div className="size-10 rounded-xl bg-indigo-50 border border-indigo-100/80 text-indigo-600 flex items-center justify-center shrink-0">
            <Icon className="size-5" />
          </div>
          <div className="space-y-0.5">
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="text-sm font-bold text-slate-900">{title}</h3>
              <Badge
                variant="outline"
                className="text-[10px] px-2 py-0.5 border-indigo-200/80 bg-indigo-50/80 text-indigo-700 font-semibold rounded-full shadow-none"
              >
                {displayBadge}
              </Badge>
            </div>
            <p className="text-xs text-slate-500 leading-normal max-w-2xl">
              {description}
            </p>
          </div>
        </div>

        {/* Action Buttons */}
        <div className="flex items-center gap-2 shrink-0 flex-wrap">
          {resolvedSecondaryAction && (
            <Link
              href={resolvedSecondaryAction.href}
              className={cn(
                buttonVariants({ variant: "outline", size: "sm" }),
                "rounded-xl h-9 text-xs border-slate-200 bg-white hover:bg-slate-50 text-slate-700 shadow-2xs font-semibold cursor-pointer"
              )}
            >
              {resolvedSecondaryAction.label}
            </Link>
          )}
          {resolvedPrimaryAction && (
            <Link
              href={resolvedPrimaryAction.href}
              className={cn(
                buttonVariants({ size: "sm" }),
                "bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl h-9 text-xs font-semibold gap-1.5 shadow-xs cursor-pointer"
              )}
            >
              <Store className="size-3.5" />
              <span>{resolvedPrimaryAction.label}</span>
              <ArrowRight className="size-3 ml-0.5" />
            </Link>
          )}
        </div>
      </div>

      {/* Capabilities Grid */}
      {normalizedList.length > 0 && (
        <div className="space-y-2.5">
          <h4 className="text-xs font-semibold text-slate-900 uppercase tracking-wider">
            {capabilitiesTitle}
          </h4>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            {normalizedList.map((cap, idx) => (
              <div
                key={idx}
                className="flex items-start gap-2.5 p-3 rounded-xl bg-slate-50/50 border border-slate-100"
              >
                <CheckCircle2 className="size-4 text-emerald-600 shrink-0 mt-0.5" />
                <div className="space-y-0.5">
                  <span className="text-xs font-semibold text-slate-900 block">
                    {cap.title}
                  </span>
                  {cap.description && (
                    <p className="text-[11px] text-slate-500 leading-normal">
                      {cap.description}
                    </p>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
