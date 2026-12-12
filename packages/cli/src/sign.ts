// Assinatura das entregas locais (D-24), no mesmo formato das entregas reais:
//   Zapet-Signature: t=<unix>,v1=<hex>
//   v1 = HMAC-SHA256(chave = segredo inteiro `whsec_...` em UTF-8, mensagem = `<t>.<corpo>`)
// O `zapet.webhooks.verify(req)` do SDK confere sem saber que veio do CLI.
const encoder = new TextEncoder();

export async function signPayload(
  secret: string,
  body: string,
  timestampSeconds: number,
): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const mac = new Uint8Array(
    await crypto.subtle.sign('HMAC', key, encoder.encode(`${timestampSeconds}.${body}`)),
  );
  let hex = '';
  for (const byte of mac) hex += byte.toString(16).padStart(2, '0');
  return `t=${timestampSeconds},v1=${hex}`;
}
