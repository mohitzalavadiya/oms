"use client";

import React, { useState } from "react";
import { AppSidebar } from "./AppSidebar";
import { AppHeader } from "./AppHeader";
import { MobileNavigation } from "./MobileNavigation";
import { Toaster } from "@/components/ui/sonner";

interface AppShellProps {
  children: React.ReactNode;
}

export function AppShell({ children }: AppShellProps) {
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  return (
    <div className="flex min-h-screen w-full bg-background overflow-x-clip select-auto">
      {/* Persistent Desktop Sidebar */}
      <AppSidebar
        collapsed={sidebarCollapsed}
        onToggleCollapse={() => setSidebarCollapsed(!sidebarCollapsed)}
        className="hidden md:flex shrink-0 sticky top-0 h-screen"
      />

      {/* Responsive Mobile Drawer Navigation & Fixed Bottom Bar */}
      <MobileNavigation
        open={mobileNavOpen}
        onOpenChange={setMobileNavOpen}
      />

      {/* Main Content Area */}
      <div className="flex flex-col flex-1 min-w-0 pb-16 md:pb-0 overflow-x-clip">
        <AppHeader
          onOpenMobileNav={() => setMobileNavOpen(true)}
          onToggleSidebar={() => setSidebarCollapsed(!sidebarCollapsed)}
        />
        <main className="flex-1 w-full max-w-[1550px] mx-auto px-3 sm:px-6 lg:px-8 pt-4 sm:pt-6 space-y-5 sm:space-y-6 pb-8 min-w-0">
          {children}
        </main>
      </div>

      <Toaster position="top-right" closeButton theme="light" />
    </div>
  );
}
