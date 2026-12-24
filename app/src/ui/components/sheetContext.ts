import { createContext, useContext } from "react";

/** True inside a sheet, where groups are boxes, tabs are soft and buttons are rounder. */
export const SheetContext = createContext(false);

export function useInSheet(): boolean {
  return useContext(SheetContext);
}
