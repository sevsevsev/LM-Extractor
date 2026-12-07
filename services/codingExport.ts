import type { LogicModel, LogicModelGroup, ProcessingFile } from '../types';
import { qaStatusLabel } from '../shared/qaStatus.js';
import { documentTypeFlagLabel } from '../shared/extractionFidelity.js';
import { displayFileName } from '../shared/processingFileDisplay.js';
import { itemNeedsReview } from '../shared/provenance.js';
import { csvBlob } from '../shared/csvDownload.js';

/** Domains included in Export for coding — see docs/specs/export-for-coding.md */
const CODING_EXPORT_DOMAINS = [
  'Short-Term Outcomes',
  'Medium-Term Outcomes',
  'Long-Term Outcomes',
  'General Outcomes',
] as const;

type CodingDomain = (typeof CODING_EXPORT_DOMAINS)[number];

/**
 * What kind of source a coding row came from. Every row this app exports comes from a logic model;
 * outcome text taken from elsewhere (a partner's free-text "Program Outcomes" field, for example)
 * is loaded into the coder with its own value here, so coded outcomes can be told apart downstream.
 */
export const CODING_SOURCE_TYPE = 'logic_model';

const DOMAIN_FIELDS: { domain: CodingDomain; field: keyof LogicModel }[] = [
  { domain: 'Short-Term Outcomes', field: 'shortTermOutcomes' },
  { domain: 'Medium-Term Outcomes', field: 'mediumTermOutcomes' },
  { domain: 'Long-Term Outcomes', field: 'longTermOutcomes' },
  // No time horizon in the source — a coder assigns short/medium/long-term during coding.
  { domain: 'General Outcomes', field: 'generalOutcomes' },
];

/**
 * A lead-in: a group's first item when it ends in a colon and introduces the items below it, as in
 * Healthy NewsWorks' "Students demonstrate improvements in:" over "Academic Skills — Writing",
 * "Soft Skills — Confidence" and so on.
 *
 * WHY. Nesting rule 8 in the prompt emits a prose parent once, as its own item, with its children
 * left unprefixed. That is the right shape on the board, where the reader sees the column. In the
 * coding file every row is read alone, so the lead-in became an outcome row that is only a
 * sentence stem, and each child lost its subject and verb. Raised by the owner 2026-12-07 after
 * flagging the stems as extraction errors in the shared coding review; his call was to attach the
 * lead-in to each child.
 *
 * WHAT IT DOES, in this export only: the lead-in's text is put in front of every other item in
 * its group, and the lead-in row itself is not written. Children keep their own row_id, so ids
 * still match the full export. The board, the full CSV and the regression snapshots are untouched.
 *
 * WHY ONLY THE FIRST ITEM. A colon-ending item further down a group may be followed by items that
 * are not its children (the same document's Activities column has one), and nothing in the item
 * tells them apart. A lead-in at the head of its group introduces the whole group. A group whose
 * lead-in has fewer than two items after it is left as it is.
 */
export const MIN_LEAD_IN_CHILDREN = 2;

export function leadInOf(items: { text?: string }[]): string | null {
  if (items.length < MIN_LEAD_IN_CHILDREN + 1) return null;
  const first = (items[0].text || '').trim();
  if (!first.endsWith(':') || first.length < 2) return null;
  const children = items.slice(1).filter((it) => (it.text || '').trim());
  if (children.length < MIN_LEAD_IN_CHILDREN) return null;
  if (children.some((it) => (it.text || '').trim().endsWith(':'))) return null;
  return first;
}

export function countCodingExportRows(files: ProcessingFile[]): number {
  return buildCodingExportRows(files).length;
}

export function buildCodingExportRows(files: ProcessingFile[]): string[][] {
  const rows: string[][] = [];

  for (const f of files) {
    if (!(f.status === 'editing' || f.status === 'completed') || !f.result) continue;
    const m = f.result;

    const colorLegend = m.colorLegend?.trim() || '';
    const qaStatus = qaStatusLabel(m);
    const documentTypeFlag = documentTypeFlagLabel(m);
    for (const { domain, field } of DOMAIN_FIELDS) {
      // generalOutcomes is optional (most files don't set it), unlike the always-present short/
      // medium/long-term fields, so m[field] itself can be undefined here.
      const groups = (m[field] as { content: LogicModelGroup[] } | undefined)?.content || [];
      groups.forEach((g, gi) => {
        const leadIn = leadInOf(g.items);
        g.items.forEach((item, ii) => {
          const own = (item.text || '').trim();
          if (!own) return;
          if (leadIn && ii === 0) return;
          const text = leadIn ? `${leadIn} ${own}` : own;
          const rowId = `${f.id}-${field}-${gi}-${ii}`;
          const color = [item.fillColor?.trim(), item.borderColor?.trim() ? `border:${item.borderColor.trim()}` : '']
            .filter(Boolean)
            .join(' ');
          const needsReview = itemNeedsReview(item) ? 'Yes' : '';
          rows.push([
            rowId,
            m.organization || '',
            m.program || '',
            g.name || 'General',
            domain,
            text,
            color,
            needsReview,
            colorLegend,
            displayFileName(f),
            qaStatus,
            documentTypeFlag,
            CODING_SOURCE_TYPE,
            f.documentHash || '',
          ]);
        });
      });
    }
  }

  return rows;
}

export function buildCodingExportCsv(files: ProcessingFile[]): string | null {
  const rows = buildCodingExportRows(files);
  if (rows.length === 0) return null;

  const headers = [
    'row_id',
    'organization',
    'program',
    'group',
    'domain',
    'outcome_text',
    'color_coding',
    'needs_review',
    'color_legend',
    'source_filename',
    'qa_status',
    'document_type_flag',
    'source_type',
    // Appended, never inserted: these headers are an intake contract with the Qualitative
    // Outcomes Coder (docs/specs/export-for-coding.md), so a new column goes on the end.
    'document_hash',
  ];
  const escape = (c: string) => `"${String(c).replace(/"/g, '""')}"`;
  return [headers.map(escape).join(','), ...rows.map(row => row.map(escape).join(','))].join('\n');
}

export function downloadCodingExportCsv(files: ProcessingFile[]): { ok: true } | { ok: false; reason: string } {
  const csv = buildCodingExportCsv(files);
  if (!csv) {
    return {
      ok: false,
      reason: 'No short-, medium-, long-term, or general outcome rows to export for coding.',
    };
  }
  const blob = csvBlob(csv);
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `logic-models-for-coding_${new Date().toISOString().slice(0, 10)}.csv`;
  link.click();
  URL.revokeObjectURL(url);
  return { ok: true };
}
