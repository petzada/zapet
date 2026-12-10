import { describe, expect, it } from 'vitest';
import * as contracts from './index.js';

describe('@zapet/contracts', () => {
  it('exporta o catálogo, os enums e as constantes do contrato', () => {
    expect(contracts.ERROR_CATALOG.invalid_phone.status).toBe(422);
    expect(contracts.WebhookEventTypeValues).toContain('message.received');
    expect(contracts.WebhookEventSourceValues).toEqual(['api', 'phone', 'playground', 'mcp']);
    expect(contracts.PAGE_LIMIT_MAX).toBe(100);
    expect(contracts.WEBHOOK_SIGNATURE_HEADER).toBe('Zapet-Signature');
  });
});
