"use client";

import React from "react";
import { Search, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";

export interface ChannelOption {
  value: string;
  label: string;
}

export const APPROVED_MARKETPLACES: ChannelOption[] = [
  { value: "all", label: "All Marketplaces" },
  { value: "AMAZON", label: "Amazon" },
  { value: "FLIPKART", label: "Flipkart" },
  { value: "MEESHO", label: "Meesho" },
];

export interface StatusOption {
  value: string;
  label: string;
}

interface SearchFilterBarProps {
  searchQuery?: string;
  searchValue?: string;
  onSearchChange?: (query: string) => void;
  placeholder?: string;
  searchPlaceholder?: string;
  channelValue?: string;
  selectedChannel?: string;
  onChannelChange?: (channel: string) => void;
  statusOptions?: StatusOption[];
  statusValue?: string;
  selectedStatus?: string;
  onStatusChange?: (status: string) => void;
  actions?: React.ReactNode;
  className?: string;
}

export function SearchFilterBar({
  searchQuery,
  searchValue,
  onSearchChange,
  placeholder,
  searchPlaceholder,
  channelValue,
  selectedChannel,
  onChannelChange,
  statusOptions,
  statusValue,
  selectedStatus,
  onStatusChange,
  actions,
  className,
}: SearchFilterBarProps) {
  const currentSearch = searchValue !== undefined ? searchValue : (searchQuery || "");
  const currentPlaceholder = searchPlaceholder || placeholder || "Search...";
  const currentChannel = selectedChannel !== undefined ? selectedChannel : (channelValue || "all");
  const currentStatus = selectedStatus !== undefined ? selectedStatus : (statusValue || "all");

  return (
    <div
      className={cn(
        "flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2.5 p-3 bg-white border border-slate-200/80 rounded-2xl shadow-xs",
        className
      )}
    >
      <div className="flex flex-1 flex-wrap items-center gap-2">
        {/* Search Input */}
        <div className="relative flex-1 min-w-[200px]">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-3.5 text-slate-400" />
          <Input
            value={currentSearch}
            onChange={(e) => onSearchChange?.(e.target.value)}
            placeholder={currentPlaceholder}
            aria-label={currentPlaceholder}
            className="h-9 pl-8.5 pr-8 text-xs bg-slate-50/70 border border-slate-200 rounded-xl focus:border-indigo-500 focus:bg-white text-slate-800 placeholder:text-slate-400"
          />
          {currentSearch && (
            <button
              type="button"
              onClick={() => onSearchChange?.("")}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 size-4 text-slate-400 hover:text-slate-700 rounded-full flex items-center justify-center cursor-pointer"
              aria-label="Clear search"
            >
              <X className="size-3" />
            </button>
          )}
        </div>

        {/* Marketplace Filter (Restricted to Amazon, Flipkart, Meesho) */}
        {onChannelChange && (
          <div className="w-full sm:w-44">
            <Select
              value={currentChannel}
              onValueChange={(val) => onChannelChange(val || "all")}
            >
              <SelectTrigger
                className="h-9 text-xs bg-white/80 border-slate-200 rounded-xl"
                aria-label="Filter by marketplace"
              >
                <SelectValue placeholder="Marketplace" />
              </SelectTrigger>
              <SelectContent className="rounded-2xl border-slate-200/90 shadow-xl bg-white/95">
                {APPROVED_MARKETPLACES.map((item) => (
                  <SelectItem key={item.value} value={item.value} className="text-xs">
                    {item.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}

        {/* Optional Status Filter */}
        {statusOptions && onStatusChange && (
          <div className="w-full sm:w-36">
            <Select
              value={currentStatus}
              onValueChange={(val) => onStatusChange(val || "all")}
            >
              <SelectTrigger
                className="h-9 text-xs bg-white/80 border-slate-200 rounded-xl"
                aria-label="Filter by status"
              >
                <SelectValue placeholder="Status" />
              </SelectTrigger>
              <SelectContent className="rounded-2xl border-slate-200/90 shadow-xl bg-white/95">
                <SelectItem value="all" className="text-xs">
                  All Statuses
                </SelectItem>
                {statusOptions.map((st) => (
                  <SelectItem key={st.value} value={st.value} className="text-xs">
                    {st.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}
      </div>

      {/* Action Buttons Slot */}
      {actions && (
        <div className="flex items-center gap-2 self-end sm:self-auto shrink-0">
          {actions}
        </div>
      )}
    </div>
  );
}
