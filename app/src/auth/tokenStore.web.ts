// The web keeps the refresh token in a module variable, so a reload loses it.
// The last user ID stays in localStorage for the silent login and offline starts.

const LAST_USER_ID_KEY = "auth_last_user_id";

let refreshToken: string | null = null;

export async function getRefreshToken(): Promise<string | null> {
  return refreshToken;
}

export async function setRefreshToken(token: string | null): Promise<void> {
  refreshToken = token;
}

export async function getLastUserId(): Promise<string | null> {
  return localStorage.getItem(LAST_USER_ID_KEY);
}

export async function setLastUserId(userId: string | null): Promise<void> {
  if (userId === null) {
    localStorage.removeItem(LAST_USER_ID_KEY);
  } else {
    localStorage.setItem(LAST_USER_ID_KEY, userId);
  }
}
