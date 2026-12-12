// Horário do agente (quadro 06): o tempo todo, ou faixas por dia (seg–sex, sáb, dom), como no
// quadro. O formato é o `AgentSchedule` da API (fuso e faixas); horário montado pela API em outro
// formato aparece como "personalizado" e é trocado pelas faixas daqui ao mudar.
import type { AgentWeekday } from '@zapet/contracts';
import { useId } from 'react';
import { Segmented } from '../shell';
import type { AgentSchedule } from './api';
import { scheduleText } from './format';

export const DEFAULT_TIMEZONE = 'America/Sao_Paulo';

interface Group {
  readonly key: string;
  readonly label: string;
  readonly days: readonly AgentWeekday[];
  /** Faixa ao ligar o dia. */
  readonly start: string;
  readonly end: string;
}

const GROUPS: readonly Group[] = [
  {
    key: 'wk',
    label: 'seg–sex',
    days: ['mon', 'tue', 'wed', 'thu', 'fri'],
    start: '08:00',
    end: '18:00',
  },
  { key: 'sat', label: 'sáb', days: ['sat'], start: '08:00', end: '12:00' },
  { key: 'sun', label: 'dom', days: ['sun'], start: '08:00', end: '12:00' },
];

const sameDays = (a: readonly AgentWeekday[], b: readonly AgentWeekday[]): boolean =>
  a.length === b.length && a.every((d) => b.includes(d));

interface Row {
  readonly on: boolean;
  readonly start: string;
  readonly end: string;
}

function rowsOf(schedule: AgentSchedule | null): { rows: Row[]; custom: boolean } {
  const windows = schedule?.windows ?? [];
  const rows = GROUPS.map((g) => {
    const w = windows.find((x) => sameDays(x.days, g.days));
    return w ? { on: true, start: w.start, end: w.end } : { on: false, start: g.start, end: g.end };
  });
  const custom = windows.some((w) => !GROUPS.some((g) => sameDays(w.days, g.days)));
  return { rows, custom };
}

function scheduleOf(rows: readonly Row[], timezone: string): AgentSchedule {
  return {
    timezone,
    windows: GROUPS.flatMap((g, i) => {
      const row = rows[i];
      return row?.on ? [{ days: [...g.days], start: row.start, end: row.end }] : [];
    }),
  };
}

/** O que impede salvar o horário; `null` se está certo. */
export function scheduleProblem(schedule: AgentSchedule | null): string | null {
  if (schedule === null) return null;
  if (schedule.windows.length === 0) return 'Escolha pelo menos um dia, ou marque "O tempo todo".';
  for (const w of schedule.windows) {
    if (!/^\d{2}:\d{2}$/.test(w.start) || !/^\d{2}:\d{2}$/.test(w.end) || w.end <= w.start) {
      return 'Em cada dia, o fim precisa ser depois do início.';
    }
  }
  return null;
}

export function ScheduleEditor({
  value,
  onChange,
}: {
  readonly value: AgentSchedule | null;
  readonly onChange: (schedule: AgentSchedule | null) => void;
}) {
  const id = useId();
  const { rows, custom } = rowsOf(value);
  const timezone = value?.timezone ?? DEFAULT_TIMEZONE;
  const change = (index: number, row: Partial<Row>) =>
    onChange(
      scheduleOf(
        rows.map((r, i) => (i === index ? { ...r, ...row } : r)),
        timezone,
      ),
    );
  return (
    <fieldset className="field sched">
      <legend className="label">Quando responde</legend>
      <Segmented
        label="Quando responde"
        value={value === null ? 'always' : 'hours'}
        options={[
          { value: 'always', label: 'O tempo todo' },
          { value: 'hours', label: 'Em horários' },
        ]}
        onChange={(next) => {
          if (next === 'always') onChange(null);
          else if (value === null) {
            onChange(
              scheduleOf(
                GROUPS.map((g, i) => ({ on: i === 0, start: g.start, end: g.end })),
                timezone,
              ),
            );
          }
        }}
      />
      {value !== null && (
        <>
          {custom && (
            <p className="hint">{`Horário montado pela API: ${scheduleText(value)}. Mudar aqui troca pelas faixas abaixo.`}</p>
          )}
          <div className="hours">
            {GROUPS.map((g, i) => {
              const row = rows[i] as Row;
              return (
                <div key={g.key} className="hr">
                  <label className="day-on">
                    <input
                      type="checkbox"
                      checked={row.on}
                      onChange={(event) => change(i, { on: event.target.checked })}
                    />
                    <span>{g.label}</span>
                  </label>
                  {row.on ? (
                    <span className="range">
                      <input
                        type="time"
                        className="inp"
                        aria-label={`${g.label}: início`}
                        id={`${id}-${g.key}-a`}
                        value={row.start}
                        onChange={(event) => change(i, { start: event.target.value })}
                      />
                      <span aria-hidden="true">–</span>
                      <input
                        type="time"
                        className="inp"
                        aria-label={`${g.label}: fim`}
                        value={row.end}
                        onChange={(event) => change(i, { end: event.target.value })}
                      />
                    </span>
                  ) : (
                    <span className="off">não atende</span>
                  )}
                </div>
              );
            })}
          </div>
          <p className="hint">Fuso de São Paulo. Fora desses horários, ele não responde.</p>
        </>
      )}
    </fieldset>
  );
}
