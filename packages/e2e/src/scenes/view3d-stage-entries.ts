import { Canvas3D, Plane3D, Sphere3D } from '@motionscript/sdk';
import { cmd, createRef, easeInOut, el, scene } from '../doc';
import { holdTail } from './_lib';

const SKY = `struct Params { haze: vec3f }
fn sky(dir: vec3f) -> vec3f {
  return mix(u.haze, vec3f(0.08, 0.22, 0.5), sqrt(max(dir.y, 0.0)));
}`;

const CHECK = `struct Params { tint: vec3f }
fn surface(in: SurfaceIn) -> Surface {
  var s = new_surface(in);
  let c = floor(in.local * 4.0);
  s.color = select(vec3f(0.9), u.tint, (i32(c.x + c.y + c.z) & 1) == 0);
  s.roughness = 0.4;
  return s;
}`;

const stageRef = createRef<InstanceType<typeof Canvas3D>>();

/** The stage's fog, environment and passes, and a mesh's material entries, as a document states them. */
export default scene((stage) => {
    stage.set({ fill: 'bg' });
    stage.add(el(Canvas3D, {
        ref: stageRef, width: 960, height: 540, orbit: 90, elevation: 10, zoom: 9, fov: 40, target: [0, 0.4, 0], shadows: 'medium',
        lights: [{ type: 'sun', intensity: 2.2, orbit: 130, elevation: 50, shadow: true }],
        fog: { type: 'thick', color: '#c9d4e2', density: 0.12 },
        environment: { type: 'shader', source: SKY, uniforms: { haze: [0.75, 0.78, 0.82] }, background: true },
        post: [{ type: 'bloom', threshold: 0.9, strength: 0.5 }],
        children: [
            el(Plane3D, { width: 30, height: 30, rotation: [-90, 0, 0], position: [0, -0.6, 0], fill: '#7a7f86' }),
            el(Sphere3D, { radius: 1, position: [-3.6, 0.4, 0], fill: '#ffffff', roughness: 0.05, material: { glass: { thickness: 1.2, tint: '#8fd0c0' } } }),
            el(Sphere3D, { radius: 1, position: [-1.2, 0.4, 0], fill: '#b3202a', roughness: 0.6, material: { coat: { roughness: 0.05 } } }),
            el(Sphere3D, { radius: 1, position: [1.2, 0.4, 0], fill: '#4f8bd6', material: { shading: 'toon' } }),
            el(Sphere3D, { radius: 1, position: [3.6, 0.4, 0], surface: { source: CHECK, uniforms: { tint: [0.1, 0.35, 0.2] } } }),
        ],
    }));
}, [() => cmd(stageRef, 'fogTo', { density: 0.01 }, 1.4, easeInOut('quad')), holdTail(1.4)]);
