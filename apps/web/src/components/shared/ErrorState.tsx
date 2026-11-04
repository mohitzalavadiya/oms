import React from "react";
import { cn } from "@/lib/utils";
import { AlertCircle } from "lucide-react";
import { Button } from "@/components/ui/button";

interface ErrorStateProps extends React.HTMLAttributes<HTMLDivElement> {
  title?: string;
  message?: string;
  onRetry?: () => void;
  retryLabel?: string;
}

export function ErrorState({
  title = "Failed to load content",
  message = "An error occurred while communicating with the service. Please try again.",
  onRetry,
  retryLabel = "Try Again",
  className,
  ...props
}: ErrorStateProps) {
  return (
    <div
      role="alert"
      className={cn(
        "flex flex-col items-center justify-center rounded-2xl border border-destructive/20 bg-rose-50/60 p-8 text-center sm:p-12 dark:bg-rose-950/20",
        className
      )}
      {...props}
    >
      <div className="flex size-12 items-center justify-center rounded-2xl bg-rose-100 border border-rose-200 text-destructive mb-3.5 dark:bg-rose-900/40">
        <AlertCircle className="size-6" />
      </div>
      <h3 className="text-sm font-bold text-foreground tracking-tight">{title}</h3>
      <p className="mt-1 max-w-sm text-xs text-muted-foreground leading-relaxed">
        {message}
      </p>
      {onRetry && (
        <div className="mt-4">
          <Button variant="outline" size="sm" onClick={onRetry}>
            {retryLabel}
          </Button>
        </div>
      )}
    </div>
  );
}
