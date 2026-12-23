import { useId, useRef, useState, type ButtonHTMLAttributes, type KeyboardEvent, type ReactNode } from 'react';
import './engineering-toolbar.css';

export type EngineeringToolIcon = keyof typeof paths;
const paths = {
  undo: 'M9 5 4 10l5 5M4 10h9a7 7 0 0 1 7 7v2',
  redo: 'm15 5 5 5-5 5m5-5h-9a7 7 0 0 0-7 7v2',
  box: 'm12 3 9 5v9l-9 5-9-5V8Zm0 10 9-5M3 8l9 5v9M7 6l9 5',
  cylinder: 'M4 6v12c0 4 16 4 16 0V6M4 6c0-4 16-4 16 0s-16 4-16 0Z',
  sphere: 'M3 12a9 9 0 1 0 18 0 9 9 0 1 0-18 0M12 3c-6 4-6 14 0 18 6-4 6-14 0-18M3 12c4 3 14 3 18 0',
  extrude: 'm4 12 8-4 8 4-8 4Zm0 0v7l8 4 8-4v-7M12 16v7M12 2v7m-3-4 3-3 3 3',
  loft: 'M4 19h16L16 5H8ZM8 5l4-3 4 3M4 19l8-4 8 4M8 5l4 10 4-10',
  sweep: 'M3 17h6v5H3Zm3 0C6 4 19 19 19 5m-3 0 3-3 3 3',
  fillet: 'M4 21V11a7 7 0 0 1 7-7h10M4 4h5M4 4v5M10 11l8 8',
  chamfer: 'M4 21V12l8-8h9M4 4h5M4 4v5M9 9l10 10',
  shell: 'm3 8 9-5 9 5v10l-9 4-9-4Zm0 0 9 5 9-5M7 8l5-3 5 3-5 3ZM12 13v9',
  draft: 'M3 21h18M6 18 9 4h6l3 14M12 4v14',
  hole: 'M3 8h18v13H3ZM8 6c0-4 8-4 8 0s-8 4-8 0Zm0 0v9c0 3 8 3 8 0V6',
  rib: 'M3 3v18h18M6 7l11 11H6Z',
  union: 'M3 7h10v10H3ZM11 3h10v10h-8',
  cut: 'M3 7h10v10H3ZM11 3h10v10h-8M15 6l3 4m-3 0 3-4',
  intersect: 'M3 7h10v10H3ZM11 3h10v10H11ZM11 7h2v6h-2',
  move: 'M12 2v20M2 12h20M9 5l3-3 3 3M9 19l3 3 3-3M5 9l-3 3 3 3m14-6 3 3-3 3',
  transform: 'M4 4h7v7H4Zm10 10h6v6h-6M14 4h6v6m0-6-7 7M4 15v5h5',
  mirror: 'M12 2v20M3 18l6-12v12Zm18 0L15 6v12Z',
  array: 'M3 3h6v6H3Zm12 0h6v6h-6ZM3 15h6v6H3Zm12 0h6v6h-6Z',
  circular: 'M10 2h4v4h-4Zm8 8h4v4h-4ZM10 18h4v4h-4ZM2 10h4v4H2ZM8 5 5 8m11-3 3 3m-3 11 3-3M5 16l3 3',
  select: 'M5 2v19l5-6 5 6 3-2-5-7 8-1Z',
  face: 'm3 8 9-5 9 5v10l-9 4-9-4Zm0 0 9 5 9-5M12 13v9M6 10v6l3 2v-6Z',
  edge: 'm3 8 9-5 9 5v10l-9 4-9-4Zm0 0 9 5 9-5M12 13v9M2 8l10 5v10',
  view: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Zm7 0a3 3 0 1 0 6 0 3 3 0 1 0-6 0',
  front: 'M4 4h16v16H4ZM4 16h16M8 4v16',
  top: 'M4 4h16v16H4ZM4 8h16M8 4v4m8-4v4',
  right: 'M4 4h16v16H4ZM16 4v16M4 8h12',
  line: 'M4 20 20 4M2 18h4v4H2ZM18 2h4v4h-4Z',
  rect: 'M3 5h18v14H3ZM2 4h3v3H2Zm17 13h3v3h-3Z',
  circle: 'M3 12a9 9 0 1 0 18 0 9 9 0 1 0-18 0M10 12h4m-2-2v4',
  arc: 'M3 20C3 2 21 2 21 20M1 18h4v4H1Zm18 0h4v4h-4Z',
  spline: 'M2 19C7-8 15 32 22 5M1 17h3v3H1ZM20 3h3v3h-3Z',
  text: 'M3 4h18M12 4v17M8 21h8M3 4v4m18-4v4',
  trim: 'M4 3v18M8 7l13 13M8 17 21 4M8 7H4m4 10H4',
  extend: 'M20 2v20M3 18 20 5m-7 0h7v7',
  copy: 'M8 8h13v13H8ZM3 16V3h13',
  align: 'M3 2v20M6 5h13v5H6Zm0 10h8v5H6Z',
  match: 'M3 3h13v5H3ZM9 8v5h11v8h-4v-5H9Z',
  erase: 'm3 14 9-11 9 8-9 11H9ZM7 9l10 8M12 22h10',
  dimension: 'M3 5v16m18-16v16M3 16h18m-14-3-4 3 4 3m10-6 4 3-4 3M8 4h8',
  radius: 'M3 21A12 12 0 0 1 21 3M4 20 18 6m-6 0h6v6M2 20h4m-2-2v4',
  angle: 'M3 3v18h18M3 21 19 5M3 11c6 0 10 4 10 10',
  hatch: 'M3 3h18v18H3ZM3 10l7-7M3 17 17 3M7 21 21 7m-7 14 7-7',
  block: 'M3 3h8v8H3Zm10 0h8v8h-8ZM3 13h8v8H3Zm10 0h8v8h-8Z',
  explode: 'm9 9-6-6m0 5V3h5m7 6 6-6m-5 0h5v5M9 15l-6 6m0-5v5h5m7-6 6 6m-5 0h5v-5',
  snap: 'M3 3h6v6H3Zm12 12h6v6h-6ZM6 12v6h6M18 12V6h-6',
  ortho: 'M4 3v17h17M4 15h5v5',
  fit: 'M3 9V3h6m6 0h6v6m0 6v6h-6M9 21H3v-6M8 8h8v8H8Z',
  export: 'M4 13v8h16v-8M12 3v13M7 8l5-5 5 5',
  check: 'M4 13l5 5L21 5M3 3h8M3 3v6',
  projection: 'm5 2 7 4-7 4-4-4ZM5 10v5m7-9v9M3 17h18v5H3Z',
  refresh: 'M20 9a8 8 0 0 0-14-5L3 7m0-5v5h5m-4 8a8 8 0 0 0 14 5l3-3m0 5v-5h-5',
};

