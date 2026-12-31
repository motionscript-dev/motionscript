import { Types } from "@motionscript/sdk"

export const FRACTION = { min: 0, max: 1, step: 0.01, scale: 100, unit: "%" } as const

/** The span that is drawn. */
export const SPAN = {
    start: Types.number(0, FRACTION),
    end: Types.number(1, FRACTION),
}

/** Which molecule a node shows. */
export interface Subject {
    readonly source: string
    /** The molecule it came from: it keeps lying as that one did. */
    readonly like?: string
    /** On its way: `t` of the way from another. */
    readonly blend?: { readonly from: string; readonly t: number }
}

export function readSubject(value: string | Subject | null | undefined): Subject {
    return typeof value === "string" ? { source: value } : (value ?? { source: "" })
}

/** Mid-change the entry holds both molecules, so a seek restores the change with it. */
export function lerpSubject(from: Subject, to: Subject, t: number): Subject {
    if (t <= 0 || from.source === to.source) return from.source === to.source ? { ...to, ...(from.like !== undefined && { like: from.like }) } : from
    const like = from.like ?? from.source
    return t >= 1 ? { source: to.source, like } : { source: to.source, like, blend: { from: from.source, t } }
}

/** Every molecule a subject is drawn from. */
export function subjectSources(subject: Subject): string[] {
    return [...new Set([subject.source, subject.blend?.from ?? "", subject.like ?? ""])].filter((id) => id.trim() !== "")
}

/** What each of `subjectSources` came as, by the name it goes by. */
export function subjectHeld<T>(subject: Subject, loaded: readonly T[]): ReadonlyMap<string, T> {
    return new Map(subjectSources(subject).map((id, i) => [id, loaded[i] as T]))
}
