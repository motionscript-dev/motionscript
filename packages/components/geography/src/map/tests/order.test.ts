import { describe, expect, it } from "vitest"

import { mapGround } from "../cache"
import { inTurn } from "../queue"

describe("the order tiles are made in", () => {
    it("takes what the picture lacks first, coarse before fine, then what is coming up in the order asked", async () => {
        mapGround.peek("9/40/40")
        mapGround.peek("6/50/50")
        const made: string[] = []
        await Promise.all(["12/1/1", "12/2/2", "9/40/40", "6/50/50"].map((key) => inTurn(key, () => made.push(key))))
        expect(made).toEqual(["6/50/50", "9/40/40", "12/1/1", "12/2/2"])
    })

    it("ends what is begun before it begins another", async () => {
        const made: string[] = []
        const block = async (key: string) => {
            for (let step = 1; step <= 3; step++) await inTurn(key, () => made.push(`${key} ${step}`), step / 10)
        }
        await Promise.all([block("14/1/1"), block("14/2/2")])
        expect(made).toEqual(["14/1/1 1", "14/1/1 2", "14/1/1 3", "14/2/2 1", "14/2/2 2", "14/2/2 3"])
    })

    it("goes on after a job that throws", async () => {
        const failed = inTurn("12/1/1", () => {
            throw new Error("broken")
        })
        const next = inTurn("12/2/2", () => "made")
        await expect(failed).rejects.toThrow("broken")
        await expect(next).resolves.toBe("made")
    })
})
