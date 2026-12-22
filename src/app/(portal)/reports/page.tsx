"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { FileBarChart, FileText, FileSpreadsheet, UploadCloud, RefreshCw } from "lucide-react";
import { useAppData } from "@/components/providers/AppDataProvider";
import { Card, SectionTitle } from "@/components/ui/Card";
import { Select } from "@/components/ui/Select";
import { exportExecutivePdf, exportStoreDetailPdf, exportOfflineStoresPdf, exportAssetRegisterPdf } from "@/lib/reports/exportPdf";
import { exportExecutiveSummaryToExcel, exportStoresToExcel, exportWorkOrdersToExcel, exportSurveyToExcel } from "@/lib/reports/exportExcel";
import { fetchAllSerialHistory } from "@/lib/data";
import { priorityTierByStoreId } from "@/lib/installation";
import { canManageMasterData } from "@/lib/rbac";
import { zoneCode, regionFromZone } from "@/lib/recovery";
import { ZONES } from "@/lib/mockData";
import { useMonitoring } from "@/components/providers/MonitoringProvider";
import { buildLiveRows, countLiveStatuses, formatDateTime } from "@/lib/monitoring";

type ReportId = "asset" | "status" | "work" | "survey";

const REPORTS: { id: ReportId; name: string; sub: string; contents: string; scopeLabel: string }[] = [
  { id: "asset", name: "อุปกรณ์และซีเรียล", sub: "Asset Register · รายสาขา", contents: "รุ่นเครื่อง ซีเรียลปัจจุบัน ซีเรียลเก่า วันที่เปลี่ยน จำนวนกล้อง", scopeLabel: "สาขา" },
  { id: "status", name: "สถานะ DVR", sub: "Executive · Offline", contents: "Online / Partial / Offline และระยะเวลาที่ Offline", scopeLabel: "แสดง" },
  { id: "work", name: "งานซ่อม", sub: "Work Order Summary", contents: "สถานะงาน สถานะกล้อง สาเหตุ และหมายเหตุ", scopeLabel: "เลือกตาม" },
  { id: "survey", name: "แบบสำรวจ", sub: "Survey checklist ล่าสุด", contents: "DVR กล้อง การดูย้อนหลัง HDD และเหตุผลที่ Partial/Offline", scopeLabel: "เขต" },
];

