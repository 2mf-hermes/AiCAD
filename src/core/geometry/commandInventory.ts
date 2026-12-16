import type { CadTool } from '../cad';

/** How a legacy CAD command is covered by the engineering 2D workspace. */
export type CommandCoverage = 'engineering' | 'partial' | 'legacy-only';

export interface CommandInventoryEntry {
  coverage: CommandCoverage;
  /** Where the equivalent lives in the engineering workspace, or what is missing. */
  note: string;
}

/**
 * Stage A10 / C inventory. Every legacy CadTool must appear here; the companion test fails
 * when the legacy command set changes without this table being reviewed.
 */
export const LEGACY_COMMAND_INVENTORY: Readonly<Record<CadTool, CommandInventoryEntry>> = {
  select: { coverage: 'engineering', note: 'Tree/viewport click, Ctrl multi-select, locked-layer guard, empty click clears' },
  line: { coverage: 'engineering', note: 'Interactive 2-point draw with OSNAP/Ortho/Dynamic HUD and CLI LINE/L command' },
  rectangle: { coverage: 'engineering', note: 'Interactive 2-corner draw with W/H Dynamic HUD and CLI RECT/REC command' },
  circle: { coverage: 'engineering', note: 'Interactive center+radius draw with OSNAP/Dynamic HUD and CLI CIRCLE/C command' },
  erase: { coverage: 'engineering', note: 'Inspector delete, locked-layer guard, and CLI ERASE/E/DEL command' },
  copy: { coverage: 'engineering', note: 'Interactive 2-point copy, numeric copy, and CLI COPY/CO/CP command' },
  move: { coverage: 'engineering', note: 'Interactive 2-point move, numeric move, associative dim sync, and CLI MOVE/M' },
  dimension: { coverage: 'engineering', note: 'Associative linear/aligned/radius/diameter/angular/ordinate dims auto-updating on edit' },
  trim: { coverage: 'engineering', note: 'Intersection-based trim at pick point in viewport and CLI TRIM/TR command' },
  extend: { coverage: 'engineering', note: 'Boundary extend to nearest intersection in viewport and CLI EXTEND/EX command' },
  offset: { coverage: 'engineering', note: 'Offset copy for line/circle/rect/arc with signed distance and CLI OFFSET/O' },
  rotate: { coverage: 'engineering', note: 'Rotate about pivot with associative dim sync and CLI ROTATE/RO command' },
  mirror: { coverage: 'engineering', note: 'Arbitrary 2-point mirror line plus X/Y axis mirror and CLI MIRROR/MI command' },
  block: { coverage: 'engineering', note: 'Block definition, blockRef insert, and explode in viewport/inspector/CLI (B/I/X)' },
  array: { coverage: 'engineering', note: 'Linear, rectangular grid, and polar array with 2000-entity cap and CLI ARRAY/AR' },
  align: { coverage: 'engineering', note: 'Two-point align (translate+rotate, optional scale) in viewport and CLI ALIGN/AL' },
  matchprop: { coverage: 'engineering', note: 'Copy layer and style overrides from source entity in viewport and CLI MATCHPROP/MA' },
};
