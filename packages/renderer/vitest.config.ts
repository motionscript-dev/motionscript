import { defineConfig } from "vitest/config";
import { base64 } from "./web/base64";
import { basisAnywhere } from "./web/basis";

export default defineConfig({
    plugins: [base64(), basisAnywhere()],
    test: {
        include: ["web/src/**/*.test.ts"],
        environment: "node",
        server: { deps: { inline: [/basis_transcoder/] } },
    },
});
