// Everything timed, every 15 minutes. Each step means "at or after", so a run that was missed gets caught up by the next one.
import { all, type Row, stopLeavers } from '../_shared/guide.ts';
import { dropFlyers, matchFlyer } from './flyer.ts';
import { moveMonth } from './issue.ts';
import { type Call, sendLetter } from './outbox.ts';

export async function tick(c: Call): Promise<Record<string, 'ok' | 'error'>> {
  let clean = false;
  const steps: [string, () => Promise<unknown>][] = [
    ['begin', async () => { clean = (await c.rpc('cal_tick_begin')).clean; }],
    ['leavers', () => stopLeavers(c.db, c.env, c.fetch)],
    ['month', () => moveMonth(c)],                                       // before the letters, so its preview goes out in the same run
    ['letters', async () => all((await c.rpc('cal_outbox_due', { p_limit: 20 })).map((o: Row) => sendLetter(c, o.id)))],
    ['flyers', async () => all((await c.rpc('cal_flyers_due', { p_limit: 20 })).map((f: Row) => matchFlyer(c, f)))],
    ['expire', () => c.rpc('cal_expire')],
    ['contacts', async () => { if ((await c.rpc('cal_contacts_add', { p_limit: 50 })).failed) throw new Error('some could not be added'); }],
    ['cleanup', async () => { if (clean) await cleanUp(c); }],
  ];
  const done: Record<string, 'ok' | 'error'> = {};
  for (const [name, work] of steps) {
    done[name] = await work().then(() => 'ok' as const, (e) => { console.error('tick', name, (e as Error).message); return 'error' as const; });
  }
  return done;
}

/* Once a day. The files go first: an event whose files are still there stays for tomorrow. */
async function cleanUp(c: Call) {
  const due = await c.rpc('cal_cleanup_due'), gone: string[] = [];
  await Promise.allSettled(due.map(async (e: Row) => {
    await dropFlyers(c, 'cal-flyers', [e.flyer_public]);
    await dropFlyers(c, 'cal-pending', [e.flyer_path, ...e.flyer_trash]);
    gone.push(e.id);
  }));
  await c.rpc('cal_cleanup', { p_gone: gone });
  if (gone.length < due.length) throw new Error('some files are still there');
}
