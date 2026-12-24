import { usePowerSync, useQuery } from "@powersync/react";
import { useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, TextInput } from "react-native";

import { deleteGroup, saveGroup, setGroupMembers } from "../../data/mutations";
import type { GroupRow, MemberRow } from "../../data/plan";
import { confirmDialog } from "../../data/session";
import { normalizeDecimal, validateGroup, type FieldError, type GroupInput } from "../../domain/validation";
import { useShortcuts } from "../../hooks/useShortcuts";
import { Button } from "../components/Button";
import { FormField } from "../components/FormField";
import { FormSheet } from "../components/FormSheet";
import { isHovered } from "../components/interaction";
import { SelectField } from "../components/SelectField";
import { SheetBox } from "../components/Sheet";
import type { ThemeColors } from "../theme";
import {
  formStyles,
  keyboardAppearance,
  useScreenSettings,
} from "./manage";

type AssetRow = { id: string; symbol: string; kind: string };

const PERCENT_MESSAGE = "Enter a percent from 0 to 100, for example 12.5";

type Props = {
  /** null opens an empty form. */
  id: string | null;
  onClose: () => void;
};

/** Loads the groups, the members and the assets, then shows the form for a new or an existing group. */
export function GroupForm({ id, onClose }: Props) {
  const { settings, theme } = useScreenSettings();
  const groups = useQuery<GroupRow>("SELECT id, name, target_pct, band_pct, buy_instrument_id, sort FROM portfolio_groups ORDER BY sort, name");
  const members = useQuery<MemberRow>("SELECT id, instrument_id, group_id FROM portfolio_group_members");
  const assets = useQuery<AssetRow>("SELECT id, symbol, kind FROM instruments WHERE kind <> 'fx' ORDER BY symbol");
  const existing = id ? groups.data.find((g) => g.id === id) : undefined;
  const loading = groups.isLoading || members.isLoading || assets.isLoading || !settings;

  // The group is gone (deleted on another device, or a stale link). Close instead of an empty screen.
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
    <GroupFormBody
      key={existing?.id ?? "new"}
      existing={existing}
      groups={groups.data}
      members={members.data}
      assets={assets.data}
      theme={theme}
      onClose={onClose}
    />
  );
}

