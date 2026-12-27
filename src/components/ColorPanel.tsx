import { useState } from 'react';
import { CATEGORICAL } from '../geo/ramps.ts';
import { channels, hexOf, parseHex } from '../geo/color.ts';
import { t } from '../i18n.ts';

/** Sets one color by eye, by red, green and blue, or by hex code. */
export function ColorPanel({ color, title, onChange, onReset }: { color: string; title: string; onChange: (hex: string) => void; onReset?: () => void }) {
  const hex = hexOf(color);
  const rgb = channels(hex);
  // What is being typed, until it is a complete color.
  const [draft, setDraft] = useState<string | null>(null);
  const bad = draft !== null && !parseHex(draft);
  return (
    <div role="group" aria-label={title} data-testid="color-panel" className="space-y-2.5 rounded border border-line bg-deep p-2.5">
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="min-w-0 truncate" title={title}>{title}</span>
        {onReset && <button type="button" className="shrink-0 text-shoal underline" onClick={onReset}>{t('Reset')}</button>}
      </div>
      <input type="color" aria-label={t('Pick a color')} title={t('Pick a color')} className="!h-9 !w-full cursor-pointer" value={hex} onChange={(e) => { setDraft(null); onChange(e.target.value); }} />
      <div className="grid grid-cols-[1fr_1fr_1fr_1.6fr] gap-1.5">
        {(['Red', 'Green', 'Blue'] as const).map((name, i) => (
          <label key={name}>
            <span className="label">{name[0] === 'R' ? 'R' : name[0] === 'G' ? 'G' : 'B'}</span>
            <input
              type="number" min={0} max={255} step={1} aria-label={t(name)} title={t(name)} className="field [appearance:textfield] !px-1.5 tabular-nums [&::-webkit-inner-spin-button]:appearance-none" value={rgb[i]}
              onChange={(e) => {
                setDraft(null);
                const next = [...rgb] as [number, number, number];
                next[i] = Math.min(255, Math.max(0, Math.round(Number(e.target.value)) || 0));
                onChange(`#${next.map((v) => v.toString(16).padStart(2, '0')).join('')}`);
              }}
            />
          </label>
        ))}
        <label>
          <span className="label">Hex</span>
          <input
            className="field !px-1.5 font-mono" spellCheck={false} autoComplete="off" maxLength={7} aria-label={t('Hex code')} aria-invalid={bad} value={draft ?? hex}
            onChange={(e) => {
              setDraft(e.target.value);
              // Three digits may be the start of six, so the short form waits until the field is left.
              if (/^#?[0-9a-f]{6}$/i.test(e.target.value.trim())) onChange(parseHex(e.target.value)!);
            }}
            onBlur={() => {
              const done = draft && parseHex(draft);
              if (done) onChange(done);
              setDraft(null);
            }}
            onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
          />
        </label>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {CATEGORICAL.map((c) => (
          <button key={c} type="button" aria-label={c} title={c} aria-pressed={c === hex} className={`size-5 rounded-sm ${c === hex ? 'outline-2 outline-offset-1 outline-ink' : ''}`} style={{ background: c }} onClick={() => { setDraft(null); onChange(c); }} />
        ))}
      </div>
    </div>
  );
}
