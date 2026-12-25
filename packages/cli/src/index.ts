// @motionscript/cli: the `motionscript` command. Exported for a host that wants to run a command in-process, and for
// tests; the command line is the interface.

export { main } from './cli.js';
export { HELP } from './help.js';
export { listEditors, readEditorFiles, type Editor, type EditorFile, type EditorStatus } from './editors.js';
export { runMcpProxy, type ProxyOptions } from './mcp-proxy.js';
export { scanAssets, faceOf, imageSize, type Manifest, type ScannedAssets } from './manifest.js';
export { motionscriptHome, editorsDir } from './paths.js';
export { starterDocument } from './commands/init.js';
