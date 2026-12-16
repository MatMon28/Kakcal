import React, { useMemo, useState } from 'react';
import { CalendarDays, Plus, Ruler, User } from 'lucide-react';
import { useSettings, useUiActions } from '../../context/AppContext';
import { DeferredBody } from '../common/DeferredBody';
import { useAdvancedText } from '../../i18n/advanced';
import { BODY_GROUPS, entriesInRange, groupOfMeasure, isDefaultMeasure, isPairedMeasure, seriesKeysOf, useBodyEntries } from '../../utils/advancedStore';
import type { BodyEntry, BodyGroup, BodySide } from '../../types/advanced';
import { formatDateDisplay, getTodayDateString } from '../../utils/formatters';
import { usePersistentState } from '../../utils/usePersistentState';
import { ActionDock, type DockAction } from '../common/ActionDock';
import { EditableGrid, type LayoutItem } from '../layout/EditableGrid';
import { LayoutToolbar, PencilRow } from '../layout/LayoutToolbar';
import { useLayoutText } from '../../i18n/layout';
import { useLayout } from '../../utils/layoutStore';
import { BodyPartIcon } from '../common/BodyPartIcon';
import { BodyChart, type ChartSelection } from './BodyChart';
import { BodyMeasureModal, useTrackedMeasures } from './BodyMeasureModal';

type RangeKey = '3m' | '6m' | '1y' | 'custom';

const MONTHS: Record<Exclude<RangeKey, 'custom'>, number> = { '3m': 3, '6m': 6, '1y': 12 };

