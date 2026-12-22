"use client";

import { FileSpreadsheet, FileText } from "lucide-react";
import { useMemo } from "react";
import { useAppData } from "@/components/providers/AppDataProvider";
import { exportStoresToExcel, exportMaintenanceToExcel } from "@/lib/reports/exportExcel";
import { exportOfflineStoresPdf, exportAssetRegisterPdf } from "@/lib/reports/exportPdf";
import { fetchAllSerialHistory } from "@/lib/data";
import { priorityTierByStoreId } from "@/lib/installation";
import type { StoreWithAssets } from "@/types/database";

export function ExportButtons({
  stores,
  reportType,
  fileSuffix = "",
}: {
  stores: StoreWithAssets[];
  reportType: "asset-register" | "offline" | "maintenance";
  /** Added to the Asset Register file name, e.g. "-top20". */
  fileSuffix?: string;
}) {
  const { maintenance, installationProjects } = useAppData();
  const tierByStore = useMemo(() => priorityTierByStoreId(installationProjects), [installationProjects]);
  const storeMap = new Map(stores.map((s) => [s.id, s]));

  async function assetRegisterExtra() {
    try {
      return { tierByStore, history: await fetchAllSerialHistory() };
    } catch (e) {
      console.error("fetchAllSerialHistory failed:", e);
      alert("อ่านประวัติ Serial ไม่สำเร็จ ยังไม่ได้สร้างไฟล์ กรุณาลองใหม่");
      return null;
    }
  }

  async function handleExcel() {
    if (reportType === "maintenance") {
      exportMaintenanceToExcel(maintenance.filter((r) => storeMap.has(r.store_id)), storeMap);
    } else if (reportType === "asset-register") {
      const extra = await assetRegisterExtra();
      if (extra) exportStoresToExcel(stores, `bata-asset-register${fileSuffix}.xlsx`, extra);
    } else {
      exportStoresToExcel(stores);
    }
  }

  async function handlePdf() {
    if (reportType === "offline") return exportOfflineStoresPdf(stores);
    const extra = await assetRegisterExtra();
    if (extra) exportAssetRegisterPdf(stores, extra, `bata-asset-register${fileSuffix}.pdf`);
  }

  return (
    <div className="flex items-center gap-2">
      <button
        onClick={handleExcel}
        className="flex items-center gap-1.5 text-xs font-medium border border-black/10 dark:border-white/10 rounded-md px-3 py-1.5 hover:bg-surface-muted dark:hover:bg-white/5"
      >
        <FileSpreadsheet size={13} className="text-status-healthy" /> Excel
      </button>
      <button
        onClick={handlePdf}
        className="flex items-center gap-1.5 text-xs font-medium border border-black/10 dark:border-white/10 rounded-md px-3 py-1.5 hover:bg-surface-muted dark:hover:bg-white/5"
      >
        <FileText size={13} className="text-brand" /> PDF
      </button>
    </div>
  );
}
