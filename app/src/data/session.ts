import { createContext, useContext } from "react";
import { Alert, Platform } from "react-native";

import type { UserChangeHandler } from "../auth/AuthProvider";

/** The part of the PowerSync database that the session actions use. */
export interface SessionDb {
  getOptional<T>(sql: string, parameters?: unknown[]): Promise<T | null>;
  disconnectAndClear(): Promise<void>;
}

/** Asks the user. Resolves true when the user picks the action. */
export type Confirm = (message: string, actionLabel: string) => Promise<boolean>;

export function unsyncedMessage(count: number): string {
  return count === 1
    ? "1 change is not synced yet and will be lost"
    : `${count} changes are not synced yet and will be lost`;
}

/** ps_crud is the PowerSync upload queue. */
async function pendingChanges(db: SessionDb): Promise<number> {
  const row = await db.getOptional<{ n: number }>("SELECT count(*) AS n FROM ps_crud");
  return row?.n ?? 0;
}

async function confirmLoss(db: SessionDb, confirm: Confirm, actionLabel: string): Promise<boolean> {
  const pending = await pendingChanges(db);
  return pending === 0 || confirm(unsyncedMessage(pending), actionLabel);
}

/**
 * Deletes the local database, then forgets the tokens and ends the session on the
 * server. Returns false when the user cancels.
 */
export async function logout(deps: { db: SessionDb; signOut: () => Promise<void>; confirm: Confirm }): Promise<boolean> {
  if (!(await confirmLoss(deps.db, deps.confirm, "Log out"))) return false;
  // The local data goes first, so that a slow or offline API call does not keep it.
  await deps.db.disconnectAndClear();
  await deps.signOut();
  return true;
}

/** Deletes the local database and downloads everything again. Returns false when the user cancels. */
export async function resetLocalData(deps: {
  db: SessionDb;
  connect: () => Promise<void>;
  confirm: Confirm;
}): Promise<boolean> {
  if (!(await confirmLoss(deps.db, deps.confirm, "Reset"))) return false;
  await deps.db.disconnectAndClear();
  await deps.connect();
  return true;
}

/**
 * The AuthProvider onSessionRevoked handler. It keeps the local data while changes wait for upload,
 * because an expired refresh token gives the same error as a revoked session.
 */
export function clearUnlessPending(db: SessionDb): () => Promise<boolean> {
  return async () => {
    if ((await pendingChanges(db)) > 0) return false;
    await db.disconnectAndClear();
    return true;
  };
}

/** The AuthProvider onUserChange handler: the data of the previous user never shows for the next one. */
export function clearOnUserChange(db: SessionDb): UserChangeHandler {
  return async () => {
    await db.disconnectAndClear();
  };
}

export const confirmDialog: Confirm = (message, actionLabel) => {
  if (Platform.OS === "web") {
    return Promise.resolve(window.confirm(`${message}. ${actionLabel}?`));
  }
  return new Promise((resolve) => {
    Alert.alert(actionLabel, message, [
      { text: "Cancel", style: "cancel", onPress: () => resolve(false) },
      { text: actionLabel, style: "destructive", onPress: () => resolve(true) },
    ]);
  });
};

/** logout rejects when the local data or the stored tokens cannot be deleted. It does not wait for the server. */
export function showLogoutError(): void {
  const message = "The log out did not finish on this device. Try again.";
  if (Platform.OS === "web") window.alert(message);
  else Alert.alert("Log out failed", message);
}

export interface SessionActions {
  logout(): Promise<boolean>;
  resetLocalData(): Promise<boolean>;
}

/** The root layout provides the actions bound to the database, the auth state and the connector. */
export const SessionActionsContext = createContext<SessionActions | null>(null);

export function useSessionActions(): SessionActions {
  const value = useContext(SessionActionsContext);
  if (!value) throw new Error("useSessionActions needs a SessionActionsContext");
  return value;
}
