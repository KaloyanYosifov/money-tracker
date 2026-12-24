import { useContext, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";

import { usePlan, type GroupRow, type RuleRow } from "../../data/plan";
import type { PortfolioHolding } from "../../data/portfolio";
import { fromFixed, toFixed } from "../../domain/decimal";
import type { PlanBreach, PlanInput, PlanOutput, RuleKind } from "../../domain/plan";
import { normalizeDecimal } from "../../domain/validation";
import { Badge, type BadgeTone } from "../components/Badge";
import { isHovered } from "../components/interaction";
import { useBottomInset } from "../nav/bottomInset";
import type { ThemeColors } from "../theme";
import { keyboardAppearance, useScreenSettings } from "./manage";
import { formatApp, quantityText } from "./Portfolio";

/** The rule kinds in the order of the pickers, with a plain-language name for each. */
export const RULE_KINDS: readonly { value: RuleKind; label: string }[] = [
  { value: "max_position_pct", label: "Max share of one position" },
  { value: "max_group_pct", label: "Max share of one group" },
  { value: "max_trade_pct", label: "Max size of one trade" },
  { value: "stop_loss_pct", label: "Stop loss on a position" },
];

/** A percent as stored, without trailing zeros, for example "12.5%". */
export function pctText(value: bigint): string {
  return `${fromFixed(value)}%`;
}

/** A computed percent with 2 decimals, for example "14.20%" or "+1.54%". */
export function pct2Text(value: bigint, signed = false): string {
  const text = Number(fromFixed(value)).toFixed(2);
  return `${signed && value > 0n ? "+" : ""}${text}%`;
}

/** The rule in one line, for example "Max 10% per position". */
export function ruleText(kind: RuleKind, threshold: bigint, groupName?: string): string {
  const limit = pctText(threshold);
  switch (kind) {
    case "max_position_pct":
      return groupName ? `Max ${limit} per position in ${groupName}` : `Max ${limit} per position`;
    case "max_group_pct":
      return `Max ${limit} in ${groupName ?? "a group"}`;
    case "max_trade_pct":
      return `Max ${limit} per trade`;
    case "stop_loss_pct":
      return groupName ? `Stop loss at -${limit} in ${groupName}` : `Stop loss at -${limit}`;
  }
}

/** The typed amount as a fixed value, or null when it is empty, not a number or not above 0. */
export function amountOf(text: string): bigint | null {
  const value = toFixed(normalizeDecimal(text));
  return value !== null && value > 0n ? value : null;
}

/** The name of the subject of a breach: a symbol, a group name or "This trade". */
export function subjectName(breach: PlanBreach, input: PlanInput, symbols: Map<string, string>): string {
  if (breach.subject === "trade") return "This trade";
  if (breach.kind === "max_group_pct") return input.groups.find((g) => g.id === breach.subject)?.name ?? "?";
  return symbols.get(breach.subject) ?? "?";
}

type Props = {
  locale?: string;
  onBack: () => void;
  onAddGroup: () => void;
  onOpenGroup: (id: string) => void;
  onAddRule: () => void;
  onOpenRule: (id: string) => void;
  onCheckTrade: () => void;
};

/** The plan: groups with their drift, the rebalance orders and the rules. */
export function PlanScreen({ locale, onBack, onAddGroup, onOpenGroup, onAddRule, onOpenRule, onCheckTrade }: Props) {
  const { settings, theme } = useScreenSettings();
  const [cash, setCash] = useState("");
  const cashAmount = amountOf(cash);
  const { plan, input, portfolio, groups, rules } = usePlan(cashAmount === null ? null : { kind: "cash", amount_app: cashAmount });
  const bottomInset = useBottomInset();
  const top = useContext(SafeAreaInsetsContext)?.top ?? 0;
  const currency = settings?.currency_code ?? "EUR";

  const header = (
    <View style={[styles.header, { borderBottomColor: theme.line, paddingTop: top }]}>
      <HeaderButton label="Back" text="‹ Portfolio" onPress={onBack} theme={theme} />
      <Text allowFontScaling accessibilityRole="header" style={[styles.title, { color: theme.ink }]}>
        Plan
      </Text>
      <HeaderButton label="Check a trade" text="Check a trade" onPress={onCheckTrade} theme={theme} />
    </View>
  );

  if (!plan || !input || !portfolio || "error" in plan) {
    return <View style={[styles.screen, { backgroundColor: theme.paper }]}>{header}</View>;
  }

  const symbols = new Map(portfolio.holdings.map((h) => [h.instrumentId, h.symbol]));

  return (
    <View style={[styles.screen, { backgroundColor: theme.paper }]}>
      {header}
      <ScrollView contentContainerStyle={{ paddingBottom: 24 + bottomInset }}>
        <Section title="Groups" theme={theme} />
        <GroupRows plan={plan} groups={groups} theme={theme} onOpenGroup={onOpenGroup} />
        <AddButton label="Add group" onPress={onAddGroup} theme={theme} />

        <Section title="Orders" theme={theme} />
        <View style={[styles.row, { backgroundColor: theme.row, borderBottomColor: theme.line }]}>
          <Text allowFontScaling style={[styles.rowSub, styles.cashLabel, { color: theme.accent }]}>
            {`Invest an amount (${currency})`}
          </Text>
          <TextInput
            accessibilityLabel="Invest an amount"
            allowFontScaling
            inputMode="decimal"
            keyboardType="decimal-pad"
            keyboardAppearance={keyboardAppearance(theme)}
            placeholder="0.00"
            placeholderTextColor={theme.accent}
            value={cash}
            onChangeText={setCash}
            style={[styles.cashInput, { color: theme.ink }]}
          />
        </View>
        <OrderRows plan={plan} input={input} portfolioHoldings={portfolio.holdings} currency={currency} locale={locale} theme={theme} />

        <Section title="Rules" theme={theme} />
        {rules.map((rule) => (
          <RuleLine
            key={rule.id}
            rule={rule}
            groups={groups}
            breaches={plan.breaches.filter((b) => b.rule_id === rule.id)}
            subject={(b) => subjectName(b, input, symbols)}
            theme={theme}
            onPress={() => onOpenRule(rule.id)}
          />
        ))}
        <AddButton label="Add rule" onPress={onAddRule} theme={theme} />
      </ScrollView>
    </View>
  );
}

/** The groups with their weight and drift. The trade check reuses them. */
export function GroupRows({
  plan,
  groups,
  theme,
  onOpenGroup,
}: {
  plan: PlanOutput;
  groups: GroupRow[];
  theme: ThemeColors;
  onOpenGroup?: (id: string) => void;
}) {
  return (
    <>
      {plan.groups.map((row) => {
        const name = row.group_id === null ? "Ungrouped" : (groups.find((g) => g.id === row.group_id)?.name ?? "?");
        const weight = row.weight_pct === null ? "–" : pct2Text(row.weight_pct);
        const sub =
          row.group_id === null || row.target_pct === null
            ? `Weight ${weight}`
            : `Weight ${weight} · Target ${pctText(row.target_pct)} · Drift ${row.drift_pct === null ? "–" : pct2Text(row.drift_pct, true)}`;
        const key = row.group_id ?? "ungrouped";
        return (
          <Row
            key={key}
            testID={`plan-group-${key}`}
            title={name}
            sub={sub}
            badge={row.outside_band ? "Outside band" : undefined}
            theme={theme}
            onPress={row.group_id !== null && onOpenGroup ? () => onOpenGroup(row.group_id as string) : undefined}
          />
        );
      })}
    </>
  );
}

function OrderRows({
  plan,
  input,
  portfolioHoldings,
  currency,
  locale,
  theme,
}: {
  plan: PlanOutput;
  input: PlanInput;
  portfolioHoldings: PortfolioHolding[];
  currency: string;
  locale?: string;
  theme: ThemeColors;
}) {
  if (input.groups.length === 0) return <Note text="Add a group to see orders." theme={theme} />;
  if (!plan.targets_ok) {
    const sum = input.groups.reduce((total, g) => total + g.target_pct, 0n);
    return <Note text={`Targets add up to ${pctText(sum)}. Set them to 100% to see orders.`} theme={theme} />;
  }
  if (plan.orders.length === 0) return <Note text="No orders. Each group is inside its band." theme={theme} />;
  return (
    <>
      {plan.orders.map((order) => {
        const holding = portfolioHoldings.find((h) => h.instrumentId === order.instrument_id);
        const symbol = holding?.symbol ?? "?";
        return (
          <Row
            key={`${order.side}-${order.instrument_id}`}
            testID={`plan-order-${order.instrument_id}`}
            title={`${order.side === "buy" ? "Buy" : "Sell"} ${symbol}`}
            sub={quantityText({ quantity: order.quantity, kind: holding?.kind ?? "stock", symbol })}
            end={formatApp(order.amount_app, currency, locale)}
            theme={theme}
          />
        );
      })}
    </>
  );
}

function RuleLine({
  rule,
  groups,
  breaches,
  subject,
  theme,
  onPress,
}: {
  rule: RuleRow;
  groups: GroupRow[];
  breaches: PlanBreach[];
  subject: (breach: PlanBreach) => string;
  theme: ThemeColors;
  onPress: () => void;
}) {
  const groupName = rule.group_id ? groups.find((g) => g.id === rule.group_id)?.name : undefined;
  const [status, tone]: [string, BadgeTone] = !rule.enabled ? ["Off", "neutral"] : breaches.length > 0 ? ["Broken", "danger"] : ["OK", "success"];
  return (
    <Pressable
      testID={`plan-rule-${rule.id}`}
      accessibilityRole="button"
      onPress={onPress}
      style={(state) => [
        styles.row,
        { backgroundColor: state.pressed ? theme.line : isHovered(state) ? theme.hover : theme.row, borderBottomColor: theme.line },
      ]}
    >
      <View style={styles.rowMain}>
        <Text allowFontScaling style={[styles.rowTitle, { color: theme.ink }]}>
          {ruleText(rule.kind, toFixed(rule.threshold_pct) ?? 0n, groupName)}
        </Text>
        {breaches.map((b) => (
          <Text key={b.subject} allowFontScaling style={[styles.rowSub, { color: theme.listRed }]}>
            {`${subject(b)} ${pct2Text(b.value_pct)}`}
          </Text>
        ))}
      </View>
      <Badge label={status} tone={tone} theme={theme} />
    </Pressable>
  );
}

function Row({
  testID,
  title,
  sub,
  end,
  badge,
  theme,
  onPress,
}: {
  testID: string;
  title: string;
  sub: string;
  end?: string;
  /** A warning at the end of the row. */
  badge?: string;
  theme: ThemeColors;
  onPress?: () => void;
}) {
  return (
    <Pressable
      testID={testID}
      accessibilityRole={onPress ? "button" : undefined}
      disabled={!onPress}
      onPress={onPress}
      style={(state) => [
        styles.row,
        {
          backgroundColor: state.pressed ? theme.line : onPress && isHovered(state) ? theme.hover : theme.row,
          borderBottomColor: theme.line,
        },
      ]}
    >
      <View style={styles.rowMain}>
        <Text allowFontScaling style={[styles.rowTitle, { color: theme.ink }]}>
          {title}
        </Text>
        <Text allowFontScaling style={[styles.rowSub, { color: theme.accent }]}>
          {sub}
        </Text>
      </View>
      {end ? (
        <Text allowFontScaling style={[styles.rowAmount, { color: theme.ink }]}>
          {end}
        </Text>
      ) : null}
      {badge ? <Badge label={badge} tone="warning" theme={theme} /> : null}
    </Pressable>
  );
}

function Section({ title, theme }: { title: string; theme: ThemeColors }) {
  return (
    <Text allowFontScaling accessibilityRole="header" style={[styles.section, { color: theme.accent, borderBottomColor: theme.line }]}>
      {title}
    </Text>
  );
}

function Note({ text, theme }: { text: string; theme: ThemeColors }) {
  return (
    <Text allowFontScaling style={[styles.note, { color: theme.accent }]}>
      {text}
    </Text>
  );
}

function AddButton({ label, onPress, theme }: { label: string; onPress: () => void; theme: ThemeColors }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={(state) => [styles.addButton, (isHovered(state) || state.pressed) && { backgroundColor: theme.hover }]}
    >
      <Text allowFontScaling style={[styles.addText, { color: theme.accent }]}>
        {`+ ${label}`}
      </Text>
    </Pressable>
  );
}

