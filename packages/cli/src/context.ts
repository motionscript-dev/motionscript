import type { Invocation } from './args.js';
import type { Io } from './output.js';

export interface Context {
    inv: Invocation;
    io: Io;
    env: NodeJS.ProcessEnv;
}
