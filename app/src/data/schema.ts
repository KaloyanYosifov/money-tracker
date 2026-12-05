import { column, Schema, Table } from "@powersync/common";

// Mirrors schema/*.schema.json. PowerSync adds the id column itself.
// Booleans are stored as integer 0 or 1.

const accounts = new Table({
  user_id: column.text,
  name: column.text,
  color: column.text,
  sort_order: column.integer,
  opening_balance_minor: column.integer,
  exclude_from_carry_over: column.integer,
  exclude_from_net_worth: column.integer,
  archived_at: column.text,
});

const categories = new Table({
  user_id: column.text,
  type: column.text,
  name: column.text,
  icon: column.text,
  color: column.text,
  sort_order: column.integer,
  archived_at: column.text,
});

const transactions = new Table(
  {
    user_id: column.text,
    type: column.text,
    amount_minor: column.integer,
    currency_code: column.text,
    date: column.text,
    name: column.text,
    category_id: column.text,
    account_id: column.text,
    to_account_id: column.text,
    note: column.text,
    recurring_rule_id: column.text,
    source: column.text,
    import_batch_id: column.text,
    external_id: column.text,
    created_at: column.text,
    updated_at: column.text,
  },
  {
    indexes: {
      by_date: ["date"],
      by_category: ["category_id"],
      by_account: ["account_id"],
    },
  },
);

const recurring_rules = new Table({
  user_id: column.text,
  type: column.text,
  amount_minor: column.integer,
  name: column.text,
  category_id: column.text,
  account_id: column.text,
  to_account_id: column.text,
  note: column.text,
  frequency: column.text,
  start_date: column.text,
  end_date: column.text,
  generated_through: column.text,
});

const budgets = new Table({
  user_id: column.text,
  category_id: column.text,
  period: column.text,
  amount_minor: column.integer,
});

const user_settings = new Table({
  user_id: column.text,
  currency_code: column.text,
  time_period: column.text,
  week_start_day: column.integer,
  month_start_day: column.integer,
  year_start_month: column.integer,
  budget_mode: column.integer,
  carry_over: column.integer,
  hide_future: column.integer,
  show_note: column.integer,
  theme: column.text,
  summary_font: column.text,
  icon_style: column.text,
  insights_enabled: column.integer,
  alert_topic: column.text,
});

// The server writes these two, including the source of a card. The app only
// changes a card status and inserts a pending question. action holds the JSON
// text of the suggested record.
const insights = new Table({
  user_id: column.text,
  kind: column.text,
  title: column.text,
  body: column.text,
  fingerprint: column.text,
  status: column.text,
  source: column.text,
  action: column.text,
  created_at: column.text,
  updated_at: column.text,
});

const insight_questions = new Table(
  {
    user_id: column.text,
    category_id: column.text,
    question: column.text,
    answer: column.text,
    action: column.text,
    status: column.text,
    error: column.text,
    created_at: column.text,
    updated_at: column.text,
    answered_at: column.text,
  },
  { indexes: { by_category: ["category_id"] } },
);

// The app inserts a pending run. The server writes the rest.
const advisor_runs = new Table({
  user_id: column.text,
  status: column.text,
  error: column.text,
  cards_written: column.integer,
  finished_at: column.text,
  created_at: column.text,
  updated_at: column.text,
});

// Quantities, prices, fees and closes are decimal strings. Keep them as text.
const trades = new Table(
  {
    user_id: column.text,
    instrument_id: column.text,
    side: column.text,
    date: column.text,
    quantity: column.text,
    price: column.text,
    fee: column.text,
    note: column.text,
    created_at: column.text,
    updated_at: column.text,
  },
  { indexes: { by_instrument: ["instrument_id", "date"] } },
);

const swaps = new Table(
  {
    user_id: column.text,
    from_instrument_id: column.text,
    to_instrument_id: column.text,
    date: column.text,
    from_quantity: column.text,
    to_quantity: column.text,
    fee: column.text,
    value: column.text,
    to_value: column.text,
    note: column.text,
    created_at: column.text,
    updated_at: column.text,
  },
  {
    indexes: {
      by_from: ["from_instrument_id", "date"],
      by_to: ["to_instrument_id", "date"],
    },
  },
);

// Percents are decimal strings, the same as quantities.
const portfolio_groups = new Table({
  user_id: column.text,
  name: column.text,
  target_pct: column.text,
  band_pct: column.text,
  buy_instrument_id: column.text,
  sort: column.integer,
  created_at: column.text,
  updated_at: column.text,
});

const portfolio_group_members = new Table(
  {
    user_id: column.text,
    instrument_id: column.text,
    group_id: column.text,
    created_at: column.text,
    updated_at: column.text,
  },
  { indexes: { by_group: ["group_id"] } },
);

const portfolio_rules = new Table({
  user_id: column.text,
  kind: column.text,
  group_id: column.text,
  threshold_pct: column.text,
  enabled: column.integer,
  created_at: column.text,
  updated_at: column.text,
});

// The server writes instruments and their prices. The app only reads them.
const instruments = new Table({
  symbol: column.text,
  name: column.text,
  exchange: column.text,
  kind: column.text,
  quote_currency: column.text,
  last_fetched_at: column.text,
  failed_at: column.text,
});

const instrument_prices = new Table(
  {
    instrument_id: column.text,
    date: column.text,
    close: column.text,
    as_of: column.text,
  },
  { indexes: { by_instrument_date: ["instrument_id", "date"] } },
);

const device_prefs = new Table(
  {
    key: column.text,
    value: column.text,
  },
  { localOnly: true },
);

const sync_problems = new Table(
  {
    table_name: column.text,
    record_id: column.text,
    op: column.text,
    data_json: column.text,
    code: column.text,
    message: column.text,
    created_at: column.text,
  },
  { localOnly: true },
);

export const AppSchema = new Schema({
  accounts,
  categories,
  transactions,
  recurring_rules,
  budgets,
  user_settings,
  insights,
  insight_questions,
  advisor_runs,
  trades,
  swaps,
  portfolio_groups,
  portfolio_group_members,
  portfolio_rules,
  instruments,
  instrument_prices,
  device_prefs,
  sync_problems,
});
