import React from "react";
import { cn } from "@/lib/utils";
import { Card } from "@/components/ui/card";

interface StatCardProps extends React.HTMLAttributes<HTMLDivElement> {
  title: string;
  value: React.ReactNode;
  description?: string;
  icon?: React.ReactNode;
  badge?: React.ReactNode;
}

export function StatCard({
  title,
  value,
  description,
  icon,
  badge,
  className,
  ...props
}: StatCardProps) {
  return (
    <Card
      className={cn(
        "overflow-hidden rounded-2xl border border-border/80 bg-card p-5 shadow-2xs transition-all hover:-translate-y-0.5 hover:border-primary/40 hover:shadow-sm",
        className
      )}
      {...props}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">
          {title}
        </span>
        {icon && (
          <div className="flex size-8 shrink-0 items-center justify-center rounded-xl bg-blue-50 border border-blue-200/60 text-primary dark:bg-blue-950/40 dark:border-blue-900/60">
            {icon}
          </div>
        )}
      </div>
      <div className="mt-3 flex items-baseline gap-2">
        <span className="text-2xl font-bold tracking-tight text-foreground sm:text-3xl">
          {value}
        </span>
        {badge}
      </div>
      {description && (
        <p className="mt-1 text-xs text-muted-foreground leading-relaxed">
          {description}
        </p>
      )}
    </Card>
  );
}
