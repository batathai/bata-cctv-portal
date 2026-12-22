import * as XLSX from "xlsx";
import type { StoreWithAssets, MaintenanceRecord, IncidentTicket, RecoveryStatus, RecoveryStageHistoryEntry, AuditRecord, DeviceSerialChange } from "@/types/database";
import type { PriorityTier } from "@/lib/installation";
import { currentSerialChange } from "@/lib/reports/serialHistory";
import { regionFromZone, zoneCode, deriveRecoveryStatus, getEffectiveRecoveryStage, needsRepair, hasWorkOrder } from "@/lib/recovery";
import { getStatusLabel } from "@/components/ui/Badge";
import { countLiveStatuses, formatDateTime, type LiveRow } from "@/lib/monitoring";
import { REPORT_STATUS_LABEL, formatDurationEn, lastUpdated, sortForReport } from "@/lib/reports/liveStatus";

function download(wb: XLSX.WorkBook, filename: string) {
  XLSX.writeFile(wb, filename);
}

// Trimmed from the original ~20-column dump down to what was asked to be
// kept: dropped HDD Status, Playback Status, ISP, Hik-Connect Status,
// Hik-Connect Owner, Cameras Working, Cameras Failed, Province, Supplier —
// everything else (including NVR Brand/Model/Serial/Online, Cameras Total,
// HDD Capacity) stays, since those were never asked to be removed.
export function exportStoresToExcel(
  stores: StoreWithAssets[],
  filename = "bata-asset-register.xlsx",
  // Asset Register only: adds the Top and old-serial columns plus a history sheet.
  extra?: { tierByStore: Map<string, PriorityTier>; history: DeviceSerialChange[] }
) {
  const rows = stores.map((s) => {
    const change = extra && currentSerialChange(s, extra.history);
    return {
    "Store Code": s.store_code,
    "Store Name": s.store_name,
    ...(extra && { Top: extra.tierByStore.get(s.id) ?? "" }),
    Region: regionFromZone(s.zone),
    Zone: zoneCode(s.zone),
    Status: getStatusLabel(s.overall_status),
    "NVR Brand": s.asset?.nvr_brand ?? "",
    "NVR Model": s.asset?.nvr_model ?? "",
    "NVR Serial": s.asset?.nvr_serial ?? "",
    ...(extra && { "Previous Serial": change?.old_serial ?? "", "Serial Changed On": change?.changed_on ?? "" }),
    "NVR Online": s.asset?.nvr_online ? "Yes" : "No",
    "Cameras Total": s.asset?.camera_total ?? "",
    "HDD Capacity": s.asset?.hdd_capacity ?? "",
    };
  });
  const ws = XLSX.utils.json_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Asset Register");
  if (extra) {
    const historyRows = stores.flatMap((s) =>
      extra.history
        .filter((h) => h.store_id === s.id)
        .reverse() // oldest first within a store
        .map((h) => ({
          "Store Code": s.store_code,
          "Store Name": s.store_name,
          Top: extra.tierByStore.get(s.id) ?? "",
          "Old Serial": h.old_serial ?? "",
          "New Serial": h.new_serial,
          "Changed On": h.changed_on,
          Source: h.source,
          Note: h.note ?? "",
        }))
    );
    const header = ["Store Code", "Store Name", "Top", "Old Serial", "New Serial", "Changed On", "Source", "Note"];
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(historyRows, { header }), "Serial History");
  }
  download(wb, filename);
}

export function exportMaintenanceToExcel(records: MaintenanceRecord[], storeMap: Map<string, StoreWithAssets>, filename = "bata-maintenance-history.xlsx") {
  const rows = records.map((r) => ({
    "Ticket Ref": r.ticket_ref,
    "Store Code": storeMap.get(r.store_id)?.store_code,
    "Store Name": storeMap.get(r.store_id)?.store_name,
    Date: r.issue_date,
    Vendor: r.vendor,
    Problem: r.problem,
    "Root Cause": r.root_cause,
    Resolution: r.resolution,
    "Cost (THB)": r.cost,
    Technician: r.technician,
  }));
  const ws = XLSX.utils.json_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Maintenance History");
  download(wb, filename);
}

