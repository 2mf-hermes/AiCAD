import type { EngineeringDocument } from './document';
import { shouldIncludeEntity, vectorBounds, vectorElement } from './vector';
import { resolveEntityStyle } from './layers';

const paperSizes = { A4: [297, 210], A3: [420, 297], A2: [594, 420], A1: [841, 594], A0: [1189, 841] } as const;
const xml = (text: string) => text.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[ch]!));

/** Physical paper dimensions are millimetres; model coordinates retain their document units. */
export function exportDrawingSheet(doc: EngineeringDocument): string {
  const [width, height] = paperSizes[doc.settings.paper];
  const unit = doc.settings.units === 'in' ? 25.4 : 1;
  const scale = doc.settings.scale * unit;
  const [x, y, w, h] = vectorBounds(doc, false, true);
  const availableWidth = width - 30;
  const revisionHeight = doc.revisions?.length ? 7 + doc.revisions.length * 12 : 0;
  const availableHeight = height - 65 - revisionHeight;
  if (w * scale > availableWidth || h * scale > availableHeight) {
    throw new Error('圖面超出圖幅，請降低比例或選擇較大圖幅');
  }
  const tx = 15 + (availableWidth - w * scale) / 2 - x * scale;
  const ty = 15 + (availableHeight - h * scale) / 2 - y * scale;
  const titleX = width - 190;
  const titleY = height - 45;
  const text = (px: number, py: number, value: string, size = 3) =>
    `<text x="${px}" y="${py}" font-size="${size}" fill="black" stroke="none">${xml(value)}</text>`;
  const rows = [
    `${doc.settings.title || doc.name} · ${doc.settings.partNumber}`,
    `${doc.settings.material} · REV ${doc.settings.revision}`,
    `${doc.settings.standard} · ${doc.settings.projection === 'third' ? 'THIRD ANGLE' : 'FIRST ANGLE'} · ${doc.settings.units}`,
    `SCALE ${doc.settings.scale}:1 · ${doc.settings.generalTolerance}`,
  ];
  const titleRows = rows.map((row, index) => {
    // One em per code point conservatively covers the embedded CJK font.
    const size = Math.min(index ? 2.6 : 3.2, 172 / Math.max(1, Array.from(row).length));
    if (size < 1.6 || /[\r\n]/.test(row)) throw new Error('標題欄文字過長或含換行，請縮短內容後再匯出');
    return text(4, 7 + index * 7.5, row, size);
  }).join('');
  const printableEntities = doc.entities
    .filter(entity => shouldIncludeEntity(doc, entity, { forOutput: true }))
    .map(entity => {
      const weight = resolveEntityStyle(doc, entity).lineWeight / scale;
      const markup = vectorElement(entity, doc, { forOutput: true }).replace(/stroke-width="[^"]*"/g, `stroke-width="${weight}"`);
      return `<g data-layer="${xml(entity.layer)}">${markup}</g>`;
    })
    .join('');
  const revisionTable = revisionHeight ? `<g data-revision-table="true" transform="translate(${titleX} ${titleY - revisionHeight})"><rect width="180" height="${revisionHeight}"/>${[0, ...(doc.revisions ?? []).map((_, i) => 7 + i * 12)].slice(1).map(y => `<path d="M 0 ${y} H 180"/>`).join('')}<path d="M 20 0 V ${revisionHeight} M 48 0 V ${revisionHeight} M 150 0 V ${revisionHeight}"/>${text(2, 5, 'REV')}${text(22, 5, 'DATE')}${text(50, 5, 'DESCRIPTION')}${text(152, 5, 'APPROVED', 2.5)}${(doc.revisions ?? []).map((row, i) => { const y = 12 + i * 12; const cell = (x: number, value: string, count: number) => { const lines = Array.from(value).reduce<string[]>((all, ch, index) => { const line = Math.floor(index / count); all[line] = (all[line] ?? '') + ch; return all; }, []); return lines.map((line, j) => text(x, y + j * 3, line, 2.5)).join(''); }; return cell(2, row.revision, 5) + text(22, y, row.date, 2.5) + cell(50, row.description, 28) + cell(152, row.approvedBy, 8); }).join('')}</g>` : '';
  const coneX = doc.settings.projection === 'third' ? 0 : 12;
  const circleX = doc.settings.projection === 'third' ? 17 : 5;
  const projectionSymbol = `<g data-projection="${doc.settings.projection}" transform="translate(${titleX - 27} ${titleY + 10})"><path d="M ${coneX} 1 L ${coneX + 9} 3 L ${coneX + 9} 9 L ${coneX} 11 Z"/><circle cx="${circleX}" cy="6" r="5"/><circle cx="${circleX}" cy="6" r="3"/></g>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}mm" height="${height}mm" viewBox="0 0 ${width} ${height}" fill="none" stroke="black" stroke-width="0.25" style="color:black;font-family:Arial,sans-serif"><rect width="${width}" height="${height}" fill="white" stroke="none"/><rect x="10" y="10" width="${width - 20}" height="${height - 20}"/><g transform="translate(${tx} ${ty}) scale(${scale})">${printableEntities}</g>${revisionTable}${projectionSymbol}<g transform="translate(${titleX} ${titleY})"><rect width="180" height="35" fill="white"/>${titleRows}</g></svg>`;
}
