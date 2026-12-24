import { usePowerSync, useQuery } from "@powersync/react";
import { useIsFocused } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import {
  Animated,
  FlatList,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  useColorScheme,
  useWindowDimensions,
  View,
  type GestureResponderEvent,
  type HostInstance,
  type KeyDownEvent,
  type LayoutChangeEvent,
  type TextInputInstance,
} from "react-native";
import Svg, { Path } from "react-native-svg";

import { UNDO_DELAY_MS, useUndo } from "../../data/UndoProvider";
import {
  useCarryOver,
  useShownPeriodTotals,
  useTransactionList,
  type TransactionListRow,
  type TransactionSort,
} from "../../data/queries";
import { formatAmount } from "../../domain/money";
import { recentMonths, today, type Period } from "../../domain/period";
import { downloadJson } from "../../export/downloadJson";
import { buildMonthExport, exportFileName } from "../../export/monthExport";
import type { Transaction, UserSettings } from "../../generated/schema";
import { useShortcuts } from "../../hooks/useShortcuts";
import { Banner } from "../components/Banner";
import { EmptyState } from "../components/EmptyState";
import { isHovered } from "../components/interaction";
import { PaperBar } from "../components/PaperBar";
import { Sheet, SheetBox } from "../components/Sheet";
import { TransactionRow } from "../components/TransactionRow";
import { UndoToast } from "../components/UndoToast";
import { useCloseWithOverlays } from "../overlays";
import { colors, PANEL_SHADOW, resolveTheme, type ThemeColors } from "../theme";

type Layout = "web" | "phone";

type Props = {
  period: Period;
  locale?: string;
  /** "web" shows search, Sort, Filter and Export in the paper bar. "phone" shows the bottom toolbar. */
  layout: Layout;
  initialAccountId?: string | null;
  initialCategoryId?: string | null;
  /** Opens the transaction form. */
  onOpen: (id: string) => void;
  /** Opens an empty expense form. */
  onAdd: () => void;
  /** Moves to the previous (-1) or the next (+1) period. */
  onShift: (step: number) => void;
};

export const SEARCH_DEBOUNCE_MS = 200;
const SWIPE_DISTANCE = 120;
const SWIPE_START = 10;

interface AccountOption {
  id: string;
  name: string;
}

interface MenuOption {
  value: string;
  label: string;
  selected: boolean;
}

type MenuKind = "account" | "export" | "filter" | "sort";

/** The window position of the button that opened a menu (web). */
interface MenuAnchor {
  x: number;
  y: number;
  width: number;
  height: number;
}

const TYPE_LABELS: Record<Transaction["type"], string> = { expense: "Expense", income: "Income", transfer: "Transfer" };
const EXPORT_MONTHS = 12;
const SORT_LABELS: Record<TransactionSort, string> = { date: "Date", name: "Name", amount: "Amount" };

function monthLabel(month: string, locale?: string): string {
  const [year, number] = month.split("-").map(Number);
  const format = new Intl.DateTimeFormat(locale, { month: "long", year: "numeric", timeZone: "UTC" });
  return format.format(new Date(Date.UTC(year, number - 1, 1)));
}

