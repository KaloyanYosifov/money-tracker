import { useQuery } from "@powersync/react";
import { useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";

import { usePlan } from "../../data/plan";
import { buildPlan, checkTrade, worseBreaches, type PlanBreach, type PlanInput, type Side } from "../../domain/plan";
import { useShortcuts } from "../../hooks/useShortcuts";
import { isHovered } from "../components/interaction";
import { SegmentedControl } from "../components/SegmentedControl";
import { SelectField } from "../components/SelectField";
import { useBottomInset } from "../nav/bottomInset";
import { FormField, formStyles, keyboardAppearance, useScreenSettings } from "./manage";
import { amountOf, GroupRows, Note, pct2Text, ruleText, Section } from "./Plan";

const SIDES: readonly { value: Side; label: string }[] = [
  { value: "buy", label: "Buy" },
  { value: "sell", label: "Sell" },
];

type Props = {
  locale?: string;
  onClose: () => void;
};

/** One breach in a sentence, for example "Max 10% per position: AAA becomes 14.20%". */
function breachText(breach: PlanBreach, input: PlanInput, symbols: Map<string, string>): string {
  const rule = input.rules.find((r) => r.id === breach.rule_id);
  const groupName = rule?.group_id ? input.groups.find((g) => g.id === rule.group_id)?.name : undefined;
  const label = ruleText(breach.kind, breach.threshold_pct, groupName);
  if (breach.subject === "trade") return `${label}: this trade is ${pct2Text(breach.value_pct)} of the portfolio`;
  const subject =
    breach.kind === "max_group_pct"
      ? (input.groups.find((g) => g.id === breach.subject)?.name ?? "?")
      : (symbols.get(breach.subject) ?? "?");
  return `${label}: ${subject} becomes ${pct2Text(breach.value_pct)}`;
}

/** Shows what a trade does to the group weights and the rules. It saves nothing. */
export function TradeCheck({ onClose }: Props) {
  const { settings, theme } = useScreenSettings();
  const instruments = useQuery<{ id: string; symbol: string }>("SELECT id, symbol FROM instruments");
  const [assetId, setAssetId] = useState<string | null>(null);
  const [side, setSide] = useState<Side>("buy");
  const [amount, setAmount] = useState("");
  const [sheetOpen, setSheetOpen] = useState(false);
  const bottomInset = useBottomInset();
  const currency = settings?.currency_code ?? "EUR";

  const amountApp = amountOf(amount);
  const trade = assetId !== null && amountApp !== null ? { kind: "trade" as const, instrument_id: assetId, side, amount_app: amountApp } : null;
  const { plan, input, groups } = usePlan(trade);

  useShortcuts(sheetOpen ? {} : { cancel: onClose });

  const symbols = new Map(instruments.data.map((i) => [i.id, i.symbol]));
  const assetIds = input
    ? [...new Set([...input.holdings.map((h) => h.instrument_id), ...input.groups.flatMap((g) => (g.buy_instrument_id ? [g.buy_instrument_id] : []))])]
    : [];
  const options = assetIds
    .map((id) => ({ id, name: symbols.get(id) ?? "?" }))
    .sort((a, b) => a.name.localeCompare(b.name));

  function verdict(text: string, color: string, key?: string) {
    return (
      <Text key={key} allowFontScaling style={[styles.verdict, { color }]}>
        {text}
      </Text>
    );
  }

  function result() {
    if (!trade || !plan || !input) return <Note text="Pick an asset and enter an amount." theme={theme} />;
    const reason = checkTrade(input, { instrument_id: trade.instrument_id, side: trade.side, amount_app: trade.amount_app });
    if (reason === "unknown_value") return verdict("The price of this asset is unknown.", theme.listRed);
    if ("error" in plan) {
      return (
        <Text allowFontScaling accessibilityRole="alert" style={[styles.verdict, { color: theme.listRed }]}>
          You hold less than this.
        </Text>
      );
    }
    const before = buildPlan({ ...input, extra: null });
    const worse = "error" in before ? [] : worseBreaches(before, plan, trade.side);
    const bandGroup = reason.startsWith("band:") ? input.groups.find((g) => `band:${g.id}` === reason) : undefined;
    return (
      <>
        {worse.map((b) => verdict(breachText(b, input, symbols), theme.listRed, `${b.rule_id}-${b.subject}`))}
        {bandGroup && verdict(`${bandGroup.name} moves further outside its band.`, theme.listRed)}
        {reason === "ok" && verdict("This trade obeys your rules.", theme.listGreen)}
        <Section title="Groups after the trade" theme={theme} />
        <GroupRows plan={plan} groups={groups} theme={theme} />
      </>
    );
  }

  return (
    <View style={[formStyles.screen, { backgroundColor: theme.paper }]}>
      <View style={[styles.header, { backgroundColor: theme.paper, borderBottomColor: theme.line }]}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close"
          onPress={onClose}
          hitSlop={8}
          style={(state) => [styles.close, (isHovered(state) || state.pressed) && { backgroundColor: theme.hover }]}
        >
          <Text allowFontScaling style={[styles.closeText, { color: theme.ink }]}>
            ✕
          </Text>
        </Pressable>
        <Text allowFontScaling accessibilityRole="header" style={[styles.title, { color: theme.ink }]}>
          Check a trade
        </Text>
      </View>
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[formStyles.content, { paddingBottom: formStyles.content.paddingBottom + bottomInset }]}
      >
        <FormField label="Asset" theme={theme}>
          <SelectField
            label="Asset"
            testID="check-asset"
            optionTestIDPrefix="check-asset-option-"
            placeholder="Select an asset"
            options={options}
            value={assetId}
            onChange={setAssetId}
            onOpenChange={setSheetOpen}
            theme={theme}
          />
        </FormField>
        <View style={styles.side}>
          <SegmentedControl options={SIDES} value={side} onChange={setSide} theme={theme} />
        </View>
        <FormField label={`Amount (${currency})`} theme={theme}>
          <TextInput
            accessibilityLabel={`Amount (${currency})`}
            allowFontScaling
            inputMode="decimal"
            keyboardType="decimal-pad"
            keyboardAppearance={keyboardAppearance(theme)}
            placeholder="0.00"
            placeholderTextColor={theme.accent}
            value={amount}
            onChangeText={setAmount}
            style={[formStyles.input, { color: theme.ink }]}
          />
        </FormField>
        {result()}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    minHeight: 58,
    paddingHorizontal: 14,
    borderBottomWidth: 1,
  },
  close: {
    minWidth: 44,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 22,
  },
  closeText: {
    fontSize: 20,
  },
  title: {
    flex: 1,
    fontSize: 20,
  },
  side: {
    padding: 12,
  },
  verdict: {
    fontSize: 15,
    lineHeight: 21,
    paddingHorizontal: 14,
    paddingTop: 12,
  },
});
