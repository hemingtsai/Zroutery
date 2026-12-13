/// <reference types="vite/client" />
declare module "virtual:zroutery-bundled-themes.css";

// The theme loader in vite.config.ts only reads UTF-8 files at build time.
declare module "node:fs" {
  export function existsSync(path: string): boolean;
  export function readFileSync(path: string, encoding: "utf-8"): string;
}
