import { Secret, TOTP } from "otpauth";

const PERIOD_SECONDS = 30;
const STEP_MS = PERIOD_SECONDS * 1000;
const MIN_REMAINING_MS = 5_000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function totp(secret: string): TOTP {
  return new TOTP({
    secret: Secret.fromBase32(secret),
    algorithm: "SHA1",
    digits: 6,
    period: PERIOD_SECONDS,
  });
}

/** The time in milliseconds until the current 30-second step ends. */
export function msLeftInStep(now = Date.now()): number {
  return STEP_MS - (now % STEP_MS);
}

/** The TOTP code for the given time, with no wait. */
export function codeAt(secret: string, timestamp: number): string {
  return totp(secret).generate({ timestamp });
}

/**
 * Returns a TOTP code that stays valid for at least 5 seconds.
 * If the current step has less than 5 seconds left, it waits for the next step.
 */
export async function freshCode(secret: string): Promise<string> {
  const left = msLeftInStep();
  if (left < MIN_REMAINING_MS) {
    await sleep(left + 50);
  }
  return codeAt(secret, Date.now());
}

/** The 30-second TOTP step at a time. */
export function stepAt(timestamp = Date.now()): number {
  return Math.floor(timestamp / STEP_MS);
}

// The auth service accepts each TOTP step only once per user. This map keeps the last
// step that this process used for each secret.
const lastStep = new Map<string, number>();

export function markStepUsed(secret: string, at = Date.now()): void {
  lastStep.set(secret, Math.max(lastStep.get(secret) ?? -1, stepAt(at)));
}

/** The last TOTP step of the secret that the auth service already saw, or -1. */
export function lastUsedStep(secret: string): number {
  return lastStep.get(secret) ?? -1;
}

/** A TOTP code of a step that the auth service did not see yet, with at least minLeftMs (default 5 seconds) left. */
export async function nextCode(secret: string, minLeftMs = MIN_REMAINING_MS): Promise<string> {
  for (;;) {
    const now = Date.now();
    const step = stepAt(now);
    if (step > lastUsedStep(secret) && msLeftInStep(now) >= minLeftMs) {
      lastStep.set(secret, step);
      return codeAt(secret, now);
    }
    await sleep(msLeftInStep(now) + 50);
  }
}

/**
 * The env of the Maestro login.yaml for a user whose steps up to lastUsed the auth service already saw.
 * The flow types the code of the step after the current one (app/e2e/maestro/scripts/totp.js),
 * so this waits while that step is already used. After the flow, mark stepAt() + 1 as used.
 */
export async function maestroLoginEnv(secret: string, lastUsed: number): Promise<Record<string, string>> {
  while (stepAt() + 1 <= lastUsed) {
    await sleep(msLeftInStep() + 50);
  }
  return { TOTP_SECRET: secret, MIN_STEP: String(lastUsed + 1) };
}
