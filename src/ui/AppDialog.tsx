import { createRoot } from 'react-dom/client';
import { useEffect, useRef } from 'react';
import { Button } from './primitives';
import { userMessage } from '../core/userMessage';
import './utility-dialog.css';

let active: Promise<string | null> | undefined;
function request(message: string, initial?: string): Promise<string | null> {
  // Repeated native close requests must never stack confirmation dialogs.
  if (active) return Promise.resolve(null);
  const previous = document.activeElement;
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  active = new Promise<string | null>(resolve => {
    const finish = (value: string | null) => {
      root.unmount(); host.remove(); active = undefined;
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
      resolve(value);
    };
    root.render(<AppDialog message={userMessage(message, '請確認是否繼續此操作。')} initial={initial} finish={finish} />);
  });
  return active;
}

function AppDialog({ message, initial, finish }: { message: string; initial?: string; finish: (value: string | null) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { dialog.current?.showModal(); input.current?.select(); }, []);
  return <dialog ref={dialog} className="utility-dialog app-dialog" aria-labelledby="app-dialog-title" aria-describedby="app-dialog-message"
    onCancel={event => { event.preventDefault(); finish(null); }}>
    <form onSubmit={event => { event.preventDefault(); finish(initial === undefined ? 'confirmed' : input.current?.value ?? ''); }}>
      <div className="utility-dialog__content">
        <h2 id="app-dialog-title" className="utility-dialog__title">{initial === undefined ? '確認操作' : '輸入內容'}</h2>
        <p id="app-dialog-message" className="utility-dialog__message">{message}</p>
        {initial !== undefined && <input ref={input} className="utility-dialog__input" aria-label="內容" defaultValue={initial} maxLength={500} autoFocus />}
      </div>
      <div className="utility-dialog__actions">
        <Button type="button" autoFocus={initial === undefined} onClick={() => finish(null)}>取消</Button>
        <Button type="submit" variant="primary">{initial === undefined ? '確認繼續' : '套用'}</Button>
      </div>
    </form>
  </dialog>;
}

export const confirmAction = async (message: string) => (await request(message)) !== null;
export const promptValue = (message: string, initial = '') => request(message, initial);
