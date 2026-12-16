import { validateEngineeringDocument, type EngineeringDocument } from './document';

function snapshot(doc: EngineeringDocument): EngineeringDocument {
  const copy = structuredClone(doc);
  delete copy.drawingSheets;
  return copy;
}

export function drawingSheetList(doc: EngineeringDocument) {
  const sheets = doc.drawingSheets;
  const entries = sheets ? [{ id: sheets.activeId, name: sheets.activeName }, ...sheets.stored.map(({ id, name }) => ({ id, name }))] : [{ id: doc.id, name: 'Sheet 1' }];
  return sheets ? sheets.order.map(id => entries.find(sheet => sheet.id === id)!) : entries;
}

export function switchDrawingSheet(doc: EngineeringDocument, id: string): EngineeringDocument {
  const sheets = doc.drawingSheets;
  if (!sheets || sheets.activeId === id) return doc;
  const target = sheets.stored.find(sheet => sheet.id === id);
  if (!target) throw new Error('找不到圖紙');
  return validateEngineeringDocument({ ...snapshot(target.document), id: doc.id, name: doc.name, drawingSheets: {
    activeId: id, activeName: target.name, order: [...sheets.order],
    stored: [...sheets.stored.filter(sheet => sheet.id !== id), { id: sheets.activeId, name: sheets.activeName, document: snapshot(doc) }],
  } });
}

export function addDrawingSheet(doc: EngineeringDocument, name: string): EngineeringDocument {
  if (doc.mode !== '2d') throw new Error('請先切換至 2D 圖紙');
  if (drawingSheetList(doc).length >= 10) throw new Error('每個專案最多 10 張圖紙');
  const sheets = doc.drawingSheets ?? { activeId: doc.id, activeName: 'Sheet 1', order: [doc.id], stored: [] };
  const id = crypto.randomUUID();
  return validateEngineeringDocument({ ...snapshot(doc), revisions: [], drawingSheets: {
    activeId: id, activeName: name.trim(), order: [...sheets.order, id],
    stored: [...sheets.stored, { id: sheets.activeId, name: sheets.activeName, document: snapshot(doc) }],
  } });
}

export function removeDrawingSheet(doc: EngineeringDocument): EngineeringDocument {
  const sheets = doc.drawingSheets;
  if (!sheets?.stored.length) throw new Error('至少保留一張圖紙');
  const next = switchDrawingSheet(doc, sheets.stored[0].id);
  next.drawingSheets!.stored = next.drawingSheets!.stored.filter(sheet => sheet.id !== sheets.activeId);
  next.drawingSheets!.order = next.drawingSheets!.order.filter(id => id !== sheets.activeId);
  return validateEngineeringDocument(next);
}

export function drawingSheetDocuments(doc: EngineeringDocument): EngineeringDocument[] {
  return drawingSheetList(doc).map(sheet => snapshot(sheet.id === doc.drawingSheets?.activeId || !doc.drawingSheets ? doc : doc.drawingSheets.stored.find(stored => stored.id === sheet.id)!.document));
}
