import { getLanguage, t } from '../i18n.ts';
import type { VectorLayer } from '../types.ts';
import type { Report, Row } from './perimeter.ts';
import { badgeOf } from './provenance.ts';
import type { Weight } from './statistics.ts';

export const weightText = (w: Weight) => (w.by === 'field' ? w.field : t(w.by === 'size' ? 'Size inside the perimeter' : 'Every object the same'));

/** The evaluation as a table. German Excel expects semicolons; the mark at the start keeps umlauts right. */
export function reportCsv(area: number, perimeter: number, reports: { layer: Pick<VectorLayer, 'name' | 'provenance'>; field: string | null; report: Report }[]): string {
  const separator = getLanguage() === 'de' ? ';' : ',';
  const cell = (v: string | number | null | undefined) => {
    let text = v === null || v === undefined ? '' : String(v);
    // A text that starts like a formula would be run by a spreadsheet.
    if (typeof v === 'string' && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
    return /["\r\n;,]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  };
  const round = (v: number, digits: number) => Number(v.toFixed(digits));
  const amounts = (r: Row) => [r.count, r.area ? round(r.area, 1) : '', r.length ? round(r.length, 1) : '', r.area ? round(r.share * 100, 2) : ''];
  const none = ['', '', '', '', '', '', ''];
  const lines: (string | number | null)[][] = [
    [t('Layer'), t('Origin'), t('Attribute'), t('Value'), t('Objects'), t('Area in m²'), t('Length in m'), t('Share of perimeter in %'), t('Objects without a value'), t('Sum'), t('Average'), t('Average weighted by'), t('Median'), t('Minimum'), t('Maximum')],
    [t('Perimeter'), '', '', '', 1, round(area, 1), round(perimeter, 1), 100, ...none],
  ];
  for (const { layer, field, report } of reports) {
    const n = report.numbers;
    lines.push([layer.name, badgeOf(layer.provenance), n ? field : '', '', ...amounts(report.total), ...(n ? [n.missing, n.sum, n.mean, weightText(n.weight), n.median, n.min, n.max] : none)]);
    for (const g of report.groups) lines.push([layer.name, badgeOf(layer.provenance), field, g.value, ...amounts(g), ...none]);
  }
  return `\uFEFF${lines.map((l) => l.map(cell).join(separator)).join('\r\n')}\r\n`;
}
