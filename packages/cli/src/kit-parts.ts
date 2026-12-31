/** The node types that came with the engine through 1.x and are parts of our Library kits now, for a document that names one. */
const MOVED: Readonly<Record<string, readonly string[]>> = {
    geography: ['geoRegion', 'geoGlobe'],
    biology: ['macroMolecule', 'smallMolecule'],
    charts: ['barChart', 'lineChart', 'pieChart', 'radarChart'],
    math: ['axes2d', 'axes3d', 'curlyBrace', 'curveArea', 'curvePlot3d', 'emphasisMark', 'functionPlot', 'numberLine', 'plotPoint', 'plotPoint3d', 'pointsPlot', 'polarPlane', 'riemannSum', 'streamLines', 'surfacePlot3d', 'tangentLine', 'vectorArrow', 'vectorArrow3d', 'vectorField'],
};

/** `geography/geoGlobe`, when `type` is a part of our kits. */
function partOf(type: string): string | null {
    const kit = Object.keys(MOVED).find((id) => MOVED[id].includes(type));
    return kit ? `${kit}/${type}` : null;
}

/** How to bring `type` in, when it is a part of our kits: `motionscript add geography/geoGlobe`. */
export function addsType(type: string): string | null {
    const part = partOf(type);
    return part && `motionscript add ${part}`;
}

/** The parts of our kits a document's text names, each once. */
export function partsNamedIn(document: string): string[] {
    const types = [...document.matchAll(/"type":\s*"(\w+)"/g)].map(([, type]) => partOf(type));
    return [...new Set(types)].filter((part) => part !== null).sort();
}
