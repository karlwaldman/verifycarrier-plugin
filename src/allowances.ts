import { randomUUID } from "node:crypto";
import pg, { type PoolClient } from "pg";

export const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
export const MONTHLY_LIMIT = 10000;
const RESERVATION_MS = 90000;
const USER_BURST = 10;
const GLOBAL_BURST = 60;
/** Anonymous (signed-out) search: shared Anthropic egress bucket per minute, and all anonymous searches per UTC day. */
export const ANTHROPIC_SEARCH_BURST = 20;
export function anonymousDailyLimit(): number {
  const value = Number(process.env.PLUGIN_ANON_SEARCH_DAILY);
  return Number.isInteger(value) && value >= 0 && value <= 5000 ? value : 100;
}
export type PublicResult = Record<string, unknown>;
export type Reservation =
  { kind: "reserved"; id: string } | { kind: "replay"; result: PublicResult };
export class AllowanceError extends Error {
  constructor(
    public code: string,
    message: string,
    public retryAt?: string,
  ) {
    super(message);
  }
}
export interface AllowanceStore {
  reserveResearch(subject: string, carrier: string): Promise<Reservation>;
  complete(subject: string, id: string, result: PublicResult): Promise<void>;
  release(subject: string, id: string): Promise<void>;
  reserveSearch(subject: string): Promise<void>;
  reserveAnonymousSearch(bucket: string, dailyKey: string, burst: number): Promise<void>;
  budget(): Promise<{ used: number; limit: number; reset_at: string }>;
}
type SubjectRow = {
  last_success_at: Date | null;
  carrier_hash: string | null;
  public_result: PublicResult | null;
  reservation_id: string | null;
  reserved_at: Date | null;
  request_window: Date | null;
  requests: number;
};

export class PostgresAllowanceStore implements AllowanceStore {
  constructor(private pool: pg.Pool) {}

  private async transaction<T>(
    work: (client: PoolClient, now: Date) => Promise<T>,
  ): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL lock_timeout='5s'");
      await client.query("SET LOCAL statement_timeout='8s'");
      const clock = await client.query<{ now: Date }>("SELECT NOW() AS now");
      const value = await work(client, clock.rows[0].now);
      await client.query("COMMIT");
      return value;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  private async lockSubject(
    client: PoolClient,
    subject: string,
  ): Promise<SubjectRow> {
    await client.query(
      "INSERT INTO verifycarrier_plugin.subjects(subject_hash) VALUES ($1) ON CONFLICT DO NOTHING",
      [subject],
    );
    const row = await client.query<SubjectRow>(
      "SELECT last_success_at,carrier_hash,public_result,reservation_id,reserved_at,request_window,requests FROM verifycarrier_plugin.subjects WHERE subject_hash=$1 FOR UPDATE",
      [subject],
    );
    return row.rows[0];
  }

