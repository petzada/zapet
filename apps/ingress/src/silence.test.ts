import { describe, expect, it } from 'vitest';
import {
  type ActivitySignal,
  type ActivityState,
  type ActivityStore,
  checkSilence,
  FORGET_AFTER_MS,
  MAX_SILENCE_MS,
  MIN_SILENCE_MS,
  recordActivity,
  type SilenceNotice,
  silenceThresholdMs,
  WARMUP_EVENTS,
} from './silence.js';

const REF = 'zp_01JFAKEFAKEFAKEFAKEFAKEFAK';
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

function memoryStore() {
  let state: ActivityState | undefined;
  let alarm: number | null = null;
  const store: ActivityStore = {
    load: async () => state,
    save: async (next) => {
      state = next;
    },
    setAlarm: async (at) => {
      alarm = at;
    },
    clear: async () => {
      state = undefined;
      alarm = null;
    },
  };
  return { store, state: () => state, alarm: () => alarm };
}

/** `count` eventos, um a cada `gapMs`, a partir de `start`. Devolve o horário do último. */
async function feed(
  store: ActivityStore,
  notices: SilenceNotice[],
  count: number,
  gapMs: number,
  start = 0,
  extra: Partial<ActivitySignal> = {},
): Promise<number> {
  let at = start;
  for (let i = 0; i < count; i++) {
    at = start + i * gapMs;
    await recordActivity(store, { instanceRef: REF, at, ...extra }, (n) => {
      notices.push(n);
    });
  }
  return at;
}

describe('silenceThresholdMs', () => {
  it('fica entre o piso e o teto', () => {
    expect(silenceThresholdMs(MINUTE)).toBe(MIN_SILENCE_MS);
    expect(silenceThresholdMs(30 * MINUTE)).toBe(10 * HOUR);
    expect(silenceThresholdMs(10 * HOUR)).toBe(MAX_SILENCE_MS);
  });
});

describe('vigia de silêncio por instância', () => {
  it('sem histórico suficiente, o alarme só serve para esquecer a instância', async () => {
    const { store, alarm } = memoryStore();
    const last = await feed(store, [], WARMUP_EVENTS - 1, MINUTE);
    expect(alarm()).toBe(last + FORGET_AFTER_MS);
  });

  it('instância ativa que para de mandar eventos vira um alerta só', async () => {
    const { store, alarm } = memoryStore();
    const notices: SilenceNotice[] = [];
    const last = await feed(store, notices, WARMUP_EVENTS, 30 * MINUTE);
    expect(alarm()).toBe(last + 10 * HOUR);

    await checkSilence(store, last + 10 * HOUR, (n) => {
      notices.push(n);
    });
    await checkSilence(store, last + 11 * HOUR, (n) => {
      notices.push(n);
    });
    expect(notices).toEqual([
      { kind: 'silent', instanceRef: REF, silentForMs: 10 * HOUR, typicalGapMs: 30 * MINUTE },
    ]);
    expect(alarm()).toBe(last + FORGET_AFTER_MS);
  });

  it('instância excluída: depois do alerta, o estado se apaga sozinho', async () => {
    const { store, state, alarm } = memoryStore();
    const notices: SilenceNotice[] = [];
    const last = await feed(store, notices, WARMUP_EVENTS, 30 * MINUTE);
    await checkSilence(store, last + 10 * HOUR, (n) => {
      notices.push(n);
    });
    await checkSilence(store, last + FORGET_AFTER_MS, (n) => {
      notices.push(n);
    });
    expect(notices.map((n) => n.kind)).toEqual(['silent']);
    expect(state()).toBeUndefined();
    expect(alarm()).toBeNull();
  });

  it('o primeiro evento depois do alerta fecha o episódio', async () => {
    const { store, state } = memoryStore();
    const notices: SilenceNotice[] = [];
    const last = await feed(store, notices, WARMUP_EVENTS, 30 * MINUTE);
    await checkSilence(store, last + 12 * HOUR, (n) => {
      notices.push(n);
    });
    await feed(store, notices, 1, 0, last + 13 * HOUR);
    expect(notices.map((n) => n.kind)).toEqual(['silent', 'resolved']);
    expect(notices[1]).toEqual({ kind: 'resolved', instanceRef: REF, silentForMs: 13 * HOUR });
    expect(state()?.alertedAt).toBeNull();
  });

  it('alarme antes da hora só reprograma', async () => {
    const { store, alarm } = memoryStore();
    const notices: SilenceNotice[] = [];
    const last = await feed(store, notices, WARMUP_EVENTS, 30 * MINUTE);
    await checkSilence(store, last + HOUR, (n) => {
      notices.push(n);
    });
    expect(notices).toEqual([]);
    expect(alarm()).toBe(last + 10 * HOUR);
  });

  it('instância desconectada não alerta; reconectada volta a vigiar', async () => {
    const { store, alarm } = memoryStore();
    const notices: SilenceNotice[] = [];
    const last = await feed(store, notices, WARMUP_EVENTS, 30 * MINUTE);
    await feed(store, notices, 1, 0, last + MINUTE, { connection: 'close' });
    expect(alarm()).toBe(last + MINUTE + FORGET_AFTER_MS);
    await checkSilence(store, last + 3 * MAX_SILENCE_MS, (n) => {
      notices.push(n);
    });
    expect(notices).toEqual([]);
    expect(alarm()).toBe(last + MINUTE + FORGET_AFTER_MS);

    await feed(store, notices, 1, 0, last + 2 * MINUTE, { connection: 'open' });
    expect(alarm()).not.toBeNull();
  });

  it('evento fora de ordem não volta o relógio', async () => {
    const { store, state } = memoryStore();
    const last = await feed(store, [], WARMUP_EVENTS, 30 * MINUTE);
    await feed(store, [], 1, 0, last - HOUR);
    expect(state()?.lastEventAt).toBe(last);
    expect(state()?.typicalGapMs).toBe(30 * MINUTE);
  });
});