function OptionMenu({
  title,
  options,
  popover,
  anchor,
  onSelect,
  onClose,
  theme,
}: {
  title: string;
  options: MenuOption[];
  /** Web: a menu below the anchor. Otherwise the menu is a sheet. */
  popover: boolean;
  /** The button that the menu opens below. Null until it is measured. */
  anchor: MenuAnchor | null;
  onSelect: (value: string) => void;
  onClose: () => void;
  theme: ThemeColors;
}) {
  const window = useWindowDimensions();
  useCloseWithOverlays(true, onClose);
  // Below the button. A button in the right half aligns the right edges, so the menu stays in the window.
  const position = anchor
    ? {
        position: "absolute" as const,
        top: anchor.y + anchor.height + 4,
        ...(anchor.x + anchor.width / 2 > window.width / 2
          ? { right: Math.max(8, window.width - anchor.x - anchor.width) }
          : { left: Math.max(8, anchor.x) }),
      }
    : null;
  const rows = options.map((option) => (
    <Pressable
      key={option.value}
      accessibilityRole="menuitem"
      accessibilityLabel={option.label}
      accessibilityState={{ selected: option.selected }} aria-selected={option.selected}
      onPress={() => onSelect(option.value)}
      style={(state) => [
        styles.menuItem,
        { borderBottomColor: theme.line },
        (isHovered(state) || state.pressed) && { backgroundColor: theme.fill },
      ]}
    >
      <Text allowFontScaling style={[styles.menuText, { color: theme.ink }]}>
        {option.label}
      </Text>
      {option.selected ? <Text style={[styles.menuText, { color: theme.accent }]}>✓</Text> : null}
    </Pressable>
  ));

  if (!popover) {
    return (
      <Sheet visible title={title} onClose={onClose} theme={theme}>
        <SheetBox theme={theme}>{rows}</SheetBox>
      </Sheet>
    );
  }
  return (
    <Modal transparent visible animationType="fade" onRequestClose={onClose}>
      <Pressable accessibilityLabel="Close menu" style={styles.backdrop} onPress={onClose}>
        <View accessibilityRole="menu" style={[styles.menu, position ?? styles.menuWithoutPlace, { backgroundColor: theme.raised, borderColor: theme.line }]}>
          <View style={styles.menuRows}>{rows}</View>
        </View>
      </Pressable>
    </Modal>
  );
}

type RowProps = {
  row: TransactionListRow;
  layout: Layout;
  locale?: string;
  iconStyle: "filled" | "outline";
  showNote: boolean;
  theme: ThemeColors;
  onOpen: (id: string) => void;
  onDelete: (id: string) => void;
};

/**
 * A list row. Swipe left (phone) or the Delete key (web) deletes it. Carry Over rows only show.
 * While the finger moves, the row follows it and shows the red Delete area behind it.
 */
function ListItem({ row, layout, locale, iconStyle, showNote, theme, onOpen, onDelete }: RowProps) {
  const start = useRef<{ x: number; y: number } | null>(null);
  const [slide] = useState(() => new Animated.Value(0));
  const editable = row.kind === "transaction";
  const swipeable = editable && layout !== "web";

  const slideBack = () => Animated.spring(slide, { toValue: 0, useNativeDriver: false }).start();

  const offset = (event: GestureResponderEvent) => {
    if (!start.current) return null;
    return { dx: event.nativeEvent.pageX - start.current.x, dy: event.nativeEvent.pageY - start.current.y };
  };

  const deleteHandlers = !editable
    ? {}
    : layout === "web"
      ? {
          onKeyDown: (event: KeyDownEvent) => {
            const key = event.nativeEvent.key;
            if (key === "Delete" || key === "Backspace") onDelete(row.id);
          },
        }
      : {
          onTouchStart: (event: GestureResponderEvent) => {
            start.current = { x: event.nativeEvent.pageX, y: event.nativeEvent.pageY };
          },
          onMoveShouldSetResponder: (event: GestureResponderEvent) => {
            const move = offset(event);
            return move !== null && move.dx < -SWIPE_START && Math.abs(move.dx) > Math.abs(move.dy);
          },
          // The list must not take a running swipe for a scroll.
          onResponderTerminationRequest: () => false,
          onResponderMove: (event: GestureResponderEvent) => {
            const move = offset(event);
            if (move) slide.setValue(Math.min(0, move.dx));
          },
          onResponderRelease: (event: GestureResponderEvent) => {
            const move = offset(event);
            start.current = null;
            if (move && move.dx <= -SWIPE_DISTANCE && Math.abs(move.dx) > Math.abs(move.dy)) onDelete(row.id);
            else slideBack();
          },
          onResponderTerminate: () => {
            start.current = null;
            slideBack();
          },
        };

  return (
    <View testID={`row-${row.id}`} {...deleteHandlers}>
      {swipeable ? (
        <View testID="swipe-delete" style={[styles.swipeDelete, { backgroundColor: theme.listRed }]}>
          <Text allowFontScaling style={styles.swipeDeleteText}>
            Delete
          </Text>
        </View>
      ) : null}
      <Animated.View testID="row-slide" style={swipeable ? { transform: [{ translateX: slide }] } : undefined}>
        <TransactionRow
          row={row}
          iconStyle={iconStyle}
          locale={locale}
          showNote={showNote}
          theme={theme}
          onPress={editable ? () => onOpen(row.id) : undefined}
        />
      </Animated.View>
    </View>
  );
}

