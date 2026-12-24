import { usePowerSync, useQuery } from "@powersync/react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Pressable, StyleSheet, Text, TextInput, useColorScheme, View } from "react-native";

import { saveRecurringRule, saveTransaction, type SaveResult } from "../../data/mutations";
import { deleteSyncProblem, problemRecord, useSyncProblem } from "../../data/syncProblems";
import { useUndo } from "../../data/UndoProvider";
import { amountInputText, currencySymbol, parseAmount, parseSignedAmount } from "../../domain/money";
import { today as localToday } from "../../domain/period";
import {
  validateRecurringRule,
  validateTransaction,
  type FieldError,
  type ValidationCode,
} from "../../domain/validation";
import type { Category, RecurringRule, Transaction, UserSettings } from "../../generated/schema";
import { setDevicePref } from "../../hooks/useDevicePrefs";
import { useShortcuts } from "../../hooks/useShortcuts";
import { Button } from "../components/Button";
import { DateField } from "../components/DateField";
import { FormField } from "../components/FormField";
import { FormSheet } from "../components/FormSheet";
import { isHovered } from "../components/interaction";
import { NoteField } from "../components/NoteField";
import { SegmentedControl } from "../components/SegmentedControl";
import { SelectField } from "../components/SelectField";
import { SheetBox } from "../components/Sheet";
import { ThemedSwitch } from "../components/ThemedSwitch";
import type { SheetIconName } from "../icons/sheetIcons";
import { colors, resolveTheme, type ThemeColors } from "../theme";
import { formStyles, keyboardAppearance } from "./manage";

export const LAST_ACCOUNT_PREF = "lastAccountId";

type TransactionType = Transaction["type"];
type Frequency = RecurringRule["frequency"];
type CategoryRow = Pick<Category, "id" | "type" | "name" | "icon">;
type AccountRow = { id: string; name: string };

type Props = {
  /** null opens an empty form. */
  id: string | null;
  /** The type of a new transaction. */
  initialType?: TransactionType;
  locale?: string;
  today?: string;
  /** A sync problem of this transaction: the form shows the rejected data, and a save removes the problem. */
  problemId?: string;
  onClose: () => void;
};

const TYPES: { value: TransactionType; label: string }[] = [
  { value: "expense", label: "Expense" },
  { value: "income", label: "Income" },
  { value: "transfer", label: "Transfer" },
];

const FREQUENCIES: { value: Frequency; label: string }[] = [
  { value: "daily", label: "Daily" },
  { value: "weekly", label: "Weekly" },
  { value: "biweekly", label: "Every 2 weeks" },
  { value: "monthly", label: "Monthly" },
  { value: "quarterly", label: "Quarterly" },
  { value: "yearly", label: "Yearly" },
];

const MESSAGES: Record<ValidationCode, string> = {
  required: "Required",
  invalid: "Not valid",
  too_long: "Too long",
  out_of_range: "Out of range",
  invalid_category_type: "Pick a category of this type",
  invalid_transfer: "Not allowed for a transfer",
  invalid_reference: "No longer exists",
  in_use: "In use",
  over_held: "More than you hold",
  same_instrument: "Pick a different asset",
};

function message(error: FieldError, today: string): string {
  if (error.field === "amount_minor" && error.code === "out_of_range") return "Enter an amount above 0";
  if (error.field === "to_account_id" && error.code === "invalid_transfer") return "Pick a different account";
  if ((error.field === "date" || error.field === "end_date") && error.code === "invalid") return `Use a date like ${today}`;
  if (error.field === "end_date" && error.code === "out_of_range") return "Must not be before the start";
  return MESSAGES[error.code];
}

