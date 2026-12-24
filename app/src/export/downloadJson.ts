// Metro and Jest pick downloadJson.native.ts or downloadJson.web.ts. This file
// gives TypeScript the contract that both platform files implement.

/** Saves the data as a JSON file through the browser. */
export declare function downloadJson(fileName: string, data: unknown): void;