  private async countAttempt(
    client: PoolClient,
    subject: string,
    row: SubjectRow,
    now: Date,
    burstLimit = USER_BURST,
  ) {
    const recent =
      row.request_window &&
      now.getTime() - row.request_window.getTime() < 60000;
    if (recent && row.requests >= burstLimit)
      throw new AllowanceError(
        "too_many_requests",
        "Please wait a minute before trying again.",
      );
    await client.query(
      "UPDATE verifycarrier_plugin.subjects SET request_window=$2,requests=$3 WHERE subject_hash=$1",
      [
        subject,
        recent ? row.request_window : now,
        recent ? row.requests + 1 : 1,
      ],
    );
    const period = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1),
    )
      .toISOString()
      .slice(0, 10);
    const reset = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1),
    );
    await client.query(
      "INSERT INTO verifycarrier_plugin.monthly_budget(period) VALUES ($1) ON CONFLICT DO NOTHING",
      [period],
    );
    const budget = await client.query<{
      calls: number;
      burst_window: Date | null;
      burst_calls: number;
      alerted_percent: number;
    }>(
      "SELECT calls,burst_window,burst_calls,alerted_percent FROM verifycarrier_plugin.monthly_budget WHERE period=$1 FOR UPDATE",
      [period],
    );
    const current = budget.rows[0];
    if (current.calls >= MONTHLY_LIMIT)
      throw new AllowanceError(
        "plugin_budget_exhausted",
        "The free research service has reached its monthly limit. Continue at https://verifycarrier.com/carrier-monitoring or try again after the reset.",
        reset.toISOString(),
      );
    const burst =
      current.burst_window &&
      now.getTime() - current.burst_window.getTime() < 60000;
    if (burst && current.burst_calls >= GLOBAL_BURST)
      throw new AllowanceError(
        "service_busy",
        "The research service is busy. Please retry in a minute.",
      );
    const calls = current.calls + 1;
    const threshold =
      [95, 80, 50].find(
        (percent) => calls >= (MONTHLY_LIMIT * percent) / 100,
      ) ?? 0;
    await client.query(
      "UPDATE verifycarrier_plugin.monthly_budget SET calls=$2,burst_window=$3,burst_calls=$4,alerted_percent=$5 WHERE period=$1",
      [
        period,
        calls,
        burst ? current.burst_window : now,
        burst ? current.burst_calls + 1 : 1,
        threshold,
      ],
    );
    return threshold > current.alerted_percent
      ? { period, threshold, used: calls }
      : null;
  }

  async reserveResearch(
    subject: string,
    carrier: string,
  ): Promise<Reservation> {
    const outcome = await this.transaction(async (client, now) => {
      const row = await this.lockSubject(client, subject);
      if (
        row.last_success_at &&
        now.getTime() - row.last_success_at.getTime() < WEEK_MS
      ) {
        if (row.carrier_hash === carrier && row.public_result)
          return {
            reservation: {
              kind: "replay",
              result: row.public_result,
            } as Reservation,
            alert: null,
          };
        throw new AllowanceError(
          "weekly_allowance_used",
          "Your free carrier lookup is already used for this seven-day period. Continue researching at https://verifycarrier.com/carrier-monitoring.",
          new Date(row.last_success_at.getTime() + WEEK_MS).toISOString(),
        );
      }
      if (
        row.reserved_at &&
        now.getTime() - row.reserved_at.getTime() < RESERVATION_MS
      )
        throw new AllowanceError(
          "lookup_in_progress",
          "Your carrier lookup is still running. Please retry shortly.",
        );
      const alert = await this.countAttempt(client, subject, row, now);
      const id = randomUUID();
      await client.query(
        "UPDATE verifycarrier_plugin.subjects SET reservation_id=$2,reserved_at=$3,carrier_hash=$4,public_result=NULL,last_success_at=NULL WHERE subject_hash=$1",
        [subject, id, now, carrier],
      );
      return { reservation: { kind: "reserved", id } as Reservation, alert };
    });
    if (outcome.alert)
      console.warn(
        JSON.stringify({ event: "plugin_budget_threshold", ...outcome.alert }),
      );
    return outcome.reservation;
  }

  async complete(subject: string, id: string, result: PublicResult) {
    const updated = await this.pool.query(
      "UPDATE verifycarrier_plugin.subjects SET public_result=$3,last_success_at=NOW(),reservation_id=NULL,reserved_at=NULL WHERE subject_hash=$1 AND reservation_id=$2 AND reserved_at > NOW()-INTERVAL '90 seconds'",
      [subject, id, JSON.stringify(result)],
    );
    if (updated.rowCount !== 1)
      throw new AllowanceError(
        "lookup_expired",
        "The lookup could not be saved. Please retry.",
      );
  }

  async release(subject: string, id: string) {
    await this.pool.query(
      "UPDATE verifycarrier_plugin.subjects SET reservation_id=NULL,reserved_at=NULL WHERE subject_hash=$1 AND reservation_id=$2",
      [subject, id],
    );
  }

  async reserveSearch(subject: string) {
    const alert = await this.transaction(async (client, now) =>
      this.countAttempt(
        client,
        subject,
        await this.lockSubject(client, subject),
        now,
      ),
    );
    if (alert)
      console.warn(
        JSON.stringify({ event: "plugin_budget_threshold", ...alert }),
      );
  }

  /**
   * Signed-out search. Uses the existing subjects table (no schema change): the
   * daily key row counts all anonymous searches per UTC day in its
   * request_window/requests columns, and the bucket row applies the per-minute
   * burst. Locks are always taken daily-row first, so concurrent calls cannot
   * deadlock; any limit hit rolls the whole transaction back.
   */
  async reserveAnonymousSearch(bucket: string, dailyKey: string, burst: number) {
    const limit = anonymousDailyLimit();
    const alert = await this.transaction(async (client, now) => {
      const day = new Date(
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
      );
      const daily = await this.lockSubject(client, dailyKey);
      const sameDay = daily.request_window?.getTime() === day.getTime();
      const used = sameDay ? daily.requests : 0;
      if (used >= limit)
        throw new AllowanceError(
          "anonymous_search_limit",
          "Signed-out carrier search has reached today's limit. Sign in to VerifyCarrier from a lookup tool, or try again after the reset.",
          new Date(day.getTime() + 24 * 60 * 60 * 1000).toISOString(),
        );
      await client.query(
        "UPDATE verifycarrier_plugin.subjects SET request_window=$2,requests=$3 WHERE subject_hash=$1",
        [dailyKey, day, used + 1],
      );
      return this.countAttempt(
        client,
        bucket,
        await this.lockSubject(client, bucket),
        now,
        burst,
      );
    });
    if (alert)
      console.warn(
        JSON.stringify({ event: "plugin_budget_threshold", ...alert }),
      );
  }

  async budget() {
    const row = await this.pool.query<{ used: number; reset_at: Date }>(
      "SELECT COALESCE((SELECT calls FROM verifycarrier_plugin.monthly_budget WHERE period=date_trunc('month',NOW() AT TIME ZONE 'UTC')::date),0) AS used, (date_trunc('month',NOW() AT TIME ZONE 'UTC')+INTERVAL '1 month') AT TIME ZONE 'UTC' AS reset_at",
    );
    return {
      used: row.rows[0].used,
      limit: MONTHLY_LIMIT,
      reset_at: row.rows[0].reset_at.toISOString(),
    };
  }
}

