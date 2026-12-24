import { describe, expect, it } from "vitest";
import type { Panorama } from "../../doc";
import { type FloatImage, fromHalf, lightOnly } from "../hdr";
import { Sky } from "../sun";

type Rgb = [number, number, number];

const rad = (deg: number) => (deg * Math.PI) / 180;

/** Towards a place in the sky, both in degrees. */
const toward = (turn: number, elevation: number): Rgb => [Math.cos(rad(elevation)) * Math.cos(rad(turn)), Math.sin(rad(elevation)), Math.cos(rad(elevation)) * Math.sin(rad(turn))];

const dot = (a: readonly number[], b: readonly number[]) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;

function texels({ width, height }: { width: number; height: number }, visit: (i: number, d: Rgb, area: number) => void): void {
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        const theta = ((y + 0.5) / height) * Math.PI, phi = ((x + 0.5) / width - 0.5) * 2 * Math.PI, s = Math.sin(theta);
        visit(y * width + x, [s * Math.cos(phi), Math.cos(theta), s * Math.sin(phi)], s * (Math.PI / height) * ((2 * Math.PI) / width));
    }
}

function picture(width: number, color: (d: Rgb) => Rgb): FloatImage {
    const image: FloatImage = { width, height: width / 2, data: new Float32Array((width * width) / 2 * 4) };
    texels(image, (i, d) => image.data.set([...color(d), 1], i * 4));
    return image;
}

/** A blue sky over darker ground, with a disc of light on it. */
const sky = (width: number, sun: Rgb, radius: number, light: Rgb) => picture(width, (d) => {
    if (dot(d, sun) > Math.cos(rad(radius))) return light;
    return d[1] > 0 ? [0.2, 0.35, 0.8] : [0.15, 0.12, 0.1];
});

function flux({ width, height }: { width: number; height: number }, at: (i: number) => number): Rgb {
    const sum: Rgb = [0, 0, 0];
    texels({ width, height }, (i, _d, area) => sum.forEach((_, c) => (sum[c]! += at(i * 4 + c) * area)));
    return sum;
}
const lightOf = (p: Panorama) => flux(p, (i) => fromHalf(p.data[i]!));

describe("the sun in a sky", () => {
    it.each([[30, 50], [179.5, 20], [-120, 4], [0, 88]])("is found within a degree, at %d° round and %d° up", (turn, elevation) => {
        const to = toward(turn, elevation);
        const bare = new Sky(sky(1024, to, 0.6, [60000, 55000, 40000]), 4096).withoutSun()!;
        expect((Math.acos(Math.min(1, dot(bare.sun!.direction, to))) * 180) / Math.PI).toBeLessThan(0.5);
    });

    it("leaves the sky with the light the picture had, at brightnesses a half float can't hold and in a smaller picture", () => {
        for (const [brightness, most] of [[20000, 4096], [900000, 4096], [900000, 512]] as const) {
            const image = sky(1024, toward(70, 35), 0.7, [brightness, brightness * 0.9, brightness * 0.6]);
            const { sun, ...bare } = new Sky(image, most).withoutSun()!;
            const whole = flux(image, (i) => image.data[i]!), left = lightOf(bare);
            whole.forEach((v, c) => expect((left[c]! + sun.color[c]!) / v).toBeCloseTo(1, 4));
            // What is left is the sky, with nothing of the sun on it.
            expect(bare.data.reduce((most, v, i) => (i % 4 === 3 ? most : Math.max(most, fromHalf(v))), 0)).toBeLessThan(0.81);
            expect(sun.color[0]).toBeGreaterThan(sun.color[2]);
        }
    });

    it("is found where it is infinite, beside pixels that are no light at all", () => {
        const to = toward(40, 40), broken = () => {
            const image = sky(1024, to, 0.5, [Infinity, Infinity, Infinity]);
            image.data.set([NaN, -3, 0.1], 0);
            return image;
        };
        const image = lightOnly(broken());
        const { sun } = new Sky(image, 4096).withoutSun()!;
        expect(dot(sun!.direction, to)).toBeGreaterThan(Math.cos(rad(0.5)));
        // As bright as a half float can say, over the disc.
        for (const v of sun!.color) expect(v / (65504 * Math.PI * rad(0.5) ** 2)).toBeCloseTo(1, 0.5);
        expect([...image.data.subarray(0, 3)]).toEqual([0, 0, Math.fround(0.1)]);
        expect(new Sky(broken(), 4096).withoutSun()).toBeNull();
    });

    it("keeps the picture whole for an environment that doesn't take it out", () => {
        const image = sky(512, toward(70, 35), 1, [20000, 20000, 20000]);
        const one = new Sky(image, 4096);
        one.withoutSun();
        expect(lightOf(one.whole)[0] / flux(image, (i) => image.data[i]!)[0]).toBeCloseTo(1, 2);
        expect(one.withoutSun()).toBe(one.withoutSun());
    });

    it("is not an overcast sky's bright part, a window, a lamp below, a street's small lights or a black picture", () => {
        const to = toward(40, 50);
        const none = {
            overcast: picture(512, (d) => { const v = 0.5 + 2 * Math.max(0, dot(d, to)) ** 8; return [v, v, v]; }),
            window: sky(512, to, 14, [80, 80, 80]),
            below: sky(512, toward(40, -30), 0.7, [60000, 60000, 60000]),
            lights: picture(512, (d) => (dot(d, to) > Math.cos(rad(0.8)) ? [30, 30, 30] : [0.4, 0.4, 0.4])),
            black: picture(64, () => [0, 0, 0]),
        };
        for (const [name, image] of Object.entries(none)) expect(new Sky(image, 4096).withoutSun(), name).toBeNull();
    });
});
