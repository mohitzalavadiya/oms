"use client";

import React, { useState } from "react";
import { AdminSidebar } from "./AdminSidebar";
import { AdminHeader } from "./AdminHeader";
import { Toaster } from "@/components/ui/sonner";

interface AdminShellProps {
  children: React.ReactNode;
}

export function AdminShell({ children }: AdminShellProps) {
  const [collapsed, setCollapsed] = useState(false);

  return (
    <div className="flex min-h-screen w-full bg-background overflow-x-clip select-auto">
      {/* Desktop Admin Sidebar */}
      <AdminSidebar
        collapsed={collapsed}
        onToggleCollapse={() => setCollapsed(!collapsed)}
        className="hidden md:flex shrink-0 sticky top-0 h-screen"
      />

      {/* Main Administrative Work Area */}
      <div className="flex flex-1 flex-col min-w-0 pb-16 md:pb-0 overflow-x-clip">
        <AdminHeader />
        <main className="flex-1 w-full max-w-[1550px] mx-auto px-3 sm:px-6 lg:px-8 pt-4 sm:pt-6 space-y-5 sm:space-y-6 pb-8 min-w-0">
          {children}
        </main>
      </div>

      <Toaster position="top-right" closeButton theme="light" />
    </div>
  );
}
