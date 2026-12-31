import { Box3D, Canvas3D, Lighting, Light, Plane3D, Sphere3D, Tone } from '@motionscript/sdk';
import { easeInOut, el, scene, variableTo } from '../doc';
import { holdTail } from './_lib';

const BANDS = `struct Params { bands: f32 }
fn lighting(in: SurfaceIn, s: Surface, around: vec3f) -> vec3f {
  var sum = around;
  for (var i = 0u; i < light_count(); i++) {
    let l = light_here(i);
    sum += l.color * l.shadow * max(dot(s.normal, l.direction), 0.0);
  }
  let bright = dot(sum, vec3f(0.2126, 0.7152, 0.0722));
  return s.color * (floor(bright * u.bands) + 0.5) / u.bands;
}`;

const BLINDS = `struct Params { slats: f32 }
fn light(in: LightIn) -> Light {
  var l = new_light(in);
  l.color *= step(0.4, fract(in.local.y / in.local.z * u.slats));
  return l;
}`;

const TIDE = `struct Params { level: f32 }
fn mask(in: SurfaceIn) -> f32 { return 1.0 - smoothstep(-0.02, 0.02, in.world.y - u.level - 0.1 * sin(in.world.x * 8.0)); }`;

const PRINT = `struct Params { ink: vec3f }
fn tone(in: ToneIn) -> vec3f { return mix(u.ink, vec3f(1.0), new_tone(in)); }`;

/** A stage whose light, lighting and tone are scripts, a ball with a layer where one says, and a box lit as usual among them. */
export default scene((stage) => {
    stage.set({ fill: 'bg' });
    stage.variable('level', 0);
    stage.add(el(Canvas3D, {
        width: 960, height: 540, orbit: 90, elevation: 18, distance: 8, fov: 40, target: [0, 0.6, 0],
        lighting: Lighting.shader(BANDS, { uniforms: { bands: 4 } }),
        lights: [Light.shader(BLINDS, { position: [4, 4, 5], intensity: 1.6, uniforms: { slats: 14 } }), { type: 'ambient', intensity: 0.2 }],
        tone: Tone.shader(PRINT, { uniforms: { ink: [0.05, 0.02, 0.2] } }),
        children: [
            el(Plane3D, { width: 30, height: 30, rotation: [-90, 0, 0], fill: '#d8d4c8' }),
            el(Sphere3D, {
                radius: 1, position: [-1.4, 1, 0], fill: '#e0b040',
                material: { layers: [{ mask: { type: 'shader', source: TIDE, uniforms: { level: '=[level]' as never } }, material: { fill: '#2060c0' } }] },
            }),
            el(Box3D, { width: 1.4, height: 1.4, depth: 1.4, position: [1.4, 0.7, 0], rotation: [0, 30, 0], fill: '#c04040', material: { lighting: { type: 'realistic' } } }),
        ],
    }));
}, [() => variableTo('level', 1.4, 1.4, easeInOut('quad')), holdTail(1.4)]);
