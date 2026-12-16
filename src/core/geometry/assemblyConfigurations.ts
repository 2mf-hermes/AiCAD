import { validateEngineeringDocument, type EngineeringDocument } from './document';

export function saveAssemblyConfiguration(doc: EngineeringDocument, name: string): EngineeringDocument {
  return validateEngineeringDocument({ ...doc, assemblyConfigurations: [...(doc.assemblyConfigurations ?? []), { name: name.trim(), assembly: structuredClone(doc.assembly ?? []) }] });
}

export function editAssemblyConfiguration(doc: EngineeringDocument, name: string, replacementName: string, replaceAssembly = false): EngineeringDocument {
  if (!doc.assemblyConfigurations?.some(config => config.name === name)) throw new Error('Missing assembly configuration');
  return validateEngineeringDocument({ ...doc, assemblyConfigurations: doc.assemblyConfigurations.map(config =>
    config.name === name ? { name: replacementName.trim(), assembly: structuredClone(replaceAssembly ? doc.assembly ?? [] : config.assembly) } : config) });
}

export function applyAssemblyConfiguration(doc: EngineeringDocument, name: string): EngineeringDocument {
  const config = doc.assemblyConfigurations?.find(item => item.name === name);
  if (!config) throw new Error('Missing assembly configuration');
  return validateEngineeringDocument({ ...doc, assembly: structuredClone(config.assembly) });
}
