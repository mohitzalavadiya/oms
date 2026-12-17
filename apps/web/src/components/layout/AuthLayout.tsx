import Link from "next/link";
import { Store, CheckCircle2, ShieldCheck, BarChart3, PackageCheck } from "lucide-react";
import { cn } from "@/lib/utils";

interface AuthLayoutProps {
  children: React.ReactNode;
  title: string;
  subtitle: string;
  maxWidth?: "md" | "lg" | "xl";
  variant?: "split" | "centered";
  stepLabel?: string;
}

export function AuthLayout({
  children,
  title,
  subtitle,
  maxWidth = "md",
  variant = "split",
  stepLabel,
}: AuthLayoutProps) {
  const maxClass = {
    md: "max-w-md",
    lg: "max-w-lg",
    xl: "max-w-xl",
  }[maxWidth];

  if (variant === "centered") {
    return (
      <div className="min-h-screen bg-[#0F172A] flex items-center justify-center p-4 sm:p-6 text-slate-900 relative overflow-hidden">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_top_right,rgba(79,70,229,0.22),transparent_50%)]"
        />
        <div
          className={cn(
            "relative w-full bg-white rounded-2xl border border-slate-200/90 p-7 sm:p-9 shadow-2xl space-y-6",
            maxClass
          )}
        >
          <div className="text-center space-y-2">
            <Link
              href="/"
              className="inline-flex items-center justify-center h-11 w-11 rounded-xl bg-[#4F46E5] text-white shadow-sm hover:bg-indigo-700 transition-colors"
              aria-label="SelloOMS Home"
            >
              <Store className="h-5 w-5" />
            </Link>
            {stepLabel && (
              <p className="text-[11px] font-semibold uppercase tracking-wider text-[#4F46E5]">
                {stepLabel}
              </p>
            )}
            <h1 className="text-2xl font-bold tracking-tight text-[#0F172A]">
              {title}
            </h1>
            <p className="text-sm text-slate-500">{subtitle}</p>
          </div>

          <div>{children}</div>

          <div className="pt-2 border-t border-slate-100 text-center">
            <p className="text-[11px] text-slate-400 flex items-center justify-center gap-1.5 font-medium">
              <ShieldCheck className="h-3.5 w-3.5 text-emerald-600 inline" />
              Protected by SelloOMS Workspace Isolation &amp; Mandatory 2FA
            </p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 lg:grid lg:grid-cols-12 text-slate-900">
      {/* Left Brand & Product Panel (Desktop) */}
      <aside className="hidden lg:flex lg:col-span-5 xl:col-span-5 bg-[#0F172A] text-white flex-col justify-between p-10 xl:p-12 relative overflow-hidden">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-24 -right-24 h-80 w-80 rounded-full bg-[#4F46E5]/25 blur-3xl"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -bottom-24 -left-24 h-72 w-72 rounded-full bg-indigo-500/15 blur-3xl"
        />

        <div className="relative z-10 space-y-8">
          <Link href="/" className="inline-flex items-center gap-3 group">
            <div className="h-10 w-10 rounded-xl bg-[#4F46E5] flex items-center justify-center shadow-md group-hover:bg-indigo-500 transition-colors">
              <Store className="h-5 w-5 text-white" />
            </div>
            <div>
              <span className="text-lg font-bold tracking-tight text-white">SelloOMS</span>
              <span className="block text-[11px] font-medium text-indigo-300">
                Indian E-Commerce Operations
              </span>
            </div>
          </Link>

          <div className="space-y-4 pt-4">
            <h2 className="text-3xl xl:text-4xl font-bold tracking-tight leading-tight text-white">
              Manage all e-commerce orders from one dashboard.
            </h2>
            <p className="text-sm xl:text-base text-slate-300 leading-relaxed max-w-md">
              Unify Amazon India Easy Ship, Meesho, inventory, returns, and settlement
              reconciliation inside a dedicated single-tenant workspace.
            </p>
          </div>

          {/* Abstract OMS Visual Card */}
          <div className="rounded-2xl border border-white/10 bg-white/5 backdrop-blur-sm p-5 space-y-4 max-w-md">
            <div className="flex items-center justify-between text-xs text-slate-300">
              <span className="font-semibold text-white">Workspace Control</span>
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-medium text-emerald-300">
                <CheckCircle2 className="h-3 w-3" />
                Tenant Isolated
              </span>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="rounded-xl bg-slate-900/70 border border-white/10 p-3 space-y-1">
                <PackageCheck className="h-4 w-4 text-indigo-400" />
                <p className="text-xs font-semibold text-white">Easy Ship Ready</p>
                <p className="text-[11px] text-slate-400">Pickups &amp; labels synced</p>
              </div>
              <div className="rounded-xl bg-slate-900/70 border border-white/10 p-3 space-y-1">
                <BarChart3 className="h-4 w-4 text-indigo-400" />
                <p className="text-xs font-semibold text-white">Margin Ledger</p>
                <p className="text-[11px] text-slate-400">SKU-level settlements</p>
              </div>
            </div>
          </div>
        </div>

        <div className="relative z-10 pt-8 border-t border-white/10 flex items-center justify-between text-xs text-slate-400">
          <span>AES-256-GCM Credential Vault</span>
          <span>Mandatory TOTP MFA</span>
        </div>
      </aside>

      {/* Right Authentication Form Panel */}
      <main className="lg:col-span-7 xl:col-span-7 flex items-center justify-center p-4 sm:p-8 lg:p-12">
        <div
          className={cn(
            "w-full bg-white rounded-2xl border border-slate-200 p-6 sm:p-9 shadow-sm space-y-6",
            maxClass
          )}
        >
          <div className="space-y-2">
            <div className="flex items-center gap-2.5 lg:hidden pb-2">
              <Link
                href="/"
                className="inline-flex items-center justify-center h-9 w-9 rounded-xl bg-[#4F46E5] text-white"
                aria-label="SelloOMS Home"
              >
                <Store className="h-4 w-4" />
              </Link>
              <span className="text-base font-bold text-[#0F172A]">SelloOMS</span>
            </div>
            {stepLabel && (
              <p className="text-[11px] font-semibold uppercase tracking-wider text-[#4F46E5]">
                {stepLabel}
              </p>
            )}
            <h1 className="text-2xl font-bold tracking-tight text-[#0F172A]">
              {title}
            </h1>
            <p className="text-sm text-slate-500">{subtitle}</p>
          </div>

          <div>{children}</div>

          <div className="pt-2 border-t border-slate-100 text-center">
            <p className="text-[11px] text-slate-400 flex items-center justify-center gap-1.5 font-medium">
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 inline" />
              1:1 Tenant Workspace Isolation Enforced
            </p>
          </div>
        </div>
      </main>
    </div>
  );
}
