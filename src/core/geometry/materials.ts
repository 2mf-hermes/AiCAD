export type MaterialCategory = 'metal' | 'polymer' | 'composite';
export type TextureStyle = 'none' | 'brushed' | 'matte' | 'glossy' | 'anodized';

export interface EngineeringMaterial {
  id: string;
  name: string;
  category: MaterialCategory;
  /** Density in g/cm^3 */
  density: number;
  /** Young's modulus in GPa */
  youngsModulusGPa: number;
  /** Yield strength in MPa */
  yieldStrengthMPa: number;
  /** Poisson's ratio */
  poissonsRatio: number;
  /** Visual appearance defaults */
  defaultColor: string;
  metalness: number;
  roughness: number;
  opacity: number;
  textureStyle: TextureStyle;
}

export interface AppearanceSettings {
  color: string;
  metalness: number;
  roughness: number;
  opacity: number;
  textureStyle: TextureStyle;
}

export interface CustomMetadata {
  designer?: string;
  surfaceFinish?: string;
  heatTreatment?: string;
  notes?: string;
  customFields?: Record<string, string>;
}

export const ENGINEERING_MATERIALS: readonly EngineeringMaterial[] = [
  {
    id: 'AL6061-T6',
    name: 'AL6061-T6 (鋁合金)',
    category: 'metal',
    density: 2.7,
    youngsModulusGPa: 68.9,
    yieldStrengthMPa: 276,
    poissonsRatio: 0.33,
    defaultColor: '#b7c7d4',
    metalness: 0.65,
    roughness: 0.32,
    opacity: 1,
    textureStyle: 'anodized',
  },
  {
    id: 'AL7075-T6',
    name: 'AL7075-T6 (航太鋁合金)',
    category: 'metal',
    density: 2.81,
    youngsModulusGPa: 71.7,
    yieldStrengthMPa: 503,
    poissonsRatio: 0.33,
    defaultColor: '#aebec9',
    metalness: 0.72,
    roughness: 0.28,
    opacity: 1,
    textureStyle: 'brushed',
  },
  {
    id: 'SUS304',
    name: 'SUS304 (不鏽鋼)',
    category: 'metal',
    density: 7.93,
    youngsModulusGPa: 193,
    yieldStrengthMPa: 215,
    poissonsRatio: 0.29,
    defaultColor: '#c8cfd4',
    metalness: 0.85,
    roughness: 0.24,
    opacity: 1,
    textureStyle: 'brushed',
  },
  {
    id: 'SUS316L',
    name: 'SUS316L (耐蝕不鏽鋼)',
    category: 'metal',
    density: 7.99,
    youngsModulusGPa: 193,
    yieldStrengthMPa: 170,
    poissonsRatio: 0.3,
    defaultColor: '#bfc6cc',
    metalness: 0.85,
    roughness: 0.26,
    opacity: 1,
    textureStyle: 'brushed',
  },
  {
    id: 'S45C',
    name: 'S45C (中碳鋼)',
    category: 'metal',
    density: 7.85,
    youngsModulusGPa: 205,
    yieldStrengthMPa: 345,
    poissonsRatio: 0.29,
    defaultColor: '#7f8994',
    metalness: 0.75,
    roughness: 0.4,
    opacity: 1,
    textureStyle: 'matte',
  },
  {
    id: 'SCM440',
    name: 'SCM440 (鉻鉬合金鋼)',
    category: 'metal',
    density: 7.85,
    youngsModulusGPa: 210,
    yieldStrengthMPa: 685,
    poissonsRatio: 0.29,
    defaultColor: '#6f7984',
    metalness: 0.78,
    roughness: 0.36,
    opacity: 1,
    textureStyle: 'matte',
  },
  {
    id: 'C3604',
    name: 'C3604 (快削黃銅)',
    category: 'metal',
    density: 8.5,
    youngsModulusGPa: 97,
    yieldStrengthMPa: 180,
    poissonsRatio: 0.31,
    defaultColor: '#d4b46a',
    metalness: 0.82,
    roughness: 0.26,
    opacity: 1,
    textureStyle: 'glossy',
  },
  {
    id: 'Ti-6Al-4V',
    name: 'Ti-6Al-4V (鈦合金)',
    category: 'metal',
    density: 4.43,
    youngsModulusGPa: 113.8,
    yieldStrengthMPa: 880,
    poissonsRatio: 0.34,
    defaultColor: '#9ba2a8',
    metalness: 0.7,
    roughness: 0.35,
    opacity: 1,
    textureStyle: 'matte',
  },
  {
    id: 'ABS+PC',
    name: 'ABS+PC (工程塑膠)',
    category: 'polymer',
    density: 1.15,
    youngsModulusGPa: 2.4,
    yieldStrengthMPa: 52,
    poissonsRatio: 0.38,
    defaultColor: '#4b5563',
    metalness: 0.05,
    roughness: 0.55,
    opacity: 1,
    textureStyle: 'matte',
  },
  {
    id: 'POM',
    name: 'POM (塑鋼 / 聚甲醛)',
    category: 'polymer',
    density: 1.41,
    youngsModulusGPa: 2.8,
    yieldStrengthMPa: 65,
    poissonsRatio: 0.35,
    defaultColor: '#e5e7eb',
    metalness: 0.02,
    roughness: 0.35,
    opacity: 1,
    textureStyle: 'glossy',
  },
  {
    id: 'PMMA',
    name: 'PMMA (壓克力 / 透明件)',
    category: 'polymer',
    density: 1.19,
    youngsModulusGPa: 3.1,
    yieldStrengthMPa: 62,
    poissonsRatio: 0.37,
    defaultColor: '#d8f1ff',
    metalness: 0.05,
    roughness: 0.12,
    opacity: 0.55,
    textureStyle: 'glossy',
  },
];

