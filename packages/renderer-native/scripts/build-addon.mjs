// Builds the addon (native/, a Cargo workspace of its own) and puts it in the
// platform package it ships in: npm/<platform>/ms-renderer-native.node.
//
//   node scripts/build-addon.mjs                         # this machine, profile `addon`
//   node scripts/build-addon.mjs --target x86_64-apple-darwin
//   node scripts/build-addon.mjs --debug                 # the dev profile
//
// A CI that restored the file from its cache sets MS_ADDON_CACHED=1 to skip cargo.
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const debug = args.includes("--debug");
const profile = debug ? "dev" : "addon";
const targetAt = args.indexOf("--target");
const target = targetAt >= 0 ? args[targetAt + 1] : hostTarget();

const platforms = readdirSync(join(root, "npm")).map((id) => ({ id, ...JSON.parse(readFileSync(join(root, "npm", id, "package.json"), "utf8")) }));
const platform = platforms.find((p) => p.rustTarget === target);
if (!platform) throw new Error(`No platform package builds ${target}; there are: ${platforms.map((p) => p.rustTarget).join(", ")}.`);
const out = join(root, "npm", platform.id, "ms-renderer-native.node");

if (process.env.MS_ADDON_CACHED === "1" && existsSync(out)) {
    console.log(`Using the cached ${out}`);
    process.exit(0);
}

execFileSync("cargo", ["build", "--locked", "--profile", profile, "--target", target], { cwd: join(root, "native"), stdio: "inherit" });
const lib = target.includes("windows") ? "ms_renderer_native.dll" : target.includes("apple") ? "libms_renderer_native.dylib" : "libms_renderer_native.so";
copyFileSync(join(root, "native", "target", target, debug ? "debug" : profile, lib), out);
console.log(`Wrote ${out}`);

/** The Rust target of the machine running this. */
function hostTarget() {
    const line = execFileSync("rustc", ["-vV"], { cwd: join(root, "native"), encoding: "utf8" }).split("\n").find((l) => l.startsWith("host: "));
    if (!line) throw new Error("rustc -vV named no host target.");
    return line.slice("host: ".length).trim();
}
