#!/bin/sh
# Builds the cluster builder to target/wasm32-unknown-unknown/release/ms_clusters.wasm.
set -e
cd "$(dirname "$0")/.."
flags=$(printf '%s\037%s' "-Cstrip=symbols" "-Ctarget-feature=+simd128")
CARGO_ENCODED_RUSTFLAGS="${CARGO_ENCODED_RUSTFLAGS:+$CARGO_ENCODED_RUSTFLAGS$(printf '\037')}$flags"
export CARGO_ENCODED_RUSTFLAGS
cargo rustc --locked --release -p ms-clusters --lib --crate-type cdylib --target wasm32-unknown-unknown --features wasm