function GroupFormBody({
  existing,
  groups,
  members,
  assets,
  theme,
  onClose,
}: {
  existing: GroupRow | undefined;
  groups: GroupRow[];
  members: MemberRow[];
  assets: AssetRow[];
  theme: ThemeColors;
  onClose: () => void;
}) {
  const db = usePowerSync();
  const [name, setName] = useState(existing?.name ?? "");
  const [target, setTarget] = useState(existing?.target_pct ?? "");
  const [band, setBand] = useState(existing?.band_pct ?? "5");
  const [buyId, setBuyId] = useState<string | null>(existing?.buy_instrument_id ?? null);
  const [checked, setChecked] = useState<ReadonlySet<string>>(
    () => new Set(existing ? members.filter((m) => m.group_id === existing.id).map((m) => m.instrument_id) : []),
  );
  const [touched, setTouched] = useState<ReadonlySet<string>>(new Set());
  const [serverErrors, setServerErrors] = useState<FieldError[]>([]);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const savingRef = useRef(false);

  const input: GroupInput = {
    ...(existing ? { id: existing.id } : {}),
    name,
    target_pct: normalizeDecimal(target),
    band_pct: normalizeDecimal(band),
    buy_instrument_id: buyId,
  };
  const errors = validateGroup(input);

  function touch(field: string) {
    setTouched((previous) => new Set(previous).add(field));
    setServerErrors((previous) => previous.filter((e) => e.field !== field));
  }

  function message(field: string): string | undefined {
    const error = serverErrors.find((e) => e.field === field) ?? (touched.has(field) ? errors.find((e) => e.field === field) : undefined);
    if (!error) return undefined;
    if (field === "name") return error.code === "too_long" ? "Use 60 characters or fewer" : "Enter a name";
    if (field === "buy_instrument_id") return "This asset is no longer on this device.";
    return PERCENT_MESSAGE;
  }

  function groupNameOf(instrumentId: string): string | null {
    const member = members.find((m) => m.instrument_id === instrumentId);
    if (!member || member.group_id === existing?.id) return null;
    return groups.find((g) => g.id === member.group_id)?.name ?? null;
  }

  function toggle(instrumentId: string) {
    setChecked((previous) => {
      const next = new Set(previous);
      if (next.has(instrumentId)) next.delete(instrumentId);
      else next.add(instrumentId);
      return next;
    });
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
      const result = await saveGroup(db, input);
      if (!result.ok) {
        setServerErrors(result.errors);
        return;
      }
      await setGroupMembers(
        db,
        result.id,
        assets.filter((a) => checked.has(a.id)).map((a) => a.id),
      );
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
    if (!(await confirmDialog("The rules of this group go too. You cannot undo this", "Delete group"))) return;
    await deleteGroup(db, existing.id);
    onClose();
  }

  useShortcuts(sheetOpen ? {} : { save: () => void save(), cancel: onClose });

  const keyboard = keyboardAppearance(theme);
  const inputStyle = [formStyles.input, { color: theme.ink }];

  function percentInput(label: string, text: string, onChange: (next: string) => void) {
    return (
      <TextInput
        accessibilityLabel={label}
        allowFontScaling
        inputMode="decimal"
        keyboardType="decimal-pad"
        keyboardAppearance={keyboard}
        placeholder="0"
        placeholderTextColor={theme.accent}
        value={text}
        onChangeText={onChange}
        style={inputStyle}
      />
    );
  }

  return (
    <FormSheet
      title={existing ? "Edit group" : "New group"}
      onClose={onClose}
      onSave={() => void save()}
      canSave={!saving}
      saveTestID="group-save"
      error={failed ? "Could not save. Try again." : null}
      actions={existing ? <Button testID="group-delete" label="Delete" variant="dangerText" onPress={() => void remove()} theme={theme} /> : null}
      theme={theme}
    >
      <SheetBox theme={theme}>
        <FormField label="Name" icon="text" error={message("name")} theme={theme}>
          <TextInput
            accessibilityLabel="Name"
            allowFontScaling
            keyboardAppearance={keyboard}
            placeholder="For example Core"
            placeholderTextColor={theme.accent}
            value={name}
            onChangeText={(text) => {
              setName(text);
              touch("name");
            }}
            style={inputStyle}
          />
        </FormField>

        <FormField label="Target %" icon="flag" error={message("target_pct")} theme={theme}>
          {percentInput("Target %", target, (text) => {
            setTarget(text);
            touch("target_pct");
          })}
        </FormField>

        <FormField label="Band %" icon="percent" error={message("band_pct")} theme={theme}>
          {percentInput("Band %", band, (text) => {
            setBand(text);
            touch("band_pct");
          })}
        </FormField>

        <FormField label="Buy asset" icon="chart" error={message("buy_instrument_id")} theme={theme}>
          <SelectField
            label="Buy asset"
            testID="group-buy"
            optionTestIDPrefix="group-buy-option-"
            placeholder="Largest member"
            options={assets.map((a) => ({ id: a.id, name: a.symbol }))}
            value={buyId}
            onChange={(next) => {
              setBuyId(next);
              touch("buy_instrument_id");
            }}
            onOpenChange={setSheetOpen}
            theme={theme}
          />
        </FormField>

      </SheetBox>
      <SheetBox title="Assets in this group" theme={theme}>
        {assets.map((asset) => {
          const other = groupNameOf(asset.id);
          const on = checked.has(asset.id);
          return (
            <Pressable
              key={asset.id}
              testID={`group-member-${asset.id}`}
              accessibilityRole="checkbox"
              accessibilityLabel={other ? `${asset.symbol}, in ${other}` : asset.symbol}
              accessibilityState={{ checked: on }}
              onPress={() => toggle(asset.id)}
              style={(state) => [
                styles.member,
                { backgroundColor: isHovered(state) || state.pressed ? theme.fill : "transparent", borderBottomColor: theme.line },
              ]}
            >
              <Text allowFontScaling style={[styles.box, { color: theme.accent }]}>
                {on ? "☑" : "☐"}
              </Text>
              <Text allowFontScaling style={[styles.memberText, { color: theme.ink }]}>
                {asset.symbol}
              </Text>
              {other ? (
                <Text allowFontScaling style={[styles.other, { color: theme.accent }]}>
                  {`In ${other}`}
                </Text>
              ) : null}
            </Pressable>
          );
        })}

      </SheetBox>
    </FormSheet>
  );
}

const styles = StyleSheet.create({
  member: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minHeight: 44,
    paddingHorizontal: 14,
    borderBottomWidth: 1,
  },
  box: {
    fontSize: 20,
  },
  memberText: {
    flex: 1,
    fontSize: 15,
  },
  other: {
    fontSize: 13,
  },
});
