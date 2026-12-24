import { useQuery } from "@powersync/react";
import { useState } from "react";
import { StyleSheet, Text, TextInput, View } from "react-native";

import { usePlan } from "../../data/plan";
import { buildPlan, checkTrade, worseBreaches, type PlanBreach, type PlanInput, type Side } from "../../domain/plan";
import { useShortcuts } from "../../hooks/useShortcuts";
import { FormField } from "../components/FormField";
import { FormSheet } from "../components/FormSheet";
import { SegmentedControl } from "../components/SegmentedControl";
import { SelectField } from "../components/SelectField";
import { SheetBox } from "../components/Sheet";
import { FormNote, formStyles, keyboardAppearance, useScreenSettings } from "./manage";
import { amountOf, GroupRows, pct2Text, ruleText } from "./Plan";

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
    if (!trade || !plan || !input) return <FormNote text="Pick an asset and enter an amount." theme={theme} />;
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
        {bandGroup && verdict(`${bandGroup.name} moves further outside its band.`, theme.warning)}
        {reason === "ok" && verdict("This trade obeys your rules.", theme.listGreen)}
        <SheetBox title="Groups after the trade" theme={theme}>
          <GroupRows plan={plan} groups={groups} theme={theme} />
        </SheetBox>
      </>
    );
  }

  return (
    <FormSheet title="Check a trade" onClose={onClose} theme={theme}>
      <View style={formStyles.typeBar}>
        <SegmentedControl options={SIDES} value={side} onChange={setSide} theme={theme} />
      </View>
      <SheetBox theme={theme}>
        <FormField label="Asset" icon="chart" theme={theme}>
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
        <FormField label={`Amount (${currency})`} icon="amount" theme={theme}>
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
      </SheetBox>
      {result()}
    </FormSheet>
  );
}

const styles = StyleSheet.create({
  verdict: {
    fontSize: 15,
    lineHeight: 21,
    paddingHorizontal: 24,
    paddingBottom: 12,
  },
});
