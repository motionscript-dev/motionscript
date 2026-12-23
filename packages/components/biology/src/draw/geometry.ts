import { Geo, Gpu, type Geometry3D, type GpuProgram3D } from "@motionscript/sdk"

/** A ball of radius 1 in even triangles: an icosahedron with each face cut in four `cuts` times. */
function ball(cuts: number): Geometry3D {
    const g = (1 + Math.sqrt(5)) / 2
    let points = [[-1, g, 0], [1, g, 0], [-1, -g, 0], [1, -g, 0], [0, -1, g], [0, 1, g], [0, -1, -g], [0, 1, -g], [g, 0, -1], [g, 0, 1], [-g, 0, -1], [-g, 0, 1]]
        .map((p) => onBall(p))
    let faces = [
        [0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
        [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1],
    ]
    for (let cut = 0; cut < cuts; cut++) {
        const halves = new Map<string, number>()
        const half = (a: number, b: number) => {
            const key = a < b ? `${a}:${b}` : `${b}:${a}`
            let i = halves.get(key)
            if (i === undefined) halves.set(key, (i = points.push(onBall((points[a] as number[]).map((v, k) => v + ((points[b] as number[])[k] as number)))) - 1))
            return i
        }
        points = [...points]
        faces = (faces as [number, number, number][]).flatMap(([a, b, c]) => {
            const [ab, bc, ca] = [half(a, b), half(b, c), half(c, a)]
            return [[a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]]
        })
    }
    const position = Float32Array.from(points.flat())
    return Geo.buffer({ position, normal: position, index: faces.flat(), staticData: true })
}

function onBall(p: readonly number[]): number[] {
    const l = Math.hypot(...p)
    return p.map((v) => v / l)
}

const BALLS = [ball(1), ball(2), ball(3)] as const

/** The finest ball `count` of them can be drawn as without a frame passing three million triangles. */
export function ballFor(count: number): Geometry3D {
    return count <= 2300 ? BALLS[2] : count <= 9400 ? BALLS[1] : BALLS[0]
}

/** An open tube of radius 1 from 0 to 1 along z. */
export const ROD: Geometry3D = (() => {
    const around = 14
    const position: number[] = []
    const normal: number[] = []
    const index: number[] = []
    for (let k = 0; k < around; k++) {
        const [x, y] = [Math.cos((k / around) * Math.PI * 2), Math.sin((k / around) * Math.PI * 2)]
        position.push(x, y, 0, x, y, 1)
        normal.push(x, y, 0, x, y, 0)
        const [a, b] = [k * 2, ((k + 1) % around) * 2]
        index.push(a, b, a + 1, b, b + 1, a + 1)
    }
    return Geo.buffer({ position, normal, index, staticData: true })
})()

/** Tables of four numbers a row, held on the GPU for as long as the program is kept. */
export function tables<K extends string>(rows: Readonly<Record<K, Float32Array>>): GpuProgram3D<K, never> {
    const names = Object.keys(rows) as K[]
    const buffers = Object.fromEntries(names.map((name) => [name, Gpu.buffer({ type: "vec4f", count: Math.max(1, rows[name].length / 4), init: rows[name].length > 0 ? rows[name] : new Float32Array(4) })]))
    // A program needs a pass; this one leaves the tables as they are.
    const keep = `@compute @workgroup_size(1) fn keep(@builtin(global_invocation_id) id: vec3u) { ${names.map((name) => `${name}[0] = ${name}[0];`).join(" ")} }`
    return Gpu.program({ buffers, passes: [Gpu.kernel(keep, { over: [1, 1, 1] })] }) as unknown as GpuProgram3D<K, never>
}
