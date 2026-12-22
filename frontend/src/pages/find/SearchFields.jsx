import { Chip, Field, Input, Segmented, Toggle, cx } from '../../components/ui.jsx';
import { IconChevron } from '../../components/Icons.jsx';

// The choices a search is made of, shared by the Find page's new search and the nightly search's own settings.
// Each takes the form ({ verticals, lead_types, areas, … }) and `set`, which merges a change into it.

export const QUALITY = [
  ['0', 'Any'],
  ['40', 'Good +'],
  ['60', 'Strong'],
  ['75', 'Best'],
];
const QUALITY_HINT = {
  0: 'Keeps everything that passes the Sydney and sector checks.',
  40: 'Recommended. Drops thin sites and weak contact details.',
  60: 'Only brands with clear quality signals and a good inbox.',
  75: 'Only the strongest matches: price point, press and a direct email.',
};

export const DEFAULT_FORM = {
  verticals: ['fashion', 'leather', 'beauty', 'fragrance', 'luxury', 'furniture'],
  lead_types: [],
  areas: ['all'],
  target_count: 50,
  min_score: 40,
  require_email: true,
  strict_hq: false,
  refresh_only: false,
  find_people: false,
  keywords: '',
  seed_urls: '',
  sources: [],
  sources_v: 2,
  schedule: '',
};

export function toggleIn(list, key) {
  return list.includes(key) ? list.filter((k) => k !== key) : [...list, key];
}

export function SectorPicker({ options, form, set }) {
  return (
    <div>
      <div className="flabel">Sectors</div>
      <div className="opt-grid">
        {options.verticals.map((v) => {
          const on = form.verticals.includes(v.key);
          return (
            <button
              key={v.key}
              type="button"
              aria-pressed={on}
              onClick={() => set({ verticals: toggleIn(form.verticals, v.key) })}
              className={cx('opt-key', on && 'active')}
            >
              <span className="k-label"><span className="k-lamp" />{v.label}</span>
              <span className="k-hint">{v.hint}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function LeadTypePicker({ options, form, set }) {
  return (
    <div className="filter-section">
      <div className="flabel">Type of lead <span className="normal-case tracking-normal text-faint">· leave empty for all but agencies and distributors</span></div>
      <div className="pill-group">
        {options.leadTypes.map((t) => (
          <Chip key={t.key} active={form.lead_types.includes(t.key)} title={t.hint} onClick={() => set({ lead_types: toggleIn(form.lead_types, t.key) })}>{t.label}</Chip>
        ))}
      </div>
    </div>
  );
}

export function RefreshToggle({ form, set }) {
  return (
    <div className="filter-section">
      <div className="flabel">Timing</div>
      <Toggle
        checked={Boolean(form.refresh_only)}
        onChange={(v) => set({ refresh_only: v })}
        label="Only brands due for a refresh"
        hint={form.refresh_only
          ? 'On: keeps only businesses whose website shows it’s time for new branding. Searches take longer and find fewer leads.'
          : 'Off: keeps every good lead. Signs that a brand is due for a refresh are still noted on each lead.'}
      />
      <p className="fhint">Signs we look for on their own website: a holding page, a site that isn’t secure or built for phones, an old copyright line, new owners, a new name, an anniversary this year or next, or a new location opening.</p>
    </div>
  );
}

export function AreaPicker({ options, form, set }) {
  return (
    <div className="filter-section">
      <div className="flabel">Where in Sydney</div>
      <div className="pill-group">
        {options.areas.map((a) => (
          <Chip
            key={a.key}
            active={form.areas.includes(a.key)}
            onClick={() => {
              if (a.key === 'all') return set({ areas: ['all'] });
              const next = toggleIn(form.areas.filter((x) => x !== 'all'), a.key);
              return set({ areas: next.length ? next : ['all'] });
            }}
          >
            {a.label}
          </Chip>
        ))}
      </div>
      <p className="fhint">Only businesses you can meet in Sydney are kept. Brands from elsewhere with no Sydney presence are filtered out.</p>
    </div>
  );
}

export function QualityField({ form, set }) {
  return (
    <Field label="Quality bar" hint={QUALITY_HINT[form.min_score] || QUALITY_HINT[40]}>
      <Segmented block options={QUALITY} value={String(form.min_score)} onChange={(v) => set({ min_score: Number(v) })} />
    </Field>
  );
}

export function ContactToggles({ form, set }) {
  return (
    <div className="filter-section grid gap-5 sm:grid-cols-2">
      <Toggle checked={form.require_email} onChange={(v) => set({ require_email: v })} label="Only leads with an email" hint="Off: also keeps brands with just a contact form." />
      <Toggle checked={form.strict_hq} onChange={(v) => set({ strict_hq: v })} label="Sydney head office only" hint="Off: brands with a Sydney flagship or studio count too." />
    </div>
  );
}

export function FindPeopleToggle({ form, set }) {
  return (
    <div className="filter-section">
      <Toggle
        checked={Boolean(form.find_people)}
        onChange={(v) => set({ find_people: v })}
        label="Also find people"
        hint={form.find_people
          ? 'On: once the search is over, each new lead’s team, about, contact and press pages are read again for the people there, and Hunter is asked when it’s on (Settings → Data sources).'
          : 'Off: the people named on the pages a search reads are still saved on each lead. You can find more later from the Leads page.'}
      />
    </div>
  );
}

/** "More options", folded away until opened. */
export function MoreOptions({ open, onToggle, children }) {
  return (
    <div className="filter-section">
      <button type="button" onClick={onToggle} className="flex items-center gap-2 bg-transparent text-[12px] font-bold uppercase tracking-[.1em] text-cream-300 hover:text-cream-100" aria-expanded={open}>
        <IconChevron size={15} className={cx('transition-transform', open && 'rotate-90')} /> More options
      </button>
      {open && <div className="mt-5 space-y-5">{children}</div>}
    </div>
  );
}

export function KeywordsField({ form, set }) {
  return (
    <Field label="Keywords" hint="Optional. Narrows web and map searches, e.g. “bridal”, “sustainable”, “menswear”, “skincare clinic”.">
      <Input value={form.keywords} onChange={(e) => set({ keywords: e.target.value })} placeholder="e.g. resort wear, bridal" />
    </Field>
  );
}

/** The sources, each on or off. None picked means the recommended ones. */
export function SourcesField({ options, form, set }) {
  const sources = options.sources;
  return (
    <div>
      <div className="flabel">Sources</div>
      <div className="grid gap-4 sm:grid-cols-2">
        {sources.map((s) => {
          const on = form.sources.length ? form.sources.includes(s.key) : s.defaultOn;
          return (
            <Toggle
              key={s.key}
              checked={s.available && on}
              disabled={!s.available}
              onChange={() => {
                const current = form.sources.length ? form.sources : sources.filter((x) => x.defaultOn && x.available).map((x) => x.key);
                set({ sources: toggleIn(current, s.key) });
              }}
              label={s.label}
              hint={s.available ? null : s.needsKey ? `Needs ${s.needsKey}` : 'Switched off on this server'}
            />
          );
        })}
      </div>
      {form.sources.length > 0 && <button type="button" className="link mt-3 bg-transparent text-xs" onClick={() => set({ sources: [] })}>Reset to recommended sources</button>}
    </div>
  );
}
