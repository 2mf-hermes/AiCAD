import { validateEngineeringDocument, type EngineeringDocument } from './document';

export type DesignRow = NonNullable<EngineeringDocument['designTable']>[number];

export function editDesignRow(doc: EngineeringDocument, previous: string | undefined, row?: DesignRow) {
  const rows = [...(doc.designTable ?? [])];
  const index = previous === undefined ? rows.length : rows.findIndex(item => item.name === previous);
  if (index < 0 || (!row && previous === undefined)) throw new Error('Missing design row');
  if (row) rows[index] = { ...structuredClone(row), name: row.name.trim() };
  else rows.splice(index, 1);
  return validateEngineeringDocument({ ...doc, designTable: rows });
}

export function applyDesignRow(doc: EngineeringDocument, name: string) {
  const row = doc.designTable?.find(item => item.name === name);
  if (!row) throw new Error('Missing design row');
  return validateEngineeringDocument({ ...doc, parameters: { ...doc.parameters, ...row.values },
    ...(row.assembly !== undefined ? { assembly: structuredClone(row.assembly) } : {}) });
}
