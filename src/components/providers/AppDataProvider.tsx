"use client";

import React, { createContext, useContext, useEffect, useMemo, useState } from "react";
import {
  fetchStores,
  fetchMaintenance,
  fetchAudits,
  fetchVendorQuotations,
  fetchIncidentTickets,
  fetchAttachments,
  fetchRecoveryStageHistory,
  fetchWorkOrderBatches,
  fetchInstallationProjects,
  fetchInstallationStageHistory,
} from "@/lib/data";
import { fetchCurrentProfile } from "@/lib/profile";
import { type UserRole, ROLE_LABELS } from "@/lib/rbac";
import { createClient, isSupabaseConfigured } from "@/lib/supabase/client";
import type {
  StoreWithAssets,
  MaintenanceRecord,
  AuditRecord,
  VendorQuotation,
  IncidentTicket,
  Attachment,
  AttachmentFolder,
  RecoveryStageHistoryEntry,
  WorkOrderBatch,
  InstallationProject,
  InstallationStageHistoryEntry,
  InstallationStage,
} from "@/types/database";
import { SUPPLIERS } from "@/lib/mockData";
import {
  buildImportRows,
  applyBatchToStores,
  revertBatchFromStores,
  applyBatchToMaintenance,
  revertBatchFromMaintenance,
  type ImportBatch,
  type TargetTable,
} from "@/lib/importHistory";
import {
  upsertStoresToSupabase,
  upsertCctvAssetsToSupabase,
  insertMaintenanceRecords,
  deleteStoreByCode,
  updateStoreByCode,
  updateAssetByStoreId,
  deleteMaintenanceRecordById,
} from "@/lib/importWrite";
import {
  createMaintenanceRecordDb,
  updateMaintenanceRecordDb,
  deleteMaintenanceRecordDb,
  REPAIR_STATUS_TO_OVERALL_STATUS,
  type MaintenanceFormInput,
} from "@/lib/maintenanceWrite";
import { updateRecoveryStageDb, addRecoveryRemarkDb, deleteRecoveryRemarkDb } from "@/lib/recoveryWrite";
import { createWorkOrderBatchDb, setWorkOrderBatchStatusDb, renameWorkOrderBatchDb, cleanJobName } from "@/lib/workOrderBatchWrite";
import {
  updateInstallationStageDb,
  toggleVerifyChecklistItemDb,
  resetPostCompletionChecklistDb,
  createInstallationProjectDb,
  updateInstallationDatesDb,
} from "@/lib/installationWrite";
import { validVerifyKeys, VERIFY_CHECKLIST_TOTAL } from "@/lib/installation";
import { zoneCode, regionFromZone } from "@/lib/recovery";
import { updateStoreDetailsDb, updateAssetDetailsDb, updateHikconnectDetailsDb, relocateAssetDb, uploadQrCodeDb } from "@/lib/assetWrite";
import { createIncidentTicketDb, updateIncidentTicketStatusDb, type TicketFormInput } from "@/lib/ticketWrite";
import { uploadAttachment as uploadAttachmentDb, deleteAttachment as deleteAttachmentDb, getAttachmentUrl } from "@/lib/attachmentWrite";
import { createAuditRecordDb, type SurveyFormInput } from "@/lib/auditWrite";
import type { RecoveryStage, TicketStatus } from "@/types/database";

export interface Filters {
  region: string;
  zone: string;
  status: string;
}

