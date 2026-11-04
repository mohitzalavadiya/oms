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

interface WorkspaceMenuProps {
  collapsed?: boolean;
  workspaceName?: string;
  workspaceId?: string;
  userName?: string;
  userRole?: string;
}

export function WorkspaceMenu({
  collapsed = false,
  workspaceName = "Surat Merchant Hub",
  workspaceId = "ws_surat_01",
  userName = "Mohit Patel",
  userRole = "Business Owner",
}: WorkspaceMenuProps) {
  const router = useRouter();

  const initials = userName
    .split(" ")
    .map((n) => n[0])
    .join("")
    .slice(0, 2)
    .toUpperCase() || "BO";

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
          "w-full flex items-center justify-between gap-2.5 px-2.5 py-2 bg-white/6 hover:bg-white/10 transition-all text-white border border-white/10 rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-primary cursor-pointer shadow-2xs",
          collapsed && "justify-center px-1.5 size-10"
        )}
        aria-label="Current Workspace & User Menu"
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <Avatar className="size-8 rounded-lg border border-blue-400/30 shrink-0 bg-blue-600/25 text-blue-300 font-bold text-xs">
            <AvatarFallback className="rounded-lg">{initials}</AvatarFallback>
          </Avatar>
          {!collapsed && (
            <div className="flex flex-col text-left min-w-0">
              <span className="truncate text-xs font-semibold text-white">
                {workspaceName}
              </span>
              <span className="truncate text-[10px] text-slate-400 flex items-center gap-1">
                <ShieldCheck className="size-3 text-emerald-400 inline shrink-0" />
                {userRole}
              </span>
            </div>
          )}
        </div>
        {!collapsed && <ChevronDown className="size-3.5 text-slate-400 shrink-0" />}
      </DropdownMenuTrigger>

      <DropdownMenuContent align="start" className="w-64 p-2 shadow-xl rounded-2xl border border-border/80">
        <DropdownMenuGroup>
          <DropdownMenuLabel className="px-2 py-1.5">
            <p className="text-xs font-bold text-foreground">Active Workspace</p>
            <p className="text-[10px] text-muted-foreground font-normal">
              Single business workspace per Business Owner
            </p>
          </DropdownMenuLabel>
        </DropdownMenuGroup>

        <div className="my-1 rounded-xl border border-blue-200/80 bg-blue-50/60 p-2.5 flex items-center justify-between dark:border-blue-900/50 dark:bg-blue-950/30">
          <div className="flex items-center gap-2.5">
            <div className="flex size-7.5 items-center justify-center rounded-lg bg-gradient-to-br from-blue-600 to-blue-700 text-white shadow-2xs">
              <Building2 className="size-3.5" />
            </div>
            <div>
              <p className="text-xs font-bold text-foreground">{workspaceName}</p>
              <p className="text-[10px] text-muted-foreground font-mono">ID: {workspaceId}</p>
            </div>
          </div>
          <Check className="size-4 text-emerald-600 stroke-[2.5]" />
        </div>

        <DropdownMenuSeparator />

        <DropdownMenuItem className="text-xs py-2 cursor-pointer" onClick={() => router.push("/settings/account")}>
          <User className="size-3.5 mr-2 text-muted-foreground" />
          <span>Account Settings</span>
        </DropdownMenuItem>

        <DropdownMenuItem className="text-xs py-2 cursor-pointer" onClick={() => router.push("/settings/business")}>
          <Settings className="size-3.5 mr-2 text-muted-foreground" />
          <span>Business Profile</span>
        </DropdownMenuItem>

        <DropdownMenuItem className="text-xs py-2 cursor-pointer" disabled>
          <Building2 className="size-3.5 mr-2 text-muted-foreground" />
          <span>Switch Workspace</span>
          <span className="ml-auto text-[10px] bg-muted px-1.5 py-0.5 rounded text-muted-foreground">
            1:1 Locked
          </span>
        </DropdownMenuItem>

        <DropdownMenuSeparator />

        <DropdownMenuItem className="text-xs py-2 cursor-pointer text-destructive focus:text-destructive" onClick={handleLogout}>
          <LogOut className="size-3.5 mr-2" />
          <span>Sign Out</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
