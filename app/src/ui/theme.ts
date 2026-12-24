import type { ColorSchemeName } from "react-native";

import type { UserSettings } from "../generated/schema";
import { PALETTE } from "./palette";

export type ThemeName = "light" | "dark";

export type ThemeColors = {
  statusBar: string;
  ink: string;
  accent: string;
  paper: string;
  row: string;
  /** Background of a sheet or a dialog. */
  raised: string;
  line: string;
  /** Background of a row or button under the mouse pointer (web). */
  hover: string;
  /** Quiet tint for chips, icon tiles and round buttons in a sheet. */
  fill: string;
  /** Band of a group header. */
  groupHeader: string;
  carryOver: string;
  chalkBackground: string;
  chalkGreen: string;
  chalkRed: string;
  chalkBlue: string;
  listGreen: string;
  listRed: string;
  /** An old price or a value outside its band. Red is for losses and errors. */
  warning: string;
  transferButton: string;
  settingsBlue: string;
  /** Row chevrons and the "off" track of a switch. */
  control: string;
  /** Header icons such as the ⋮ menu. */
  icon: string;
};

const PALETTE_GREY = PALETTE.find((entry) => entry.label === "Grey")?.hex ?? "#8a8a8a";

export const colors: Record<ThemeName, ThemeColors> = {
  light: {
    statusBar: "#5b3522",
    ink: "#4b3022",
    accent: "#8a5a44",
    paper: "#f1ece2",
    row: "#f6f2ea",
    raised: "#fbf8f2",
    line: "#e2d9c8",
    hover: "#ece4d6",
    fill: "#8a5a4421",
    groupHeader: "rgba(0, 0, 0, 0.08)",
    carryOver: "#f6dfc6",
    chalkBackground: "#2a2a2a",
    chalkGreen: "#8ee08f",
    chalkRed: "#ff8a86",
    chalkBlue: "#83defa",
    listGreen: "#3b9d3b",
    listRed: "#c62f2f",
    warning: "#9a5b00",
    transferButton: "#36c94a",
    settingsBlue: "#1d4f9a",
    control: "#e2d9c8",
    icon: "#8a5a44",
  },
  dark: {
    statusBar: "#2b1a10",
    ink: "#e8dccb",
    accent: "#c08a6e",
    paper: "#23201c",
    row: "#2c2824",
    raised: "#36302a",
    line: "#3d3730",
    hover: "#36302a",
    fill: "#c08a6e21",
    groupHeader: "rgba(255, 255, 255, 0.06)",
    carryOver: "#4a3626",
    chalkBackground: "#1c1c1c",
    chalkGreen: "#7fd180",
    chalkRed: "#f07d79",
    chalkBlue: "#76cbe6",
    listGreen: "#5cc25c",
    listRed: "#ef6461",
    warning: "#e0a050",
    transferButton: "#2ea83f",
    settingsBlue: "#7fa8e8",
    // The line colour is almost the row colour in the dark theme, so chevrons and switch tracks use the palette grey.
    control: PALETTE_GREY,
    icon: "#e8dccb",
  },
};

/** Dims the page below a sheet or a dialog. */
export const OVERLAY = "rgba(43, 26, 16, 0.35)";

export const PANEL_SHADOW = {
  shadowColor: "#3c2314",
  shadowOpacity: 0.35,
  shadowRadius: 30,
  shadowOffset: { width: 0, height: 10 },
} as const;

/** The paper texture is light. In the dark theme a layer of the dark paper colour covers most of it. */
export function paperTint(theme: ThemeColors): string | undefined {
  return theme === colors.dark ? `${colors.dark.paper}e6` : undefined;
}

/** Font family name that the root layout registers with expo-font. */
export const MONO_FONT = "DroidSansMono";

/** The text colour on the chalkboard (chalkBackground), the same in both themes. */
export const CHALK_WHITE = "#f1f1ec";

export function resolveTheme(setting: UserSettings["theme"], system: ColorSchemeName): ThemeName {
  if (setting === "system") {
    return system === "dark" ? "dark" : "light";
  }
  return setting;
}

/** Font family for the chalkboard summary. undefined selects the system font. */
export function summaryFontFamily(summaryFont: UserSettings["summary_font"]): string | undefined {
  return summaryFont === "mono" ? MONO_FONT : undefined;
}
