/** Texto, por extenso, da espera de um 429 (`0:12`). */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.ceil(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** "Agência Pixel pediu para conectar", ou um texto neutro sem o nome (contrato: `null`). */
export function whoAsked(inviter: string | null): string {
  return inviter ? `${inviter} pediu para conectar` : 'Pediram para você conectar';
}

/** "ao sistema da Agência Pixel" / "ao sistema de quem te enviou este link". */
export function systemOf(inviter: string | null): string {
  return inviter ? `ao sistema da ${inviter}` : 'ao sistema de quem te enviou este link';
}
