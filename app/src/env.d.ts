import type { SfApi } from "../electron/preload";

declare global {
  interface Window {
    sf: SfApi;
  }
}

export {};