// deriveRecoveryStatus(store) reads `recovery_status` — a category set once
// at import time — falling back to raw asset fields if it's null. It does
// NOT know about `overall_status`, the field EditableStatusBadge actually
// writes to everywhere else in the app (Asset Register, Work Orders,
// Dashboard, Status, Store Detail). Once someone manually flips a store's
// status to Offline/Partial there, `recovery_status` is never updated to
// match, so deriveRecoveryStatus keeps reporting "Normal" forever — e.g.
// store 54022 (Central Mahachai) exported as Online Status "Online" /
// Cause "ใช้งานปกติ" here while the app itself showed it as Offline.
// `overall_status` is the live, single source of truth (see
// EditableStatusBadge's comment), so every label below is anchored to it —
// deriveRecoveryStatus is only used to add finer detail (which kind of
// problem) when it doesn't contradict that live status.
const CAUSE_LABEL: Record<RecoveryStatus, string> = {
  Normal: "ใช้งานปกติ ",
  "Camera Issue": "CCTV Camera Failure",
  "DVR Failure": "DVR Failure",
  "Device Not Registered": "Device Not Registered",
};

function onlineStatusLabel(store: StoreWithAssets): "Online" | "Offline" | "Unknown" {
  if (store.overall_status === "Offline") return "Offline";
  if (store.overall_status === "Unknown") return "Unknown";
  return "Online"; // Healthy or Partial — the NVR itself is still reachable, only camera coverage may be degraded
}

function cameraStatusLabel(store: StoreWithAssets): "OK" | "Partial" | "Not Work" {
  if (store.overall_status === "Healthy") return "OK";
  if (store.overall_status === "Partial") return "Partial";
  return "Not Work"; // Offline or Unknown
}

function causeLabel(store: StoreWithAssets): string {
  const derived = deriveRecoveryStatus(store);
  // Trust the finer Camera Issue / DVR Failure / Device Not Registered
  // classification only when it agrees the store actually has a problem.
  // If overall_status says something's wrong but recovery_status was never
  // updated to match (still reads "Normal"), report the real live status
  // instead of the stale "ใช้งานปกติ".
  if (store.overall_status !== "Healthy" && derived === "Normal") {
    return getStatusLabel(store.overall_status);
  }
  return CAUSE_LABEL[derived];
}

// Most recent note left against this store — current-stage remarks and
// actual stage-transition notes alike, whichever was logged last. Shared by
// both exportWorkOrdersToExcel and exportExecutiveSummaryToExcel so the two
// files never disagree on what a store's Remark says.
function latestNoteFor(storeId: string, history: RecoveryStageHistoryEntry[]): string | undefined {
  return [...history]
    .filter((h) => h.store_id === storeId && h.note)
    .sort((a, b) => (a.changed_at < b.changed_at ? 1 : -1))[0]?.note ?? undefined;
}

/**
 * Matches the exact column layout of the team's own "50 Stores Summary"
 * reference file (Code / Store Name / DM / Status / Online Status / Camera
 * Status / Cause), plus a Remark column — every value
 * is computed live from the current store + ticket + stage-history state,
 * not the original import snapshot. That's intentional: a store that's
 * since been fixed and Completed will show "ใช้งานปกติ"/"OK"/"Online" here
 * even though the original reference file recorded it as "DVR Failure" —
 * this export reflects the CURRENT Work Order state. `history` should be
 * the full recoveryStageHistory list (unfiltered — this function filters
 * per store itself).
 */
export function exportWorkOrdersToExcel(
  stores: StoreWithAssets[],
  tickets: IncidentTicket[],
  history: RecoveryStageHistoryEntry[],
  filename = "work-orders-summary.xlsx"
) {
  const rows = stores.map((s) => {
    const stage = getEffectiveRecoveryStage(s, tickets);
    return {
      Code: s.store_code,
      "Store Name": s.store_name,
      DM: zoneCode(s.zone),
      Status: stage === "Completed" ? "Closed" : "Open",
      "Online Status": onlineStatusLabel(s),
      "Camera Status": cameraStatusLabel(s),
      Cause: causeLabel(s),
      Remark: latestNoteFor(s.id, history) ?? s.recovery_notes ?? "",
    };
  });
  const ws = XLSX.utils.json_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Work Orders Summary");
  download(wb, filename);
}

/**
 * "Healthy"/"Health Score" are internal keys/metrics that don't exist
 * anywhere in the actual product UI — the app only ever shows the person
 * Online/Partial/Offline/Unknown (see the status-edit dropdown on any store),
 * and no numeric score at all. This export mirrors exactly that: real status
 * labels via getStatusLabel (the same mapping the on-screen badges use), no
 * score/points anywhere.
 *
 * "Store Status" also carries the Work Order Summary columns (Work Order
 * Status / Online Status / Camera Status / Cause / Remark) — matched onto
 * each row by store code, same as the Work Orders Summary export, so the
 * two never need to be merged by hand. `tickets`/`history` are optional so
 * existing callers that only pass `stores` still compile; without them
 * those five columns are simply left blank for every row. Stores that were
 * never part of any Work Order (needsRepair false — never had an issue,
 * never got a ticket, never got a recovery_stage) are also left blank
 * rather than computed, since getEffectiveRecoveryStage would otherwise
 * default them to "Waiting Vendor Quote" / "Open" — misleading for a store
 * that was simply always fine.
 */
