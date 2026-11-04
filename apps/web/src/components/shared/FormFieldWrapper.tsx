import React from "react";
import { cn } from "@/lib/utils";
import { Label } from "@/components/ui/label";

interface FormFieldWrapperProps extends React.HTMLAttributes<HTMLDivElement> {
  id?: string;
  htmlFor?: string;
  label?: string;
  required?: boolean;
  helperText?: string;
  error?: string;
  children: React.ReactNode;
}

export function FormFieldWrapper({
  id,
  htmlFor,
  label,
  required,
  helperText,
  error,
  children,
  className,
  ...props
}: FormFieldWrapperProps) {
  const targetId = htmlFor || id || "";
  const helperId = targetId ? `${targetId}-helper` : undefined;
  const errorId = targetId ? `${targetId}-error` : undefined;

  return (
    <div className={cn("space-y-1.5", className)} {...props}>
      {label && (
        <div className="flex items-center justify-between">
          <Label htmlFor={targetId} className="text-xs font-semibold text-slate-700 dark:text-slate-200">
            {label}
            {required && <span className="ml-1 text-destructive" aria-hidden="true">*</span>}
          </Label>
        </div>
      )}
      <div>{children}</div>
      {error ? (
        <p id={errorId} role="alert" className="text-xs font-medium text-destructive">
          {error}
        </p>
      ) : helperText ? (
        <p id={helperId} className="text-[11px] text-muted-foreground leading-relaxed">
          {helperText}
        </p>
      ) : null}
    </div>
  );
}