export function EngineeringToolButton({ icon, active, children, title, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { icon: EngineeringToolIcon; active?: boolean }) {
  return <button {...props} type="button" className="engineering-ribbon__tool" aria-pressed={active} title={title ?? (typeof children === 'string' ? children : undefined)}>
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[icon]} /></svg>
    <span>{children}</span>
  </button>;
}

export interface EngineeringToolGroup { id: string; label: string; tabs: string[]; content: ReactNode; }
interface Props {
  mode: '3d' | '2d';
  tabs: { id: string; label: string }[];
  groups: EngineeringToolGroup[];
  history: ReactNode;
}

export function EngineeringToolbar({ mode, tabs, groups, history }: Props) {
  const [tab, setTab] = useState('common');
  const scroll = useRef<HTMLDivElement>(null);
  const tablist = useRef<HTMLDivElement>(null);
  const id = useId();
  function choose(next: string) {
    setTab(next);
    if (scroll.current) scroll.current.scrollLeft = 0;
  }
  function navigate(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let next = index;
    if (event.key === 'ArrowRight') next = (index + 1) % tabs.length;
    else if (event.key === 'ArrowLeft') next = (index + tabs.length - 1) % tabs.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = tabs.length - 1;
    else return;
    event.preventDefault();
    choose(tabs[next].id);
    tablist.current?.querySelectorAll<HTMLButtonElement>('[role=tab]')[next]?.focus();
  }
  return <nav className="engineering-ribbon" aria-label={mode === '3d' ? '3D 建模工具列' : '2D 製圖工具列'}>
    <div className="engineering-ribbon__head">
      <span className="engineering-ribbon__mode">{mode.toUpperCase()}</span>
      <div className="engineering-ribbon__tabs" ref={tablist} role="tablist" aria-label="工具分類">
        {tabs.map((item, index) => <button key={item.id} id={`${id}-${item.id}`} role="tab" type="button" aria-selected={tab === item.id} aria-controls={`${id}-panel`} tabIndex={tab === item.id ? 0 : -1} onKeyDown={e => navigate(e, index)} onClick={() => choose(item.id)}>{item.label}</button>)}
      </div>
    </div>
    <div className="engineering-ribbon__body">
      <div className="engineering-ribbon__history" role="group" aria-label="編輯歷程">{history}<span className="engineering-ribbon__caption">歷程</span></div>
      <div className="engineering-ribbon__viewport" ref={scroll} id={`${id}-panel`} role="tabpanel" aria-labelledby={`${id}-${tab}`} tabIndex={0}>
        {groups.filter(group => group.tabs.includes(tab)).map(group => <div className="engineering-ribbon__group" key={group.id} role="group" aria-label={group.label}>
          <div className="engineering-ribbon__commands">{group.content}</div><span className="engineering-ribbon__caption">{group.label}</span>
        </div>)}
      </div>
    </div>
  </nav>;
}
