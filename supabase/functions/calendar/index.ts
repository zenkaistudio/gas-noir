// Supabase Edge Function `calendar` (Gas Noir project). Routes: handler.ts. Tests: *.test.ts beside it.
// Deploy needs Jerome's yes: supabase functions deploy calendar --no-verify-jwt --project-ref zvwriojpfjbcyszovggk
// --no-verify-jwt: browsers, the scheduler and the uptime monitor send no Supabase key. Each route checks its own caller.
// It also needs ../_shared/guide.ts and ../capture/handler.ts in the upload.
import { handle } from './handler.ts';

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void };
Deno.serve((req: Request) => handle(req, Deno.env, fetch, (p) => EdgeRuntime.waitUntil(p)));
