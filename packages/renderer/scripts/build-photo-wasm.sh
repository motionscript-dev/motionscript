#!/bin/sh
# Builds the photo loops (crates/photo) and writes them into runtime's source as text, so that they are loaded with the
# code that asks for them on every platform and need no file beside it. Run it after a change to the crate; a test tells
# when it was forgotten.
set -e
cd "$(dirname "$0")/.."
here=$(pwd)
CARGO_ENCODED_RUSTFLAGS=$(printf '%s\037%s\037%s' "-Cstrip=symbols" "-Ctarget-feature=+simd128" "--remap-path-prefix=$here=/renderer")
export CARGO_ENCODED_RUSTFLAGS
cargo rustc --locked --release -p ms-photo --lib --crate-type cdylib --target wasm32-unknown-unknown
node scripts/embed-photo-wasm.mjs
