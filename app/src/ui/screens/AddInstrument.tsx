import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from "react-native";

import type { InstrumentKind, InstrumentsApi, InstrumentsError, SearchResult } from "../../data/instrumentsApi";
import { useShortcuts } from "../../hooks/useShortcuts";
import { EmptyState } from "../components/EmptyState";
import { FormField } from "../components/FormField";
import { FormSheet } from "../components/FormSheet";
import { isHovered } from "../components/interaction";
import { SheetBox } from "../components/Sheet";
import type { ThemeColors } from "../theme";
import { formStyles, keyboardAppearance, useScreenSettings } from "./manage";

export const SEARCH_DELAY_MS = 300;
const MIN_QUERY = 2;

const KIND_LABELS: Record<InstrumentKind, string> = {
  stock: "Stock",
  etf: "ETF",
  crypto: "Crypto",
  fx: "Currency",
};

const RATE_LIMITED = "Too many searches. Wait a minute.";

type Props = {
  api: InstrumentsApi;
  onCancel: () => void;
  /** Gets the id of the added instrument. */
  onAdded: (instrumentId: string) => void;
};

type Search =
  | { state: "idle" }
  | { state: "loading" }
  | { state: "done"; results: SearchResult[] }
  | { state: "failed"; error: InstrumentsError };

function resultLine(result: SearchResult): string {
  return [result.symbol, result.exchange, KIND_LABELS[result.kind]].filter(Boolean).join(" · ");
}

/** Search on Yahoo Finance and add an asset. Needs the network. */
export function AddInstrumentScreen({ api, onCancel, onAdded }: Props) {
  const { theme } = useScreenSettings();
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState<Search>({ state: "idle" });
  const [adding, setAdding] = useState<string | null>(null);
  const [addError, setAddError] = useState<string | null>(null);
  // Only the answer to the last request counts. An older answer can arrive later.
  const requestRef = useRef(0);

  useEffect(() => {
    const text = query.trim();
    const request = ++requestRef.current;
    if (text.length < MIN_QUERY) return;
    const timer = setTimeout(() => {
      setSearch({ state: "loading" });
      void api.search(text).then((result) => {
        if (request !== requestRef.current) return;
        setSearch(result.ok ? { state: "done", results: result.value } : { state: "failed", error: result.error });
      });
    }, SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [api, query]);

  useShortcuts({ cancel: onCancel });

  async function add(result: SearchResult) {
    if (adding) return;
    setAdding(result.symbol);
    setAddError(null);
    try {
      const added = await api.add(result.symbol);
      if (added.ok) {
        onAdded(added.value.id);
        return;
      }
      setAddError(
        added.error === "network"
          ? "Adding an asset needs a connection."
          : added.error === "rate_limited"
            ? RATE_LIMITED
            : `Could not add ${result.name}. Try again.`,
      );
    } finally {
      setAdding(null);
    }
  }

  const shown: Search = query.trim().length < MIN_QUERY ? { state: "idle" } : search;
  const offline = shown.state === "failed" && shown.error === "network";

  return (
    <FormSheet title="Add asset" onClose={onCancel} error={addError} theme={theme}>
      <SheetBox theme={theme}>
        <FormField label="Name or ticker" icon="search" theme={theme}>
          <TextInput
            accessibilityLabel="Name or ticker"
            allowFontScaling
            autoFocus
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="search"
            keyboardAppearance={keyboardAppearance(theme)}
            placeholder="Apple, VWCE, BTC"
            placeholderTextColor={theme.accent}
            value={query}
            onChangeText={setQuery}
            style={[formStyles.input, { color: theme.ink }]}
          />
        </FormField>
      </SheetBox>

      {offline ? (
        <EmptyState
          title="Search needs a connection"
          text="You are offline. Trades for assets that you already hold work offline."
          theme={theme}
        />
      ) : (
        <Results search={shown} adding={adding} theme={theme} onPick={(result) => void add(result)} />
      )}
    </FormSheet>
  );
}

function Results({
  search,
  adding,
  theme,
  onPick,
}: {
  search: Search;
  adding: string | null;
  theme: ThemeColors;
  onPick: (result: SearchResult) => void;
}) {
  if (search.state === "idle") return null;
  if (search.state === "loading") {
    return <ActivityIndicator style={styles.loading} color={theme.accent} accessibilityLabel="Searching" />;
  }
  if (search.state === "failed") {
    return (
      <Text allowFontScaling accessibilityRole="alert" style={[styles.message, { color: theme.listRed }]}>
        {search.error === "rate_limited" ? RATE_LIMITED : "Search is not available now."}
      </Text>
    );
  }
  return (
    <>
      {search.results.length === 0 ? (
        <EmptyState title="No results" text="Try the ticker, for example AAPL." theme={theme} />
      ) : (
        <SheetBox title="Results from Yahoo Finance" theme={theme}>
          {search.results.map((result) => {
            const line = resultLine(result);
            return (
              <Pressable
                key={result.symbol}
                accessibilityRole="button"
                accessibilityLabel={`${result.name}, ${line}`}
                disabled={adding !== null}
                onPress={() => onPick(result)}
                style={(state) => [
                  styles.row,
                  {
                    backgroundColor: isHovered(state) || state.pressed ? theme.fill : "transparent",
                    borderBottomColor: theme.line,
                  },
                ]}
              >
                <View style={styles.rowMain}>
                  <Text allowFontScaling style={[styles.rowTitle, { color: theme.ink }]}>
                    {result.name}
                  </Text>
                  <Text allowFontScaling style={[styles.rowSub, { color: theme.accent }]}>
                    {line}
                  </Text>
                </View>
                {adding === result.symbol ? <ActivityIndicator color={theme.accent} /> : null}
              </Pressable>
            );
          })}
        </SheetBox>
      )}
      <Text allowFontScaling style={[styles.message, { color: theme.accent }]}>
        Pick a result to add it and enter your first trade.
      </Text>
    </>
  );
}

const styles = StyleSheet.create({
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
    fontSize: 15,
  },
  rowSub: {
    fontSize: 12,
    marginTop: 2,
  },
  message: {
    fontSize: 13,
    lineHeight: 18,
    paddingHorizontal: 24,
    paddingBottom: 12,
  },
  loading: {
    marginVertical: 24,
  },
});