interface AppDataContextValue {
  loading: boolean;
  profileLoaded: boolean;
  role: UserRole;
  setRole: (r: UserRole) => void;
  isDemoMode: boolean;
  // True when the person is genuinely logged in via Supabase but has no
  // matching `profiles` row — RLS will silently return zero rows for
  // everything in this state, so the UI shows a clear message instead of a
  // confusingly empty dashboard under a stale role label.
  accountNotProvisioned: boolean;
  unprovisionedEmail: string | null;
  filters: Filters;
  setFilters: (f: Filters) => void;
  allStores: StoreWithAssets[];
  stores: StoreWithAssets[]; // open stores only, role + filter scoped
  closedStores: StoreWithAssets[]; // stores.is_active = false — history view only
  openStoreCount: number; // all open stores, ignoring filters
  maintenance: MaintenanceRecord[];
  audits: AuditRecord[];
  vendorQuotations: VendorQuotation[];
  tickets: IncidentTicket[];
  recoveryStageHistory: RecoveryStageHistoryEntry[];
  workOrderBatches: WorkOrderBatch[];
  installationProjects: InstallationProject[];
  installationStageHistory: InstallationStageHistoryEntry[];
  attachments: Attachment[];
  suppliers: string[];
  importBatches: ImportBatch[];
  runImport: (
    targetTable: TargetTable,
    mapping: Record<string, string>,
    parsedRows: Record<string, string>[],
    fileName: string
  ) => Promise<ImportBatch>;
  rollbackImport: (batchId: string) => Promise<void>;
  addMaintenanceRecord: (input: MaintenanceFormInput) => Promise<void>;
  updateMaintenanceRecord: (id: string, patch: Partial<MaintenanceFormInput>) => Promise<void>;
  deleteMaintenanceRecord: (id: string) => Promise<void>;
  updateRecoveryStage: (storeId: string, stage: RecoveryStage, note?: string) => Promise<void>;
  addRecoveryRemark: (storeId: string, stage: RecoveryStage, note: string) => Promise<void>;
  deleteRecoveryRemark: (historyId: string) => Promise<void>;
  createWorkOrderBatch: (name: string) => Promise<WorkOrderBatch>;
  closeWorkOrderBatch: (batchId: string) => Promise<void>;
  reopenWorkOrderBatch: (batchId: string) => Promise<void>;
  renameWorkOrderBatch: (batchId: string, name: string) => Promise<void>;
  createInstallationProject: (storeId: string, wave: string) => Promise<InstallationProject>;
  advanceInstallationStage: (
    project: InstallationProject,
    toStage: InstallationStage,
    extra?: Record<string, unknown>,
    note?: string
  ) => Promise<void>;
  updateVerifyChecklistItem: (project: InstallationProject, itemKey: string, checked: boolean) => Promise<void>;
  updateInstallationDates: (project: InstallationProject, dates: { d1_date?: string | null; d2_date?: string | null }) => Promise<void>;
  resetPostCompletionChecklist: (project: InstallationProject, reason: string) => Promise<void>;
  assignStoreToBatch: (storeId: string, batchId: string) => Promise<void>;
  refreshAllData: () => Promise<void>;
  createTicket: (input: TicketFormInput) => Promise<void>;
  updateTicketStatus: (ticketId: string, status: TicketStatus) => Promise<void>;
  uploadAttachment: (storeCode: string, storeId: string, folder: AttachmentFolder, file: File) => Promise<void>;
  deleteAttachment: (attachmentId: string, filePath: string) => Promise<void>;
  resolveAttachmentUrl: (filePath: string) => Promise<string | null>;
  editAssetDetails: (
    storeId: string,
    patch: { store?: Record<string, any>; asset?: Record<string, any>; hikconnect?: Record<string, any> }
  ) => Promise<void>;
  relocateAsset: (sourceStoreId: string, targetStoreCode: string) => Promise<void>;
  uploadQrCode: (storeCode: string, storeId: string, file: File) => Promise<void>;
  // Survey: writes the checked device facts (nvr_online, camera counts,
  // playback/HDD status, HDD capacity) and the surveyor-confirmed
  // overall_status straight into stores/cctv_assets via editAssetDetails —
  // same path as a manual Edit Detail — so Asset Register is the one place
  // that state actually lives (see editAssetDetails's comment on why
  // overall_status is never silently auto-derived). `survey` is only the
  // historical audit_history log entry: who checked, when, why (if
  // Partial/Offline), and how many days of playback were actually seen.
  submitSurvey: (assetPatch: Record<string, any>, survey: SurveyFormInput) => Promise<void>;
}

const AppDataContext = createContext<AppDataContextValue | null>(null);

