import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const source = path.join(root, "crates/photo/src"), out = path.join(root, "../runtime/src/photo-form/loops.wasm.ts");

/** Of the crate's source, by which the text is known to be of it. */
export function sourceHash() {
    const hash = createHash("sha256");
    for (const name of fs.readdirSync(source).sort()) hash.update(name).update(fs.readFileSync(path.join(source, name), "utf8").replaceAll("\r\n", "\n"));
    return hash.digest("hex").slice(0, 16);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const wasm = fs.readFileSync(path.join(root, "target/wasm32-unknown-unknown/release/ms_photo.wasm"));
    fs.writeFileSync(out, `// Written by packages/renderer/scripts/build-photo-wasm.sh from crates/photo. Do not edit.\nexport const SOURCE_HASH = "${sourceHash()}";\nexport const LOOPS =\n    "${wasm.toString("base64")}";\n`);
    console.log(`${wasm.length} bytes of WASM, ${path.relative(process.cwd(), out)}`);
}