/** Loads the records, then shows the form for a new or an existing transaction. */
export function TransactionForm({ id, initialType = "expense", locale, today, problemId, onClose }: Props) {
  const transaction = useQuery<Transaction>("SELECT * FROM transactions WHERE id = ?", [id ?? ""]);
  const { problem, isLoading: problemLoading } = useSyncProblem(problemId);
  const existing = id ? problemRecord(problem, transaction.data[0]) : undefined;
  const rule = useQuery<RecurringRule>("SELECT * FROM recurring_rules WHERE id = ?", [existing?.recurring_rule_id ?? ""]);
  const settings = useQuery<UserSettings>("SELECT * FROM user_settings LIMIT 1");
  const lastAccount = useQuery<{ value: string | null }>("SELECT value FROM device_prefs WHERE id = ?", [LAST_ACCOUNT_PREF]);
  // Archived records are hidden, except the ones the transaction already uses.
  const categories = useQuery<CategoryRow>(
    "SELECT id, type, name, icon FROM categories WHERE archived_at IS NULL OR id = ? ORDER BY sort_order, name",
    [existing?.category_id ?? ""],
  );
  const accounts = useQuery<AccountRow>(
    "SELECT id, name FROM accounts WHERE archived_at IS NULL OR id IN (?, ?) ORDER BY sort_order, name",
    [existing?.account_id ?? "", existing?.to_account_id ?? ""],
  );
  const scheme = useColorScheme();

  // After the transaction loads, the rule query keeps its old rows (isFetching) until it runs with the new ID.
  const ruleId = existing?.recurring_rule_id ?? null;
  const ruleRow = ruleId ? rule.data.find((r) => r.id === ruleId) : undefined;
  const ruleLoading = ruleId !== null && !ruleRow && Boolean(rule.isFetching);
  const loading =
    [transaction, rule, settings, lastAccount, categories, accounts].some((q) => q.isLoading) || problemLoading || ruleLoading;
  const userSettings = settings.data[0];

  // The transaction is gone (deleted on another device, or a stale link). Close instead of an empty screen.
  const gone = !loading && id !== null && !existing;
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });
  useEffect(() => {
    if (gone) close.current();
  }, [gone]);

  if (loading || (id && !existing)) return null;

  const theme = colors[resolveTheme(userSettings?.theme ?? "system", scheme ?? "light")];
  return (
    <FormBody
      key={existing?.id ?? "new"}
      existing={existing}
      rule={ruleRow}
      initialType={initialType}
      categories={categories.data}
      accounts={accounts.data}
      lastAccountId={lastAccount.data[0]?.value ?? null}
      currency={userSettings?.currency_code ?? "EUR"}
      iconStyle={userSettings?.icon_style ?? "filled"}
      weekStartDay={userSettings?.week_start_day ?? 1}
      locale={locale}
      today={today ?? localToday()}
      theme={theme}
      problemId={problemId}
      onClose={onClose}
    />
  );
}

type BodyProps = {
  existing: Transaction | undefined;
  rule: RecurringRule | undefined;
  initialType: TransactionType;
  categories: CategoryRow[];
  accounts: AccountRow[];
  lastAccountId: string | null;
  currency: string;
  iconStyle: UserSettings["icon_style"];
  weekStartDay: number;
  locale?: string;
  today: string;
  theme: ThemeColors;
  problemId?: string;
  onClose: () => void;
};

