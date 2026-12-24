#!/bin/sh
# Builds the Rust renderer to WASM and generates the JS bindings in web/pkg, and the solid modeler beside it: a file of
# its own, with plain C exports, that a page only loads for a solid that is more than a plain shape.
set -e
cd "$(dirname "$0")/.."
# CI restores web/pkg from a cache keyed on every Rust input and sets this.
if [ "$MS_WASM_CACHED" = "1" ] && [ -f web/pkg/ms_renderer_bg.wasm ] && [ -f web/pkg/ms_model.wasm ]; then
  echo "web/pkg restored from cache; skipping the Rust build."
  exit 0
fi
. scripts/wasm-env.sh
cargo build --locked -p ms-renderer --target wasm32-unknown-unknown --release
wasm-bindgen --target web --remove-name-section --remove-producers-section --out-dir web/pkg target/wasm32-unknown-unknown/release/ms_renderer.wasm
# Smaller by a fifth than with the workspace's `opt-level = 3`, and a third slower. Whatever has WebGPU has SIMD.
cargo rustc --locked --release -p ms-model --lib --crate-type cdylib --target wasm32-unknown-unknown --no-default-features --features wasm -- \
  -C strip=symbols -C opt-level=s -C llvm-args=-inline-threshold=10 -C target-feature=+simd128
cp target/wasm32-unknown-unknown/release/ms_model.wasm web/pkg/ms_model.wasm
for f in ms_renderer_bg ms_model; do
  printf '%s.wasm: %s bytes raw, %s bytes gzip -9\n' "$f" "$(wc -c < "web/pkg/$f.wasm" | tr -d ' ')" "$(gzip -9 -c "web/pkg/$f.wasm" | wc -c | tr -d ' ')"
done