/**
 * Executive Report (Excel) — DVR status from the iVMS sync, same groups and
 * numbers as Device Status / Dashboard (decision 2026-10-14), plus each
 * store's work order columns as before.
 */
export function exportExecutiveSummaryToExcel(
  rows: LiveRow[],
  lastSyncIso: string | null,
  tickets: IncidentTicket[] = [],
  history: RecoveryStageHistoryEntry[] = [],
  filename = "bata-executive-summary.xlsx"
) {
  const c = countLiveStatuses(rows);
  const summaryRows = [
    { Metric: "Last status sync (Bangkok time)", Value: formatDateTime(lastSyncIso) || "never" },
    { Metric: "Total Stores", Value: rows.length },
    { Metric: "Online", Value: c.Online },
    { Metric: "Partial - camera repair", Value: c.CameraIssue },
    { Metric: "Offline", Value: c.Offline },
    { Metric: "Not monitored", Value: c.NotMonitored },
  ];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(summaryRows), "Summary");
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(
      sortForReport(rows).map((r) => {
        const s = r.store;
        // Real work orders only (open ticket or a stage someone set). needsRepair()
        // also guesses from old import / asset fields, which marked stores with
        // no job as "Open" (found 2026-10-14).
        const inWorkOrder = hasWorkOrder(s, tickets);
        const stage = inWorkOrder ? getEffectiveRecoveryStage(s, tickets) : null;
        return {
          "Store Code": s.store_code,
          "Store Name": s.store_name,
          Region: regionFromZone(s.zone),
          Zone: zoneCode(s.zone),
          "DVR Status": REPORT_STATUS_LABEL[r.status],
          "Offline For": formatDurationEn(r.offlineMinutes),
          "Last Updated": lastUpdated(r),
          "Work Order Status": stage ? (stage === "Completed" ? "Closed" : "Open") : "",
          Cause: inWorkOrder ? causeLabel(s) : "",
          Remark: inWorkOrder ? latestNoteFor(s.id, history) ?? s.recovery_notes ?? "" : "",
        };
      })
    ),
    "Store Status"
  );
  download(wb, filename);
}

/** Most recent survey (audit_history row) for a store, or null if it's never been surveyed. */
function latestAuditFor(storeId: string, audits: AuditRecord[]): AuditRecord | null {
  const forStore = audits.filter((a) => a.store_id === storeId);
  if (forStore.length === 0) return null;
  return [...forStore].sort((a, b) => (a.audit_date < b.audit_date ? 1 : -1))[0];
}

/**
 * One row per store, every Survey checklist field — the device state a
 * survey checks (NVR online, cameras, playback, HDD) comes from the LIVE
 * `cctv_assets` record, since every survey writes straight into it via
 * editAssetDetails (see submitSurvey's comment) — so this is always the
 * current state, not a stale snapshot from whenever the store was last
 * surveyed. The fields with no Asset Register home (footage-retention
 * check, Hik-Connect/live-view check, DVR date/time check, Partial/Offline
 * reason, notes) come from that store's most recent audit_history row
 * instead, and are blank for a store that's never been surveyed.
 */
export function exportSurveyToExcel(stores: StoreWithAssets[], audits: AuditRecord[], filename = "bata-survey-report.xlsx") {
  const rows = stores.map((s) => {
    const latest = latestAuditFor(s.id, audits);
    return {
      "Store Code": s.store_code,
      "Store Name": s.store_name,
      Region: regionFromZone(s.zone),
      Zone: zoneCode(s.zone),
      "Last Checked": latest?.audit_date ?? "Never",
      Status: getStatusLabel(s.overall_status),
      "DVR/NVR Online": s.asset ? (s.asset.nvr_online ? "Yes" : "No") : "",
      "Cameras Working": s.asset ? `${s.asset.camera_working}/${s.asset.camera_total}` : "",
      "Playback Status": s.asset?.playback_status ?? "",
      "HDD Capacity": s.asset?.hdd_capacity ?? "",
      "HDD Status": s.asset?.hdd_status ?? "",
      "Footage Retention Seen (days)": latest?.retention_days_seen ?? "",
      "Hik-Connect / Live View": latest?.hikconnect_result ?? "",
      "DVR Date/Time Correct": latest ? (latest.date_correct == null ? "" : latest.date_correct ? "Yes" : "No") : "",
      "Partial Reason": latest?.partial_reason ?? "",
      "Offline Reason": latest?.offline_reason ?? "",
      Notes: latest?.notes ?? "",
    };
  });
  const ws = XLSX.utils.json_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Survey Report");
  download(wb, filename);
}
