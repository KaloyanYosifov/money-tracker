/** Web only: the path that the silent login opens again after the callback. */
export const RETURN_TO_KEY = "mt.returnTo";

/** The value if it is a path on this site that is not the callback or the login page, else "/". */
export function safeReturnTo(value: string | null | undefined): string {
  // "//host" and "/\host" go to another host in a browser.
  if (!value || !value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\")) {
    return "/";
  }
  const path = value.split(/[?#]/, 1)[0];
  return path === "/auth/callback" || path === "/login" ? "/" : value;
}

/** Saves the path and the search of the page before the window leaves it. */
export function saveReturnTo(location: { pathname: string; search: string }): void {
  sessionStorage.setItem(RETURN_TO_KEY, location.pathname + location.search);
}

/** Reads and removes the saved path. "/" if there is none or it is not safe. */
export function takeReturnTo(): string {
  if (typeof sessionStorage === "undefined") return "/";
  const value = sessionStorage.getItem(RETURN_TO_KEY);
  sessionStorage.removeItem(RETURN_TO_KEY);
  return safeReturnTo(value);
}