function ToolbarButton({ label, onPress, children }: { label: string; onPress: () => void; children: ReactNode }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} hitSlop={8} onPress={onPress}>
      {children}
    </Pressable>
  );
}

/** A paper bar menu button. With a value (an active filter) it shows the value in ink on a filled background. */
function BarButton({
  label,
  value = null,
  anchorRef,
  onPress,
  theme,
}: {
  label: string;
  value?: string | null;
  anchorRef?: RefObject<HostInstance | null>;
  onPress: () => void;
  theme: ThemeColors;
}) {
  return (
    <Pressable
      ref={anchorRef}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityValue={value ? { text: value } : undefined}
      onPress={onPress}
      style={(state) => [
        styles.barButton,
        value ? { backgroundColor: theme.carryOver } : null,
        (isHovered(state) || state.pressed) && { backgroundColor: theme.hover },
      ]}
    >
      <Text
        allowFontScaling
        numberOfLines={1}
        style={[styles.barAction, { color: value ? theme.ink : theme.accent }, value ? styles.barActionActive : null]}
      >
        {`${value ?? label} ▾`}
      </Text>
    </Pressable>
  );
}

function ToolbarIcon({ d, color, filled = false, size = 24 }: { d: string; color: string; filled?: boolean; size?: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Path
        d={d}
        fill={filled ? color : "none"}
        stroke={color}
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

/** The Transactions page: paper bar, totals bar and the list of the shared period. */
export function TransactionList({
  period,
  locale,
  layout,
  initialAccountId = null,
  initialCategoryId = null,
  onOpen,
  onAdd,
  onShift,
}: Props) {
  const scheme = useColorScheme();
  const { hiddenIds, pendingIds, requestDelete, undo } = useUndo();
  const db = usePowerSync();
  const { data: settingsRows } = useQuery<UserSettings>("SELECT * FROM user_settings LIMIT 1");
  const settings = settingsRows[0];
  const { data: accounts } = useQuery<AccountOption>(
    "SELECT id, name FROM accounts WHERE archived_at IS NULL ORDER BY sort_order, name COLLATE NOCASE, id",
  );

  const [accountId, setAccountId] = useState<string | null>(initialAccountId);
  const [categoryId, setCategoryId] = useState<string | null>(initialCategoryId);
  const [type, setType] = useState<Transaction["type"] | null>(null);
  const [sort, setSort] = useState<TransactionSort>("date");
  const [searchText, setSearchText] = useState("");
  const [search, setSearch] = useState("");
  const [menu, setMenu] = useState<MenuKind | null>(null);
  const [menuAnchor, setMenuAnchor] = useState<MenuAnchor | null>(null);
  const accountButton = useRef<HostInstance>(null);
  const sortButton = useRef<HostInstance>(null);
  const filterButton = useRef<HostInstance>(null);
  const exportButton = useRef<HostInstance>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [toastVisible, setToastVisible] = useState(false);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [toolbarHeight, setToolbarHeight] = useState(0);
  const searchInput = useRef<TextInputInstance>(null);

  const { data: categoryRows } = useQuery<{ name: string }>("SELECT name FROM categories WHERE id = ?", [categoryId]);
  const categoryName = categoryId ? (categoryRows[0]?.name ?? null) : null;

  useEffect(() => {
    const timer = setTimeout(() => setSearch(searchText), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [searchText]);

  useEffect(
    () => () => {
      if (toastTimer.current) clearTimeout(toastTimer.current);
    },
    [],
  );

  // False while a form covers the list, so / does not focus the search below it.
  const focused = useIsFocused();
  useShortcuts(layout === "web" && focused ? { focusSearch: () => searchInput.current?.focus() } : {});

  const filters = useMemo(() => ({ accountId, categoryId, type }), [accountId, categoryId, type]);
  const { data: rows, isLoading: rowsLoading } = useTransactionList(period, filters, sort, search);
  // The totals match the rows of the list: the same filters, and Carry Over only when the list shows it.
  // The totals leave out the pending deletes (Undo), as the rows and the Spending chalkboard do.
  const { data: totals, isLoading: totalsLoading } = useShownPeriodTotals(period, accountId, { categoryId, type, search });
  const { data: carryRows, isLoading: carryLoading } = useCarryOver(period.start, accountId === null ? null : [accountId]);

  const visibleRows = useMemo(
    () => (hiddenIds.size === 0 ? rows : rows.filter((row) => !hiddenIds.has(row.id))),
    [rows, hiddenIds],
  );

  const theme = colors[resolveTheme(settings?.theme ?? "system", scheme ?? "light")];
  const currency = settings?.currency_code ?? "EUR";
  const iconStyle = settings?.icon_style ?? "filled";
  const listHasCarryOver = categoryId === null && type === null && search.trim() === "";
  // Carry Over, positive or negative, belongs to the income side, as on the Spending chalkboard.
  const carryOver = settings?.carry_over && listHasCarryOver ? carryRows.reduce((sum, row) => sum + row.balance, 0) : 0;
  const income = (totals?.income ?? 0) + carryOver;
  const expense = totals?.expense ?? 0;
  // A new period or filter runs the queries again. Until they finish, the totals stay blank instead of 0.
  const totalsReady = !totalsLoading && !(settings?.carry_over && listHasCarryOver && carryLoading);

  const accountName = accounts.find((a) => a.id === accountId)?.name ?? "All Accounts";
  const title = categoryName ? `${accountName} · ${categoryName}` : accountName;
  // The phone has no Filter button that shows the type, so the title shows it.
  const phoneTitle = type ? `${title} · ${TYPE_LABELS[type]}` : title;
  // The Filter button shows the active filter, so the hidden rows and Carry Over have a reason.
  const activeFilter = [categoryName, type ? TYPE_LABELS[type] : null].filter(Boolean).join(" · ") || null;

  // Every new pending delete shows the toast: a swipe here, or Delete in the transaction form above the list.
  const hiddenCount = useRef(hiddenIds.size);
  useEffect(() => {
    if (hiddenIds.size > hiddenCount.current) {
      setToastVisible(true);
      if (toastTimer.current) clearTimeout(toastTimer.current);
      toastTimer.current = setTimeout(() => setToastVisible(false), UNDO_DELAY_MS);
    }
    hiddenCount.current = hiddenIds.size;
  }, [hiddenIds]);

  // A delete that already ran (the app went to the background, or the web page was hidden)
  // has nothing to undo, so the toast goes away with the last pending delete.
  const toastShown = toastVisible && pendingIds.size > 0;

  const deleteRow = useCallback((id: string) => requestDelete(id), [requestDelete]);

  const undoDelete = () => {
    undo();
    setToastVisible(false);
  };

  const menuOptions = (kind: MenuKind): MenuOption[] => {
    if (kind === "account") {
      return [
        { value: "", label: "All Accounts", selected: accountId === null },
        ...accounts.map((a) => ({ value: a.id, label: a.name, selected: a.id === accountId })),
      ];
    }
    if (kind === "export") {
      return recentMonths(today(), EXPORT_MONTHS).map((month) => ({ value: month, label: monthLabel(month, locale), selected: false }));
    }
    if (kind === "sort") {
      return (Object.keys(SORT_LABELS) as TransactionSort[]).map((value) => ({
        value,
        label: SORT_LABELS[value],
        selected: value === sort,
      }));
    }
    const options: MenuOption[] = [
      { value: "", label: "All types", selected: type === null },
      ...(Object.keys(TYPE_LABELS) as Transaction["type"][]).map((value) => ({
        value,
        label: TYPE_LABELS[value],
        selected: value === type,
      })),
    ];
    if (categoryId) options.push({ value: "category", label: "All categories", selected: false });
    return options;
  };

  const exportMonth = async (month: string) => {
    // The rows of a pending delete are still in the database, but the list hides them.
    if (pendingIds.size > 0) {
      setExportError("A delete is not finished. Try again in a few seconds.");
      return;
    }
    setExportError(null);
    try {
      downloadJson(exportFileName(month), await buildMonthExport(db, month, today()));
    } catch (error) {
      console.error("month export failed", error);
      setExportError("The export did not work. Try again.");
    }
  };

  const select = (kind: MenuKind, value: string) => {
    setMenu(null);
    if (kind === "account") setAccountId(value || null);
    else if (kind === "export") void exportMonth(value);
    else if (kind === "sort") setSort(value as TransactionSort);
    else if (value === "category") setCategoryId(null);
    else setType((value || null) as Transaction["type"] | null);
  };

  const menuTitles: Record<MenuKind, string> = { account: "Account", export: "Export month", filter: "Filter", sort: "Sort" };
  const web = layout === "web";

  // On the web the menu opens below its button. The phone shows a sheet.
  const openMenu = (kind: MenuKind, button: RefObject<HostInstance | null>) => {
    setMenuAnchor(null);
    setMenu(kind);
    button.current?.measureInWindow((x, y, width, height) => setMenuAnchor({ x, y, width, height }));
  };

  return (
    <View style={[styles.screen, { backgroundColor: theme.row }]}>
      <PaperBar theme={theme} style={web ? styles.webBar : undefined}>
        {web ? (
          <>
            <View style={styles.searchBox}>
              <View pointerEvents="none" style={styles.searchIcon}>
                <ToolbarIcon d="M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13Zm4.6-1.9L20 20" color={theme.accent} size={15} />
              </View>
              <TextInput
                ref={searchInput}
                value={searchText}
                onChangeText={setSearchText}
                placeholder="Search transactions ( / )"
                placeholderTextColor={theme.accent}
                accessibilityLabel="Search transactions"
                allowFontScaling
                style={[styles.search, { borderColor: theme.line, color: theme.ink, backgroundColor: theme.row }]}
              />
            </View>
            <Pressable
              ref={accountButton}
              accessibilityRole="button"
              accessibilityLabel="Choose account"
              accessibilityValue={{ text: title }}
              onPress={() => openMenu("account", accountButton)}
              style={(state) => [
                styles.accountChip,
                { borderColor: theme.line, backgroundColor: isHovered(state) || state.pressed ? theme.hover : theme.row },
              ]}
            >
              <Text allowFontScaling numberOfLines={1} style={[styles.chipText, { color: theme.ink }]}>
                <Text testID="paper-bar-title">{title}</Text>
                <Text style={{ color: theme.accent }}> ▾</Text>
              </Text>
            </Pressable>
            <View style={styles.barActions}>
              <BarButton label="Sort" anchorRef={sortButton} onPress={() => openMenu("sort", sortButton)} theme={theme} />
              <BarButton
                label="Filter"
                value={activeFilter}
                anchorRef={filterButton}
                onPress={() => openMenu("filter", filterButton)}
                theme={theme}
              />
              <BarButton label="Export" anchorRef={exportButton} onPress={() => openMenu("export", exportButton)} theme={theme} />
            </View>
          </>
        ) : (
          <Text testID="paper-bar-title" allowFontScaling style={[styles.barText, { color: theme.accent }]}>
            {phoneTitle}
          </Text>
        )}
      </PaperBar>

      {exportError ? <Banner testID="export-failed" title="Export failed" text={exportError} theme={theme} /> : null}

      <View style={[styles.totals, { borderBottomColor: theme.line }]}>
        <Text
          testID="income-total"
          allowFontScaling
          style={[styles.total, { color: theme.listGreen, backgroundColor: `${theme.listGreen}26` }]}
        >
          {totalsReady ? formatAmount(income, currency, locale) : " "}
        </Text>
        <Text
          testID="expense-total"
          allowFontScaling
          style={[styles.total, { color: theme.listRed, backgroundColor: `${theme.listRed}1f`, borderLeftColor: theme.line }, styles.totalRight]}
        >
          {totalsReady ? formatAmount(expense, currency, locale) : " "}
        </Text>
      </View>

      <FlatList
        testID="transaction-list"
        style={styles.list}
        data={visibleRows}
        keyExtractor={(row) => row.id}
        initialNumToRender={20}
        ListEmptyComponent={
          rowsLoading ? undefined : (
            <EmptyState
              title="No transactions in this period"
              text={listHasCarryOver && accountId === null ? "Add an expense or an income to start." : "Change the filter or the search to see more."}
              actionLabel={listHasCarryOver && accountId === null ? "+ Expense" : undefined}
              onAction={onAdd}
              theme={theme}
            />
          )
        }
        renderItem={({ item }) => (
          <ListItem
            row={item}
            layout={layout}
            locale={locale}
            iconStyle={iconStyle}
            showNote={Boolean(settings?.show_note)}
            theme={theme}
            onOpen={onOpen}
            onDelete={deleteRow}
          />
        )}
      />

      {web ? null : (
        <View
          testID="toolbar"
          onLayout={(event: LayoutChangeEvent) => setToolbarHeight(event.nativeEvent.layout.height)}
          style={[styles.toolbar, { borderTopColor: theme.line, backgroundColor: theme.paper }]}
        >
          <View style={styles.toolbarGroup}>
            <ToolbarButton label="Previous period" onPress={() => onShift(-1)}>
              <ToolbarIcon d="M15 5 8 12l7 7" color={theme.accent} />
            </ToolbarButton>
            <ToolbarButton label="Next period" onPress={() => onShift(1)}>
              <ToolbarIcon d="m9 5 7 7-7 7" color={theme.accent} />
            </ToolbarButton>
          </View>
          <View style={styles.toolbarGroup}>
            <ToolbarButton label="Filter" onPress={() => setMenu("filter")}>
              <ToolbarIcon d="M3 4h18l-7 9v7l-4-2v-5Z" color={theme.accent} filled />
            </ToolbarButton>
            <ToolbarButton label="Choose account" onPress={() => setMenu("account")}>
              <ToolbarIcon d="M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm-8 9c0-4 3.5-7 8-7s8 3 8 7Z" color={theme.accent} filled />
            </ToolbarButton>
          </View>
        </View>
      )}

      {/* On the phone the toast sits above the bottom toolbar, so ‹ › and Filter stay free. */}
      <UndoToast visible={toastShown} onUndo={undoDelete} theme={theme} bottom={(web ? 0 : toolbarHeight) + 24} />

      {menu ? (
        <OptionMenu
          title={menuTitles[menu]}
          options={menuOptions(menu)}
          popover={web}
          anchor={menuAnchor}
          onSelect={(value) => select(menu, value)}
          onClose={() => setMenu(null)}
          theme={theme}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
  webBar: {
    flexDirection: "row",
    justifyContent: "space-between",
    gap: 12,
    paddingVertical: 8,
    paddingHorizontal: 12,
    zIndex: 1,
  },
  searchBox: {
    flex: 1,
    maxWidth: 220,
    justifyContent: "center",
  },
  searchIcon: {
    position: "absolute",
    left: 10,
    zIndex: 1,
  },
  accountChip: {
    flexShrink: 1,
    borderWidth: 1,
    borderRadius: 16,
    paddingVertical: 5,
    paddingHorizontal: 14,
  },
  chipText: {
    fontSize: 14,
  },
  barButton: {
    paddingVertical: 5,
    paddingHorizontal: 8,
    borderRadius: 6,
  },
  barText: {
    fontSize: 15,
    textAlign: "center",
  },
  barActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
  },
  barAction: {
    fontSize: 13,
  },
  barActionActive: {
    fontWeight: "600",
    maxWidth: 160,
  },
  search: {
    height: 32,
    borderWidth: 1,
    borderRadius: 16,
    paddingLeft: 32,
    paddingRight: 12,
    fontSize: 13,
  },
  totals: {
    flexDirection: "row",
    borderBottomWidth: 1,
  },
  total: {
    flex: 1,
    padding: 6,
    fontSize: 14,
    textAlign: "center",
  },
  totalRight: {
    borderLeftWidth: 1,
  },
  list: {
    flex: 1,
  },
  swipeDelete: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: "flex-end",
    justifyContent: "center",
    paddingRight: 20,
  },
  swipeDeleteText: {
    color: "#ffffff",
    fontSize: 15,
    fontWeight: "600",
  },
  toolbar: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingTop: 10,
    paddingBottom: 14,
    paddingHorizontal: 16,
    borderTopWidth: 1,
  },
  toolbarGroup: {
    flexDirection: "row",
    gap: 22,
  },
  backdrop: {
    flex: 1,
  },
  menu: {
    minWidth: 220,
    borderWidth: 1,
    borderRadius: 14,
    overflow: "hidden",
    ...PANEL_SHADOW,
  },
  menuWithoutPlace: {
    opacity: 0,
  },
  // The menu clips the line below the last row.
  menuRows: {
    marginBottom: -1,
  },
  menuItem: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    minHeight: 44,
    paddingHorizontal: 14,
    borderBottomWidth: 1,
  },
  menuText: {
    fontSize: 15,
  },
});
