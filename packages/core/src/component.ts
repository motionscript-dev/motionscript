/**
 * What a component package built on this engine needs and cannot supply itself: number formatting, the text a
 * host falls back to, the named shape outlines and the orbit-camera lerps, and how far a late load has come in. A subpath rather than the main
 * barrel because none of it is engine API. A re-export barrel only: everything lives beside whatever owns it.
 */
export * from "@/components/builtins/text/text-defaults"
export * from "@/util/metrics"
export * from "@/components/builtins/text/number-format"
export * from "@/components/builtins/text/number-pattern"
export * from "@/attributes/render3d/orbit"
export * from "@/components/builtins/geometry/shape-outline"
export { arrived } from "@/runtime/arrivals"
