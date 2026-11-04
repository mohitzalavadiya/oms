import React from "react";
import { cn } from "@/lib/utils";
import { Inbox } from "lucide-react";

interface EmptyStateProps extends React.HTMLAttributes<HTMLDivElement> {
  icon?: React.ReactNode;
  title: string;
  description: string;
  action?: React.ReactNode;
}

export function EmptyState({
  icon = <Inbox className="size-10 text-muted-foreground stroke-1" />,
  title,
  description,
  action,
  className,
  ...props
}: EmptyStateProps) {
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center rounded-2xl border border-dashed border-border/80 bg-card/60 p-8 text-center sm:p-12",
        className
      )}
      {...props}
    >
      <div className="flex size-12 items-center justify-center rounded-2xl bg-blue-50 border border-blue-200/50 text-primary mb-3.5 dark:bg-blue-950/40 dark:border-blue-900/40">
        {icon}
      </div>
      <h3 className="text-sm font-bold text-foreground tracking-tight">{title}</h3>
      <p className="mt-1 max-w-sm text-xs text-muted-foreground leading-relaxed">
        {description}
      </p>
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}
