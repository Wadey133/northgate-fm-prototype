// Claude turns a board question into one SELECT over the approved views, then phrases the answer from the rows.
// Called only from the server; the API key never reaches the browser.
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";

export const MODEL = "claude-opus-5-5";

export const PlanSchema = z.object({
  answerable: z.boolean().describe("false if the approved views cannot answer the question"),
  reason: z.string().describe("If not answerable: a short plain-English explanation of what data is missing. Otherwise an empty string."),
  sql: z.string().describe("One PostgreSQL SELECT over the board views only. Empty string if not answerable."),
  assumptions: z.string().describe("Short note of how the question was interpreted (date range, definitions). Empty string if none."),
  chart: z.object({
    type: z.enum(["bar", "line", "table", "none"]),
    label_column: z.string().describe("Column for categories or the x axis; empty string if none"),
    value_column: z.string().describe("Numeric column to plot; empty string if none"),
    value_format: z.enum(["gbp", "percent", "number", "days"]),
  }),
});
export type Plan = z.infer<typeof PlanSchema>;

export const AnswerSchema = z.object({
  answer: z.string().describe("One plain-English sentence answering the question, using only the numbers in the rows."),
});

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
}

export interface Translator {
  plan(input: { question: string; today: string; dictionary: string; scope?: string; previousAttempt?: { sql: string; error: string } }): Promise<{ plan: Plan | null; refused: boolean; usage: Usage }>;
  answer(input: { question: string; today: string; sql: string; assumptions: string; rows: Record<string, unknown>[]; totalRows: number }): Promise<{ answer: string | null; usage: Usage }>;
  readonly model: string;
}

const PLAN_INSTRUCTIONS = `You answer questions from the board of Northgate FM, a facilities management group, by writing one PostgreSQL query. The group has two companies: entity_code NGFM-UK (Northgate FM Ltd, UK, pounds GBP) and NGFM-IE (Northgate FM Ireland Ltd, Dublin, euro EUR).

Rules:
- Write exactly one SELECT statement (WITH ... SELECT is fine). Never write anything that changes data.
- Use only the views listed below, in the schema "board" (the search path is already set, so you may omit the prefix). No other tables, schemas or system catalogues.
- Money columns are in each row's company currency (see the currency column). Never add GBP and EUR amounts together: for figures across both companies use the _gbp columns (pounds at each day's rate), otherwise filter to one company. Say which currency each money column is in. Dates and times are Europe/London. "This month", "this quarter" and "this year" mean the current calendar period up to today.
- When rows are about specific jobs or invoices, include job_reference or invoice_number so the board can open the records.
- Return at most 50 rows, ordered so the most important come first. Round money to 2 decimals and percentages to 1 decimal.
- Use clear column names in snake_case.
- If the views cannot answer the question, set answerable to false and say plainly what is missing. Do not guess or invent data.
- Pick a chart only if it helps: bar for comparing categories, line for a trend over time, table for lists of records, none for a single figure.

Approved views (columns with types and meanings):
`;

function usageOf(u: { input_tokens?: number | null; output_tokens?: number | null; cache_read_input_tokens?: number | null } | undefined): Usage {
  return { inputTokens: u?.input_tokens ?? 0, outputTokens: u?.output_tokens ?? 0, cacheReadTokens: u?.cache_read_input_tokens ?? 0 };
}

export class ClaudeTranslator implements Translator {
  readonly model = MODEL;
  private readonly client: Anthropic;

  constructor(client?: Anthropic) {
    this.client = client ?? new Anthropic();
  }

  async plan({ question, today, dictionary, scope, previousAttempt }: Parameters<Translator["plan"]>[0]) {
    const retry = previousAttempt
      ? `\n\nYour previous query failed and was not run.\nQuery: ${previousAttempt.sql}\nError: ${previousAttempt.error}\nWrite a corrected query.`
      : "";
    const response = await this.client.beta.messages.parse({
      model: MODEL,
      max_tokens: 16000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "medium", format: betaZodOutputFormat(PlanSchema) },
      // The instructions and data dictionary are stable, so they are cached; the question comes after.
      system: [{ type: "text", text: PLAN_INSTRUCTIONS + dictionary, cache_control: { type: "ephemeral" } }],
      messages: [{ role: "user", content: `Today is ${today}.${scope ? `\n${scope}` : ""}\n\nBoard question: ${question}${retry}` }],
    });
    if (response.stop_reason === "refusal") return { plan: null, refused: true, usage: usageOf(response.usage) };
    return { plan: response.parsed_output ?? null, refused: false, usage: usageOf(response.usage) };
  }

  async answer({ question, today, sql, assumptions, rows, totalRows }: Parameters<Translator["answer"]>[0]) {
    const shown = rows.slice(0, 50);
    const response = await this.client.beta.messages.parse({
      model: MODEL,
      max_tokens: 4000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "low", format: betaZodOutputFormat(AnswerSchema) },
      system: "You write one-sentence answers for a company board. Use only the figures in the query results provided. If there are no rows, say plainly that no records match. Do not speculate beyond the data. British English. Pounds with a £ sign, euro with a € sign: use the currency the results are in.",
      messages: [{
        role: "user",
        content: `Today is ${today}.\nQuestion: ${question}\nInterpretation: ${assumptions || "as asked"}\nSQL: ${sql}\nRows returned: ${totalRows}${totalRows > shown.length ? ` (first ${shown.length} shown)` : ""}\nResults (JSON):\n${JSON.stringify(shown)}`,
      }],
    });
    if (response.stop_reason === "refusal") return { answer: null, usage: usageOf(response.usage) };
    return { answer: response.parsed_output?.answer ?? null, usage: usageOf(response.usage) };
  }
}
