import Link from "next/link";
import { Store, CheckCircle2 } from "lucide-react";
import { cn } from "@/lib/utils";

interface AuthLayoutProps {
  children: React.ReactNode;
  title: string;
  subtitle: string;
  maxWidth?: "md" | "lg" | "xl";
}

export function AuthLayout({
  children,
  title,
  subtitle,
  maxWidth = "md",
}: AuthLayoutProps) {
  const maxClass = {
    md: "max-w-md",
    lg: "max-w-lg",
    xl: "max-w-xl",
  }[maxWidth];

  return (
    <div className="min-h-screen bg-gradient-to-tr from-slate-950 via-slate-900 to-indigo-950 flex items-center justify-center p-4 sm:p-6 text-slate-900">
      <div className={cn("w-full bg-white rounded-3xl p-7 sm:p-9 shadow-2xl space-y-6 animate-in fade-in-0 zoom-in-95 duration-200", maxClass)}>
        {/* Header Icon & Titles from ssssyber */}
        <div className="text-center space-y-2">
          <Link
            href="/"
            className="inline-block transition-transform hover:scale-105"
            aria-label="Home"
          >
            <div className="h-12 w-12 rounded-2xl bg-indigo-600 text-white flex items-center justify-center mx-auto shadow-md">
              <Store className="h-6 w-6" />
            </div>
          </Link>
          <h1 className="text-2xl font-black tracking-tight text-slate-900">
            {title}
          </h1>
          <p className="text-xs text-slate-500 font-medium">
            {subtitle}
          </p>
        </div>

        {/* Auth Body */}
        <div>{children}</div>

        {/* Security Footer */}
        <div className="pt-2 text-center">
          <p className="text-[11px] text-slate-400 flex items-center justify-center gap-1.5 font-medium">
            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500 inline" />
            1:1 Tenant Workspace Isolation Enforced
          </p>
        </div>
      </div>
    </div>
  );
}