function HeaderButton({ label, text, onPress, theme }: { label: string; text: string; onPress: () => void; theme: ThemeColors }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      hitSlop={8}
      style={(state) => [styles.headerButton, (isHovered(state) || state.pressed) && { backgroundColor: theme.hover }]}
    >
      <Text allowFontScaling style={[styles.headerText, { color: theme.ink }]}>
        {text}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    minHeight: 58,
    paddingHorizontal: 8,
    borderBottomWidth: 1,
  },
  headerButton: {
    minWidth: 44,
    minHeight: 44,
    justifyContent: "center",
    paddingHorizontal: 8,
    borderRadius: 6,
  },
  headerText: {
    fontSize: 17,
  },
  title: {
    fontSize: 17,
    fontWeight: "600",
  },
  section: {
    fontSize: 13,
    fontWeight: "600",
    letterSpacing: 1,
    textTransform: "uppercase",
    paddingHorizontal: 14,
    paddingTop: 16,
    paddingBottom: 6,
    borderBottomWidth: 1,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 50,
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderBottomWidth: 1,
    gap: 12,
  },
  rowMain: {
    flex: 1,
  },
  rowTitle: {
    fontSize: 17,
  },
  rowSub: {
    fontSize: 12,
    marginTop: 2,
  },
  rowAmount: {
    fontSize: 15,
  },
  note: {
    fontSize: 14,
    lineHeight: 20,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  cashLabel: {
    flex: 1,
    fontSize: 14,
  },
  cashInput: {
    flex: 1,
    fontSize: 16,
    minHeight: 32,
    textAlign: "right",
  },
  addButton: {
    minHeight: 44,
    justifyContent: "center",
    paddingHorizontal: 14,
  },
  addText: {
    fontSize: 15,
    fontWeight: "500",
  },
});
