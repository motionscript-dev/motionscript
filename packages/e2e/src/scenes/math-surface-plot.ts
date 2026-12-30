import { Axes3d, PlotPoint3d, SurfacePlot3d, VectorArrow3d } from '@motionscript/math';
import { Canvas3D } from '@motionscript/sdk';
import { createRef, easeInOut, el, scene } from '../doc';
import { holdTail } from './_lib';

/**
 * Manim's ThreeDSurfacePlot: a Gaussian bump over 3D axes, coloured by height,
 * with a point riding it and an arrow to that point. The bump then flattens
 * into a saddle while the view swings round. The scene around the axes carries the
 * camera.
 */
const view = createRef<Canvas3D>();
const surface = createRef<SurfacePlot3d>();
export default scene((stage) => {
    stage.set({ fill: 'bg' });
    stage.add(
        el(Canvas3D, {
            ref: view,
            width: 640,
            height: 460,
            distance: 19,
            fill: [],
            ground: false,
            children: [
                el(Axes3d, {
                    fontFamily: 'Inter',
                    labels: true,
                    gridStroke: { weight: 12, fill: '#374151' },
                    children: [
                        el(SurfacePlot3d, {
                            ref: surface,
                            expression: '1.8 exp(-(x^2 + y^2) / 2)',
                            fill: [{ type: 'linear-gradient', colors: ['#1d4ed8', '#22c55e', '#facc15', '#ef4444'], start: { x: 0, y: -1 }, end: { x: 0, y: 1 } }],
                            opacity: 0.92,
                            children: [
                                el(PlotPoint3d, { x: 0.8, y: -0.6, fill: 'white', label: 'P', fontFamily: 'Inter' }),
                            ],
                        }),
                        el(VectorArrow3d, { head: { x: 2, y: 2, z: 1.5 }, fill: '#f97316' }),
                    ],
                }),
            ],
        }),
    );
}, [
    () => view().orbitTo({ data: { orbit: 80, elevation: 32 }, duration: 1.2, easing: easeInOut('quad') }),
    () => surface().morphTo({ data: { expression: '(x^2 - y^2) / 5' }, duration: 1.0, easing: easeInOut('quad') }),
    holdTail(0.4),
]);