export default function ReportsPage() {
  const { stores, audits, tickets, maintenance, workOrderBatches, recoveryStageHistory, installationProjects, role, loading, refreshAllData } =
    useAppData();
  const [report, setReport] = useState<ReportId>("asset");
  // One remembered choice per report, so switching reports keeps each one's scope.
  const [scopeByReport, setScopeByReport] = useState<Record<ReportId, string>>({ asset: "all", status: "all", work: "job", survey: "all" });
  const [assetArea, setAssetArea] = useState("");
  const [selectedStoreOption, setSelectedStoreOption] = useState("");
  const [selectedZone, setSelectedZone] = useState("");
  const [selectedSurveyZone, setSelectedSurveyZone] = useState("");
  // Defaults to the 50-store pilot job — the one with a known reference file.
  const [selectedBatchName, setSelectedBatchName] = useState("Job 1: 50-Store Pilot");
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [lastRefreshed, setLastRefreshed] = useState<Date | null>(null);
  // Status report uses the same sync status as Device Status.
  const { monitors, settings, stale, latestRun, refresh: refreshMonitoring } = useMonitoring();
  const liveRows = useMemo(() => buildLiveRows(stores, monitors, settings, stale), [stores, monitors, settings, stale]);
  const liveCounts = useMemo(() => countLiveStatuses(liveRows), [liveRows]);
  const lastSyncIso = latestRun?.ran_at ?? null;
  const tierByStore = useMemo(() => priorityTierByStoreId(installationProjects), [installationProjects]);

  // AppDataProvider fetches once per browser session — a report is meant to be
  // an accurate snapshot, so force a fresh pull when this page is opened.
  async function refresh() {
    setRefreshing(true);
    try {
      await Promise.all([refreshAllData(), refreshMonitoring()]);
      setLastRefreshed(new Date());
    } finally {
      setRefreshing(false);
    }
  }
  useEffect(() => {
    refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (loading) return <div className="text-sm text-ink-faint">Loading reports…</div>;

  const current = REPORTS.find((r) => r.id === report)!;
  const scope = scopeByReport[report];
  const offlineStores = stores.filter((s) => s.overall_status === "Offline" || s.overall_status === "Unknown");
  const selectedStore = stores.find((s) => s.store_code === selectedStoreOption.split(" — ")[0]);

  const scopes: Record<ReportId, [string, string][]> = {
    asset: [["all", "ทั้งหมด"], ["Top 20", "Top 20"], ["Top 50", "Top 50 (อันดับ 21–50)"], ["Top 1-50", "Top 1–50"], ["one", "สาขาเดียว"]],
    status: [["all", "ทุกสาขา"], ["offline", `เฉพาะ Offline และยังไม่เชื่อม (${offlineStores.length})`]],
    work: [["job", "ตาม Job"], ["zone", "ตามเขต"]],
    survey: [["all", "ทุกเขต"], ["zone", "เลือกเขต"]],
  };
  const scopeName = scopes[report].find(([v]) => v === scope)![1];

  const assetStores = stores
    .filter((s) => scope === "all" || (scope === "Top 1-50" ? tierByStore.has(s.id) : tierByStore.get(s.id) === scope))
    .filter((s) => !assetArea || zoneCode(s.zone) === assetArea || regionFromZone(s.zone) === assetArea)
    .sort((a, b) => a.store_code.localeCompare(b.store_code));

  const singleStore = report === "asset" && scope === "one";
  const hasExcel = !singleStore;
  const hasPdf = report === "asset" || report === "status";

  // Why the download buttons are off, if they are.
  let blocked = "";
  if (singleStore && !selectedStore) blocked = "เลือกสาขาก่อน";
  else if (report === "asset" && !singleStore && assetStores.length === 0) blocked = "ไม่มีสาขาตามที่เลือก";
  else if (report === "work" && scope === "job" && !workOrderBatches.some((b) => b.name === selectedBatchName)) blocked = "เลือก Job ก่อน";
  else if (report === "work" && scope === "zone" && !selectedZone) blocked = "เลือกเขตก่อน";
  else if (report === "survey" && scope === "zone" && !selectedSurveyZone) blocked = "เลือกเขตก่อน";

  let summary = `${current.name} · ${scopeName}`;
  if (report === "asset" && !singleStore) summary += `${assetArea ? ` · ${assetArea}` : ""} · ${assetStores.length} สาขา`;
  if (singleStore) summary = `รายละเอียดสาขาเดียว รวมประวัติซ่อม (PDF)${selectedStore ? ` · ${selectedStore.store_code} ${selectedStore.store_name}` : ""}`;
  if (report === "work") summary += ` · ${(scope === "job" ? selectedBatchName : selectedZone) || "—"}`;
  if (report === "survey" && scope === "zone") summary = `${current.name} · เขต ${selectedSurveyZone || "—"}`;

  async function downloadAsset(format: "excel" | "pdf") {
    const suffix = [scope === "all" ? "" : scope.toLowerCase().replace(" ", ""), assetArea.toLowerCase()].filter(Boolean).map((p) => `-${p}`).join("");
    setBusy(true);
    try {
      const extra = { tierByStore, history: await fetchAllSerialHistory() };
      if (format === "excel") await exportStoresToExcel(assetStores, `bata-asset-register${suffix}.xlsx`, extra);
      else exportAssetRegisterPdf(assetStores, extra, `bata-asset-register${suffix}.pdf`);
    } catch (e) {
      console.error("Asset Register export failed:", e);
      alert("สร้างไฟล์ไม่สำเร็จ (อ่านประวัติ Serial ไม่ได้หรือเกิดข้อผิดพลาด) กรุณาลองใหม่");
    } finally {
      setBusy(false);
    }
  }

  async function downloadExcel() {
    if (report === "asset") return downloadAsset("excel");
    setBusy(true);
    try {
      await buildExcel();
    } catch (e) {
      console.error("Excel export failed:", e);
      alert("สร้างไฟล์ไม่สำเร็จ กรุณาลองใหม่");
    } finally {
      setBusy(false);
    }
  }

  async function buildExcel() {
    if (report === "status") {
      if (scope === "offline") await exportStoresToExcel(offlineStores, "bata-offline-stores.xlsx");
      else await exportExecutiveSummaryToExcel(liveRows, lastSyncIso, tickets, recoveryStageHistory);
      return;
    }
    if (report === "work") {
      if (scope === "zone") {
        const zoneStores = stores.filter((s) => zoneCode(s.zone) === selectedZone);
        await exportWorkOrdersToExcel(zoneStores, tickets, recoveryStageHistory, `zone-${selectedZone}-store-detail.xlsx`);
      } else {
        const batch = workOrderBatches.find((b) => b.name === selectedBatchName);
        if (!batch) return;
        const batchStores = stores.filter((s) => s.batch_id === batch.id);
        await exportWorkOrdersToExcel(batchStores, tickets, recoveryStageHistory, `${batch.name.replace(/[^\w\- ]+/g, "").trim()}.xlsx`);
      }
      return;
    }
    const zone = scope === "zone" ? selectedSurveyZone : "";
    const surveyStores = zone ? stores.filter((s) => zoneCode(s.zone) === zone) : stores;
    await exportSurveyToExcel(surveyStores, audits, zone ? `bata-survey-report-zone-${zone}.xlsx` : "bata-survey-report.xlsx");
  }

  function downloadPdf() {
    if (singleStore) {
      if (selectedStore) exportStoreDetailPdf(selectedStore, maintenance.filter((r) => r.store_id === selectedStore.id));
      return;
    }
    if (report === "asset") return void downloadAsset("pdf");
    if (scope === "offline") exportOfflineStoresPdf(stores);
    else exportExecutivePdf(liveRows, lastSyncIso);
  }

  const zoneOptions = ZONES.map((z) => z.code);
  const disabled = busy || !!blocked;

  return (
    <div className="space-y-4">
      <div className="flex items-end justify-between flex-wrap gap-3">
        <div>
          <SectionTitle icon={FileBarChart}>Reports</SectionTitle>
          <p className="text-sm text-ink-soft dark:text-white/60">เลือกรายงาน เลือกสาขา แล้วดาวน์โหลด</p>
        </div>
        {canManageMasterData(role) && (
          <Link
            href="/reports/import"
            className="flex items-center gap-1.5 text-xs font-medium border border-black/10 dark:border-white/10 rounded-md px-3 py-2 bg-surface dark:bg-white/5 hover:bg-surface-muted"
          >
            <UploadCloud size={13} /> Import Excel / CSV
          </Link>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 items-start">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 gap-2">
          {REPORTS.map((r) => (
            <button
              key={r.id}
              type="button"
              aria-pressed={r.id === report}
              onClick={() => setReport(r.id)}
              className={`text-left rounded-card border-2 px-4 py-3 ${
                r.id === report
                  ? "border-brand bg-brand-50 dark:bg-brand/20"
                  : "border-black/5 dark:border-white/10 bg-surface dark:bg-white/5 hover:border-brand/40"
              }`}
            >
              <span className="block text-base font-semibold">{r.name}</span>
              <span className="block text-xs text-ink-soft dark:text-white/60">{r.sub}</span>
            </button>
          ))}
        </div>

        <Card className="p-6 lg:col-span-2 space-y-5">
          <div>
            <h2 className="text-xl font-semibold">{current.name}</h2>
            <p className="text-sm text-ink-soft dark:text-white/60">{current.contents}</p>
          </div>

          <div className="space-y-3">
            <div className="text-sm font-semibold">{current.scopeLabel}</div>
            <div className="flex flex-wrap gap-2">
              {scopes[report].map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={value === scope}
                  onClick={() => setScopeByReport((prev) => ({ ...prev, [report]: value }))}
                  className={`min-h-[40px] rounded-full border px-4 text-sm font-medium ${
                    value === scope
                      ? "border-ink bg-ink text-white dark:border-white dark:bg-white dark:text-ink"
                      : "border-black/15 dark:border-white/20 hover:bg-surface-muted dark:hover:bg-white/5"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {report === "asset" && !singleStore && (
              <div className="flex items-center gap-2 text-sm text-ink-soft dark:text-white/60">
                พื้นที่
                <Select value={assetArea} onChange={setAssetArea} options={["Bangkok", "Upcountry", ...zoneOptions]} placeholder="ทุกพื้นที่" />
              </div>
            )}
            {singleStore && (
              <Select
                value={selectedStoreOption}
                onChange={setSelectedStoreOption}
                options={stores.map((s) => `${s.store_code} — ${s.store_name}`)}
                placeholder="เลือกสาขา"
              />
            )}
            {report === "work" && scope === "job" && (
              <Select value={selectedBatchName} onChange={setSelectedBatchName} options={workOrderBatches.map((b) => b.name)} placeholder="เลือก Job" />
            )}
            {report === "work" && scope === "zone" && (
              <Select value={selectedZone} onChange={setSelectedZone} options={zoneOptions} placeholder="เลือกเขต" />
            )}
            {report === "survey" && scope === "zone" && (
              <Select value={selectedSurveyZone} onChange={setSelectedSurveyZone} options={zoneOptions} placeholder="เลือกเขต" />
            )}
          </div>

          <div className="rounded-lg bg-surface-muted dark:bg-white/5 px-4 py-3">
            <div className="text-xs text-ink-soft dark:text-white/60">จะได้ไฟล์</div>
            <div className="text-sm font-semibold">{summary}</div>
            {blocked && <div className="text-xs text-brand mt-1">{blocked}</div>}
          </div>

          <div className="flex flex-wrap gap-3">
            {hasExcel && (
              <button
                type="button"
                disabled={disabled}
                onClick={downloadExcel}
                className="flex-1 min-w-[180px] min-h-[48px] flex items-center justify-center gap-2 rounded-lg bg-brand text-white font-semibold hover:bg-brand-dark disabled:opacity-40"
              >
                <FileSpreadsheet size={16} /> ดาวน์โหลด Excel
              </button>
            )}
            {hasPdf && (
              <button
                type="button"
                disabled={disabled}
                onClick={downloadPdf}
                className="flex-1 min-w-[180px] min-h-[48px] flex items-center justify-center gap-2 rounded-lg border border-brand text-brand font-semibold hover:bg-brand-50 dark:hover:bg-brand/20 disabled:opacity-40"
              >
                <FileText size={16} /> ดาวน์โหลด PDF
              </button>
            )}
          </div>
        </Card>
      </div>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-soft dark:text-white/60">
        <span>
          สถานะล่าสุด: Online {liveCounts.Online} · Partial {liveCounts.CameraIssue} · Offline {liveCounts.Offline} · Not monitored{" "}
          {liveCounts.NotMonitored} (sync {formatDateTime(lastSyncIso) || "ยังไม่เคย"})
        </span>
        <button onClick={refresh} disabled={refreshing} className="flex items-center gap-1 hover:text-brand disabled:opacity-60">
          <RefreshCw size={11} className={refreshing ? "animate-spin" : ""} />
          {refreshing ? "Refreshing…" : "Refresh data"}
        </button>
        {!refreshing && lastRefreshed && <span>as of {lastRefreshed.toLocaleTimeString("th-TH", { hour: "2-digit", minute: "2-digit" })}</span>}
      </div>
    </div>
  );
}
