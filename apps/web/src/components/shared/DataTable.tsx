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
  id?: string;
  header: React.ReactNode;
  cell?: (item: T, index: number) => React.ReactNode;
  accessorKey?: keyof T | string;
  sortable?: boolean;
  align?: "left" | "center" | "right";
  className?: string;
}

export type ColumnDef<T> = DataTableColumn<T>;

export interface DataTableAction<T> {
  label: string;
  icon?: React.ReactNode;
  onClick: (item: T) => void;
  destructive?: boolean;
}

export interface DataTableProps<T> {
  columns: DataTableColumn<T>[];
  data: T[];
  keyExtractor?: (item: T) => string | number;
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
  emptyMessage?: string;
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
  keyExtractor = (item: T) => {
    const record = item as Record<string, unknown>;
    return (record?.id as string | number) || (record?.key as string | number) || Math.random().toString();
  },
  selectable = false,
  selectedIds = [],
  onSelectionChange,
  sortColumn,
  sortDirection,
  onSort,
  isLoading = false,
  error = null,
  onRetry,
  emptyTitle,
  emptyMessage = "No records found",
  emptyDescription = "There are no entries available to display at this time.",
  actions,
  pagination,
  className,
}: DataTableProps<T>) {
  const [internalSelected, setInternalSelected] = useState<(string | number)[]>(selectedIds);
  const currentSelected = onSelectionChange ? selectedIds : internalSelected;
  const resolvedEmptyTitle = emptyTitle || emptyMessage;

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
      <div className="rounded-2xl border border-slate-200/90 bg-white shadow-xs overflow-hidden">
        <div className="overflow-x-auto custom-scrollbar">
          <table className="w-full text-left text-xs border-collapse">
            <thead>
              <tr className="border-b border-slate-200/80 bg-slate-50/75 text-xs font-semibold text-slate-700">
                {selectable && (
                  <th scope="col" className="w-10 px-3.5 py-3 text-center">
                    <Checkbox
                      checked={isAllSelected}
                      indeterminate={isSomeSelected && !isAllSelected}
                      onCheckedChange={handleSelectAll}
                      aria-label="Select all rows"
                    />
                  </th>
                )}
                {columns.map((col, colIdx) => {
                  const colId = col.id || (typeof col.accessorKey === "string" ? col.accessorKey : `col-${colIdx}`);
                  const isSorted = sortColumn === colId;
                  return (
                    <th
                      key={colId}
                      scope="col"
                      className={cn(
                        "px-3.5 py-3 font-semibold text-slate-700 whitespace-nowrap",
                        col.align === "right" && "text-right",
                        col.align === "center" && "text-center",
                        col.className
                      )}
                    >
                      {col.sortable && onSort ? (
                        <button
                          type="button"
                          onClick={() => onSort(colId)}
                          className="inline-flex items-center gap-1.5 hover:text-indigo-600 transition-colors group cursor-pointer"
                        >
                          <span>{col.header}</span>
                          {isSorted ? (
                            sortDirection === "asc" ? (
                              <ChevronUp className="size-3.5 text-indigo-600" />
                            ) : (
                              <ChevronDown className="size-3.5 text-indigo-600" />
                            )
                          ) : (
                            <ChevronsUpDown className="size-3.5 text-slate-400 group-hover:text-slate-600" />
                          )}
                        </button>
                      ) : (
                        <span>{col.header}</span>
                      )}
                    </th>
                  );
                })}
                {actions && (
                  <th scope="col" className="w-12 px-3.5 py-3 text-right">
                    <span className="sr-only">Actions</span>
                  </th>
                )}
              </tr>
            </thead>

            <tbody className="divide-y divide-slate-100">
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
                    <EmptyState title={resolvedEmptyTitle} description={emptyDescription} />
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
                        "transition-colors hover:bg-slate-50/70",
                        isSelected && "bg-indigo-50/30"
                      )}
                    >
                      {selectable && (
                        <td className="px-3.5 py-3 text-center">
                          <Checkbox
                            checked={isSelected}
                            onCheckedChange={(checked) => handleSelectRow(key, !!checked)}
                            aria-label={`Select row ${index + 1}`}
                          />
                        </td>
                      )}
                      {columns.map((col, colIdx) => {
                        const colId = col.id || (typeof col.accessorKey === "string" ? col.accessorKey : `col-${colIdx}`);
                        let content: React.ReactNode = null;
                        if (col.cell) {
                          content = col.cell(item, index);
                        } else if (col.accessorKey) {
                          content = String((item as Record<string, unknown>)[col.accessorKey as string] ?? "");
                        }

                        return (
                          <td
                            key={colId}
                            className={cn(
                              "px-3.5 py-3 text-slate-800 whitespace-nowrap",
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
                        <td className="px-3.5 py-3 text-right">
                          <DropdownMenu>
                            <DropdownMenuTrigger
                              className="inline-flex size-7.5 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700 outline-none transition-colors cursor-pointer"
                              aria-label="Row actions"
                            >
                              <MoreHorizontal className="size-4" />
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end" className="w-40">
                              {rowActions.map((action, actIndex) => (
                                <DropdownMenuItem
                                  key={actIndex}
                                  onClick={() => action.onClick(item)}
                                  variant={action.destructive ? "destructive" : "default"}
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
          <div className="flex flex-col sm:flex-row items-center justify-between gap-3 border-t border-slate-100 px-4 py-3 text-xs text-slate-500 bg-slate-50/60">
            <div>
              Showing{" "}
              <span className="font-semibold text-slate-800">
                {(pagination.currentPage - 1) * pagination.pageSize + 1}
              </span>{" "}
              to{" "}
              <span className="font-semibold text-slate-800">
                {Math.min(pagination.currentPage * pagination.pageSize, pagination.totalItems)}
              </span>{" "}
              of <span className="font-semibold text-slate-800">{pagination.totalItems}</span> results
            </div>

            <div className="flex items-center gap-1.5">
              <Button
                variant="outline"
                size="sm"
                onClick={() => pagination.onPageChange(pagination.currentPage - 1)}
                disabled={pagination.currentPage <= 1}
                aria-label="Previous page"
                className="rounded-xl h-8 px-2.5 bg-white border-slate-200 text-slate-700 hover:bg-slate-50 shadow-2xs font-semibold"
              >
                <ChevronLeft className="size-3.5 mr-1" />
                Previous
              </Button>
              <span className="px-2 font-semibold text-slate-700">
                {pagination.currentPage} / {pagination.totalPages}
              </span>
              <Button
                variant="outline"
                size="sm"
                onClick={() => pagination.onPageChange(pagination.currentPage + 1)}
                disabled={pagination.currentPage >= pagination.totalPages}
                aria-label="Next page"
                className="rounded-xl h-8 px-2.5 bg-white border-slate-200 text-slate-700 hover:bg-slate-50 shadow-2xs font-semibold"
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
