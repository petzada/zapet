// Alerta de silêncio anormal por instância (D-93.8, D-118). O fornecedor não reenvia webhooks
// e não há como reconciliar (W14): se uma instância conectada para de mandar eventos, o único
// sinal é o silêncio. Cada instância tem um Durable Object com este estado; cada evento
// recebido reprograma o alarme, e o alarme que dispara sem evento novo vira alerta.
//
// "Anormal" é relativo ao ritmo da própria instância: o intervalo típico entre eventos (média
// móvel exponencial) vezes SILENCE_MULTIPLIER, dentro de [MIN, MAX]. Instância com pouco
// histórico (menos de WARMUP_EVENTS) ou desconectada não alerta: desconexão é outro evento
// (`instance.disconnected`, F3-03). Um alerta por episódio; o primeiro evento depois dele
// fecha o episódio.
//
// Instância excluída não avisa o ingress: o Durable Object dela simplesmente para de receber
// eventos. Por isso todo estado se apaga sozinho FORGET_AFTER_MS depois do último evento (no
// máximo um alerta de silêncio sai antes disso, e só se ela estava conectada e madura).
//
// Limites e gatilhos são constantes no código (PLANO §1.2 regra 8); mudam por PR.

/** Eventos vistos antes de o alarme valer (sem histórico, não há "normal"). */
export const WARMUP_EVENTS = 50;
/** Quantas vezes o intervalo típico conta como silêncio anormal. */
export const SILENCE_MULTIPLIER = 20;
/** Piso do silêncio: cobre a madrugada de uma instância movimentada. */
export const MIN_SILENCE_MS = 6 * 60 * 60 * 1000;
/** Teto do silêncio: instância conectada sem nenhum evento por 2 dias sempre alerta. */
export const MAX_SILENCE_MS = 48 * 60 * 60 * 1000;
/** Peso do intervalo mais recente na média móvel. */
export const EWMA_ALPHA = 0.1;
/** Sem nenhum evento por este tempo, o estado da instância é apagado (instância excluída). */
export const FORGET_AFTER_MS = 30 * 24 * 60 * 60 * 1000;

export interface ActivitySignal {
  readonly instanceRef: string;
  /** Quando o evento chegou ao ingress (ms desde a época). */
  readonly at: number;
  /** Estado da conexão, quando o evento é `connection.update`. */
  readonly connection?: 'open' | 'close';
}

export interface ActivityState {
  readonly instanceRef: string;
  readonly lastEventAt: number;
  readonly events: number;
  /** Intervalo típico entre eventos (ms), ou `null` antes do segundo evento. */
  readonly typicalGapMs: number | null;
  /** `false` depois de um `connection.update` com `close`; `null` se nunca veio um. */
  readonly connected: boolean | null;
  /** Quando o alerta do episódio atual saiu, ou `null` sem episódio aberto. */
  readonly alertedAt: number | null;
}

/** Armazenamento do Durable Object (em teste, um fake em memória). */
export interface ActivityStore {
  load(): Promise<ActivityState | undefined>;
  save(state: ActivityState): Promise<void>;
  setAlarm(at: number): Promise<void>;
  /** Apaga o estado e o alarme (instância sem eventos há FORGET_AFTER_MS). */
  clear(): Promise<void>;
}

export type SilenceNotice =
  | {
      readonly kind: 'silent';
      readonly instanceRef: string;
      readonly silentForMs: number;
      readonly typicalGapMs: number;
    }
  | { readonly kind: 'resolved'; readonly instanceRef: string; readonly silentForMs: number };

export type Notify = (notice: SilenceNotice) => void | Promise<void>;

export function silenceThresholdMs(typicalGapMs: number): number {
  return Math.min(MAX_SILENCE_MS, Math.max(MIN_SILENCE_MS, typicalGapMs * SILENCE_MULTIPLIER));
}

/** Registra um evento recebido e reprograma o alarme. */
export async function recordActivity(
  store: ActivityStore,
  signal: ActivitySignal,
  notify: Notify,
): Promise<void> {
  const previous = await store.load();

  let typicalGapMs = previous?.typicalGapMs ?? null;
  let lastEventAt = signal.at;
  if (previous) {
    const gap = signal.at - previous.lastEventAt;
    if (gap >= 0) {
      typicalGapMs = typicalGapMs === null ? gap : typicalGapMs + EWMA_ALPHA * (gap - typicalGapMs);
    } else {
      // Evento fora de ordem: conta como atividade, mas não mexe no intervalo nem volta o relógio.
      lastEventAt = previous.lastEventAt;
    }
  }

  if (previous?.alertedAt != null) {
    await notify({
      kind: 'resolved',
      instanceRef: signal.instanceRef,
      silentForMs: Math.max(0, signal.at - previous.lastEventAt),
    });
  }

  let connected = previous?.connected ?? null;
  if (signal.connection) connected = signal.connection === 'open';

  const state: ActivityState = {
    instanceRef: signal.instanceRef,
    lastEventAt,
    events: Math.min((previous?.events ?? 0) + 1, Number.MAX_SAFE_INTEGER),
    typicalGapMs,
    connected,
    alertedAt: null,
  };
  await store.save(state);

  if (armed(state) && state.typicalGapMs !== null) {
    await store.setAlarm(state.lastEventAt + silenceThresholdMs(state.typicalGapMs));
  } else {
    // Sem vigia de silêncio: o alarme só serve para apagar o estado de instância que sumiu.
    await store.setAlarm(state.lastEventAt + FORGET_AFTER_MS);
  }
}

/** Alarme: alerta se a instância segue em silêncio além do limite; apaga estado esquecido. */
export async function checkSilence(store: ActivityStore, now: number, notify: Notify) {
  const state = await store.load();
  if (!state) return;

  const forgetAt = state.lastEventAt + FORGET_AFTER_MS;
  if (now >= forgetAt) {
    await store.clear();
    return;
  }
  if (!armed(state) || state.typicalGapMs === null || state.alertedAt !== null) {
    await store.setAlarm(forgetAt);
    return;
  }

  const threshold = silenceThresholdMs(state.typicalGapMs);
  const silentForMs = now - state.lastEventAt;
  if (silentForMs < threshold) {
    // Alarme adiantado (ou reprogramado no meio): volta a vigiar no horário certo.
    await store.setAlarm(state.lastEventAt + threshold);
    return;
  }

  await store.save({ ...state, alertedAt: now });
  await store.setAlarm(forgetAt);
  await notify({
    kind: 'silent',
    instanceRef: state.instanceRef,
    silentForMs,
    typicalGapMs: state.typicalGapMs,
  });
}

function armed(state: ActivityState): boolean {
  return state.connected !== false && state.events >= WARMUP_EVENTS;
}
