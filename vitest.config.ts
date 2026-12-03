import { defineConfig } from "vitest/config";
import os from "node:os";
import path from "node:path";

export default defineConfig({
  test: {
    include: ["server/**/*.test.ts"],
    env: { DATA_DIR: path.join(os.tmpdir(), `finmanager-test-${process.pid}`), BASE_CURRENCY: "SGD" },
    fileParallelism: false,
  },
});
