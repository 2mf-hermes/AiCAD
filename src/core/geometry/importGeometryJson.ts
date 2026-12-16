import { syncAssociativeDimensions } from './cad2d';
import { validateEngineeringDocument, validateImportedDocument } from './document';

export async function importGeometryJson(file: Pick<File, 'text'>, activeId: string) {
  const doc = await (async () => {
    try { return validateImportedDocument(JSON.parse(await file.text())); }
    catch { throw new Error('無效幾何文件'); }
  })();
  doc.id = activeId;
  return doc.mode === '2d' ? validateEngineeringDocument(syncAssociativeDimensions(doc)) : doc;
}