function FormBody({
  existing,
  rule,
  initialType,
  categories,
  accounts,
  lastAccountId,
  currency,
  iconStyle,
  weekStartDay,
  locale,
  today,
  theme,
  problemId,
  onClose,
}: BodyProps) {
  const db = usePowerSync();
  const { requestDelete } = useUndo();

  const defaultAccount =
    accounts.find((a) => a.id === lastAccountId)?.id ?? accounts[0]?.id ?? "";
  const [type, setType] = useState<TransactionType>(existing?.type ?? initialType);
  const [amountText, setAmountText] = useState(existing ? amountInputText(existing.amount_minor, currency, locale) : "");
  const [name, setName] = useState(existing?.name ?? "");
  const [date, setDate] = useState(existing?.date ?? today);
  const [categoryId, setCategoryId] = useState<string | null>(existing?.category_id ?? null);
  const [accountId, setAccountId] = useState(existing?.account_id ?? defaultAccount);
  const [toAccountId, setToAccountId] = useState<string | null>(existing?.to_account_id ?? null);
  const [repeating, setRepeating] = useState(Boolean(rule));
  const [frequency, setFrequency] = useState<Frequency>(rule?.frequency ?? "monthly");
  const [endDate, setEndDate] = useState(rule?.end_date ?? "");
  const [note, setNote] = useState(existing?.note ?? "");
  const [touched, setTouched] = useState<ReadonlySet<string>>(new Set());
  const [serverErrors, setServerErrors] = useState<FieldError[]>([]);
  const [saving, setSaving] = useState(false);
  // While a calendar or a select sheet is open, Enter and Escape belong to it, not to the form.
  const [sheetOpen, setSheetOpen] = useState(false);
  // Two taps (or Enter key repeats) before the next render both see saving false. The ref stops the second save.
  const savingRef = useRef(false);

  const amount = amountText.trim() === "" ? null : parseAmount(amountText, currency, locale);
  const transfer = type === "transfer";
  // A manual transaction has no rule. Only a new transaction or an occurrence of a rule can repeat.
  const canRepeat = !existing || Boolean(rule);

  function touch(field: string) {
    setTouched((previous) => new Set(previous).add(field));
    setServerErrors((previous) => previous.filter((e) => e.field !== field));
  }

  const money = {
    type,
    amount_minor: amount ?? 0,
    name,
    category_id: transfer ? null : categoryId,
    account_id: accountId,
    to_account_id: transfer ? toAccountId : null,
    note: note === "" ? null : note,
  };
  const ruleStart = rule?.start_date ?? date;
  const categoryType = categories.find((c) => c.id === categoryId)?.type ?? null;
  const errors = [
    ...validateTransaction({ ...money, id: existing?.id, date }, categoryType),
    ...(repeating
      ? validateRecurringRule(
          { ...money, frequency, start_date: ruleStart, end_date: endDate === "" ? null : endDate },
          categoryType,
        ).filter((e) => e.field === "frequency" || e.field === "end_date")
      : []),
  ];
  const valid = errors.length === 0;

  function errorFor(field: string): FieldError | undefined {
    return serverErrors.find((e) => e.field === field) ?? (touched.has(field) ? errors.find((e) => e.field === field) : undefined);
  }

  async function save() {
    if (savingRef.current) return;
    if (!valid) {
      // Save stays pressable, so a press shows every error, also for fields the user has not changed.
      setTouched((previous) => new Set([...previous, ...errors.map((e) => e.field)]));
      return;
    }
    savingRef.current = true;
    setSaving(true);
    try {
      let result: SaveResult;
      if (!existing) {
        result = repeating
          ? await saveRecurringRule(
              db,
              { ...money, frequency, start_date: date, end_date: endDate === "" ? null : endDate },
              today,
            )
          : await saveTransaction(db, { ...money, date });
      } else {
        result = await saveTransaction(db, { ...money, id: existing.id, date });
        if (result.ok && rule) {
          // Repeating off ends the rule at this occurrence.
          const ruleInput = repeating
            ? { ...money, frequency, end_date: endDate === "" ? null : endDate }
            : { ...ruleMoney(rule), frequency: rule.frequency, end_date: date < rule.start_date ? rule.start_date : date };
          result = await saveRecurringRule(db, { ...ruleInput, id: rule.id, start_date: rule.start_date }, today);
        }
      }
      if (!result.ok) {
        setServerErrors(result.errors.map((e) => (e.field === "start_date" ? { ...e, field: "date" } : e)));
        return;
      }
      if (problemId) await deleteSyncProblem(db, problemId);
      await setDevicePref(db, LAST_ACCOUNT_PREF, accountId);
      onClose();
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  useShortcuts(sheetOpen ? {} : { save: () => void save(), cancel: onClose });

  function changeType(next: TransactionType) {
    if (next === type) return;
    setType(next);
    setCategoryId(null);
    if (next !== "transfer") setToAccountId(null);
  }

  function remove() {
    if (!existing) return;
    requestDelete(existing.id);
    onClose();
  }

  const noteError = errorFor("note");
  const visibleCategories = categories.filter((c) => c.type === type);
  const keyboard = keyboardAppearance(theme);
  const title = existing ? "Edit Transaction" : `New ${TYPES.find((t) => t.value === type)?.label}`;

  return (
    <FormSheet
      title={title}
      onClose={onClose}
      onSave={() => void save()}
      canSave={!saving}
      saveTestID="transaction-save"
      actions={existing ? <Button testID="transaction-delete" label="Delete" variant="dangerText" onPress={remove} theme={theme} /> : null}
      theme={theme}
    >
      <View style={formStyles.typeBar}>
        <SegmentedControl options={TYPES} value={type} onChange={changeType} theme={theme} />
      </View>

      <View style={styles.amountRow}>
        <View style={styles.amountLine}>
          <Text allowFontScaling style={[styles.amount, { color: amountColor(type, amount, theme) }]}>
            {currencySymbol(currency, locale)}
          </Text>
          {/* The hidden copy sets the width, so the symbol stays next to the number on the right. */}
          <View style={styles.amountBox}>
            <Text allowFontScaling style={[styles.amount, styles.amountSizer]} importantForAccessibility="no" accessibilityElementsHidden>
              {amountText || amountInputText(0, currency, locale)}
            </Text>
          <TextInput
            testID="transaction-amount"
            accessibilityLabel="Amount"
            allowFontScaling
            // A new transaction starts with the number pad open, so an amount takes one tap less.
            autoFocus={!existing}
            inputMode="decimal"
            keyboardType="decimal-pad"
            keyboardAppearance={keyboard}
            // iOS: the number pad has no key to close it. This adds a bar with Done above it.
            inputAccessoryViewButtonLabel="Done"
            placeholder={amountInputText(0, currency, locale)}
            placeholderTextColor={theme.accent}
            value={amountText}
            onChangeText={(text) => {
              setAmountText(text);
              touch("amount_minor");
            }}
            style={[styles.amount, styles.amountInput, { color: amountColor(type, amount, theme) }]}
          />
          </View>
        </View>
        {errorFor("amount_minor") ? (
          <Text allowFontScaling testID="error-amount_minor" style={[styles.error, { color: theme.listRed }]}>
            {amountText.trim() !== "" && parseSignedAmount(amountText, currency, locale) === null
              ? "Enter a valid amount"
              : message(errorFor("amount_minor") as FieldError, today)}
          </Text>
        ) : null}
      </View>

      <SheetBox theme={theme}>
        <Field label="Name" icon="text" error={errorFor("name")} today={today} theme={theme}>
          <TextInput
            testID="transaction-name"
            accessibilityLabel="Name"
            allowFontScaling
            placeholder="Name"
            placeholderTextColor={theme.accent}
            keyboardAppearance={keyboard}
            value={name}
            onChangeText={(text) => {
              setName(text);
              touch("name");
            }}
            style={[formStyles.input, { color: theme.ink }]}
          />
        </Field>

        <Field label="Date" icon="calendar" error={errorFor("date")} today={today} theme={theme}>
          <DateField
            testID="transaction-date"
            value={date}
            onChange={(next) => {
              setDate(next);
              touch("date");
            }}
            accessibilityLabel="Date"
            weekStartDay={weekStartDay}
            onOpenChange={setSheetOpen}
            locale={locale}
            today={today}
            theme={theme}
          />
        </Field>

        {transfer ? null : (
          <Field label="Category" icon="tag" error={errorFor("category_id")} today={today} theme={theme}>
            <SelectField
              label="Category"
              testID="transaction-category"
              optionTestIDPrefix="category-option-"
              placeholder="Select a category"
              options={visibleCategories}
              value={categoryId}
              onChange={(next) => {
                setCategoryId(next);
                touch("category_id");
              }}
              iconStyle={iconStyle}
              onOpenChange={setSheetOpen}
              theme={theme}
            />
          </Field>
        )}

        <AccountChoice
          label={transfer ? "From" : "Account"}
          testID="transaction-account"
          accounts={accounts}
          value={accountId}
          onChange={(next) => {
            setAccountId(next);
            touch("account_id");
          }}
          onOpenChange={setSheetOpen}
          error={errorFor("account_id")}
          today={today}
          theme={theme}
        />
        {transfer ? (
          <AccountChoice
            label="To"
            testID="transaction-to-account"
            accounts={accounts}
            value={toAccountId}
            onChange={(next) => {
              setToAccountId(next);
              touch("to_account_id");
            }}
            onOpenChange={setSheetOpen}
            error={errorFor("to_account_id")}
            today={today}
            theme={theme}
          />
        ) : null}
      </SheetBox>

      {canRepeat ? (
        <SheetBox theme={theme}>
          <FormField label="Repeating" icon="repeat" theme={theme}>
            <View style={styles.switchValue}>
              <ThemedSwitch accessibilityLabel="Repeating" value={repeating} onValueChange={setRepeating} theme={theme} />
            </View>
          </FormField>
          {repeating ? (
            <>
              <Field label="Every" stacked error={errorFor("frequency")} today={today} theme={theme}>
                <View accessibilityRole="radiogroup" accessibilityLabel="Every" style={styles.chips}>
                  {FREQUENCIES.map((option) => (
                    <Chip
                      key={option.value}
                      label={option.label}
                      selected={option.value === frequency}
                      onPress={() => {
                        setFrequency(option.value);
                        touch("frequency");
                      }}
                      theme={theme}
                    />
                  ))}
                </View>
              </Field>
              <Field label="End Date" icon="flag" error={errorFor("end_date")} today={today} theme={theme}>
                <DateField
                  testID="transaction-end-date"
                  value={endDate}
                  onChange={(next) => {
                    setEndDate(next);
                    touch("end_date");
                  }}
                  accessibilityLabel="End Date"
                  allowEmpty
                  placeholder="Never"
                  minDate={ruleStart}
                  weekStartDay={weekStartDay}
                  onOpenChange={setSheetOpen}
                  locale={locale}
                  today={today}
                  theme={theme}
                />
              </Field>
            </>
          ) : null}
        </SheetBox>
      ) : null}

      <NoteField
        testID="transaction-note"
        value={note}
        onChangeText={(text) => {
          setNote(text);
          touch("note");
        }}
        error={noteError ? message(noteError, today) : undefined}
        errorTestID="error-note"
        theme={theme}
      />

    </FormSheet>
  );
}

function amountColor(type: TransactionType, amount: number | null, theme: ThemeColors): string {
  if (amount === null) return theme.accent;
  if (type === "expense") return theme.listRed;
  if (type === "income") return theme.listGreen;
  return theme.ink;
}

function ruleMoney(rule: RecurringRule) {
  return {
    type: rule.type,
    amount_minor: rule.amount_minor,
    name: rule.name,
    category_id: rule.category_id ?? null,
    account_id: rule.account_id,
    to_account_id: rule.to_account_id ?? null,
    note: rule.note ?? null,
  };
}

function Field({
  label,
  icon,
  stacked,
  error,
  today,
  theme,
  children,
}: {
  label: string;
  icon?: SheetIconName;
  stacked?: boolean;
  error: FieldError | undefined;
  today: string;
  theme: ThemeColors;
  children: ReactNode;
}) {
  return (
    <FormField
      label={label}
      icon={icon}
      stacked={stacked}
      error={error ? message(error, today) : undefined}
      errorTestID={error ? `error-${error.field}` : undefined}
      theme={theme}
    >
      {children}
    </FormField>
  );
}

function AccountChoice({
  label,
  accounts,
  value,
  onChange,
  onOpenChange,
  error,
  today,
  theme,
  testID,
}: {
  label: string;
  accounts: AccountRow[];
  value: string | null;
  onChange: (id: string) => void;
  onOpenChange: (open: boolean) => void;
  error: FieldError | undefined;
  today: string;
  theme: ThemeColors;
  testID: string;
}) {
  return (
    <Field label={label} icon="wallet" error={error} today={today} theme={theme}>
      <SelectField
        label={label}
        testID={testID}
        optionTestIDPrefix="account-option-"
        placeholder="Select an account"
        options={accounts}
        value={value}
        onChange={onChange}
        onOpenChange={onOpenChange}
        theme={theme}
      />
    </Field>
  );
}

function Chip({
  label,
  selected,
  onPress,
  theme,
}: {
  label: string;
  selected: boolean;
  onPress: () => void;
  theme: ThemeColors;
}) {
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityLabel={label}
      accessibilityState={{ checked: selected }} aria-checked={selected}
      onPress={onPress}
      style={(state) => [
        styles.chip,
        { backgroundColor: selected ? theme.accent : isHovered(state) || state.pressed ? theme.line : theme.fill },
      ]}
    >
      <Text allowFontScaling style={[styles.chipText, { color: selected ? theme.paper : theme.ink }]}>
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  amountRow: {
    alignItems: "center",
    paddingBottom: 14,
    paddingHorizontal: 20,
  },
  amountLine: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    alignSelf: "stretch",
  },
  amount: {
    fontSize: 44,
    fontWeight: "300",
    textAlign: "right",
  },
  amountBox: {
    marginLeft: 4,
    minWidth: 40,
  },
  amountSizer: {
    opacity: 0,
    paddingRight: 4,
  },
  // Left-aligned from the symbol: a placeholder or number narrower than the hidden copy leaves the gap on the right.
  amountInput: {
    textAlign: "left",
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    padding: 0,
  },
  chips: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
  },
  chip: {
    borderRadius: 16,
    paddingVertical: 6,
    paddingHorizontal: 12,
    minHeight: 32,
    justifyContent: "center",
  },
  chipText: {
    fontSize: 13,
    fontWeight: "500",
  },
  switchValue: {
    alignSelf: "stretch",
    flexDirection: "row",
    justifyContent: "flex-end",
  },
  error: {
    fontSize: 13,
    marginTop: 4,
  },
});
