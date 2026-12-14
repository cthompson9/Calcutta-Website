import { sql } from "drizzle-orm";
import { db } from "@workspace/db";
import { rows } from "../db";
// Existing transports can address a pool through any of these stable foreign keys.
export async function targetsEngine(args: Record<string, unknown>) {
  const id = (key: string) => {
    const raw = args[key];
    if (typeof raw !== "number" && typeof raw !== "string") return null;
    const v = Number(raw);
    return Number.isInteger(v) && v > 0 && v <= 2147483647 ? v : null;
  };
  const pool = id("calcuttaId") ?? id("poolId"),
    auction = id("auctionId"),
    trade = id("tradeId"),
    entry = id("entryId"),
    calendar = id("calendarId"),
    lot = id("lotId");
  if (!pool && !auction && !trade && !entry && !calendar && !lot) return false;
  const [found] = await rows(
    db,
    sql`select 1 from calcuttas c where c.competition_format='CFP_POSTSEASON' and (c.id=${pool} or
 c.id=(select calcutta_id from auction_sessions where id=${auction}) or c.id=(select e.calcutta_id from trades t join calcutta_entries e on e.id=t.entry_id where t.id=${trade}) or
 c.id=(select calcutta_id from calcutta_entries where id=${entry}) or c.id=(select calcutta_id from calcutta_calendars where id=${calendar}) or
 c.id=(select a.calcutta_id from auction_lots l join auction_sessions a on a.id=l.auction_id where l.id=${lot})) limit 1`,
  );
  return Boolean(found);
}
