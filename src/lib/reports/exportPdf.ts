import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";
import { BATA_LOGO_PNG, BATA_LOGO_WIDTH, BATA_LOGO_HEIGHT } from "@/lib/reports/logo";
import type { PriorityTier } from "@/lib/installation";
import { currentSerialChange } from "@/lib/reports/serialHistory";
import type { StoreWithAssets, MaintenanceRecord, DeviceSerialChange } from "@/types/database";
import { regionFromZone, zoneCode } from "@/lib/recovery";
import { getStatusLabel } from "@/components/ui/Badge";
import { countLiveStatuses, formatDateTime, type LiveRow } from "@/lib/monitoring";
import { REPORT_STATUS_LABEL, formatDurationEn, lastUpdated, sortForReport } from "@/lib/reports/liveStatus";

const BRAND_RED = "#D71920";

// Shared white/red table look for every PDF report.
const TABLE_THEME = {
  theme: "grid" as const,
  headStyles: { fillColor: [215, 25, 32] as [number, number, number], textColor: 255, fontStyle: "bold" as const },
  styles: { lineColor: [227, 196, 198] as [number, number, number], lineWidth: 0.1, textColor: 51 },
  alternateRowStyles: { fillColor: [253, 235, 236] as [number, number, number] },
  margin: { top: 28, left: 14, right: 14, bottom: 14 },
};
const TABLE_STYLES = { lineColor: [227, 196, 198] as [number, number, number], lineWidth: 0.1, textColor: 51 };

function header(doc: jsPDF, title: string) {
  const width = doc.internal.pageSize.getWidth();
  const logoWidth = 36;
  doc.addImage(BATA_LOGO_PNG, "PNG", 14, 8, logoWidth, (logoWidth * BATA_LOGO_HEIGHT) / BATA_LOGO_WIDTH, "bata-logo", "FAST");
  doc.setTextColor(BRAND_RED);
  doc.setFontSize(15);
  doc.text(title, width - 14, 13, { align: "right" });
  doc.setTextColor("#5C5C5C");
  doc.setFontSize(8);
  doc.text("BATA Thailand · CCTV Command Center", width - 14, 18, { align: "right" });
  doc.setDrawColor(BRAND_RED);
  doc.setLineWidth(0.8);
  doc.line(14, 21, width - 14, 21);
  doc.setTextColor("#333333");
}

// Run last, so pages added by long tables get the header too.
function finish(doc: jsPDF, title: string) {
  const pageCount = doc.getNumberOfPages();
  const width = doc.internal.pageSize.getWidth();
  const height = doc.internal.pageSize.getHeight();
  for (let i = 1; i <= pageCount; i++) {
    doc.setPage(i);
    header(doc, title);
    doc.setDrawColor(BRAND_RED);
    doc.setLineWidth(0.3);
    doc.line(14, height - 12, width - 14, height - 12);
    doc.setFontSize(8);
    doc.setTextColor("#8A8A8A");
    doc.text(`Generated ${new Date().toLocaleDateString("en-GB")} · Page ${i} of ${pageCount}`, 14, height - 8);
  }
}

// Same column set as exportStoresToExcel (the Excel export) — kept in sync
// so the two buttons never disagree on what "Asset Register" contains.
export function exportAssetRegisterPdf(
  stores: StoreWithAssets[],
  { tierByStore, history }: { tierByStore: Map<string, PriorityTier>; history: DeviceSerialChange[] },
  filename = "bata-asset-register.pdf"
) {
  const doc = new jsPDF({ orientation: "landscape" });
  const title = "Asset Register";

  autoTable(doc, {
    ...TABLE_THEME,
    startY: 28,
    head: [["Store Code", "Store Name", "Top", "Region", "Zone", "Status", "NVR Brand", "NVR Model", "NVR Serial", "Previous Serial", "Changed On", "NVR Online", "Cameras Total", "HDD Capacity"]],
    body: stores.map((s) => {
      const change = currentSerialChange(s, history);
      return [
      s.store_code,
      s.store_name,
      tierByStore.get(s.id) ?? "",
      regionFromZone(s.zone),
      zoneCode(s.zone),
      getStatusLabel(s.overall_status),
      s.asset?.nvr_brand ?? "",
      s.asset?.nvr_model ?? "",
      s.asset?.nvr_serial ?? "",
      change?.old_serial ?? "",
      change?.changed_on ?? "",
      s.asset?.nvr_online ? "Yes" : "No",
      s.asset?.camera_total != null ? String(s.asset.camera_total) : "",
      s.asset?.hdd_capacity ?? "",
      ];
    }),
    styles: { ...TABLE_STYLES, fontSize: 7 },
  });

  finish(doc, title);
  doc.save(filename);
}

