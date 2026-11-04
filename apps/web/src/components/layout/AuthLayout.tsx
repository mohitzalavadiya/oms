import Link from "next/link";
import { Store, ShieldCheck, CheckCircle2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";

interface AuthLayoutProps {
  children: React.ReactNode;
  title: string;
  subtitle: string;
}

export function AuthLayout({ children, title, subtitle }: AuthLayoutProps) {
  return (
    <div className="min-h-screen flex flex-col justify-center bg-gradient-to-tr from-[#070D18] via-[#0B1528] to-[#122344] py-12 sm:px-6 lg:px-8 relative overflow-hidden select-none">
      {/* Ambient Cobalt lighting effects */}
      <div
        className="pointer-events-none absolute -top-40 left-1/2 -translate-x-1/2 size-[640px] rounded-full bg-blue-600/15 blur-[140px]"
        aria-hidden="true"
      />
      <div
        className="pointer-events-none absolute -bottom-32 -right-20 size-[500px] rounded-full bg-blue-500/10 blur-[120px]"
        aria-hidden="true"
      />
      <div
        className="pointer-events-none absolute top-1/3 -left-32 size-[400px] rounded-full bg-indigo-600/10 blur-[100px]"
        aria-hidden="true"
      />

      {/* Brand Identity Header */}
      <div className="relative z-10 sm:mx-auto sm:w-full sm:max-w-md text-center space-y-2 px-4 sm:px-0">
        <Link
          href="/"
          className="inline-flex items-center gap-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded-2xl px-2 py-1 transition-opacity hover:opacity-95"
        >
          <div className="flex size-11 items-center justify-center rounded-2xl bg-gradient-to-br from-blue-600 to-blue-700 text-white font-bold shadow-lg shadow-blue-600/30">
            <Store className="size-6" />
          </div>
          <span className="text-2xl font-bold tracking-tight text-white">
            OMS Platform
          </span>
        </Link>

        <div className="flex items-center justify-center gap-2 pt-1">
          <Badge
            variant="outline"
            className="text-[11px] font-medium border-white/15 bg-white/10 text-slate-300 gap-1.5 backdrop-blur-xs"
          >
            <ShieldCheck className="size-3.5 text-emerald-400 inline" />
            Multi-Tenant E-Commerce SaaS
          </Badge>
          {process.env.NODE_ENV !== "production" && (
            <Badge
              variant="outline"
              className="text-[10px] font-mono border-white/15 bg-white/5 text-slate-400"
            >
              Dev · Port 3002
            </Badge>
          )}
        </div>

        <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-white pt-2">
          {title}
        </h1>
        <p className="text-xs text-slate-400 max-w-sm mx-auto leading-relaxed">
          {subtitle}
        </p>
      </div>

      {/* Elevated White Auth Card */}
      <div className="relative z-10 mt-6 sm:mx-auto sm:w-full sm:max-w-md px-4 sm:px-0">
        <div className="bg-white border border-white/20 shadow-2xl rounded-3xl p-6 sm:p-8 text-slate-900">
          {children}
        </div>

        {/* Security Footer */}
        <div className="mt-6 text-center">
          <p className="text-[11px] text-slate-400 flex items-center justify-center gap-1.5 font-medium">
            <CheckCircle2 className="size-3.5 text-emerald-400 inline" />
            Single business workspace per Business Owner
          </p>
        </div>
      </div>
    </div>
  );
}
