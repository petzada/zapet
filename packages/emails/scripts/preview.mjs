// Prévia dos quadros de `design/telas/emails.html` a partir do código (rode depois do build):
//   pnpm --filter @zapet/emails build && pnpm --filter @zapet/emails preview
// Escreve `preview/<id>.html`, `preview/<id>.txt` e `preview/index.html` (680 px e 375 px lado a
// lado). Abra `preview/index.html` no navegador; para o modo escuro, troque o tema do sistema.
// EMAIL_APP_URL e EMAIL_MASCOT_URL são opcionais (o mascote só aparece com uma URL https).
import { mkdirSync, writeFileSync } from 'node:fs';
import { checkEmailConfig, escapeHtml, renderAllSamples } from '../dist/index.js';

const config = checkEmailConfig({
  from: process.env.EMAIL_FROM ?? 'Zapet <avisos@example.com>',
  appUrl: process.env.EMAIL_APP_URL ?? 'https://app.example.com',
  ...(process.env.EMAIL_MASCOT_URL ? { mascotUrl: process.env.EMAIL_MASCOT_URL } : {}),
});

const dir = new URL('../preview/', import.meta.url);
mkdirSync(dir, { recursive: true });
const samples = renderAllSamples(config);
for (const { id, email } of samples) {
  writeFileSync(new URL(`${id}.html`, dir), email.html);
  writeFileSync(
    new URL(`${id}.txt`, dir),
    `Assunto: ${email.subject}\nPrévia: ${email.preheader}\n\n${email.text}`,
  );
}
const cards = samples
  .map(
    ({ id, kind, email }) => `<section><h2>${escapeHtml(id)} <small>${escapeHtml(kind)}</small></h2>
<p><b>${escapeHtml(email.subject)}</b><br><span>${escapeHtml(email.preheader)}</span> · <a href="${id}.txt">texto puro</a></p>
<div class="row"><iframe src="${id}.html" width="680" height="900" title="${escapeHtml(id)} 680"></iframe><iframe src="${id}.html" width="375" height="900" title="${escapeHtml(id)} 375"></iframe></div></section>`,
  )
  .join('\n');
writeFileSync(
  new URL('index.html', dir),
  `<!DOCTYPE html><html lang="pt-BR"><meta charset="utf-8"><title>E-mails · prévia</title>
<style>body{font:14px system-ui;margin:24px;background:#ddd}section{margin-bottom:40px}.row{display:flex;gap:24px;align-items:flex-start}iframe{border:0;background:#fff}small{color:#666;font-weight:400}</style>
<h1>E-mails · prévia (${samples.length})</h1>${cards}</html>`,
);
process.stdout.write(`${samples.length} e-mails em ${dir.pathname}\n`);