export function AppDataProvider({ children }: { children: React.ReactNode }) {
  const [loading, setLoading] = useState(true);
  const [role, setRole] = useState<UserRole>("hq_admin");
  const [profileLoaded, setProfileLoaded] = useState(false);
  const [accountNotProvisioned, setAccountNotProvisioned] = useState(false);
  const [unprovisionedEmail, setUnprovisionedEmail] = useState<string | null>(null);
  const [filters, setFilters] = useState<Filters>({ region: "", zone: "", status: "" });
  const [allStores, setAllStores] = useState<StoreWithAssets[]>([]);
  const [maintenance, setMaintenance] = useState<MaintenanceRecord[]>([]);
  const [audits, setAudits] = useState<AuditRecord[]>([]);
  const [vendorQuotations, setVendorQuotations] = useState<VendorQuotation[]>([]);
  const [tickets, setTickets] = useState<IncidentTicket[]>([]);
  const [recoveryStageHistory, setRecoveryStageHistory] = useState<RecoveryStageHistoryEntry[]>([]);
  const [workOrderBatches, setWorkOrderBatches] = useState<WorkOrderBatch[]>([]);
  const [installationProjects, setInstallationProjects] = useState<InstallationProject[]>([]);
  const [installationStageHistory, setInstallationStageHistory] = useState<InstallationStageHistoryEntry[]>([]);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [importBatches, setImportBatches] = useState<ImportBatch[]>([]);

  async function refreshAllData() {
    const [s, m, a, profileResult, vq, tk, att, rsh, wob, ip, ish] = await Promise.all([
      fetchStores(),
      fetchMaintenance(),
      fetchAudits(),
      fetchCurrentProfile(),
      fetchVendorQuotations(),
      fetchIncidentTickets(),
      fetchAttachments(),
      fetchRecoveryStageHistory(),
      fetchWorkOrderBatches(),
      fetchInstallationProjects(),
      fetchInstallationStageHistory(),
    ]);
    setAllStores(s);
    setMaintenance(m);
    setAudits(a);
    setVendorQuotations(vq);
    setTickets(tk);
    setAttachments(att);
    setRecoveryStageHistory(rsh);
    setWorkOrderBatches(wob);
    setInstallationProjects(ip);
    setInstallationStageHistory(ish);
    if (profileResult.status === "ok") {
      setRole(profileResult.profile.role);
    } else if (profileResult.status === "not_provisioned") {
      setAccountNotProvisioned(true);
      setUnprovisionedEmail(profileResult.email);
    }
    setProfileLoaded(true);
  }

  useEffect(() => {
    // This provider wraps the whole (portal) layout and mounts once per
    // browser session — plain client-side navigation between pages (e.g.
    // Dashboard -> Reports) does NOT re-run this, so anything changed in
    // Supabase after the tab was first opened (by this admin in another
    // tab, a teammate, a direct SQL edit, etc.) stays invisible until a
    // full page reload. refreshAllData is exposed via context specifically
    // so pages where staleness actually matters (Reports, in particular —
    // it's meant to be a point-in-time accurate snapshot) can force a
    // refetch on their own mount instead of trusting whatever was cached
    // whenever the session started.
    let mounted = true;
    refreshAllData().then(() => {
      if (mounted) setLoading(false);
    });
    // overall_status now follows the HQ iVMS sync (migration 024, ivms-monitor
    // 1.3.0), so re-read stores every 2 minutes while the tab is visible:
    // Dashboard, Asset Register and Reports pick up a sync without a reload.
    // Only stores — the other tables don't change on a sync. Demo mode has no
    // database (mock data is regenerated per call), so it's skipped there.
    const id = isSupabaseConfigured
      ? window.setInterval(() => {
          if (document.visibilityState !== "visible") return;
          fetchStores()
            .then((s) => mounted && setAllStores(s))
            .catch(() => undefined);
        }, 120_000)
      : undefined;
    return () => {
      mounted = false;
      if (id) window.clearInterval(id);
    };
  }, []);

  // A closed store (is_active = false) drops out of every day-to-day list and
  // count. allStores keeps it, so import never re-creates it as a new store.
  const openStores = useMemo(() => allStores.filter((s) => s.is_active !== false), [allStores]);
  const closedStores = useMemo(() => allStores.filter((s) => s.is_active === false), [allStores]);
  const openInstallationProjects = useMemo(() => {
    const closed = new Set(closedStores.map((s) => s.id));
    return installationProjects.filter((p) => !closed.has(p.store_id));
  }, [installationProjects, closedStores]);

  const stores = useMemo(() => {
    let list = openStores;
    if (filters.region) list = list.filter((s) => regionFromZone(s.zone) === filters.region);
    if (filters.zone) list = list.filter((s) => zoneCode(s.zone) === filters.zone);
    if (filters.status) list = list.filter((s) => s.overall_status === filters.status);
    return list;
  }, [openStores, filters]);

  async function runImport(
    targetTable: TargetTable,
    mapping: Record<string, string>,
    parsedRows: Record<string, string>[],
    fileName: string
  ): Promise<ImportBatch> {
    const rows = buildImportRows(targetTable, mapping, parsedRows, allStores);
    const batch: ImportBatch = {
      id: `batch_${Date.now()}`,
      targetTable,
      fileName,
      mapping,
      rows,
      createdAt: new Date().toISOString(),
      status: "completed",
    };

    if (isSupabaseConfigured) {
      const supabase = createClient();
      if (targetTable === "stores") {
        const payload = rows
          .filter((r) => r.operation !== "not_found")
          .map((r) => ({ store_code: r.storeCode, operation: r.operation as "insert" | "update", ...r.next }));
        await upsertStoresToSupabase(supabase, payload);
        setAllStores(await fetchStores());
      } else if (targetTable === "cctv_assets") {
        const storeCodeToId = new Map(allStores.map((s) => [s.store_code, s.id]));
        const payload = rows
          .filter((r) => r.operation === "update")
          .map((r) => ({ store_code: r.storeCode, ...r.next }));
        await upsertCctvAssetsToSupabase(supabase, payload, storeCodeToId);
        setAllStores(await fetchStores());
      } else {
        // maintenance_history: append-only log, no store fields to refresh.
        const storeCodeToId = new Map(allStores.map((s) => [s.store_code, s.id]));
        const insertRows = rows.filter((r) => r.operation === "insert");
        const payload = insertRows.map((r) => ({ store_code: r.storeCode, ...r.next }));
        const inserted = await insertMaintenanceRecords(supabase, payload, storeCodeToId);
        insertRows.forEach((r, i) => {
          r.insertedId = (inserted[i] as any)?.id;
        });
        setMaintenance(await fetchMaintenance());
      }
    } else {
      setAllStores((prev) => applyBatchToStores([...prev], batch));
      setMaintenance((prev) => applyBatchToMaintenance(prev, batch));
    }

    setImportBatches((prev) => [batch, ...prev]);
    return batch;
  }

  async function rollbackImport(batchId: string) {
    const batch = importBatches.find((b) => b.id === batchId);
    if (!batch || batch.status === "rolled_back") return;

    if (isSupabaseConfigured) {
      const supabase = createClient();
      if (batch.targetTable === "stores") {
        for (const r of batch.rows) {
          if (r.operation === "not_found") continue;
          if (r.operation === "insert") {
            await deleteStoreByCode(supabase, r.storeCode);
          } else if (r.previous) {
            await updateStoreByCode(supabase, r.storeCode, r.previous);
          }
        }
        setAllStores(await fetchStores());
      } else if (batch.targetTable === "cctv_assets") {
        for (const r of batch.rows) {
          if (r.operation === "update" && r.previous) {
            const store = allStores.find((s) => s.store_code === r.storeCode);
            if (store) await updateAssetByStoreId(supabase, store.id, r.previous);
          }
        }
        setAllStores(await fetchStores());
      } else {
        for (const r of batch.rows) {
          if (r.operation === "insert" && r.insertedId) {
            await deleteMaintenanceRecordById(supabase, r.insertedId);
          }
        }
        setMaintenance(await fetchMaintenance());
      }
    } else {
      setAllStores((prev) => revertBatchFromStores([...prev], batch));
      setMaintenance((prev) => revertBatchFromMaintenance(prev, batch));
    }

    setImportBatches((prev) => prev.map((b) => (b.id === batchId ? { ...b, status: "rolled_back" } : b)));
  }

  async function addMaintenanceRecord(input: MaintenanceFormInput) {
    const mappedStatus = REPAIR_STATUS_TO_OVERALL_STATUS[input.status];
    if (isSupabaseConfigured) {
      const supabase = createClient();
      await createMaintenanceRecordDb(supabase, input);
      await updateStoreDetailsDb(supabase, input.store_id, { overall_status: mappedStatus });
      setMaintenance(await fetchMaintenance());
      setAllStores(await fetchStores());
    } else {
      const now = new Date().toISOString();
      setMaintenance((prev) => [
        {
          id: `local_${Date.now()}`,
          store_id: input.store_id,
          supplier_id: null,
          ticket_ref: input.ticket_ref ?? null,
          status: input.status,
          issue_date: input.issue_date,
          started_date: input.started_date ?? null,
          completed_date: input.completed_date ?? null,
          vendor: input.vendor ?? null,
          problem: input.problem ?? null,
          root_cause: input.root_cause ?? null,
          resolution: input.resolution ?? null,
          cost: input.cost ?? 0,
          technician: input.technician ?? null,
          attachment_url: null,
          created_at: now,
        },
        ...prev,
      ]);
      setAllStores((prev) => prev.map((s) => (s.id === input.store_id ? { ...s, overall_status: mappedStatus } : s)));
    }
  }

  async function updateMaintenanceRecord(id: string, patch: Partial<MaintenanceFormInput>) {
    const existing = maintenance.find((r) => r.id === id);
    const storeId = patch.store_id ?? existing?.store_id;
    const mappedStatus = patch.status ? REPAIR_STATUS_TO_OVERALL_STATUS[patch.status] : null;

    if (isSupabaseConfigured) {
      const supabase = createClient();
      await updateMaintenanceRecordDb(supabase, id, patch);
      if (mappedStatus && storeId) {
        await updateStoreDetailsDb(supabase, storeId, { overall_status: mappedStatus });
      }
      setMaintenance(await fetchMaintenance());
      if (mappedStatus) setAllStores(await fetchStores());
    } else {
      setMaintenance((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)));
      if (mappedStatus && storeId) {
        setAllStores((prev) => prev.map((s) => (s.id === storeId ? { ...s, overall_status: mappedStatus } : s)));
      }
    }
  }

  async function deleteMaintenanceRecord(id: string) {
    if (isSupabaseConfigured) {
      const supabase = createClient();
      await deleteMaintenanceRecordDb(supabase, id);
      setMaintenance(await fetchMaintenance());
    } else {
      setMaintenance((prev) => prev.filter((r) => r.id !== id));
    }
  }

  // Reaching "Completed" (the last stage) means the repair is done — sync
  // overall_status to "Healthy" at that exact moment, once. This is
  // intentionally narrower than the old "recompute on every save" behavior
  // removed earlier (see editAssetDetails's comment) — it only fires on
  // this one unambiguous business event, so it can't clobber a manual
  // status edit made afterward the way the old blanket recompute did.
  // Without this, overall_status (what Reports/Dashboard/Asset Register
  // actually read) never reflects a Work Order being finished at all —
  // it's a completely separate field from recovery_stage/recovery_status,
  // and nothing else ever writes to it except the manual pencil-edit badge.
  async function updateRecoveryStage(storeId: string, stage: RecoveryStage, note?: string) {
    const currentStore = allStores.find((s) => s.id === storeId);
    const fromStage = currentStore?.recovery_stage ?? null;
    if (isSupabaseConfigured) {
      const supabase = createClient();
      await updateRecoveryStageDb(supabase, storeId, stage, fromStage, note);
      if (stage === "Completed") {
        await updateStoreDetailsDb(supabase, storeId, { overall_status: "Healthy" });
      }
      setAllStores(await fetchStores());
      setRecoveryStageHistory(await fetchRecoveryStageHistory());
    } else {
      setAllStores((prev) =>
        prev.map((s) => (s.id === storeId ? { ...s, recovery_stage: stage, ...(stage === "Completed" ? { overall_status: "Healthy" as const } : {}) } : s))
      );
      setRecoveryStageHistory((prev) => [
        {
          id: `rsh_local_${Date.now()}`,
          store_id: storeId,
          from_stage: fromStage,
          to_stage: stage,
          note: note || null,
          changed_at: new Date().toISOString(),
        },
        ...prev,
      ]);
    }
  }

  // Adds a remark to any stage (current or past) WITHOUT changing
  // stores.recovery_stage — see addRecoveryRemarkDb's comment.
  async function addRecoveryRemark(storeId: string, stage: RecoveryStage, note: string) {
    if (isSupabaseConfigured) {
      const supabase = createClient();
      await addRecoveryRemarkDb(supabase, storeId, stage, note);
      setRecoveryStageHistory(await fetchRecoveryStageHistory());
    } else {
      setRecoveryStageHistory((prev) => [
        {
          id: `rsh_local_${Date.now()}`,
          store_id: storeId,
          from_stage: stage,
          to_stage: stage,
          note,
          changed_at: new Date().toISOString(),
        },
        ...prev,
      ]);
    }
  }

  // Deletes a remark (from_stage === to_stage) row — real stage-transition
  // rows are rejected by the DB delete policy itself (migration 014); the
  // caller (StageTimeline) only ever offers this on remark rows anyway.
  async function deleteRecoveryRemark(historyId: string) {
    if (isSupabaseConfigured) {
      const supabase = createClient();
      await deleteRecoveryRemarkDb(supabase, historyId);
      setRecoveryStageHistory(await fetchRecoveryStageHistory());
    } else {
      setRecoveryStageHistory((prev) => prev.filter((h) => h.id !== historyId));
    }
  }

  async function createWorkOrderBatch(rawName: string): Promise<WorkOrderBatch> {
    const name = cleanJobName(rawName);
    if (!name) throw new Error("Job name cannot be empty.");
    if (isSupabaseConfigured) {
      const supabase = createClient();
      const created = await createWorkOrderBatchDb(supabase, name);
      setWorkOrderBatches(await fetchWorkOrderBatches());
      return created as WorkOrderBatch;
    }
    const batch: WorkOrderBatch = { id: `batch_local_${Date.now()}`, name, status: "Active", created_at: new Date().toISOString(), closed_at: null };
    setWorkOrderBatches((prev) => [batch, ...prev]);
    return batch;
  }

  async function setBatchStatus(batchId: string, status: "Active" | "Closed") {
    if (isSupabaseConfigured) {
      const supabase = createClient();
      await setWorkOrderBatchStatusDb(supabase, batchId, status);
      setWorkOrderBatches(await fetchWorkOrderBatches());
    } else {
      setWorkOrderBatches((prev) =>
        prev.map((b) => (b.id === batchId ? { ...b, status, closed_at: status === "Closed" ? new Date().toISOString() : null } : b))
      );
    }
  }
  const closeWorkOrderBatch = (batchId: string) => setBatchStatus(batchId, "Closed");
  const reopenWorkOrderBatch = (batchId: string) => setBatchStatus(batchId, "Active");

  async function renameWorkOrderBatch(batchId: string, rawName: string) {
    const name = cleanJobName(rawName);
    if (!name) throw new Error("Job name cannot be empty.");
    if (isSupabaseConfigured) {
      const supabase = createClient();
      await renameWorkOrderBatchDb(supabase, batchId, name);
      setWorkOrderBatches(await fetchWorkOrderBatches());
    } else {
      setWorkOrderBatches((prev) => prev.map((b) => (b.id === batchId ? { ...b, name } : b)));
    }
  }

  async function createInstallationProject(storeId: string, wave: string): Promise<InstallationProject> {
    if (isSupabaseConfigured) {
      const supabase = createClient();
      const created = await createInstallationProjectDb(supabase, storeId, wave);
      setInstallationProjects(await fetchInstallationProjects());
      setInstallationStageHistory(await fetchInstallationStageHistory());
      return created as InstallationProject;
    }
    const now = new Date().toISOString();
    const project: InstallationProject = {
      id: `ip_local_${Date.now()}`,
      store_id: storeId,
      wave,
      current_stage: "Quotation",
      approved_quotation_id: null,
      permit_submitted_at: null,
      d1_date: null,
      d2_date: null,
      verify_checked: [],
      verify_total: 0,
      completed_at: null,
      created_at: now,
      updated_at: now,
    };
    setInstallationProjects((prev) => [project, ...prev]);
    setInstallationStageHistory((prev) => [
      { id: `ish_local_${Date.now()}`, store_id: storeId, from_stage: null, to_stage: "Quotation", note: null, changed_by: null, changed_at: now },
      ...prev,
    ]);
    return project;
  }

  // Mirrors clearCameraIssueAfterInstallDb so Device Status updates without a reload.
  function clearCameraIssueLocal(storeId: string) {
    setAllStores((prev) =>
      prev.map((s) =>
        s.id === storeId
          ? { ...s, camera_issue: false, overall_status: s.overall_status === "Partial" ? "Healthy" : s.overall_status }
          : s
      )
    );
  }

  async function advanceInstallationStage(
    project: InstallationProject,
    toStage: InstallationStage,
    extra: Record<string, unknown> = {},
    note?: string
  ) {
    const fromStage = project.current_stage;
    if (isSupabaseConfigured) {
      const supabase = createClient();
      await updateInstallationStageDb(supabase, project.id, project.store_id, toStage, fromStage, extra, note);
      if (toStage === "Verify" || toStage === "Completed") clearCameraIssueLocal(project.store_id);
      setInstallationProjects(await fetchInstallationProjects());
      setInstallationStageHistory(await fetchInstallationStageHistory());
      return;
    }
    const now = new Date().toISOString();
    setInstallationProjects((prev) =>
      prev.map((p) => (p.id === project.id ? { ...p, current_stage: toStage, updated_at: now, ...extra } : p))
    );
    setInstallationStageHistory((prev) => [
      { id: `ish_local_${Date.now()}`, store_id: project.store_id, from_stage: fromStage, to_stage: toStage, note: note ?? null, changed_by: null, changed_at: now },
      ...prev,
    ]);
  }

  async function updateInstallationDates(
    project: InstallationProject,
    dates: { d1_date?: string | null; d2_date?: string | null }
  ) {
    if (isSupabaseConfigured) {
      const supabase = createClient();
      await updateInstallationDatesDb(supabase, project.id, dates);
      setInstallationProjects(await fetchInstallationProjects());
      return;
    }
    const now = new Date().toISOString();
    setInstallationProjects((prev) => prev.map((p) => (p.id === project.id ? { ...p, ...dates, updated_at: now } : p)));
  }

  async function updateVerifyChecklistItem(project: InstallationProject, itemKey: string, checked: boolean) {
    if (isSupabaseConfigured) {
      const supabase = createClient();
      const { nowComplete, checked: nextChecked } = await toggleVerifyChecklistItemDb(
        supabase,
        project.id,
        project.verify_checked,
        itemKey,
        checked
      );
      if (nowComplete) {
        // Auto-complete (R6): log the transition separately from the checklist write above.
        await updateInstallationStageDb(supabase, project.id, project.store_id, "Completed", project.current_stage, {}, `Verify Checklist ครบ ${VERIFY_CHECKLIST_TOTAL}/${VERIFY_CHECKLIST_TOTAL} (อัตโนมัติ)`);
        clearCameraIssueLocal(project.store_id);
      }
      setInstallationProjects(await fetchInstallationProjects());
      setInstallationStageHistory(await fetchInstallationStageHistory());
      return;
    }
    const nextChecked = validVerifyKeys(checked ? Array.from(new Set([...project.verify_checked, itemKey])) : project.verify_checked.filter((k) => k !== itemKey));
    const nowComplete = nextChecked.length >= VERIFY_CHECKLIST_TOTAL;
    const now = new Date().toISOString();
    setInstallationProjects((prev) =>
      prev.map((p) =>
        p.id === project.id
          ? {
              ...p,
              verify_checked: nextChecked,
              verify_total: nextChecked.length,
              current_stage: nowComplete ? "Completed" : p.current_stage,
              completed_at: nowComplete ? now.slice(0, 10) : p.completed_at,
              updated_at: now,
            }
          : p
      )
    );
    if (nowComplete) {
      setInstallationStageHistory((prev) => [
        { id: `ish_local_${Date.now()}`, store_id: project.store_id, from_stage: project.current_stage, to_stage: "Completed", note: `Verify Checklist ครบ ${VERIFY_CHECKLIST_TOTAL}/${VERIFY_CHECKLIST_TOTAL} (อัตโนมัติ)`, changed_by: null, changed_at: now },
        ...prev,
      ]);
    }
  }

  async function resetPostCompletionChecklist(project: InstallationProject, reason: string) {
    if (isSupabaseConfigured) {
      const supabase = createClient();
      await resetPostCompletionChecklistDb(supabase, project.id, project.store_id, project.verify_checked, reason);
      setInstallationProjects(await fetchInstallationProjects());
      setInstallationStageHistory(await fetchInstallationStageHistory());
      return;
    }
    const nextChecked = validVerifyKeys(project.verify_checked).filter((k) => k !== "C1" && k !== "C2");
    const now = new Date().toISOString();
    setInstallationProjects((prev) =>
      prev.map((p) =>
        p.id === project.id
          ? { ...p, verify_checked: nextChecked, verify_total: nextChecked.length, current_stage: "Installing", completed_at: null, updated_at: now }
          : p
      )
    );
    setInstallationStageHistory((prev) => [
      { id: `ish_local_${Date.now()}`, store_id: project.store_id, from_stage: "Completed", to_stage: "Installing", note: `ย้อนกลับ (สาขา Offline ใน 72 ชม.): ${reason}`, changed_by: null, changed_at: now },
      ...prev,
    ]);
  }

  // Assigning a store to a batch is just a normal store field patch — reuses
  // the same write path as everything else in editAssetDetails, no new DB
  // function needed.
  async function assignStoreToBatch(storeId: string, batchId: string) {
    await editAssetDetails(storeId, { store: { batch_id: batchId } });
  }

  async function createTicket(input: TicketFormInput) {
    const store = allStores.find((s) => s.id === input.store_id);
    if (isSupabaseConfigured) {
      const supabase = createClient();
      await createIncidentTicketDb(supabase, input);
      setTickets(await fetchIncidentTickets());
    } else {
      setTickets((prev) => [
        {
          id: `tk_local_${Date.now()}`,
          store_id: input.store_id,
          issue_type: input.issue_type,
          status: "Open",
          assigned_supplier_id: null,
          description: input.description ?? null,
          opened_at: new Date().toISOString().slice(0, 10),
          closed_at: null,
        },
        ...prev,
      ]);
    }
    // A store whose repair was marked Completed keeps reading as Completed even
    // with a new Open ticket (isRepairCompleted trusts recovery_stage), so the
    // follow-up work would never show up as open. Re-open it at the first stage.
    //
    // The ticket's own Description is only shown on the store's Tickets card, never
    // on the Job page or Work Orders list — those show the latest stage-history note
    // ("Remark"). So log the description as that note too, or what the person typed
    // appears to vanish. Both writes come after the ticket exists, so a failure here
    // must not read as "ticket not created" (a retry would open a duplicate).
    const desc = input.description?.trim() || "";
    try {
      if (store?.recovery_stage === "Completed") {
        await updateRecoveryStage(
          input.store_id,
          "Waiting Vendor Quote",
          desc ? `เปิดงานใหม่หลังซ่อมเสร็จ: ${desc}` : "เปิดงานใหม่หลังซ่อมเสร็จ (Ticket ใหม่)"
        );
      } else if (desc) {
        await addRecoveryRemark(input.store_id, store?.recovery_stage ?? "Waiting Vendor Quote", desc);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`เปิด Ticket แล้ว (อย่ากดซ้ำ) แต่บันทึกรายละเอียด/ย้อนสถานะไม่สำเร็จ: ${msg}`);
    }
  }

  async function updateTicketStatus(ticketId: string, status: TicketStatus) {
    if (isSupabaseConfigured) {
      const supabase = createClient();
      await updateIncidentTicketStatusDb(supabase, ticketId, status);
      setTickets(await fetchIncidentTickets());
    } else {
      setTickets((prev) =>
        prev.map((t) =>
          t.id === ticketId
            ? { ...t, status, closed_at: status === "Closed" ? new Date().toISOString().slice(0, 10) : t.closed_at }
            : t
        )
      );
    }
  }

  async function uploadAttachment(storeCode: string, storeId: string, folder: AttachmentFolder, file: File) {
    if (isSupabaseConfigured) {
      const supabase = createClient();
      await uploadAttachmentDb(supabase, storeCode, storeId, folder, file);
      setAttachments(await fetchAttachments());
    } else {
      // Demo mode has no real Storage to upload to — record the metadata
      // only, using a local blob URL so it's still viewable this session.
      setAttachments((prev) => [
        {
          id: `att_local_${Date.now()}`,
          store_id: storeId,
          folder,
          file_path: URL.createObjectURL(file),
          file_name: file.name,
          uploaded_by: null,
          created_at: new Date().toISOString(),
        },
        ...prev,
      ]);
    }
  }

  async function deleteAttachment(attachmentId: string, filePath: string) {
    if (isSupabaseConfigured) {
      const supabase = createClient();
      await deleteAttachmentDb(supabase, attachmentId, filePath);
      setAttachments(await fetchAttachments());
    } else {
      setAttachments((prev) => prev.filter((a) => a.id !== attachmentId));
    }
  }

  /** Demo mode stores a directly-usable blob: URL in file_path already; real Supabase needs a signed URL. */
  async function resolveAttachmentUrl(filePath: string): Promise<string | null> {
    if (!isSupabaseConfigured) return filePath;
    const supabase = createClient();
    return getAttachmentUrl(supabase, filePath);
  }

  async function editAssetDetails(
    storeId: string,
    patch: { store?: Record<string, any>; asset?: Record<string, any>; hikconnect?: Record<string, any> }
  ) {
    // overall_status/recovery_status used to be silently recomputed here
    // from the merged asset/hikconnect condition on every save. That broke
    // the moment EditableStatusBadge (manual status override) shipped: the
    // Edit Detail form still always submits an `asset` patch (even when
    // only e.g. Store Name changed), which re-ran deriveOverallStatusFromAsset
    // off camera_working/camera_failed/camera_status/hdd_status/
    // playback_status — fields the form no longer even collects (see
    // EditAssetModal, pared down to Total/Brand/Model/Serial/Install
    // Date/Online/HDD Capacity only). Those inputs are permanently stale
    // now, so the recompute would silently REVERT a manual status override
    // back to whatever it derived from old import data, the next time
    // anyone saved an unrelated field on the same store. overall_status is
    // now purely manual (the pencil-edit on the badge); recovery_status
    // still gets one narrow, reliable signal — "Device Not Registered" —
    // from ivms_account, since that field IS still tracked and edited here.
    const storePatch = { ...(patch.store ?? {}) };
    if (patch.hikconnect && "ivms_account" in patch.hikconnect && !patch.hikconnect.ivms_account) {
      storePatch.recovery_status = "Device Not Registered";
    }

    if (isSupabaseConfigured) {
      const supabase = createClient();
      await Promise.all([
        Object.keys(storePatch).length ? updateStoreDetailsDb(supabase, storeId, storePatch) : Promise.resolve(),
        patch.asset ? updateAssetDetailsDb(supabase, storeId, patch.asset) : Promise.resolve(),
        patch.hikconnect ? updateHikconnectDetailsDb(supabase, storeId, patch.hikconnect) : Promise.resolve(),
      ]);
      setAllStores(await fetchStores());
    } else {
      setAllStores((prev) =>
        prev.map((s) =>
          s.id === storeId
            ? {
                ...s,
                ...storePatch,
                asset: s.asset ? { ...s.asset, ...(patch.asset ?? {}) } : s.asset,
                hikconnect: s.hikconnect ? { ...s.hikconnect, ...(patch.hikconnect ?? {}) } : s.hikconnect,
              }
            : s
        )
      );
    }
  }

  async function relocateAsset(sourceStoreId: string, targetStoreCode: string) {
    const sourceStore = allStores.find((s) => s.id === sourceStoreId);
    if (!sourceStore?.asset) throw new Error("This store has no device to relocate.");

    if (isSupabaseConfigured) {
      const supabase = createClient();
      await relocateAssetDb(supabase, sourceStore.asset.id, targetStoreCode);
      setAllStores(await fetchStores());
    } else {
      const targetStore = allStores.find((s) => s.store_code === targetStoreCode);
      if (!targetStore) throw new Error(`Store ${targetStoreCode} not found.`);
      if (targetStore.asset) throw new Error(`Store ${targetStoreCode} already has a device assigned. Move that device out first.`);
      const movedAsset = { ...sourceStore.asset, store_id: targetStore.id };
      setAllStores((prev) =>
        prev.map((s) => {
          if (s.id === sourceStoreId) return { ...s, asset: null };
          if (s.id === targetStore.id) return { ...s, asset: movedAsset };
          return s;
        })
      );
    }
  }

  async function uploadQrCode(storeCode: string, storeId: string, file: File) {
    if (isSupabaseConfigured) {
      const supabase = createClient();
      await uploadQrCodeDb(supabase, storeCode, storeId, file);
      setAllStores(await fetchStores());
    } else {
      const localUrl = URL.createObjectURL(file);
      setAllStores((prev) => prev.map((s) => (s.id === storeId && s.asset ? { ...s, asset: { ...s.asset, qr_code_path: localUrl } } : s)));
    }
  }

  async function submitSurvey(assetPatch: Record<string, any>, survey: SurveyFormInput) {
    // Write the checked device state + confirmed overall_status the same
    // way a manual Edit Detail would — no separate/parallel status logic.
    await editAssetDetails(survey.store_id, { store: { overall_status: survey.overall_status }, asset: assetPatch });

    if (isSupabaseConfigured) {
      const supabase = createClient();
      await createAuditRecordDb(supabase, survey);
      setAudits(await fetchAudits());
    } else {
      setAudits((prev) => [
        {
          id: `audit_local_${Date.now()}`,
          store_id: survey.store_id,
          audit_date: new Date().toISOString().slice(0, 10),
          auditor: survey.auditor || null,
          playback_result: survey.playback_result,
          hdd_result: survey.hdd_result,
          camera_result: survey.camera_result,
          hikconnect_result: survey.hikconnect_result,
          overall_status: survey.overall_status,
          audit_score: null,
          notes: survey.notes ?? null,
          partial_reason: survey.partial_reason,
          offline_reason: survey.offline_reason,
          retention_days_seen: survey.retention_days_seen,
          date_correct: survey.date_correct,
        },
        ...prev,
      ]);
    }
  }

  const value: AppDataContextValue = {
    loading,
    profileLoaded,
    role,
    setRole,
    isDemoMode: !isSupabaseConfigured,
    accountNotProvisioned,
    unprovisionedEmail,
    filters,
    setFilters,
    allStores,
    stores,
    closedStores,
    openStoreCount: openStores.length,
    maintenance,
    audits,
    vendorQuotations,
    tickets,
    recoveryStageHistory,
    workOrderBatches,
    installationProjects: openInstallationProjects,
    installationStageHistory,
    attachments,
    suppliers: SUPPLIERS,
    importBatches,
    runImport,
    rollbackImport,
    addMaintenanceRecord,
    updateMaintenanceRecord,
    deleteMaintenanceRecord,
    updateRecoveryStage,
    addRecoveryRemark,
    deleteRecoveryRemark,
    createWorkOrderBatch,
    closeWorkOrderBatch,
    reopenWorkOrderBatch,
    renameWorkOrderBatch,
    createInstallationProject,
    advanceInstallationStage,
    updateVerifyChecklistItem,
    updateInstallationDates,
    resetPostCompletionChecklist,
    assignStoreToBatch,
    refreshAllData,
    createTicket,
    updateTicketStatus,
    uploadAttachment,
    deleteAttachment,
    resolveAttachmentUrl,
    editAssetDetails,
    relocateAsset,
    uploadQrCode,
    submitSurvey,
  };

  return <AppDataContext.Provider value={value}>{children}</AppDataContext.Provider>;
}

export function useAppData() {
  const ctx = useContext(AppDataContext);
  if (!ctx) throw new Error("useAppData must be used within AppDataProvider");
  return ctx;
}

export { ROLE_LABELS };
