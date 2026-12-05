import { usePowerSync, useQuery } from "@powersync/react";
import { useEffect, useRef, useState } from "react";
import { ScrollView, Text, TextInput, View } from "react-native";

import { deleteRule, saveRule } from "../../data/mutations";
import type { GroupRow, RuleRow } from "../../data/plan";
import { confirmDialog } from "../../data/session";
import type { RuleKind } from "../../domain/plan";
import { normalizeDecimal, validateRule, type FieldError, type RuleInput } from "../../domain/validation";
import { useShortcuts } from "../../hooks/useShortcuts";
import { SelectField } from "../components/SelectField";
import { ThemedSwitch } from "../components/ThemedSwitch";
import { useBottomInset } from "../nav/bottomInset";
import type { ThemeColors } from "../theme";
import {
  defaultPlatform,
  FormAction,
  FormField,
  FormHeader,
  formStyles,
  keyboardAppearance,
  useScreenSettings,
  type ScreenPlatform,
} from "./manage";
import { RULE_KINDS } from "./Plan";

/** The id of the "Whole portfolio" option. It saves as a null group. */
const WHOLE = "";

type Props = {
  /** null opens an empty form. */
  id: string | null;
  platform?: ScreenPlatform;
  onClose: () => void;
};

/** Loads the rules and the groups, then shows the form for a new or an existing rule. */
export function RuleForm({ id, platform, onClose }: Props) {
  const { settings, theme } = useScreenSettings();
  const groups = useQuery<GroupRow>("SELECT id, name, target_pct, band_pct, buy_instrument_id, sort FROM portfolio_groups ORDER BY sort, name");
  const rules = useQuery<RuleRow>("SELECT id, kind, group_id, threshold_pct, enabled FROM portfolio_rules");
  const existing = id ? rules.data.find((r) => r.id === id) : undefined;
  const loading = groups.isLoading || rules.isLoading || !settings;

  // The rule is gone (deleted on another device, or a stale link). Close instead of an empty screen.
  const gone = !loading && id !== null && !existing;
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });
  useEffect(() => {
    if (gone) close.current();
  }, [gone]);

  if (loading || (id && !existing)) return null;

  return (
    <RuleFormBody
      key={existing?.id ?? "new"}
      existing={existing}
      groups={groups.data}
      platform={platform ?? defaultPlatform()}
      theme={theme}
      onClose={onClose}
    />
  );
}

