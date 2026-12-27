import { FileCode2, Layers, Satellite } from 'lucide-react';
import { useState } from 'react';
import { FilesPanel } from './FilesPanel.tsx';
import { LayersPanel } from './LayersPanel.tsx';
import { StacPanel } from './StacPanel.tsx';

const TABS = [
  { id: 'layers', label: 'Layers', icon: Layers },
  { id: 'stac', label: 'Imagery', icon: Satellite },
  { id: 'files', label: 'Scripts', icon: FileCode2 },
] as const;

export function Sidebar({ floating, onClose }: { floating: boolean; onClose: () => void }) {
  const [tab, setTab] = useState<(typeof TABS)[number]['id']>('layers');
  return (
    <>
      {floating && <button type="button" aria-label="Close side panel" className="absolute inset-0 z-20 bg-deep/60" onClick={onClose} />}
      <aside aria-label="Side panel" className={`flex w-72 shrink-0 flex-col border-r border-line bg-shelf ${floating ? 'absolute inset-y-0 left-0 z-30' : ''}`}>
        <div role="tablist" aria-label="Side panel" className="flex h-9 shrink-0 border-b border-line">
          {TABS.map(({ id, label, icon: Icon }) => (
            <button
              key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)}
              className={`flex flex-1 items-center justify-center gap-1.5 font-medium ${tab === id ? 'text-ink shadow-[inset_0_-2px_0_var(--color-shoal)]' : 'text-soft hover:text-ink'}`}
            >
              <Icon size={15} strokeWidth={1.8} /> {label}
            </button>
          ))}
        </div>
        {/* Panels stay mounted so a search survives switching tabs. */}
        <div className={`min-h-0 flex-1 overflow-y-auto ${tab === 'layers' ? '' : 'hidden'}`}><LayersPanel /></div>
        <div className={`min-h-0 flex-1 overflow-y-auto ${tab === 'stac' ? '' : 'hidden'}`}><StacPanel /></div>
        <div className={`min-h-0 flex-1 overflow-y-auto ${tab === 'files' ? '' : 'hidden'}`}><FilesPanel /></div>
      </aside>
    </>
  );
}
