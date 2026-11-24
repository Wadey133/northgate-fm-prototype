// First line of defence for model-written SQL: Postgres's own parser must see exactly one plain SELECT that
// reads only approved board views. The database role, read-only transaction and timeout are further lines.
import { parse } from "libpg-query";

export type GuardResult = { ok: true; sql: string } | { ok: false; reason: string };

const WRITE_NODES = new Set(["InsertStmt", "UpdateStmt", "DeleteStmt", "MergeStmt", "CreateStmt", "CreateTableAsStmt", "CopyStmt", "TruncateStmt", "DropStmt", "AlterTableStmt", "GrantStmt", "VariableSetStmt", "DoStmt", "CallStmt", "LockStmt", "TransactionStmt", "ExplainStmt"]);
const DENIED_FUNCTIONS = /^(pg_|lo_|dblink|set_config|current_setting|query_to_xml|table_to_xml|cursor_to_xml|query_to_json|txid_|has_.*_privilege$)/i;

function walk(node: unknown, visit: (key: string, value: Record<string, unknown>) => void) {
  if (Array.isArray(node)) {
    for (const n of node) walk(n, visit);
    return;
  }
  if (node && typeof node === "object") {
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      if (v && typeof v === "object" && !Array.isArray(v)) visit(k, v as Record<string, unknown>);
      walk(v, visit);
    }
  }
}

const strName = (n: unknown): string => {
  const s = (n as { String?: { sval?: string } })?.String?.sval;
  return typeof s === "string" ? s : "";
};

export async function checkSql(raw: string, allowedViews: ReadonlySet<string>): Promise<GuardResult> {
  const sql = raw.trim().replace(/;\s*$/, "");
  if (!sql) return { ok: false, reason: "Empty query" };
  if (sql.length > 6000) return { ok: false, reason: "Query is too long" };
  let tree: { stmts?: { stmt: Record<string, unknown> }[] };
  try {
    tree = (await parse(sql)) as typeof tree;
  } catch (err) {
    return { ok: false, reason: `Not valid SQL: ${(err as Error).message}` };
  }
  const stmts = tree.stmts ?? [];
  if (stmts.length !== 1) return { ok: false, reason: "Exactly one statement is allowed" };
  const top = stmts[0]!.stmt;
  if (Object.keys(top)[0] !== "SelectStmt") return { ok: false, reason: "Only a SELECT query is allowed" };

  const cteNames = new Set<string>();
  walk(top, (key, v) => {
    if (key === "CommonTableExpr" && typeof v.ctename === "string") cteNames.add(v.ctename);
  });

  let problem: string | null = null;
  walk(top, (key, v) => {
    if (problem) return;
    if (WRITE_NODES.has(key)) problem = `Data-changing or session statements are not allowed (${key})`;
    else if (key === "SelectStmt" && Array.isArray(v.lockingClause) && v.lockingClause.length) problem = "Row locking (FOR UPDATE/SHARE) is not allowed";
    else if (key === "SelectStmt" && v.intoClause) problem = "SELECT INTO is not allowed";
    else if (key === "RangeVar") {
      const schema = typeof v.schemaname === "string" ? v.schemaname : null;
      const rel = typeof v.relname === "string" ? v.relname : "";
      if (schema && schema !== "board") problem = `Only the approved board views may be used (found ${schema}.${rel})`;
      else if (!schema && cteNames.has(rel)) return;
      else if (!allowedViews.has(rel)) problem = `Unknown or unapproved view: ${rel}`;
    } else if (key === "FuncCall") {
      const parts = Array.isArray(v.funcname) ? v.funcname.map(strName) : [];
      const name = parts[parts.length - 1] ?? "";
      if (parts.length > 1 && parts[0] !== "pg_catalog") problem = `Schema-qualified function not allowed: ${parts.join(".")}`;
      else if (DENIED_FUNCTIONS.test(name)) problem = `Function not allowed: ${name}`;
    }
  });
  if (problem) return { ok: false, reason: problem };
  return { ok: true, sql };
}