function RuleFormBody({
  existing,
  groups,
  platform,
  theme,
  onClose,
}: {
  existing: RuleRow | undefined;
  groups: GroupRow[];
  platform: ScreenPlatform;
  theme: ThemeColors;
  onClose: () => void;
}) {
  const db = usePowerSync();
  const bottomInset = useBottomInset();
  const [kind, setKind] = useState<RuleKind>(existing?.kind ?? "max_position_pct");
  const [groupId, setGroupId] = useState(existing?.group_id ?? WHOLE);
  const [threshold, setThreshold] = useState(existing?.threshold_pct ?? "");
  const [enabled, setEnabled] = useState(existing ? Boolean(existing.enabled) : true);
  const [touched, setTouched] = useState<ReadonlySet<string>>(new Set());
  const [serverErrors, setServerErrors] = useState<FieldError[]>([]);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const savingRef = useRef(false);

  // A trade limit applies to the whole trade, so it has no group.
  const hasGroup = kind !== "max_trade_pct";
  const input: RuleInput = {
    ...(existing ? { id: existing.id } : {}),
    kind,
    group_id: hasGroup && groupId !== WHOLE ? groupId : null,
    threshold_pct: normalizeDecimal(threshold),
    enabled,
  };
  const errors = validateRule(input);

  function touch(field: string) {
    setTouched((previous) => new Set(previous).add(field));
    setServerErrors((previous) => previous.filter((e) => e.field !== field));
  }

  function message(field: string): string | undefined {
    const error = serverErrors.find((e) => e.field === field) ?? (touched.has(field) ? errors.find((e) => e.field === field) : undefined);
    if (!error) return undefined;
    if (field === "group_id") return error.code === "invalid_reference" ? "This group no longer exists." : "Pick a group";
    if (field === "threshold_pct") return "Enter a percent above 0 and up to 100";
    return "Not valid";
  }

  async function save() {
    if (savingRef.current) return;
    if (errors.length > 0) {
      setTouched((previous) => new Set([...previous, ...errors.map((e) => e.field)]));
      return;
    }
    savingRef.current = true;
    setSaving(true);
    setFailed(false);
    try {
      const result = await saveRule(db, input);
      if (!result.ok) {
        setServerErrors(result.errors);
        return;
      }
      onClose();
    } catch {
      setFailed(true);
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  async function remove() {
    if (!existing) return;
    if (!(await confirmDialog("Delete this rule", "Delete"))) return;
    await deleteRule(db, existing.id);
    onClose();
  }

  useShortcuts(sheetOpen ? {} : { save: () => void save(), cancel: onClose });

  const groupOptions = groups.map((g) => ({ id: g.id, name: g.name }));
  const options = kind === "max_group_pct" ? groupOptions : [{ id: WHOLE, name: "Whole portfolio" }, ...groupOptions];

  return (
    <View style={[formStyles.screen, { backgroundColor: theme.paper }]}>
      <FormHeader
        title={existing ? "Edit rule" : "New rule"}
        platform={platform}
        canSave={!saving}
        onCancel={onClose}
        onSave={() => void save()}
        saveTestID="rule-save"
        theme={theme}
      />
      <ScrollView
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        automaticallyAdjustKeyboardInsets
        contentContainerStyle={[formStyles.content, { paddingBottom: formStyles.content.paddingBottom + bottomInset }]}
      >
        {failed ? (
          <Text allowFontScaling accessibilityRole="alert" style={[formStyles.error, { color: theme.listRed }]}>
            Could not save. Try again.
          </Text>
        ) : null}

        <FormField label="Rule" theme={theme}>
          <SelectField
            label="Rule"
            testID="rule-kind"
            optionTestIDPrefix="rule-kind-option-"
            options={RULE_KINDS.map((k) => ({ id: k.value, name: k.label }))}
            value={kind}
            onChange={(next) => setKind(next as RuleKind)}
            onOpenChange={setSheetOpen}
            theme={theme}
          />
        </FormField>

        {hasGroup ? (
          <FormField label="Group" error={message("group_id")} theme={theme}>
            <SelectField
              label="Group"
              testID="rule-group"
              optionTestIDPrefix="rule-group-option-"
              placeholder="Select a group"
              options={options}
              value={groupId}
              onChange={(next) => {
                setGroupId(next);
                touch("group_id");
              }}
              onOpenChange={setSheetOpen}
              theme={theme}
            />
          </FormField>
        ) : null}

        <FormField label="Limit %" error={message("threshold_pct")} theme={theme}>
          <TextInput
            accessibilityLabel="Limit %"
            allowFontScaling
            inputMode="decimal"
            keyboardType="decimal-pad"
            keyboardAppearance={keyboardAppearance(theme)}
            placeholder="10"
            placeholderTextColor={theme.accent}
            value={threshold}
            onChangeText={(text) => {
              setThreshold(text);
              touch("threshold_pct");
            }}
            style={[formStyles.input, { color: theme.ink }]}
          />
        </FormField>

        <FormField label="On" theme={theme}>
          <ThemedSwitch accessibilityLabel="On" value={enabled} onValueChange={setEnabled} theme={theme} />
        </FormField>

        {existing ? <FormAction testID="rule-delete" label="Delete" onPress={() => void remove()} color={theme.listRed} /> : null}
      </ScrollView>
    </View>
  );
}
