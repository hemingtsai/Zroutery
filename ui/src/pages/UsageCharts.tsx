import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { compactCount, type UsageDay } from "../api";
import { EmptyState, Loading, Segment, num } from "../components";
import { useI18n } from "../i18n";

/**
 * The usage history as a picture.
 *
 * Three shapes of the same series, because they answer different questions:
 * the heatmap answers "when do I use this", the bars "how much each day", and
 * the line "is it going up". They share one measurement and one window, so
 * switching between them is a change of view and never of data.
 *
 * Hand-drawn SVG on purpose: the page already ships no charting library, and a
 * dependency that draws three static series would be larger than the rest of
 * the dashboard's runtime.
 */

/** One year of weeks and a day, so the heatmap's last column is complete. */
export const HEATMAP_DAYS = 371;

type ChartStyle = "heatmap" | "bars" | "line";

/**
 * The measures the chart can draw, one per daily series the ledger keeps.
 *
 * The KPI row above this chart shows five figures, but the figures with a
 * per-day column are three: requests, tokens, and — since the cache columns
 * joined `UsageDay` — a day's cache reads and writes, drawn as their sum
 * (reads are what hit; writes are what populated the cache, and a day's
 * cache traffic is both). The backend also provides per-currency daily cost,
 * whose currency selector is not wired here yet. The cache-hit KPI remains a
 * ratio rather than this token series — see Activity.tsx, which makes the same call from its
 * side of the wire: its two controller cells drive this segment, while the
 * 缓存 tier is reachable from this segment alone.
 *
 * The metric is a controlled prop rather than local state for the same reason:
 * the KPI cells are the chart's gears, and one owner (Activity) keeps the
 * segment and the row from disagreeing about which measure is on.
 */
export type Metric = "requests" | "tokens" | "cache";
/** Segment values are strings; the number is parsed where the window is cut. */
type RangeKey = "7" | "30" | "90" | "365";

/** A day under the pointer, and where the pointer is, in viewport pixels. */
type ChartHover = { day: string; x: number; y: number };

/** The one signature all three drawings use to feed the hover card. */
type OnHover = (day: UsageDay, x: number, y: number) => void;

/*
 * The viewport, read at module scope because the component below shadows
 * `window` with the chart's date window.
 */
const viewport = () => ({ width: window.innerWidth, height: window.innerHeight });

const measure = (day: UsageDay, metric: Metric): number =>
  metric === "requests"
    ? day.requests
    : metric === "cache"
      ? day.cache_read_tokens + day.cache_write_tokens
      : day.input_tokens + day.output_tokens;

/** `2026-10-29` as local midnight, not as UTC midnight. */
function parseDay(day: string): Date {
  const [year, month, date] = day.split("-").map(Number);
  return new Date(year, month - 1, date);
}

/** A round axis maximum: 1, 2 or 5 times a power of ten. */
function niceMax(max: number): number {
  if (max <= 0) return 1;
  const magnitude = 10 ** Math.floor(Math.log10(max));
  const normalized = max / magnitude;
  const step = normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 5 ? 5 : 10;
  return step * magnitude;
}

/**
 * Five shades cut on the non-zero quartiles.
 *
 * Equal fractions of the maximum would paint a year with one busy day almost
 * uniformly faint; quartiles of the days that saw traffic keep the shape of
 * the ordinary week visible.
 */
function heatLevels(values: number[]): (value: number) => 0 | 1 | 2 | 3 | 4 {
  const nonzero = values.filter((value) => value > 0).sort((a, b) => a - b);
  if (nonzero.length === 0) return () => 0;
  const at = (share: number) =>
    nonzero[Math.min(nonzero.length - 1, Math.floor(share * nonzero.length))];
  const first = at(0.25);
  const middle = at(0.5);
  const last = at(0.75);
  if (first === last) return (value) => (value === 0 ? 0 : 3);
  return (value) => {
    if (value === 0) return 0;
    if (value <= first) return 1;
    if (value <= middle) return 2;
    if (value <= last) return 3;
    return 4;
  };
}

