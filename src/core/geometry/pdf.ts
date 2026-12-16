import type { EngineeringDocument } from './document';
import { exportDrawingSheet } from './sheet';
import { drawingSheetDocuments } from './drawingSheets';

let fontData: Promise<string> | undefined;
async function loadFont(): Promise<string> {
  if (!fontData) fontData = fetch(`${import.meta.env.BASE_URL}fonts/NotoSansTC.ttf`).then(async response => {
    if (!response.ok) throw new Error('無法載入 PDF 字型');
    const bytes = new Uint8Array(await response.arrayBuffer());
    let binary = '';
    for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return btoa(binary);
  }).catch(error => { fontData = undefined; throw error; });
  return fontData;
}

/** Vector paper output with an embedded OFL font; no print dialog dependency. */
export async function exportDrawingPdf(doc: EngineeringDocument): Promise<Blob> {
  const sources = drawingSheetDocuments(doc).map(exportDrawingSheet);
  const [{ jsPDF }, { svg2pdf }, font] = await Promise.all([import('jspdf'), import('svg2pdf.js'), loadFont()]);
  const svg = new DOMParser().parseFromString(sources[0], 'image/svg+xml').documentElement as unknown as SVGSVGElement;
  const [, , width, height] = svg.getAttribute('viewBox')!.split(' ').map(Number);
  const pdf = new jsPDF({ orientation: 'landscape', unit: 'mm', format: [width, height], compress: true, putOnlyUsedFonts: true });
  pdf.addFileToVFS('NotoSansTC.ttf', font);
  pdf.addFont('NotoSansTC.ttf', 'NotoSansTC', 'normal');
  pdf.setFont('NotoSansTC');
  svg.style.fontFamily = 'NotoSansTC';
  for (const text of svg.querySelectorAll('text')) text.style.fontFamily = 'NotoSansTC';
  const wrapper = document.createElement('div');
  wrapper.style.cssText = 'position:fixed;left:-20000px;top:0;visibility:hidden';
  wrapper.append(svg); document.body.append(wrapper);
  try {
    for (const [index, source] of sources.entries()) {
      const page = index === 0 ? svg : new DOMParser().parseFromString(source, 'image/svg+xml').documentElement as unknown as SVGSVGElement;
      const [, , pageWidth, pageHeight] = page.getAttribute('viewBox')!.split(' ').map(Number);
      if (index) { pdf.addPage([pageWidth, pageHeight], 'landscape'); wrapper.replaceChildren(page); }
      page.style.fontFamily = 'NotoSansTC';
      for (const text of page.querySelectorAll('text')) text.style.fontFamily = 'NotoSansTC';
      await svg2pdf(page, pdf, { width: pageWidth, height: pageHeight });
    }
    pdf.setProperties({ title: doc.settings.title || doc.name, subject: 'AiCAD manufacturing drawing' });
    return pdf.output('blob');
  } finally { wrapper.remove(); }
}
