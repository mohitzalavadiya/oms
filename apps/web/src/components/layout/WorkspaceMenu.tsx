"use client";

import { useRouter } from "next/navigation";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Building2, Check, ChevronDown, ShieldCheck, User, Settings, LogOut } from "lucide-react";
import { cn } from "@/lib/utils";
import { logoutAction } from "@/actions/auth";
import { useShellContext } from "./ShellContextProvider";
import { getInitials } from "@/lib/auth/shell-context";

interface WorkspaceMenuProps {
  collapsed?: boolean;
  workspaceName?: string;
  workspaceId?: string;
  userName?: string;
  userRole?: string;
}

export function WorkspaceMenu({
  collapsed = false,
  workspaceName,
  workspaceId,
  userName,
  userRole,
}: WorkspaceMenuProps) {
  const router = useRouter();
  const shellContext = useShellContext();
  const resolvedWorkspaceName =
    workspaceName || shellContext?.workspaceName || "Merchant Workspace";
  const resolvedWorkspaceId = workspaceId || shellContext?.workspaceId || "—";
  const resolvedUserName = userName || shellContext?.userName || "Account";
  const resolvedUserRole = userRole || "Business Owner";

  const initials = getInitials(resolvedUserName, "BO");

  const handleLogout = async () => {
    try {
      const res = await logoutAction();
      router.push(res.redirectUrl || "/login");
      router.refresh();
    } catch {
      router.push("/login");
    }
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        className={cn(
          "w-full flex items-center justify-between gap-2 px-2.5 py-2 bg-white/6 hover:bg-white/10 transition-colors text-white border border-white/10 rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 cursor-pointer shadow-xs",
          collapsed && "justify-center px-1.5 size-9"
        )}
        aria-label="Current Workspace & User Menu"
      >
        <div className="flex items-center gap-2 min-w-0">
          <Avatar className="size-7.5 rounded-lg shrink-0 bg-indigo-600 text-white font-bold text-xs">
            <AvatarFallback className="rounded-lg bg-indigo-600 text-white">{initials}</AvatarFallback>
          </Avatar>
          {!collapsed && (
            <div className="flex flex-col text-left min-w-0">
              <span className="truncate text-xs font-semibold text-white">
                {resolvedWorkspaceName}
              </span>
              <span className="truncate text-[10px] text-slate-400 flex items-center gap-1">
                <ShieldCheck className="size-3 text-emerald-400 inline shrink-0" />
                {resolvedUserName} · {resolvedUserRole}
              </span>
            </div>
          )}
        </div>
        {!collapsed && <ChevronDown className="size-3.5 text-slate-400 shrink-0" />}
      </DropdownMenuTrigger>

      <DropdownMenuContent align="start" className="w-64 p-1.5 shadow-xl rounded-2xl border border-slate-200/90 bg-white/95 backdrop-blur-md">
        <DropdownMenuGroup>
          <DropdownMenuLabel className="px-2.5 py-1">
            <p className="text-xs font-bold text-slate-900">Active Workspace</p>
            <p className="text-[10px] text-slate-500 font-normal">
              Single business workspace per Business Owner
            </p>
          </DropdownMenuLabel>
        </DropdownMenuGroup>

        <div className="my-1 rounded-xl border border-slate-100 bg-slate-50/70 p-2.5 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <div className="flex size-7 items-center justify-center rounded-lg bg-indigo-600 text-white shadow-xs">
              <Building2 className="size-3.5" />
            </div>
            <div className="min-w-0">
              <p className="text-xs font-bold text-slate-900 truncate">{resolvedWorkspaceName}</p>
              <p className="text-[10px] text-slate-500 font-mono truncate">ID: {resolvedWorkspaceId}</p>
            </div>
          </div>
          <Check className="size-3.5 text-emerald-600 stroke-[2.5]" />
        </div>

        <DropdownMenuSeparator className="bg-slate-100" />

        <DropdownMenuItem className="text-xs py-2 cursor-pointer rounded-xl font-semibold" onClick={() => router.push("/settings/account")}>
          <User className="size-3.5 mr-2 text-slate-500" />
          <span>Account Settings</span>
        </DropdownMenuItem>

        <DropdownMenuItem className="text-xs py-2 cursor-pointer rounded-xl font-semibold" onClick={() => router.push("/settings/business")}>
          <Settings className="size-3.5 mr-2 text-slate-500" />
          <span>Business Profile</span>
        </DropdownMenuItem>

        <DropdownMenuItem className="text-xs py-2 cursor-pointer rounded-xl font-semibold" disabled>
          <Building2 className="size-3.5 mr-2 text-slate-500" />
          <span>Switch Workspace</span>
          <span className="ml-auto text-[10px] bg-slate-100 px-1.5 py-0.5 rounded text-slate-500">
            1:1 Locked
          </span>
        </DropdownMenuItem>

        <DropdownMenuSeparator className="bg-slate-100" />

        <DropdownMenuItem className="text-xs py-2 cursor-pointer rounded-xl font-semibold text-rose-600 hover:bg-rose-50 hover:text-rose-700" onClick={handleLogout}>
          <LogOut className="size-3.5 mr-2" />
          <span>Sign Out</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
