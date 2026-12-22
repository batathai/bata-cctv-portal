import { BATA_LOGO_PNG, BATA_LOGO_WIDTH, BATA_LOGO_HEIGHT } from "@/lib/reports/logo";

/**
 * Bata Thailand white/red layout shared by every Excel report: logo and title
 * on top, red table header, banded rows. exceljs is loaded only when a file is
 * actually downloaded.
 */
export interface ReportSheet {
  name: string;
  title: string;
  rows: Record<string, unknown>[];
  /** Column order; needed when `rows` can be empty. */
  header?: string[];
}

export const HEADER_ROW = 5;

const RED = "FFD71920";
const PINK = "FFFDEBEC";
const LINE = { style: "thin" as const, color: { argb: "FFE3C4C6" } };

export async function buildThemedWorkbook(sheets: ReportSheet[]) {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  const logoId = wb.addImage({ base64: BATA_LOGO_PNG, extension: "png" });
  const generated = new Date().toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });

  for (const { name, title, rows, header } of sheets) {
    const columns = header ?? Object.keys(rows[0] ?? {});
    const ws = wb.addWorksheet(name, {
      views: [{ state: "frozen", ySplit: HEADER_ROW, showGridLines: false }],
      pageSetup: { orientation: "landscape", paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0, printTitlesRow: `${HEADER_ROW}:${HEADER_ROW}` },
    });

    ws.columns = columns.map((c) => {
      const longest = Math.max(c.length, ...rows.map((r) => String(r[c] ?? "").length));
      return { width: Math.min(Math.max(longest + 3, 11), 48) };
    });

    // Rows 1-3: logo on the left; title and date start past it.
    ws.addImage(logoId, { tl: { col: 0.15, row: 0.2 }, ext: { width: 150, height: (150 * BATA_LOGO_HEIGHT) / BATA_LOGO_WIDTH } });
    let titleCol = 1;
    for (let px = 0; titleCol <= columns.length && px < 180; titleCol++) px += (ws.getColumn(titleCol).width ?? 11) * 7;
    const titleCell = ws.getCell(1, titleCol);
    titleCell.value = title;
    titleCell.font = { size: 16, bold: true, color: { argb: RED } };
    const sub = ws.getCell(2, titleCol);
    sub.value = `BATA Thailand · CCTV Command Center · ${generated}`;
    sub.font = { size: 10, color: { argb: "FF5C5C5C" } };
    ws.getRow(1).height = 22;
    ws.getRow(3).height = 12;
    ws.getRow(4).height = 4;
    for (let c = 1; c <= columns.length; c++) ws.getCell(4, c).fill = { type: "pattern", pattern: "solid", fgColor: { argb: RED } };

    const head = ws.getRow(HEADER_ROW);
    head.height = 20;
    columns.forEach((c, i) => {
      const cell = head.getCell(i + 1);
      cell.value = c;
      cell.font = { bold: true, color: { argb: "FFFFFFFF" } };
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: RED } };
      cell.alignment = { vertical: "middle" };
      cell.border = { top: LINE, bottom: LINE, left: LINE, right: LINE };
    });

    rows.forEach((r, n) => {
      const row = ws.getRow(HEADER_ROW + 1 + n);
      columns.forEach((c, i) => {
        const cell = row.getCell(i + 1);
        const value = r[c];
        cell.value = value === undefined || value === null || value === "" ? null : (value as string | number);
        cell.alignment = { vertical: "top", wrapText: String(value ?? "").length > 45 };
        cell.border = { top: LINE, bottom: LINE, left: LINE, right: LINE };
        if (n % 2 === 1) cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: PINK } };
      });
    });

    if (columns.length) ws.autoFilter = { from: { row: HEADER_ROW, column: 1 }, to: { row: HEADER_ROW + rows.length, column: columns.length } };
  }
  return wb;
}

export async function downloadThemedExcel(sheets: ReportSheet[], filename: string) {
  const wb = await buildThemedWorkbook(sheets);
  const buffer = await wb.xlsx.writeBuffer();
  const url = URL.createObjectURL(new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