export const defaultAppearanceSettings: AppearanceSettings = {
  color: '#b7c7d4',
  metalness: 0.25,
  roughness: 0.4,
  opacity: 1,
  textureStyle: 'anodized',
};

export function materialToAppearance(material: EngineeringMaterial): AppearanceSettings {
  return {
    color: material.defaultColor,
    metalness: material.metalness,
    roughness: material.roughness,
    opacity: material.opacity,
    textureStyle: material.textureStyle,
  };
}

export function findMaterial(materialIdOrName: string | undefined): EngineeringMaterial | undefined {
  if (!materialIdOrName) return undefined;
  const key = materialIdOrName.trim().toLowerCase();
  return ENGINEERING_MATERIALS.find(
    m => m.id.toLowerCase() === key || m.name.toLowerCase() === key || m.name.toLowerCase().startsWith(`${key} `)
  );
}

/**
 * Convert volume from document units cubed (mm^3 or in^3) to cm^3.
 * 1 mm^3 = 0.001 cm^3; 1 in = 2.54 cm => 1 in^3 = 16.387064 cm^3.
 */
export function volumeToCubicCm(volume: number, units: 'mm' | 'in'): number {
  return units === 'in' ? volume * 16.387064 : volume / 1000;
}

/** Compute mass in grams from volume (in document units^3) and density (g/cm^3). */
export function computeMassGrams(volume: number, units: 'mm' | 'in', densityGCm3: number): number {
  return volumeToCubicCm(volume, units) * densityGCm3;
}

/** Format mass in the natural unit for the document system (g/kg for mm, lb/oz for in). */
export function formatMass(massGrams: number, units: 'mm' | 'in', precision = 2): string {
  if (units === 'in') {
    const lb = massGrams / 453.59237;
    return `${lb.toFixed(Math.max(2, precision))} lb (${massGrams.toFixed(precision)} g)`;
  }
  if (massGrams >= 1000) {
    return `${(massGrams / 1000).toFixed(Math.max(2, precision))} kg (${massGrams.toFixed(1)} g)`;
  }
  return `${massGrams.toFixed(precision)} g`;
}
