#!/bin/sh
# Builds the solid modeler to target/wasm32-unknown-unknown/release/ms_model.wasm, with the crate features given.
set -e
cd "$(dirname "$0")/.."
# For all its crates, as what is said to `cargo rustc` only reaches the last. A small limit on inlining takes 7 KB off
# it, gzipped, and no time. Whatever has WebGPU has SIMD.
flags=$(printf '%s\037%s\037%s' "-Cstrip=symbols" "-Cllvm-args=-inline-threshold=4" "-Ctarget-feature=+simd128")
CARGO_ENCODED_RUSTFLAGS="${CARGO_ENCODED_RUSTFLAGS:+$CARGO_ENCODED_RUSTFLAGS$(printf '\037')}$flags"
export CARGO_ENCODED_RUSTFLAGS
cargo rustc --locked --release -p ms-model --lib --crate-type cdylib --target wasm32-unknown-unknown --no-default-features --features "$1"
