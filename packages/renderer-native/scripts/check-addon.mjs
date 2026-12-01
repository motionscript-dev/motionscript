// prepack of a platform package (npm/<platform>): refuses to pack it without its
// addon, which only a build on (or for) that platform makes.
import { existsSync, readFileSync } from "node:fs";

const { name, rustTarget } = JSON.parse(readFileSync("package.json", "utf8"));
if (!existsSync("ms-renderer-native.node")) {
    console.error(`${name} has no ms-renderer-native.node: build it with scripts/build-addon.mjs --target ${rustTarget}, or take it from CI's addon build.`);
    process.exit(1);
}
