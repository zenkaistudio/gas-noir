// Supabase Edge Function `capture` (Gas Noir project). Logic + tests: handler.ts, handler.test.ts.
// Deploy (NOT done by the retrofit agent — needs Jerome's yes):
//   supabase secrets set --env-file <gitignored file holding TURNSTILE_SECRET and CAPTURE_DB_KEY (an sb_secret_ key)>
//   (never type a secret on the command line or paste it into chat)
//   supabase functions deploy capture --no-verify-jwt --project-ref zvwriojpfjbcyszovggk
// --no-verify-jwt is required: the browser sends no key at all; Turnstile + origin gate the function instead.
import { handle } from './handler.ts';

Deno.serve((req: Request) => handle(req, Deno.env));
