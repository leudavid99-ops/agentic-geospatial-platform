import { BadgeCheck, Calculator, Globe, Sparkles, User, type LucideIcon } from 'lucide-react';
import { badgeOf, explain } from '../geo/provenance.ts';
import type { Provenance, SourceKind } from '../types.ts';

const LOOK: Record<SourceKind, { icon: LucideIcon; color: string }> = {
  official: { icon: BadgeCheck, color: 'text-good' }, open: { icon: Globe, color: 'text-shoal' }, external: { icon: Globe, color: 'text-soft' },
  own: { icon: User, color: 'text-soft' }, processed: { icon: Calculator, color: 'text-buff' }, ai: { icon: Sparkles, color: 'text-mark' },
};

/** Says at a glance whether data is official and unchanged, or was processed, with or without AI. */
export function ProvenanceBadge({ provenance: p }: { provenance: Provenance }) {
  const { icon: Icon, color } = LOOK[p.kind];
  return (
    <span className={`inline-flex max-w-full items-center gap-1 text-xs ${color}`} title={explain(p).join(' ')} data-testid="provenance" data-kind={p.kind}>
      <Icon size={13} strokeWidth={2} className="shrink-0" /><span className="truncate">{badgeOf(p)}</span>
    </span>
  );
}
