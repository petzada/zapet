// @zapet/emails: e-mails transacionais (D-83, D-95, D-96). Só e-mail, sem WhatsApp no MVP.
// Interface `EmailSender` com dois adapters: MillionSend (produção) e fake (CI, D-109).
// Molde e quadros: `design/telas/emails.html`; tokens: `@zapet/ui/tokens.css`.
export * from './config.js';
export * from './contacts.js';
export * from './fake.js';
export * from './format.js';
export * from './grouping.js';
export * from './layout.js';
export * from './mailer.js';
export * from './millionsend.js';
export * from './preferences.js';
export * from './samples.js';
export * from './sender.js';
export * from './templates.js';
