import { Tooltip } from '@heroui/react'
import type { DayStat } from '../lib/api'

export type HeatMetric = 'runs' | 'failed'

const STEPS = 5
const color = (metric: HeatMetric, level: number) =>
  level === 0 ? 'var(--heat-empty)' : `var(--heat-${metric === 'failed' ? 'r' : 'b'}${level})`

/** Nivel 0..5 relativo al máximo (0 = sin datos). */
const levelOf = (v: number, max: number) => (v <= 0 || max <= 0 ? 0 : Math.max(1, Math.ceil((v / max) * STEPS)))

function Legend({ metric, max }: { metric: HeatMetric; max: number }) {
  return (
    <div className="flex items-center gap-1 text-tiny text-default-500">
      <span>0</span>
      {Array.from({ length: STEPS + 1 }, (_, i) => (
        <span key={i} className="h-3 w-3 rounded-[3px]" style={{ background: color(metric, i) }} />
      ))}
      <span>{max}</span>
      <span className="ml-1">{metric === 'failed' ? 'fallos' : 'ejecuciones'}</span>
    </div>
  )
}

const WEEKDAYS = ['L', 'M', 'X', 'J', 'V', 'S', 'D']
const WEEKDAYS_LONG = ['lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado', 'domingo']
const parseDay = (s: string) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d) }

/** Calendario tipo GitHub: columnas = semanas, filas = días de la semana (lunes arriba). */
export function CalendarHeatmap({ days, metric }: { days: DayStat[]; metric: HeatMetric }) {
  if (!days.length) return null
  const value = (d: DayStat) => (metric === 'failed' ? d.failed : d.succeeded + d.failed + d.other)
  const max = Math.max(0, ...days.map(value))
  const first = parseDay(days[0].date)
  const offset = (first.getDay() + 6) % 7 // huecos antes del primer día para alinear en lunes
  const cells: (DayStat | null)[] = [...Array(offset).fill(null), ...days]
  const weeks: (DayStat | null)[][] = []
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7))

  const monthLabel = (w: (DayStat | null)[], i: number) => {
    const firstDay = w.find(Boolean)
    if (!firstDay) return ''
    const d = parseDay(firstDay.date)
    const prev = i > 0 ? weeks[i - 1].find(Boolean) : null
    // En la primera semana sólo se rotula si la siguiente no empieza ya otro mes (evita solapes).
    const next = weeks[i + 1]?.find(Boolean)
    if (i === 0) return !next || parseDay(next.date).getMonth() === d.getMonth()
      ? d.toLocaleDateString('es-ES', { month: 'short' }) : ''
    if (prev && parseDay(prev.date).getMonth() !== d.getMonth())
      return d.toLocaleDateString('es-ES', { month: 'short' })
    return ''
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="overflow-x-auto pb-1">
        <div className="inline-flex gap-[3px]">
          <div className="mr-1 flex flex-col gap-[3px] pt-5 text-tiny text-default-400">
            {WEEKDAYS.map((w) => <span key={w} className="flex h-4 items-center">{w}</span>)}
          </div>
          {weeks.map((w, i) => (
            <div key={i} className="flex flex-col gap-[3px]">
              <span className="h-4 whitespace-nowrap text-tiny text-default-400">{monthLabel(w, i)}</span>
              {Array.from({ length: 7 }, (_, r) => {
                const d = w[r]
                if (!d) return <span key={r} className="h-4 w-4" />
                const v = value(d)
                const label = parseDay(d.date).toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'long' })
                return (
                  <Tooltip key={r} delay={0} closeDelay={0} content={
                    <div className="text-tiny">
                      <div className="font-semibold capitalize">{label}</div>
                      <div>{d.succeeded + d.failed + d.other} ejecuciones · {d.failed} fallidas</div>
                    </div>}>
                    <span role="img" aria-label={`${label}: ${v} ${metric === 'failed' ? 'fallos' : 'ejecuciones'}`}
                      className="h-4 w-4 rounded-[3px] ring-1 ring-inset ring-black/5 transition-transform hover:scale-125 dark:ring-white/5"
                      style={{ background: color(metric, levelOf(v, max)) }} />
                  </Tooltip>
                )
              })}
            </div>
          ))}
        </div>
      </div>
      <Legend metric={metric} max={max} />
    </div>
  )
}

/** Día de la semana x hora del día (hora local del navegador). */
export function HourHeatmap({ data, failed, metric }: { data: number[][]; failed: number[][]; metric: HeatMetric }) {
  const grid = metric === 'failed' ? failed : data
  const max = Math.max(0, ...grid.flat())
  return (
    <div className="flex flex-col gap-2">
      <div className="overflow-x-auto pb-1">
        <div className="grid min-w-[640px] gap-[3px]" style={{ gridTemplateColumns: '28px repeat(24, minmax(0, 1fr))' }}>
          <span />
          {Array.from({ length: 24 }, (_, h) => (
            <span key={h} className="text-center text-tiny text-default-400">{h % 3 === 0 ? h : ''}</span>
          ))}
          {grid.map((row, d) => [
            <span key={`l${d}`} className="flex items-center text-tiny text-default-400">{WEEKDAYS[d]}</span>,
            ...row.map((v, h) => (
              <Tooltip key={`${d}-${h}`} delay={0} closeDelay={0} content={
                <div className="text-tiny">
                  <div className="font-semibold capitalize">{WEEKDAYS_LONG[d]}, {h}:00–{h}:59</div>
                  <div>{data[d][h]} ejecuciones · {failed[d][h]} fallidas</div>
                </div>}>
                <span role="img" aria-label={`${WEEKDAYS_LONG[d]} ${h}h: ${v}`}
                  className="aspect-square rounded-[3px] ring-1 ring-inset ring-black/5 transition-transform hover:scale-110 dark:ring-white/5"
                  style={{ background: color(metric, levelOf(v, max)) }} />
              </Tooltip>
            )),
          ])}
        </div>
      </div>
      <Legend metric={metric} max={max} />
    </div>
  )
}
