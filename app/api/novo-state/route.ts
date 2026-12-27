import { neon } from "@neondatabase/serverless";
import { NextResponse } from "next/server";

export const runtime = "nodejs";

type NovoTransaction = {
  id: string;
  date: string;
  merchant: string;
  amount: number;
  category: string;
  account: string;
  paid: boolean;
  notes: string;
};

type NovoState = {
  transactions: NovoTransaction[];
};

type Sql = (strings: TemplateStringsArray, ...values: unknown[]) => Promise<Record<string, unknown>[]>;

let schemaReady = false;

async function getSql() {
  const connectionString = process.env.DATABASE_URL || process.env.POSTGRES_URL;

  if (!connectionString) {
    return null;
  }

  return neon(connectionString);
}

async function ensureSchema(sql: Sql) {
  if (schemaReady) return;

  await sql`
    create table if not exists novo_cash_flow_transactions (
      id text primary key,
      transaction_date date not null,
      merchant text not null,
      amount numeric(12, 2) not null,
      category text not null,
      account text not null,
      paid boolean not null default false,
      notes text not null default '',
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    )
  `;

  schemaReady = true;
}

export async function GET() {
  const sql = await getSql();

  if (!sql) {
    return NextResponse.json({ configured: false, state: null });
  }

  await ensureSchema(sql);

  const transactions = await sql`
    select
      id,
      transaction_date,
      merchant,
      amount,
      category,
      account,
      paid,
      notes
    from novo_cash_flow_transactions
    order by transaction_date desc, created_at desc
  `;

  const state: NovoState = {
    transactions: transactions.map((row) => ({
      id: String(row.id),
      date: isoDate(row.transaction_date),
      merchant: String(row.merchant),
      amount: Number(row.amount),
      category: String(row.category),
      account: String(row.account),
      paid: Boolean(row.paid),
      notes: String(row.notes ?? "")
    }))
  };

  return NextResponse.json({ configured: true, state });
}

export async function POST(request: Request) {
  const sql = await getSql();
  if (!sql) return NextResponse.json({ configured: false }, { status: 503 });

  const body = await request.json().catch(() => null);
  if (!isValidTransaction(body?.value)) {
    return NextResponse.json({ error: "Invalid transaction." }, { status: 400 });
  }

  const transaction = body.value;
  await ensureSchema(sql);
  await sql`
    insert into novo_cash_flow_transactions (
      id, transaction_date, merchant, amount, category, account, paid, notes
    ) values (
      ${transaction.id}, ${transaction.date}, ${transaction.merchant}, ${transaction.amount},
      ${transaction.category}, ${transaction.account}, ${transaction.paid}, ${transaction.notes}
    )
    on conflict (id) do nothing
  `;
  return NextResponse.json({ configured: true });
}

export async function PATCH(request: Request) {
  const sql = await getSql();
  if (!sql) return NextResponse.json({ configured: false }, { status: 503 });

  const body = await request.json().catch(() => null);
  if (!isValidTransaction(body?.value)) {
    return NextResponse.json({ error: "Invalid transaction." }, { status: 400 });
  }

  const transaction = body.value;
  await ensureSchema(sql);
  const rows = await sql`
    update novo_cash_flow_transactions set
      transaction_date = ${transaction.date}, merchant = ${transaction.merchant},
      amount = ${transaction.amount}, category = ${transaction.category},
      account = ${transaction.account}, paid = ${transaction.paid},
      notes = ${transaction.notes}, updated_at = now()
    where id = ${transaction.id}
    returning id
  `;
  if (!rows.length) return NextResponse.json({ error: "Transaction not found." }, { status: 404 });
  return NextResponse.json({ configured: true });
}

export async function DELETE(request: Request) {
  const sql = await getSql();
  if (!sql) return NextResponse.json({ configured: false }, { status: 503 });

  const id = new URL(request.url).searchParams.get("id");
  if (!id) return NextResponse.json({ error: "Missing transaction ID." }, { status: 400 });

  await ensureSchema(sql);
  await sql`delete from novo_cash_flow_transactions where id = ${id}`;
  return NextResponse.json({ configured: true });
}

export async function PUT() {
  return NextResponse.json(
    { error: "Full-state replacement is disabled. Save transactions individually." },
    { status: 405, headers: { Allow: "GET, POST, PATCH, DELETE" } }
  );
}

function isValidTransaction(value: unknown): value is NovoTransaction {
  if (!value || typeof value !== "object") return false;
  const transaction = value as Partial<NovoTransaction>;
  return typeof transaction.id === "string" && transaction.id.trim().length > 0
    && typeof transaction.merchant === "string" && transaction.merchant.trim().length > 0
    && Number.isFinite(transaction.amount)
    && /^\d{4}-\d{2}-\d{2}$/.test(transaction.date ?? "")
    && typeof transaction.category === "string"
    && typeof transaction.account === "string"
    && typeof transaction.paid === "boolean"
    && typeof transaction.notes === "string";
}

function isoDate(value: unknown) {
  if (value instanceof Date) {
    return value.toISOString().slice(0, 10);
  }

  return String(value).slice(0, 10);
}
