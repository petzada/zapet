// Supabase Edge Function que recebe os webhooks do Zapet (D-25, D-93.1).
//
//   supabase functions deploy zapet-webhook --no-verify-jwt
//   supabase secrets set ZAPET_API_KEY=zp_test_... ZAPET_WEBHOOK_SECRET=whsec_...
//
// URL para cadastrar no painel do Zapet:
//   https://<ref>.supabase.co/functions/v1/zapet-webhook
import { handler } from './handler.ts';

Deno.serve(handler);
