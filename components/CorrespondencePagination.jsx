"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";

/**
 * Shared RTL pagination bar for correspondence lists (renders only when totalCount > pageSize).
 */
export default function CorrespondencePagination({
    currentPage,
    totalCount,
    pageSize = 10,
    onPageChange,
    loading = false,
}) {
    if (!totalCount || totalCount <= pageSize) return null;

    const totalPages = Math.ceil(totalCount / pageSize);
    const startItem = (currentPage - 1) * pageSize + 1;
    const endItem = Math.min(currentPage * pageSize, totalCount);

    const getVisiblePages = () => {
        if (totalPages <= 7) {
            return Array.from({ length: totalPages }, (_, i) => i + 1);
        }

        const pages = [1];
        const left = Math.max(2, currentPage - 1);
        const right = Math.min(totalPages - 1, currentPage + 1);

        if (left > 2) pages.push("ellipsis-left");
        for (let p = left; p <= right; p++) pages.push(p);
        if (right < totalPages - 1) pages.push("ellipsis-right");
        pages.push(totalPages);

        return pages;
    };

    const handleChange = (page) => {
        if (loading || page < 1 || page > totalPages || page === currentPage) return;
        onPageChange(page);
    };

    return (
        <div
            dir="rtl"
            className="flex flex-col sm:flex-row items-center justify-between gap-4 px-6 py-4 bg-slate-50/80 border-t border-slate-100"
        >
            <p className="text-xs font-bold text-slate-500">
                عرض <span className="text-slate-800">{startItem}</span> -{" "}
                <span className="text-slate-800">{endItem}</span> من أصل{" "}
                <span className="text-slate-800">{totalCount}</span> مكاتبة
            </p>

            <div className="flex items-center gap-1.5 flex-wrap justify-center">
                <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => handleChange(currentPage - 1)}
                    disabled={loading || currentPage <= 1}
                    className="h-9 px-3 rounded-xl border-slate-200 bg-white text-slate-700 hover:bg-slate-100 font-bold text-xs gap-1"
                >
                    <ChevronRight className="w-4 h-4" />
                    السابق
                </Button>

                {getVisiblePages().map((item) =>
                    typeof item === "string" ? (
                        <span key={item} className="px-2 text-slate-400 font-bold text-xs select-none">
                            ...
                        </span>
                    ) : (
                        <Button
                            key={item}
                            type="button"
                            variant={item === currentPage ? "default" : "outline"}
                            size="sm"
                            onClick={() => handleChange(item)}
                            disabled={loading}
                            className={`h-9 w-9 p-0 rounded-xl font-bold text-xs transition-all ${
                                item === currentPage
                                    ? "bg-slate-900 text-white hover:bg-slate-800 shadow-sm"
                                    : "border-slate-200 bg-white text-slate-700 hover:bg-slate-100"
                            }`}
                        >
                            {item}
                        </Button>
                    )
                )}

                <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => handleChange(currentPage + 1)}
                    disabled={loading || currentPage >= totalPages}
                    className="h-9 px-3 rounded-xl border-slate-200 bg-white text-slate-700 hover:bg-slate-100 font-bold text-xs gap-1"
                >
                    التالي
                    <ChevronLeft className="w-4 h-4" />
                </Button>
            </div>
        </div>
    );
}
