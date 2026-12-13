// Minimal ambient Node declarations for the integration test. The frontend
// intentionally has no @types/node; delete this file when it gains one, and
// never widen it beyond what the tested code actually calls.
declare const process: {
  cwd(): string;
  env: Record<string, string | undefined>;
};

declare module "node:fs" {
  export function readFileSync(path: string, encoding: "utf8"): string;
}

declare module "node:vm" {
  export function runInNewContext(code: string, contextObject: object): any;
}

declare module "node:path" {
  export function resolve(...paths: string[]): string;
}
