import React from "react";
import { cn } from "@/lib/utils";

interface ContentContainerProps extends React.HTMLAttributes<HTMLDivElement> {
  size?: "default" | "sm" | "lg" | "full";
}

export function ContentContainer({
  children,
  size = "default",
  className,
  ...props
}: ContentContainerProps) {
  const maxSizes = {
    sm: "max-w-4xl",
    default: "max-w-7xl",
    lg: "max-w-[1400px]",
    full: "max-w-full",
  };

  return (
    <div
      className={cn("mx-auto w-full px-4 sm:px-6 lg:px-8 py-6", maxSizes[size], className)}
      {...props}
    >
      {children}
    </div>
  );
}
