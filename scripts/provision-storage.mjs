// Run only after the approved release decision, with the admin URL in the
// environment. Never pass a URL/password/key in command arguments or logs.
import { randomBytes } from "node:crypto";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import pg from "pg";

const adminUrl = process.env.PLUGIN_ADMIN_DATABASE_URL;
const output = process.env.PLUGIN_STORAGE_RECEIPT;
const role = process.env.PLUGIN_RUNTIME_ROLE || "verifycarrier_plugin_runtime";
if (
  !adminUrl ||
  !output ||
  !path.isAbsolute(output) ||
  !/^verifycarrier_plugin_[a-z0-9_]{1,35}$/.test(role)
)
  throw new Error("Provisioning configuration unavailable");
const adminConnection = new URL(adminUrl);
if (adminConnection.searchParams.has("sslmode"))
  adminConnection.searchParams.set("sslmode", "verify-full");
const client = new pg.Client({
  connectionString: adminConnection.toString(),
  connectionTimeoutMillis: 10000,
});
await client.connect();
let committed = false;
try {
  await client.query("BEGIN");
  await client.query(
    "SELECT pg_advisory_xact_lock(hashtext('verifycarrier-plugin-provision'))",
  );
  const before = await client.query(
    "SELECT EXISTS(SELECT 1 FROM pg_namespace WHERE nspname='verifycarrier_plugin') AS schema_exists, EXISTS(SELECT 1 FROM pg_roles WHERE rolname=$1) AS role_exists",
    [role],
  );
  if (before.rows[0].schema_exists || before.rows[0].role_exists)
    throw new Error(
      "Existing storage requires inspection; refusing replacement",
    );
  await mkdir(path.dirname(output), { recursive: true, mode: 0o700 });
  await writeFile(
    `${output}.before.json`,
    JSON.stringify(
      {
        ...before.rows[0],
        schema_rows: 0,
        captured_at: new Date().toISOString(),
      },
      null,
      2,
    ),
    { mode: 0o600, flag: "wx" },
  );
  console.log(
    JSON.stringify({
      dry_run: {
        new_schema: "verifycarrier_plugin",
        new_tables: 2,
        new_role: role,
        customer_rows_changed: 0,
      },
    }),
  );
  await client.query(
    await readFile(
      new URL("../database/001_allowances.sql", import.meta.url),
      "utf8",
    ),
  );
  const password = randomBytes(32).toString("base64url");
  const roleSql = await client.query(
    "SELECT format('CREATE ROLE %I LOGIN PASSWORD %L', $1::text, $2::text) AS statement",
    [role, password],
  );
  await client.query(roleSql.rows[0].statement);
  await client.query(`GRANT USAGE ON SCHEMA verifycarrier_plugin TO ${role}`);
  await client.query(
    `GRANT SELECT,INSERT,UPDATE ON ALL TABLES IN SCHEMA verifycarrier_plugin TO ${role}`,
  );
  const check = await client.query(
    "SELECT (SELECT count(*) FROM verifycarrier_plugin.subjects) AS subjects,(SELECT count(*) FROM verifycarrier_plugin.monthly_budget) AS budget_rows",
  );
  if (check.rows[0].subjects !== "0" || check.rows[0].budget_rows !== "0")
    throw new Error("Unexpected storage state");
  const connection = new URL(adminConnection);
  connection.username = role;
  connection.password = password;
  const receipt = {
    role,
    PLUGIN_DATABASE_URL: connection.toString(),
    PLUGIN_IDENTITY_HASH_SECRET: randomBytes(32).toString("base64url"),
    PLUGIN_MONITOR_TOKEN: randomBytes(32).toString("base64url"),
  };
  await writeFile(output, JSON.stringify(receipt, null, 2), {
    mode: 0o600,
    flag: "wx",
  });
  await client.query("COMMIT");
  committed = true;
  const runtime = new pg.Client({
    connectionString: connection.toString(),
    connectionTimeoutMillis: 10000,
  });
  await runtime.connect();
  try {
    const access = await runtime.query(
      "SELECT count(*)::int AS public_tables_accessible FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','v','m') AND has_table_privilege(current_user,c.oid,'SELECT')",
    );
    const permissions = await runtime.query(
      "SELECT has_table_privilege(current_user,'verifycarrier_plugin.subjects','SELECT') AS can_read, has_table_privilege(current_user,'verifycarrier_plugin.subjects','UPDATE') AS can_update, has_table_privilege(current_user,'verifycarrier_plugin.subjects','DELETE') AS can_delete",
    );
    if (
      access.rows[0].public_tables_accessible !== 0 ||
      !permissions.rows[0].can_read ||
      !permissions.rows[0].can_update ||
      permissions.rows[0].can_delete
    )
      throw new Error(
        "Runtime role isolation verification failed; do not deploy",
      );
    console.log(
      JSON.stringify({
        storage_provisioned: true,
        role,
        customer_table_access: false,
        delete_permission: false,
        secrets_saved: true,
      }),
    );
  } finally {
    await runtime.end();
  }
} catch (error) {
  if (!committed) await client.query("ROLLBACK");
  console.error(
    JSON.stringify({
      provisioning_failed: true,
      committed,
      code: typeof error.code === "string" ? error.code : "verification_failed",
    }),
  );
  process.exitCode = 1;
} finally {
  await client.end();
}
