"use client";

import React, { createContext, useContext } from "react";
import type { AppShellContextData } from "@/lib/auth/shell-context";

const ShellContext = createContext<AppShellContextData | null>(null);

export function ShellContextProvider({
  value,
  children,
}: {
  value: AppShellContextData;
  children: React.ReactNode;
}) {
  return <ShellContext.Provider value={value}>{children}</ShellContext.Provider>;
}

export function useShellContext(): AppShellContextData | null {
  return useContext(ShellContext);
}
