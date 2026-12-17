import { defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "chainreaction",
    compatibilityDate: "2026-12-01",
    domains: ["chainreaction.andrefrelicot.dev"],
  },
});