/** `date` moved back by whole months (clamped to the end of shorter months). */
function monthsAgo(date: string, months: number): string {
  const [y, m, d] = date.split('-').map(Number);
  const target = new Date(y, m - 1 - months, 1);
  const last = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
  target.setDate(Math.min(d, last));
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${target.getFullYear()}-${pad(target.getMonth() + 1)}-${pad(target.getDate())}`;
}

const GROUP_ICON: Record<BodyGroup, string> = { upper: 'chest', lower: 'hips', custom: 'custom' };
const GROUP_TONE: Record<BodyGroup, string> = {
  upper: 'bg-weight text-weight-ink',
  lower: 'bg-weight text-weight-ink',
  custom: 'bg-weight text-weight-ink',
};

/** Legend mark of a side: same shape as its chart markers (circle for the first, diamond for the second). */
const SideMark: React.FC<{ alt?: boolean }> = ({ alt }) => (
  <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" className="shrink-0">
    {alt
      ? <rect x="2" y="2" width="6" height="6" transform="rotate(45 5 5)" fill="var(--weight-on-surface)" />
      : <circle cx="5" cy="5" r="4" fill="var(--color-weight)" stroke="var(--color-weight-ink)" strokeWidth="1.4" />}
  </svg>
);

/**
 * One graph card. Own component so each card keeps its own selected point. Paired measures (biceps, forearms, thighs,
 * calves) show the left and the right side together: two legend chips with the latest value of each side, and one
 * chart with two lines.
 */
const MeasureCard: React.FC<{ id: string; name: string; unit: string; from: string; to: string; onAdd: () => void }> = ({ id, name, unit, from, to, onAdd }) => {
  const { language, settings } = useSettings();
  const text = useAdvancedText();
  const allEntries = useBodyEntries();
  const paired = isPairedMeasure(id);
  const sideName = (side: BodySide | null) => (side ? text.side[side] : '');
  const sideShort = (side: BodySide | null) => (side ? text.side[side === 'left' ? 'leftShort' : 'rightShort'] : '');

  const sides = useMemo(
    () => seriesKeysOf(id).map(({ side, key }, index) => {
      const all = allEntries[key];
      return { id: side ?? 'value', side, alt: index === 1, all, inRange: entriesInRange(all, from, to) };
    }),
    [id, allEntries, from, to],
  );
  const [picked, setPicked] = useState<ChartSelection | null>(null);

  // Default selection: the most recent point of the period (of either side).
  const latestInRange = sides.reduce<ChartSelection | null>((best, s) => {
    if (!s.inRange.length) return best;
    const index = s.inRange.length - 1;
    const bestDate = best ? sides.find((x) => x.id === best.series)!.inRange[best.index].date : '';
    return !best || s.inRange[index].date > bestDate ? { series: s.id, index } : best;
  }, null);
  const pickedSeries = picked ? sides.find((s) => s.id === picked.series) : undefined;
  const selected = picked && pickedSeries?.inRange[picked.index] ? picked : latestInRange;
  const selectedSeries = selected ? sides.find((s) => s.id === selected.series)! : null;
  const point = selected && selectedSeries ? selectedSeries.inRange[selected.index] : null;
  const hasRange = sides.some((s) => s.inRange.length > 0);
  const hasAny = sides.some((s) => s.all?.length);
  const ultra = settings.ultraMinimal;

  const deltaOf = (list: BodyEntry[]) => (list.length >= 2 ? Math.round((list[list.length - 1].value - list[0].value) * 10) / 10 : 0);
  const latestOf = (s: (typeof sides)[number]) => s.all?.[s.all.length - 1];
  const label = (e: BodyEntry, seriesId: string) => {
    const side = sides.find((s) => s.id === seriesId)?.side ?? null;
    return `${side ? `${sideName(side)} · ` : ''}${text.body.pointLabel.replace('{date}', formatDateDisplay(e.date, language)).replace('{value}', `${e.value} ${unit}`)}`;
  };
  const deltaChip = (delta: number) => delta !== 0 && (
    <span data-stat-pill="weight" title={text.body.change} className="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-weight text-weight-ink">
      {delta > 0 ? `+${delta}` : delta}
    </span>
  );

  return (
    <section aria-label={name} className={`bg-[var(--surface)] border border-[var(--border)] rounded-3xl ${ultra ? 'p-3' : 'p-4 sm:p-5'}`} data-measure={id}>
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-2.5 min-w-0" title={name}>
          <span data-body-icon className="size-9 rounded-2xl bg-weight text-weight-ink flex items-center justify-center shrink-0">
            <BodyPartIcon id={isDefaultMeasure(id) ? id : 'custom'} size={22} />
          </span>
          <span className={`text-sm font-extrabold text-[var(--text)] truncate ${ultra && isDefaultMeasure(id) ? 'sr-only' : ''}`}>{name}</span>
        </span>
        <span className="flex items-center gap-2 shrink-0">
          {!paired && (
            <span className="flex items-center gap-2 tabular-nums shrink-0">
              {deltaChip(deltaOf(sides[0].inRange))}
              <span className="text-base font-extrabold text-[var(--weight-on-surface)]">
                {latestOf(sides[0]) ? `${latestOf(sides[0])!.value}${ultra ? '' : ` ${unit}`}` : '–'}
              </span>
            </span>
          )}
          <button
            type="button"
            onClick={onAdd}
            aria-label={`${text.body.updateTitle}: ${name}`}
            title={`${text.body.updateTitle}: ${name}`}
            className="pressable size-8 rounded-full bg-[var(--inset)] hover:bg-[var(--hover)] border border-[var(--border)] text-[var(--text)] flex items-center justify-center shrink-0"
          >
            <Plus size={15} strokeWidth={2.4} />
          </button>
        </span>
      </div>

      {/* Left and right side: one chip each, with the latest value and the change over the period. */}
      {paired && (
        <div className="mt-3 grid grid-cols-2 gap-2 tabular-nums" data-sides>
          {sides.map((s) => {
            const latest = latestOf(s);
            return (
              <div
                key={s.id}
                data-side={s.side}
                title={sideName(s.side)}
                aria-label={`${sideName(s.side)}: ${latest ? `${latest.value} ${unit}` : text.body.noDataYet}`}
                className="flex items-center justify-between gap-1.5 rounded-2xl bg-[var(--inset)] border border-[var(--border)] px-2.5 py-1.5 min-w-0"
              >
                <span className="flex items-center gap-1.5 min-w-0 text-[11px] font-extrabold uppercase tracking-wider text-[var(--muted)]">
                  <SideMark alt={s.alt} />
                  <span className="truncate">{ultra ? sideShort(s.side) : sideName(s.side)}</span>
                </span>
                <span className="flex items-center gap-1.5 shrink-0">
                  {deltaChip(deltaOf(s.inRange))}
                  <span className="text-sm font-extrabold text-[var(--weight-on-surface)]">{latest ? `${latest.value}${ultra ? '' : ` ${unit}`}` : '–'}</span>
                </span>
              </div>
            );
          })}
        </div>
      )}

      {!hasRange || !point || !selected ? (
        <p className="py-6 text-center text-xs font-bold text-[var(--muted)]">
          {hasAny ? text.body.noData : text.body.noDataYet}
        </p>
      ) : (
        <div className="pt-3 space-y-1.5">
          <div className="flex items-center justify-between gap-2 text-xs font-bold tabular-nums px-1" aria-live="polite">
            <span className="text-[var(--muted)]">
              {formatDateDisplay(point.date, language)}
              {selectedSeries?.side && ` · ${sideName(selectedSeries.side)}`}
            </span>
            <span className="text-[var(--weight-on-surface)] font-extrabold">{point.value}{ultra ? '' : ` ${unit}`}</span>
          </div>
          <BodyChart
            series={sides.map((s) => ({ id: s.id, entries: s.inRange, alt: s.alt }))}
            from={from}
            to={to}
            label={label}
            selected={selected}
            onSelect={setPicked}
          />
          <div className="flex justify-between px-1 text-[10px] font-bold tabular-nums text-[var(--muted)]">
            <span>{formatDateDisplay(from, language)}</span>
            <span>{formatDateDisplay(to, language)}</span>
          </div>
        </div>
      )}
    </section>
  );
};

/**
 * Body page (left of Statistics, shown when Settings > Advanced > Body measurements is on): one graph per
 * tracked measure for the last 3 months / 6 months / 1 year / a custom period, and Upper body / Lower body /
 * Custom buttons at the bottom that open a pop-up to update a single body part.
 */
export const BodyView: React.FC = () => {
  const { settings } = useSettings();
  const { setIsProfileOpen } = useUiActions();
  const text = useAdvancedText();
  const layoutText = useLayoutText();
  const layoutEnabled = useLayout().enabled;
  const measures = useTrackedMeasures();
  const today = getTodayDateString();
  const [range, setRange] = usePersistentState<RangeKey>('kcalsync_body_range', '3m');
  const [customFrom, setCustomFrom] = useState(monthsAgo(today, 3));
  const [customTo, setCustomTo] = useState(today);
  const [group, setGroup] = useState<BodyGroup | null>(null);
  const [measureId, setMeasureId] = useState<string | null>(null);

  const { from, to } = useMemo(() => {
    if (range === 'custom') {
      return customFrom <= customTo ? { from: customFrom, to: customTo } : { from: customTo, to: customFrom };
    }
    return { from: monthsAgo(today, MONTHS[range] ?? 3), to: today };
  }, [range, customFrom, customTo, today]);

  const ranges: [RangeKey, string, string][] = [
    ['3m', text.body.r3m, text.body.r3mLong],
    ['6m', text.body.r6m, text.body.r6mLong],
    ['1y', text.body.r1y, text.body.r1yLong],
    ['custom', text.body.rCustom, text.body.rCustom],
  ];

  // A group button exists only when at least one measure of that group is tracked.
  const actions: DockAction[] = BODY_GROUPS
    .filter((g) => measures.some((m) => groupOfMeasure(m.id) === g))
    .map((g) => ({
      id: g === 'custom' ? 'body-custom' : g,
      icon: <BodyPartIcon id={GROUP_ICON[g]} size={22} />,
      label: text.group[g],
      tone: GROUP_TONE[g],
      onClick: () => setGroup(g),
    }));

  const rangeNode = (
    <div className={settings.ultraMinimal ? 'space-y-3' : 'space-y-4'}>
      <PencilRow page="body">
        <div
          role="group"
          aria-label={text.body.range}
          data-range-switch
          className="inline-flex w-fit max-w-full items-center justify-center gap-1 p-1 bg-[var(--surface)] border border-[var(--border)] rounded-full"
        >
          {ranges.map(([key, short, long]) => (
            <button
              key={key}
              type="button"
              aria-pressed={range === key}
              aria-label={long}
              title={long}
              onClick={() => setRange(key)}
              data-range-btn
              data-active={range === key ? 'true' : undefined}
              className={`pressable px-3.5 py-1.5 rounded-full text-xs font-extrabold whitespace-nowrap ${
                range === key ? 'bg-[var(--text)] text-[var(--on-text)]' : 'text-[var(--muted)] hover:text-[var(--text)]'
              }`}
            >
              {key === 'custom' && settings.ultraMinimal ? <CalendarDays size={14} /> : short}
            </button>
          ))}
        </div>
      </PencilRow>

      {range === 'custom' && (
        <div className="flex flex-wrap items-center justify-center gap-2.5 px-1">
          {([
            [text.body.from, customFrom, setCustomFrom],
            [text.body.to, customTo, setCustomTo],
          ] as const).map(([label, value, setter]) => (
            <label key={label} className="flex items-center gap-2 text-xs font-bold text-[var(--muted)]">
              <span>{label}</span>
              <input
                type="date"
                aria-label={label}
                value={value}
                onChange={(event) => event.target.value && setter(event.target.value)}
                className="bg-[var(--surface)] border border-[var(--border)] rounded-xl px-2.5 py-1.5 text-xs font-bold text-[var(--text)] focus:outline-none focus:border-[var(--muted)]"
              />
            </label>
          ))}
        </div>
      )}
    </div>
  );

  // ---- Advanced layout: the range chips and every measure card as fields of the editable grid ----
  const items: LayoutItem[] = layoutEnabled ? [
    { id: 'range', label: layoutText.names.range, node: rangeNode, span: 'col-span-6' },
    ...measures.map((m): LayoutItem => ({
      id: `measure:${m.id}`,
      label: m.name,
      node: <MeasureCard id={m.id} name={m.name} unit={m.unit} from={from} to={to} onAdd={() => setMeasureId(m.id)} />,
      span: 'col-span-6',
    })),
  ] : [];

  return (
    <div className={settings.ultraMinimal ? 'space-y-3' : 'space-y-4'}>
      {/* Settings > Advanced > Advanced layout: the pencil icon (and, while editing, the toolbar). */}
      <LayoutToolbar page="body" items={items} extra="measure" pencilItem="range" />
      {layoutEnabled ? (
        <EditableGrid page="body" items={items} className={settings.ultraMinimal ? 'gap-y-3 gap-x-2.5' : 'gap-y-4 gap-x-3 sm:gap-x-4'} />
      ) : rangeNode}

      {measures.length === 0 ? (
        <div className="bg-[var(--surface)] border border-[var(--border)] rounded-3xl p-6 text-center space-y-3">
          <span data-body-icon className="mx-auto size-12 rounded-2xl bg-weight text-weight-ink flex items-center justify-center">
            <Ruler size={22} />
          </span>
          <div className="text-sm font-extrabold text-[var(--text)]">{text.body.noTrackedTitle}</div>
          <p className="text-xs font-medium text-[var(--muted)]">{text.body.noTrackedText}</p>
          <button
            type="button"
            onClick={() => setIsProfileOpen(true)}
            className="kc-primary-btn pressable inline-flex items-center gap-1.5 rounded-2xl bg-[#E2D6FF] text-[#49346F] px-4 py-2.5 text-xs font-extrabold"
          >
            <User size={14} />
            <span>{text.settings.openProfile}</span>
          </button>
        </div>
      ) : (
        !layoutEnabled && measures.map((m, index) => (
          index < 3
            ? <MeasureCard key={m.id} id={m.id} name={m.name} unit={m.unit} from={from} to={to} onAdd={() => setMeasureId(m.id)} />
            : (
              <DeferredBody key={m.id}>
                <MeasureCard id={m.id} name={m.name} unit={m.unit} from={from} to={to} onAdd={() => setMeasureId(m.id)} />
              </DeferredBody>
            )
        ))
      )}

      {(group || measureId) && (
        <BodyMeasureModal
          group={group}
          measureId={measureId}
          onClose={() => { setGroup(null); setMeasureId(null); }}
        />
      )}
      <ActionDock activeOn="body" label={text.body.dock} actions={actions} />
    </div>
  );
};
