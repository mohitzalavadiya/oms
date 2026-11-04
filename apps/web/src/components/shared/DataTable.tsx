"use client";

import React, { useState } from "react";
import { cn } from "@/lib/utils";
import {
  ChevronDown,
  ChevronUp,
  ChevronsUpDown,
  ChevronLeft,
  ChevronRight,
  MoreHorizontal,
} from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { LoadingState } from "./LoadingState";
import { EmptyState } from "./EmptyState";
import { ErrorState } from "./ErrorState";

export interface DataTableColumn<T> {
  id: string;
  header: React.ReactNode;
  cell?: (item: T, index: number) => React.ReactNode;
  accessorKey?: keyof T;
  sortable?: boolean;
  align?: "left" | "center" | "right";
  className?: string;
}

export interface DataTableAction<T> {
  label: string;
  icon?: React.ReactNode;
  onClick: (item: T) => void;
  destructive?: boolean;
}

export interface DataTableProps<T> {
  columns: DataTableColumn<T>[];
  data: T[];
  keyExtractor: (item: T) => string | number;
  selectable?: boolean;
  selectedIds?: (string | number)[];
  onSelectionChange?: (selectedIds: (string | number)[]) => void;
  sortColumn?: string;
  sortDirection?: "asc" | "desc";
  onSort?: (columnId: string) => void;
  isLoading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  emptyTitle?: string;
  emptyDescription?: string;
  actions?: DataTableAction<T>[] | ((item: T) => DataTableAction<T>[]);
  pagination?: {
    currentPage: number;
    totalPages: number;
    totalItems: number;
    pageSize: number;
    onPageChange: (page: number) => void;
  };
  className?: string;
}

