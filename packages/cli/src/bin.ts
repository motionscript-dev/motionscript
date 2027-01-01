#!/usr/bin/env node
import path from 'node:path';
import { main } from './cli.js';
import { motionscriptHome } from './paths.js';

// The engine keeps what it compiled there, for the next run.
process.env.MS_PIPELINES ??= path.join(motionscriptHome(), 'pipelines');

process.exitCode = await main(process.argv.slice(2));
