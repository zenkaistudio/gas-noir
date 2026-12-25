// Supabase Edge Function `guide` (Gas Noir project). Logic + tests: handler.ts, handler.test.ts.
// Deploy needs Jerome's yes: supabase functions deploy guide --no-verify-jwt --project-ref zvwriojpfjbcyszovggk
// --no-verify-jwt: readers and Brevo send no Supabase key. /open checks the emailed code; the rest check GUIDE_SECRET.
import { handle } from './handler.ts';

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void };
Deno.serve((req: Request) => handle(req, Deno.env, fetch, (p) => EdgeRuntime.waitUntil(p)));