function resolvePluginDatabaseUrl(): string | undefined {
  const hd = (globalThis as { __VC_PLUGIN_HYPERDRIVE_URL__?: unknown })
    .__VC_PLUGIN_HYPERDRIVE_URL__;
  if (typeof hd === "string" && hd.length > 0) return hd;
  return process.env.PLUGIN_DATABASE_URL;
}

export function createRequestAllowanceStore(): {
  store: AllowanceStore;
  close: () => Promise<void>;
} {
  const url = resolvePluginDatabaseUrl();
  if (!url)
    throw new AllowanceError(
      "plugin_not_configured",
      "Free carrier research is temporarily unavailable. Please try again later.",
    );
  const pool = new pg.Pool({
    connectionString: url,
    max: 1,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 1000,
  });
  return {
    store: new PostgresAllowanceStore(pool),
    close: () => pool.end().catch(() => undefined),
  };
}

let store: PostgresAllowanceStore | undefined;
export function allowanceStore(): AllowanceStore {
  if (store) return store;
  const url = resolvePluginDatabaseUrl();
  if (!url)
    throw new AllowanceError(
      "plugin_not_configured",
      "Free carrier research is temporarily unavailable. Please try again later.",
    );
  store = new PostgresAllowanceStore(
    new pg.Pool({
      connectionString: url,
      max: 5,
      connectionTimeoutMillis: 5000,
      idleTimeoutMillis: 10000,
    }),
  );
  return store;
}