/**
 * Executive Report — DVR status from the iVMS sync, same four groups and
 * numbers as the Device Status / Dashboard cards (decision 2026-10-14).
 * `lastSyncIso` = when the iVMS script last ran (monitor_runs.ran_at).
 */
export function exportExecutivePdf(rows: LiveRow[], lastSyncIso: string | null) {
  const doc = new jsPDF();
  const title = "Executive Report";

  const c = countLiveStatuses(rows);
  doc.setFontSize(11);
  doc.text(`Total stores: ${rows.length}`, 14, 30);
  doc.setFontSize(9);
  doc.text(`Last status sync: ${formatDateTime(lastSyncIso) || "never"} (Bangkok time)`, 14, 36);

  autoTable(doc, {
    ...TABLE_THEME,
    startY: 41,
    head: [["DVR Status", "Stores"]],
    body: [
      ["Online", String(c.Online)],
      ["Partial - camera repair", String(c.CameraIssue)],
      ["Offline", String(c.Offline)],
      ["Not monitored", String(c.NotMonitored)],
    ],
  });

  const y = (doc as any).lastAutoTable.finalY + 10;
  autoTable(doc, {
    ...TABLE_THEME,
    startY: y,
    head: [["Store Code", "Store Name", "Zone", "DVR Status", "Offline for", "Last updated"]],
    body: sortForReport(rows).map((r) => [
      r.store.store_code,
      r.store.store_name,
      r.zone,
      REPORT_STATUS_LABEL[r.status],
      formatDurationEn(r.offlineMinutes),
      lastUpdated(r),
    ]),
    styles: { ...TABLE_STYLES, fontSize: 8 },
  });

  finish(doc, title);
  doc.save("bata-executive-report.pdf");
}

export function exportStoreDetailPdf(store: StoreWithAssets, records: MaintenanceRecord[]) {
  const doc = new jsPDF();
  const title = `Store Detail — ${store.store_code}`;

  doc.setFontSize(12);
  doc.text(`${store.store_name} (${store.store_code})`, 14, 30);
  doc.setFontSize(9);
  doc.text(`${regionFromZone(store.zone)} / Zone ${zoneCode(store.zone)} — ${store.province ?? ""}`, 14, 36);
  doc.text(`Overall Status: ${getStatusLabel(store.overall_status)}`, 14, 42);

  autoTable(doc, {
    ...TABLE_THEME,
    startY: 48,
    head: [["NVR", "Camera", "Storage", "Network"]],
    body: [[
      `${store.asset?.nvr_brand ?? ""} ${store.asset?.nvr_model ?? ""}\nSN ${store.asset?.nvr_serial ?? ""}`,
      `${store.asset?.camera_working ?? 0}/${store.asset?.camera_total ?? 0} working`,
      `${store.asset?.hdd_capacity ?? ""} (${store.asset?.hdd_status ?? ""})`,
      `${store.asset?.isp ?? ""} / ${store.asset?.internet_type ?? ""}`,
    ]],
    styles: { ...TABLE_STYLES, fontSize: 8 },
  });

  const y = (doc as any).lastAutoTable.finalY + 10;
  doc.setFontSize(10);
  doc.text("Maintenance History", 14, y);
  autoTable(doc, {
    ...TABLE_THEME,
    startY: y + 4,
    head: [["Date", "Problem", "Resolution", "Cost (THB)", "Technician"]],
    body: records.map((r) => [r.issue_date, r.problem ?? "", r.resolution ?? "", r.cost.toLocaleString(), r.technician ?? ""]),
    styles: { ...TABLE_STYLES, fontSize: 8 },
  });

  finish(doc, title);
  doc.save(`bata-store-${store.store_code}.pdf`);
}

export function exportOfflineStoresPdf(stores: StoreWithAssets[]) {
  const doc = new jsPDF();
  const title = "Offline Store Report";

  const offline = stores.filter((s) => s.overall_status === "Offline" || s.overall_status === "Unknown");
  doc.setFontSize(11);
  doc.text(`${offline.length} store(s) offline or unknown`, 14, 30);

  autoTable(doc, {
    ...TABLE_THEME,
    startY: 36,
    head: [["Store Code", "Store Name", "Zone", "Status", "Supplier", "NVR Online", "Last Verified"]],
    body: offline.map((s) => [
      s.store_code,
      s.store_name,
      zoneCode(s.zone),
      getStatusLabel(s.overall_status),
      s.supplierName,
      s.asset?.nvr_online ? "Yes" : "No",
      s.hikconnect?.last_verified_date ?? "—",
    ]),
    styles: { ...TABLE_STYLES, fontSize: 8 },
  });

  finish(doc, title);
  doc.save("bata-offline-stores.pdf");
}
