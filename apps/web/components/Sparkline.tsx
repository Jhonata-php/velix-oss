import { useId, useRef, useState, type MouseEvent } from 'react';
import { fmtDateTime } from '@/lib/time';

interface Props {
  data: number[];
  /** Timestamps ISO, 1:1 com `data` — só passe isto se quiser o tooltip de
   * hover (valor + horário); sem `labels`, o gráfico se comporta exatamente
   * como antes (sem tooltip, sem listener de mouse). */
  labels?: string[];
  unit?: string;
  className?: string;
  stroke?: string;
}

function formatTooltipTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return fmtDateTime(d, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}

// Catmull-Rom -> cubic bezier: turns the straight polyline into a smooth curve through every point.
function smoothPath(points: { x: number; y: number }[]) {
  let d = `M ${points[0].x},${points[0].y}`;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[i - 1] ?? points[i];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[i + 2] ?? p2;
    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = p1.y + (p2.y - p0.y) / 6;
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = p2.y - (p3.y - p1.y) / 6;
    d += ` C ${cp1x},${cp1y} ${cp2x},${cp2y} ${p2.x},${p2.y}`;
  }
  return d;
}

export function Sparkline({ data, labels, unit = '', className = 'h-8 w-full', stroke = 'currentColor' }: Props) {
  const gradientId = useId();
  const containerRef = useRef<HTMLDivElement>(null);
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);

  if (data.length < 2) {
    return <div className={className} />;
  }

  const max = Math.max(...data);
  const min = Math.min(...data);
  const range = max - min || Math.max(max, 1) * 0.1 || 1;
  const coords = data.map((v, i) => ({
    x: (i / (data.length - 1)) * 100,
    y: 6 + (100 - ((v - min) / range) * 100) * 0.88,
  }));
  const linePath = smoothPath(coords);
  const areaPath = `${linePath} L 100,100 L 0,100 Z`;
  const last = coords[coords.length - 1];
  const hasTooltip = !!labels && labels.length === data.length;
  const hoverPoint = hoverIndex != null ? coords[hoverIndex] : null;

  function handleMove(e: MouseEvent<HTMLDivElement>) {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return;
    const fraction = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    setHoverIndex(Math.round(fraction * (data.length - 1)));
  }

  return (
    <div
      ref={containerRef}
      className={`relative ${className}`}
      onMouseMove={hasTooltip ? handleMove : undefined}
      onMouseLeave={hasTooltip ? () => setHoverIndex(null) : undefined}
    >
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="h-full w-full">
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={stroke} stopOpacity="0.35" />
            <stop offset="100%" stopColor={stroke} stopOpacity="0" />
          </linearGradient>
        </defs>
        <path d={areaPath} fill={`url(#${gradientId})`} stroke="none" />
        <path
          d={linePath}
          fill="none"
          stroke={stroke}
          strokeWidth={3.5}
          strokeLinecap="round"
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />
        {hasTooltip && hoverPoint && (
          <line x1={hoverPoint.x} y1="0" x2={hoverPoint.x} y2="100" stroke={stroke} strokeOpacity="0.25" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
        )}
      </svg>
      <span
        className="pointer-events-none absolute h-2 w-2 rounded-full ring-2 ring-white dark:ring-slate-900"
        style={{ left: `${last.x}%`, top: `${last.y}%`, backgroundColor: stroke, transform: 'translate(-50%, -50%)' }}
      />
      {hasTooltip && hoverPoint && hoverIndex != null && (
        <>
          <span
            className="pointer-events-none absolute h-2.5 w-2.5 rounded-full ring-2 ring-white dark:ring-slate-900"
            style={{ left: `${hoverPoint.x}%`, top: `${hoverPoint.y}%`, backgroundColor: stroke, transform: 'translate(-50%, -50%)' }}
          />
          <div
            className="pointer-events-none absolute z-10 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs shadow-lg dark:border-slate-700 dark:bg-slate-800"
            style={{ left: `${hoverPoint.x}%`, top: '-8px', transform: `translate(${hoverPoint.x > 80 ? '-95%' : hoverPoint.x < 20 ? '-5%' : '-50%'}, -100%)` }}
          >
            <p className="font-semibold tabular-nums text-slate-800 dark:text-slate-100">
              {data[hoverIndex].toFixed(1)}
              {unit}
            </p>
            <p className="text-slate-400">{formatTooltipTime(labels![hoverIndex])}</p>
          </div>
        </>
      )}
    </div>
  );
}