export default function UsageCharts({
  days,
  metric,
  onMetricChange,
}: {
  days: UsageDay[] | null;
  /** The measure in force, owned by the page so the KPI row and this segment agree. */
  metric: Metric;
  onMetricChange: (metric: Metric) => void;
}) {
  const { t } = useI18n();
  const [style, setStyle] = useState<ChartStyle>("heatmap");
  const [range, setRange] = useState<RangeKey>("30");

  /*
   * The width the drawing may use, measured rather than assumed.
   *
   * The heatmap answers "when do I use this", which is a year-shaped question:
   * a five-week window is a stamp in the corner of the panel, and that is what
   * it looked like. It now always draws the loaded year and sizes its cells to
   * the panel, so the last column reaches the right edge instead of stopping a
   * tenth of the way across. `ResizeObserver` keeps that true when the window
   * or the drawer changes, and a chart is data, not a banner: cells stop
   * growing at a legible square rather than becoming tiles.
   */
  const container = useRef<HTMLDivElement | null>(null);
  const [available, setAvailable] = useState(0);
  useLayoutEffect(() => {
    const element = container.current;
    if (!element) return;
    const measure = () => setAvailable(Math.floor(element.clientWidth));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  /*
   * The hover card, as one state: which day is under the pointer and where
   * the pointer is. A single singleton element renders from it, so a year of
   * cells costs one div however fast the pointer moves.
   *
   * It replaces the native SVG <title>. The system grey box takes about a
   * second to appear and offers no typesetting — one plain line in the
   * browser's font, while the rest of this panel sets its readings in mono
   * figures. (The comparison in mind is CC Switch's floating card, which
   * reads the way this card does.)
   *
   * The figure is one keyboard stop. Arrow keys read individual days through
   * the same card; a live caption carries that reading to assistive tools.
   */
  const [pointer, setPointer] = useState<ChartHover | null>(null);
  const [keyboard, setKeyboard] = useState<ChartHover | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);

  /*
   * Where the card goes: below-right of the pointer by preference, flipping
   * to the other side when that corner would leave the viewport. The card's
   * size is measured off the mounted element (its width follows the widest
   * row) and written straight to it inside a layout effect, so the flip lands
   * before the paint instead of a frame after; the inline style on the card
   * holds the same preference unclamped, for the first render to refine.
   */
  const onHover: OnHover = (day, x, y) => setPointer({ day: day.day, x, y });

  /*
   * One window rule per chart kind. Bars and the line follow the range
   * selector, because their shape is the selected span. The heatmap draws the
   * whole loaded year instead: a week of squares says nothing about when the
   * work happens, and the range selector is hidden while it is on, so the two
   * controls cannot disagree about what is drawn.
   */
  const window = useMemo(() => {
    if (!days) return null;
    return style === "heatmap" ? days : days.slice(-Number(range));
  }, [days, range, style]);

  // Resolve the selected date against the latest report instead of retaining
  // an old UsageDay object after the next polling response.
  const anchor = keyboard ?? pointer;
  const selected = window?.find((day) => day.day === anchor?.day)
    ?? (keyboard ? window?.at(-1) : undefined);
  const hover = selected && anchor ? { ...anchor, day: selected } : null;
  // Keep the fallback date so an expired selection cannot return when the
  // report or range expands again.
  useLayoutEffect(() => {
    if (keyboard && keyboard.day !== selected?.day) {
      setKeyboard(selected ? { ...keyboard, day: selected.day } : null);
    }
  }, [keyboard, selected]);
  useLayoutEffect(() => {
    const el = cardRef.current;
    if (!hover || !el) return;
    const { width, height } = viewport();
    const margin = 8;
    let left = hover.x + 12;
    let top = hover.y + 14;
    if (left + el.offsetWidth > width - margin) left = hover.x - el.offsetWidth - 12;
    if (top + el.offsetHeight > height - margin) top = hover.y - el.offsetHeight - 12;
    el.style.left = `${Math.max(margin, left)}px`;
    el.style.top = `${Math.max(margin, top)}px`;
  }, [hover]);

  const weeks = useMemo(
    () => (window && style === "heatmap" ? heatmapWeeks(window) : null),
    [window, style],
  );

  const total = window ? window.reduce((sum, day) => sum + measure(day, metric), 0) : 0;
  const quiet = window !== null && total === 0;
  const chartVisible = window !== null && !quiet;
  useLayoutEffect(() => {
    if (!chartVisible) {
      setKeyboard(null);
      setPointer(null);
    }
  }, [chartVisible]);
  const cell = heatCell(weeks?.length ?? 0, available);
  const canvas = chartSize(style, weeks?.length ?? 0, cell);
  const metricLabel =
    metric === "requests"
      ? t("activity.metric_requests")
      : metric === "cache"
        ? t("activity.metric_cache")
        : t("activity.metric_tokens");
  const spanLabel = style === "heatmap" ? t("activity.range_365") : t(`activity.range_${range}`);

  /*
   * A measure with no data at all is not offered: a tier that draws nothing is
   * a control promising a reading it cannot give. The check is over the whole
   * loaded year rather than the window, so switching the range never reorders
   * the segment under a pointer.
   */
  const cachePresent = (days ?? []).some(
    (day) => day.cache_read_tokens + day.cache_write_tokens > 0,
  );
  useEffect(() => {
    if (metric === "cache" && days !== null && !cachePresent) onMetricChange("requests");
  }, [metric, days, cachePresent, onMetricChange]);

  return (
    <div className="usage-charts" ref={container}>
      <div className="chart-toolbar">
        <ChartChoice<ChartStyle>
          label={t("activity.chart_style")}
          value={style}
          onChange={setStyle}
          options={[
            { value: "heatmap", label: t("activity.chart_heatmap") },
            { value: "bars", label: t("activity.chart_bars") },
            { value: "line", label: t("activity.chart_line") },
          ]}
        />
        <ChartChoice<Metric>
          label={t("activity.chart_metric")}
          value={metric}
          onChange={onMetricChange}
          options={[
            { value: "requests", label: t("activity.metric_requests") },
            { value: "tokens", label: t("activity.metric_tokens") },
            ...(cachePresent
              ? [{ value: "cache" as const, label: t("activity.metric_cache") }]
              : []),
          ]}
        />
        {style !== "heatmap" && (
          <ChartChoice<RangeKey>
            label={t("activity.chart_range")}
            value={range}
            onChange={setRange}
            options={[
              { value: "7", label: t("activity.range_7") },
              { value: "30", label: t("activity.range_30") },
              { value: "90", label: t("activity.range_90") },
              { value: "365", label: t("activity.range_365") },
            ]}
          />
        )}
        {style === "heatmap" && (
          <span className="chart-legend chart-legend-inline">
            <span>{t("activity.heat_less")}</span>
            {[0, 1, 2, 3, 4].map((level) => (
              <span key={level} className="chart-legend-cell" data-level={level} />
            ))}
            <span>{t("activity.heat_more")}</span>
          </span>
        )}
      </div>

      {/*
       * What is drawn, over what span, and how much of it. The figure answers
       * "which measure" by its shape alone, and three heatmaps shaded from
       * their own quartiles look alike; this line is the reading the selector
       * needs to visibly change something.
       */}
      {window !== null && !quiet && (
        <p className="chart-reading">
          {t("activity.chart_reading", {
            metric: metricLabel,
            span: spanLabel,
            total: num(total),
          })}
        </p>
      )}

      {window === null ? (
        <Loading>{t("common.loading")}</Loading>
      ) : quiet ? (
        <EmptyState title={t("activity.chart_none")} />
      ) : (
        <figure className="chart-figure" tabIndex={0} role="group" aria-label={t("activity.chart_keyboard")}
            onMouseLeave={() => setPointer(null)}
            onFocus={(event) => {
              const box = event.currentTarget.getBoundingClientRect();
              setKeyboard({ day: window[window.length - 1].day, x: box.left, y: box.top });
            }}
            onBlur={() => { setKeyboard(null); setPointer(null); }}
            onKeyDown={(event) => {
              if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
              event.preventDefault();
              const current = window.findIndex((day) => day.day === hover?.day.day);
              const next = event.key === "Home" ? 0 : event.key === "End" ? window.length - 1
                : Math.max(0, Math.min(window.length - 1, current + (event.key === "ArrowLeft" ? -1 : 1)));
              const box = event.currentTarget.getBoundingClientRect();
              setKeyboard({ day: window[next].day, x: box.left, y: box.top });
            }}
        >
          <svg
            className="usage-chart"
            width={canvas.width}
            height={canvas.height}
            viewBox={`0 0 ${canvas.width} ${canvas.height}`}
            role="img"
            aria-label={t("activity.chart_aria", {
              metric: metricLabel,
              days: window.length,
              total: num(total),
            })}
          >
            {weeks ? (
              <Heatmap weeks={weeks} metric={metric} onHover={onHover} cell={cell} />
            ) : style === "bars" ? (
              <Bars days={window} metric={metric} onHover={onHover} />
            ) : (
              <Line days={window} metric={metric} onHover={onHover} />
            )}
          </svg>
          <figcaption className="field-hint" role="status">
            {hover ? `${hover.day.day} · ${metricLabel}: ${num(measure(hover.day, metric))}` : t("activity.chart_keyboard")}
          </figcaption>
        </figure>
      )}

      {/*
       * The card, rendered only while a chart is on the screen: a counter
       * reset can empty the window under a stationary pointer, and the card
       * must not outlive the cells that fed it. The rows repeat the day's
       * three readings with the measure the chart is drawing in full ink; the
       * labels are the same words the measure segment above uses.
       *
       * The portal is load-bearing: the panels around this chart carry the
       * page-in entrance animation, and a transformed ancestor turns
       * `position: fixed` into panel-relative positioning — the card would
       * land hundreds of pixels from the pointer (and the flip below would
       * measure the wrong space). `document.body` is the one transform-free
       * ancestor, the same place the toasts mount from.
       */}
      {window !== null &&
        !quiet &&
        hover !== null &&
        createPortal(
          <div
            className="chart-card"
            ref={cardRef}
            aria-hidden="true"
            style={{ left: hover.x + 12, top: hover.y + 14 }}
          >
            <div className="chart-card-day">{hover.day.day}</div>
            <div className="chart-card-row" data-active={metric === "requests" ? "" : undefined}>
              <span>{t("activity.metric_requests")}</span>
              <span className="chart-card-value">{num(hover.day.requests)}</span>
            </div>
            <div className="chart-card-row" data-active={metric === "tokens" ? "" : undefined}>
              <span>{t("activity.metric_tokens")}</span>
              <span className="chart-card-value">
                {num(hover.day.input_tokens + hover.day.output_tokens)}
              </span>
            </div>
            <div className="chart-card-row" data-active={metric === "cache" ? "" : undefined}>
              <span>{t("activity.metric_cache")}</span>
              <span className="chart-card-value">
                {num(hover.day.cache_read_tokens + hover.day.cache_write_tokens)}
              </span>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}

function ChartChoice<T extends string>({ label, ...props }: {
  label: string;
  value: T;
  onChange: (value: T) => void;
  options: { value: T; label: string }[];
}) {
  return (
    <div className="field">
      <span className="field-label" aria-hidden>{label}</span>
      <Segment<T> ariaLabel={label} {...props} />
    </div>
  );
}

/** The one place a layout's canvas is named, so the frame and the drawing agree. */
function chartSize(
  style: ChartStyle,
  weeks: number,
  cell: number,
): { width: number; height: number } {
  if (style === "heatmap") {
    const step = cell + HEAT_GAP;
    return {
      width: Math.max(1, weeks * step - HEAT_GAP),
      height: 7 * step - HEAT_GAP + HEAT_LABEL_BAND,
    };
  }
  return { width: PLOT_WIDTH, height: PLOT_HEIGHT };
}

/*
 * A year of squares, sized to the panel.
 *
 * The heatmap is a year view: it draws the loaded series whatever the range
 * selector says, so its columns are weeks and its width is decided by the
 * panel. Cells stop growing at a legible square (a five-column year blown up
 * to fill the row would be forty-pixel tiles) and stop shrinking at a cell
 * that still reads as a day; below that the SVG scales down as a whole.
 */
const HEAT_MIN_CELL = 7;
const HEAT_MAX_CELL = 22;
const HEAT_GAP = 3;
/** The band under the grid that holds the month names. */
const HEAT_LABEL_BAND = 17;

function heatCell(weeks: number, available: number): number {
  if (weeks <= 0 || available <= 0) return 11;
  const fitted = Math.floor(available / weeks) - HEAT_GAP;
  return Math.max(HEAT_MIN_CELL, Math.min(HEAT_MAX_CELL, fitted));
}

/**
 * The days as Monday-first columns.
 *
 * The first column is padded so every row is one weekday; without it the grid
 * would shift by a row depending on which day of the week the window ended.
 */
function heatmapWeeks(days: UsageDay[]): (UsageDay | null)[][] {
  // An empty window — no traffic since the counters were reset — has no first
  // day to anchor the weekday offset on. The grid is then nothing at all,
  // which is the honest picture of "no day has requests".
  if (days.length === 0) return [];
  const weekday = (parseDay(days[0].day).getDay() + 6) % 7;
  const cells: (UsageDay | null)[] = [
    ...Array.from({ length: weekday }, () => null),
    ...days,
  ];
  const weeks: (UsageDay | null)[][] = [];
  for (let index = 0; index < cells.length; index += 7) {
    weeks.push(cells.slice(index, index + 7));
  }
  return weeks;
}

const PLOT_WIDTH = 760;
const PLOT_HEIGHT = 190;
const PLOT_LEFT = 44;
const PLOT_RIGHT = 8;
const PLOT_TOP = 10;
const PLOT_BOTTOM = 22;

/**
 * The Monday-first year grid, shaded by the day's quartile.
 *
 * Month names sit under the grid rather than over it, the way a contribution
 * graph is read: the row labels went away with the short-window version, so
 * nothing competes with the squares and the left edge is the first column.
 */
function Heatmap({
  weeks,
  metric,
  onHover,
  cell,
}: {
  weeks: (UsageDay | null)[][];
  metric: Metric;
  onHover: OnHover;
  cell: number;
}) {
  const { lang } = useI18n();
  const days = weeks.flat().filter((day): day is UsageDay => day !== null);
  const values = days.map((day) => measure(day, metric));
  const level = heatLevels(values);

  const step = cell + HEAT_GAP;
  const width = weeks.length * step - HEAT_GAP;
  const labelY = 7 * step - HEAT_GAP + 12;
  const months = new Intl.DateTimeFormat(lang, { month: "short" });

  const monthLabels: { x: number; text: string }[] = [];
  let lastMonth = -1;
  let lastX = Number.NEGATIVE_INFINITY;
  weeks.forEach((week, column) => {
    const first = week.find((day): day is UsageDay => day !== null);
    if (!first) return;
    const date = parseDay(first.day);
    if (date.getMonth() === lastMonth) return;
    lastMonth = date.getMonth();
    const x = column * step;
    // The name is drawn start-anchored at its week, so the last one or two
    // columns have no room for it; a month that moved since the previous name
    // is still that month, and dropping the name loses nothing.
    if (x < lastX + 26 || x > width - 22) return;
    monthLabels.push({ x, text: months.format(date) });
    lastX = x;
  });

  return (
    <>
      {weeks.map((week, column) =>
        week.map((day, row) => {
          if (!day) return null;
          const value = measure(day, metric);
          return (
            <rect
              key={day.day}
              x={column * step}
              y={row * step}
              width={cell}
              height={cell}
              data-level={level(value)}
              onMouseMove={(event) => onHover(day, event.clientX, event.clientY)}
            />
          );
        }),
      )}
      {monthLabels.map((label) => (
        <text key={`${label.x}-${label.text}`} className="chart-label" x={label.x} y={labelY}>
          {label.text}
        </text>
      ))}
    </>
  );
}

/** The geometry both plot layouts share: one window, one scale. */
function plotGeometry(days: UsageDay[], metric: Metric) {
  const values = days.map((day) => measure(day, metric));
  const top = niceMax(Math.max(...values));
  const plotWidth = PLOT_WIDTH - PLOT_LEFT - PLOT_RIGHT;
  const plotHeight = PLOT_HEIGHT - PLOT_TOP - PLOT_BOTTOM;
  const slot = plotWidth / days.length;
  return { values, top, plotHeight, slot };
}

/** One transparent hover target per day, at the same place in both layouts. */
function HoverColumns({
  days,
  slot,
  plotHeight,
  onHover,
}: {
  days: UsageDay[];
  slot: number;
  plotHeight: number;
  onHover: OnHover;
}) {
  return (
    <>
      {days.map((day, index) => (
        <rect
          key={`hit-${day.day}`}
          x={PLOT_LEFT + index * slot}
          y={PLOT_TOP}
          width={slot}
          height={plotHeight}
          fill="transparent"
          onMouseMove={(event) => onHover(day, event.clientX, event.clientY)}
        />
      ))}
    </>
  );
}

/** One bar per day over the selected window. */
function Bars({
  days,
  metric,
  onHover,
}: {
  days: UsageDay[];
  metric: Metric;
  onHover: OnHover;
}) {
  const { top, plotHeight, slot } = plotGeometry(days, metric);
  const barWidth = Math.max(1, slot - (days.length > 30 ? 1 : 3));

  return (
    <>
      <Axis top={top} plotHeight={plotHeight} />
      {/*
       * A transparent column per day is the hover target — the Line's hit-rect
       * precedent, with one deliberate difference of order. These sit BENEATH
       * the bars rather than over them, because the visible bar carries a CSS
       * `:hover` highlight and a column rect painted on top would eclipse the
       * pointer and kill the highlight wherever the bar is wide enough to have
       * one. Beneath, the bar still wins where it exists (and keeps its own
       * handler), and the column answers everywhere else — so a >30-day
       * window, whose shrink step narrows the bars to 1px, regains a target
       * the width of its slot, and the hover card reads every day again. The
       * data fed to the card is unchanged: same day, same readings.
       */}
      <HoverColumns days={days} slot={slot} plotHeight={plotHeight} onHover={onHover} />
      {days.map((day, index) => {
        const value = measure(day, metric);
        const height = (value / top) * plotHeight;
        return (
          <rect
            key={day.day}
            className="chart-bar"
            x={PLOT_LEFT + index * slot + (slot - barWidth) / 2}
            y={PLOT_TOP + plotHeight - height}
            width={barWidth}
            height={Math.max(value > 0 ? 1 : 0, height)}
            onMouseMove={(event) => onHover(day, event.clientX, event.clientY)}
          />
        );
      })}
      <DayAxis days={days} slot={slot} plotHeight={plotHeight} />
    </>
  );
}

/** The same window as a line, so the direction is the point. */
function Line({
  days,
  metric,
  onHover,
}: {
  days: UsageDay[];
  metric: Metric;
  onHover: OnHover;
}) {
  const { values, top, plotHeight, slot } = plotGeometry(days, metric);
  const x = (index: number) => PLOT_LEFT + index * slot + slot / 2;
  const y = (value: number) => PLOT_TOP + plotHeight - (value / top) * plotHeight;
  const points = values.map((value, index) => `${x(index).toFixed(1)},${y(value).toFixed(1)}`);
  const floor = PLOT_TOP + plotHeight;

  return (
    <>
      <Axis top={top} plotHeight={plotHeight} />
      <path
        className="chart-area"
        d={`M${x(0).toFixed(1)},${floor} L${points.join(" L")} L${x(values.length - 1).toFixed(1)},${floor} Z`}
      />
      <polyline className="chart-line" points={points.join(" ")} />
      {days.length <= 30 &&
        values.map((value, index) => (
          <circle key={days[index].day} className="chart-dot" cx={x(index)} cy={y(value)} r={2} />
        ))}
      {/*
       * A transparent column per day is the hover target. A zero-radius dot
       * cannot be pointed at, and a two-pixel one is a difficult target even
       * when it is the thing the reader is aiming for.
       */}
      <HoverColumns days={days} slot={slot} plotHeight={plotHeight} onHover={onHover} />
      <DayAxis days={days} slot={slot} plotHeight={plotHeight} />
    </>
  );
}

/** Three horizontal lines and their figures, shared by both plot layouts. */
function Axis({ top, plotHeight }: { top: number; plotHeight: number }) {
  const lines = [0, 0.5, 1];
  return (
    <>
      {lines.map((share) => {
        const y = PLOT_TOP + plotHeight - share * plotHeight;
        return (
          <g key={share}>
            <line
              className="chart-grid"
              x1={PLOT_LEFT}
              y1={y}
              x2={PLOT_WIDTH - PLOT_RIGHT}
              y2={y}
            />
            <text className="chart-label" x={PLOT_LEFT - 6} y={y} textAnchor="end" dominantBaseline="middle">
              {compactCount(top * share)}
            </text>
          </g>
        );
      })}
    </>
  );
}

/** Date labels under the plot, spaced so they never collide. */
function DayAxis({ days, slot, plotHeight }: { days: UsageDay[]; slot: number; plotHeight: number }) {
  const step = Math.max(1, Math.ceil(days.length / 6));
  return (
    <>
      {days.map((day, index) => {
        const last = index === days.length - 1;
        if (index % step !== 0 && !last) return null;
        // The final label would sit on top of the previous one when the step
        // does not divide the window; the week before it is close enough.
        if (last && days.length % step !== 0 && step > 1 && days.length > 10) {
          const previous = index - (days.length % step);
          if (index - previous < step / 2) return null;
        }
        return (
          <text
            key={day.day}
            className="chart-label"
            x={PLOT_LEFT + index * slot + slot / 2}
            y={PLOT_TOP + plotHeight + 15}
            textAnchor="middle"
          >
            {day.day.slice(5)}
          </text>
        );
      })}
    </>
  );
}
