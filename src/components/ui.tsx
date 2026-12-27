import { X, type LucideIcon } from 'lucide-react';
import { t } from '../i18n.ts';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';

export const MOD = /Mac|iPhone|iPad/.test(navigator.userAgent) ? '⌘' : 'Ctrl ';

export function IconButton({ icon: Icon, label, onClick, active, disabled, className = '' }: {
  icon: LucideIcon; label: string; onClick: () => void; active?: boolean; disabled?: boolean; className?: string;
}) {
  return (
    <button
      type="button" className={`btn-icon ${active ? 'bg-raised !text-shoal' : ''} ${className}`}
      onClick={onClick} title={label} aria-label={label} aria-pressed={active} disabled={disabled}
    >
      <Icon size={16} strokeWidth={1.8} />
    </button>
  );
}

export interface MenuItem {
  label: string;
  detail?: string;
  onSelect: () => void;
  disabled?: boolean;
}
export function Menu({ label, icon: Icon, items, className = 'btn' }: {
  label: string; icon: LucideIcon; items: MenuItem[]; className?: string;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const id = useId();
  useEffect(() => {
    if (!open) return;
    root.current?.querySelector<HTMLElement>('[role=menuitem]:not(:disabled)')?.focus();
    const close = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    addEventListener('pointerdown', close);
    return () => removeEventListener('pointerdown', close);
  }, [open]);
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!open) return;
    const all = [...root.current!.querySelectorAll<HTMLElement>('[role=menuitem]:not(:disabled)')];
    const at = all.indexOf(document.activeElement as HTMLElement);
    if (e.key === 'Escape') {
      setOpen(false);
      root.current!.querySelector('button')?.focus();
    } else if (e.key === 'ArrowDown') all[(at + 1) % all.length]?.focus();
    else if (e.key === 'ArrowUp') all[(at - 1 + all.length) % all.length]?.focus();
    else return;
    e.preventDefault();
  };
  return (
    <div ref={root} className="relative" onKeyDown={onKeyDown}>
      <button type="button" className={className} title={label} aria-haspopup="menu" aria-expanded={open} aria-controls={id} onClick={() => setOpen((v) => !v)}>
        <Icon size={16} strokeWidth={1.8} />
        <span className="max-xl:sr-only">{label}</span>
      </button>
      {open && (
        <div id={id} role="menu" className="absolute top-full right-0 z-50 mt-1 w-72 rounded border border-line bg-shelf p-1 shadow-[0_8px_24px_rgb(5_12_16/0.5)]">
          {items.map((item) => (
            <button
              key={item.label} type="button" role="menuitem" disabled={item.disabled}
              className="block w-full rounded px-2.5 py-1.5 text-left hover:bg-raised focus-visible:bg-raised disabled:opacity-45"
              onClick={() => {
                setOpen(false);
                item.onSelect();
              }}
            >
              <span className="block font-medium">{item.label}</span>
              {item.detail && <span className="block text-xs text-soft">{item.detail}</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    d.showModal();
    return () => d.close();
  }, []);
  return (
    <dialog
      ref={ref} aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onPointerDown={(e) => e.target === ref.current && onClose()}
      className="m-auto w-[min(34rem,calc(100vw-2rem))] rounded-md border border-line bg-shelf p-0 text-ink"
    >
      <div className="p-5">
        <header className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-semibold">{title}</h2>
          <IconButton icon={X} label={t('Close')} onClick={onClose} />
        </header>
        {children}
      </div>
    </dialog>
  );
}