export function DataTable<T>({
  columns,
  data,
  keyExtractor,
  selectable = false,
  selectedIds = [],
  onSelectionChange,
  sortColumn,
  sortDirection,
  onSort,
  isLoading = false,
  error = null,
  onRetry,
  emptyTitle = "No records found",
  emptyDescription = "There are no entries available to display at this time.",
  actions,
  pagination,
  className,
}: DataTableProps<T>) {
  const [internalSelected, setInternalSelected] = useState<(string | number)[]>(selectedIds);
  const currentSelected = onSelectionChange ? selectedIds : internalSelected;

  const handleSelectAll = (checked: boolean) => {
    const newSelected = checked ? data.map(keyExtractor) : [];
    if (onSelectionChange) {
      onSelectionChange(newSelected);
    } else {
      setInternalSelected(newSelected);
    }
  };

  const handleSelectRow = (id: string | number, checked: boolean) => {
    const newSelected = checked
      ? [...currentSelected, id]
      : currentSelected.filter((item) => item !== id);
    if (onSelectionChange) {
      onSelectionChange(newSelected);
    } else {
      setInternalSelected(newSelected);
    }
  };

  const isAllSelected = data.length > 0 && currentSelected.length === data.length;
  const isSomeSelected = currentSelected.length > 0 && !isAllSelected;

  if (error) {
    return <ErrorState message={error} onRetry={onRetry} className="my-6" />;
  }

  return (
    <div className={cn("space-y-3", className)}>
      <div className="rounded-2xl border border-border/80 bg-card shadow-2xs overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs border-collapse">
            <thead>
              <tr className="border-b border-border/80 bg-slate-50/80 text-[11px] font-semibold uppercase tracking-wider text-slate-600 dark:bg-slate-900/60 dark:text-slate-400">
                {selectable && (
                  <th scope="col" className="w-10 px-4 py-3 text-center">
                    <Checkbox
                      checked={isAllSelected}
                      indeterminate={isSomeSelected && !isAllSelected}
                      onCheckedChange={handleSelectAll}
                      aria-label="Select all rows"
                    />
                  </th>
                )}
                {columns.map((col) => {
                  const isSorted = sortColumn === col.id;
                  return (
                    <th
                      key={col.id}
                      scope="col"
                      className={cn(
                        "px-4 py-3 font-semibold",
                        col.align === "right" && "text-right",
                        col.align === "center" && "text-center",
                        col.className
                      )}
                    >
                      {col.sortable && onSort ? (
                        <button
                          type="button"
                          onClick={() => onSort(col.id)}
                          className="inline-flex items-center gap-1.5 hover:text-foreground transition-colors group cursor-pointer"
                        >
                          <span>{col.header}</span>
                          {isSorted ? (
                            sortDirection === "asc" ? (
                              <ChevronUp className="size-3.5 text-primary" />
                            ) : (
                              <ChevronDown className="size-3.5 text-primary" />
                            )
                          ) : (
                            <ChevronsUpDown className="size-3.5 text-muted-foreground/60 group-hover:text-muted-foreground" />
                          )}
                        </button>
                      ) : (
                        <span>{col.header}</span>
                      )}
                    </th>
                  );
                })}
                {actions && (
                  <th scope="col" className="w-12 px-4 py-3 text-right">
                    <span className="sr-only">Actions</span>
                  </th>
                )}
              </tr>
            </thead>

            <tbody className="divide-y divide-border/60">
              {isLoading ? (
                <tr>
                  <td
                    colSpan={columns.length + (selectable ? 1 : 0) + (actions ? 1 : 0)}
                    className="p-8 text-center"
                  >
                    <LoadingState message="Loading table records..." />
                  </td>
                </tr>
              ) : data.length === 0 ? (
                <tr>
                  <td
                    colSpan={columns.length + (selectable ? 1 : 0) + (actions ? 1 : 0)}
                    className="p-8"
                  >
                    <EmptyState title={emptyTitle} description={emptyDescription} />
                  </td>
                </tr>
              ) : (
                data.map((item, index) => {
                  const key = keyExtractor(item);
                  const isSelected = currentSelected.includes(key);
                  const rowActions = typeof actions === "function" ? actions(item) : actions;

                  return (
                    <tr
                      key={key}
                      className={cn(
                        "transition-colors hover:bg-slate-50/70 focus-within:bg-slate-50/80 dark:hover:bg-slate-800/40",
                        isSelected && "bg-blue-50/60 dark:bg-blue-950/30"
                      )}
                    >
                      {selectable && (
                        <td className="px-4 py-3 text-center">
                          <Checkbox
                            checked={isSelected}
                            onCheckedChange={(checked) => handleSelectRow(key, !!checked)}
                            aria-label={`Select row ${index + 1}`}
                          />
                        </td>
                      )}
                      {columns.map((col) => {
                        let content: React.ReactNode = null;
                        if (col.cell) {
                          content = col.cell(item, index);
                        } else if (col.accessorKey) {
                          content = String(item[col.accessorKey] ?? "");
                        }

                        return (
                          <td
                            key={col.id}
                            className={cn(
                              "px-4 py-3 text-foreground whitespace-nowrap",
                              col.align === "right" && "text-right",
                              col.align === "center" && "text-center",
                              col.className
                            )}
                          >
                            {content}
                          </td>
                        );
                      })}
                      {rowActions && rowActions.length > 0 && (
                        <td className="px-4 py-3 text-right">
                          <DropdownMenu>
                            <DropdownMenuTrigger
                              className="inline-flex size-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer"
                              aria-label="Row actions"
                            >
                              <MoreHorizontal className="size-4" />
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end" className="w-40">
                              {rowActions.map((action, actIndex) => (
                                <DropdownMenuItem
                                  key={actIndex}
                                  onClick={() => action.onClick(item)}
                                  className={cn(
                                    action.destructive &&
                                      "text-destructive focus:bg-destructive/10 focus:text-destructive"
                                  )}
                                >
                                  {action.icon && <span className="mr-2">{action.icon}</span>}
                                  <span>{action.label}</span>
                                </DropdownMenuItem>
                              ))}
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </td>
                      )}
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {pagination && pagination.totalPages > 1 && (
          <div className="flex flex-col sm:flex-row items-center justify-between gap-3 border-t border-border/80 px-4 py-3 text-xs text-muted-foreground bg-slate-50/50 dark:bg-slate-900/40">
            <div>
              Showing{" "}
              <span className="font-medium text-foreground">
                {(pagination.currentPage - 1) * pagination.pageSize + 1}
              </span>{" "}
              to{" "}
              <span className="font-medium text-foreground">
                {Math.min(pagination.currentPage * pagination.pageSize, pagination.totalItems)}
              </span>{" "}
              of <span className="font-medium text-foreground">{pagination.totalItems}</span> results
            </div>

            <div className="flex items-center gap-1.5">
              <Button
                variant="outline"
                size="sm"
                onClick={() => pagination.onPageChange(pagination.currentPage - 1)}
                disabled={pagination.currentPage <= 1}
                aria-label="Previous page"
              >
                <ChevronLeft className="size-3.5 mr-1" />
                Previous
              </Button>
              <span className="px-2 font-medium text-foreground">
                {pagination.currentPage} / {pagination.totalPages}
              </span>
              <Button
                variant="outline"
                size="sm"
                onClick={() => pagination.onPageChange(pagination.currentPage + 1)}
                disabled={pagination.currentPage >= pagination.totalPages}
                aria-label="Next page"
              >
                Next
                <ChevronRight className="size-3.5 ml-1" />
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
