// ULID (https://github.com/ulid/spec): 48 bits de tempo em ms + 80 bits aleatórios, em 26
// caracteres do base32 de Crockford. Ordena por criação e só usa `[0-9A-Z]`, o que cabe na regra
// de nome de instância do fornecedor (`fornecedores/wm-instances.md`, `instanceName`).

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const MAX_TIME = 2 ** 48 - 1;

export const ULID_PATTERN = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/;

export type RandomBytes = (length: number) => Uint8Array;

const cryptoRandom: RandomBytes = (length) => crypto.getRandomValues(new Uint8Array(length));

export function ulid(now: number = Date.now(), random: RandomBytes = cryptoRandom): string {
  if (!Number.isInteger(now) || now < 0 || now > MAX_TIME) {
    throw new RangeError('Tempo fora do intervalo de um ULID.');
  }
  let time = '';
  let rest = now;
  for (let i = 0; i < 10; i++) {
    time = CROCKFORD.charAt(rest % 32) + time;
    rest = Math.floor(rest / 32);
  }

  const bytes = random(10);
  if (bytes.length !== 10) throw new RangeError('A fonte aleatória precisa devolver 10 bytes.');
  let entropy = '';
  let buffer = 0;
  let bits = 0;
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      entropy += CROCKFORD.charAt((buffer >> bits) & 31);
    }
    buffer &= (1 << bits) - 1;
  }
  return time + entropy;
}
