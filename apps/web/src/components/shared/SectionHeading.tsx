import React from "react";
import { cn } from "@/lib/utils";

interface SectionHeadingProps extends React.HTMLAttributes<HTMLDivElement> {
  title: string;
  subtitle?: string;
  actions?: React.ReactNode;
}

export function SectionHeading({
  title,
  subtitle,
  actions,
  className,
  ...props
}: SectionHeadingProps) {
  return (
    <div
      className={cn("flex flex-wrap items-center justify-between gap-3 mb-4", className)}
      {...props}
    >
      <div>
        <h2 className="text-lg font-semibold tracking-tight text-foreground">{title}</h2>
        {subtitle && (
          <p className="text-xs text-muted-foreground mt-0.5">{subtitle}</p>
        )}
      </div>
      {actions && <div className="flex items-center gap-2">{actions}</div>}
    </div>
  );
}
