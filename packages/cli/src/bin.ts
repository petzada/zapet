#!/usr/bin/env node
// Entrada do `npx zapet` (D-27, D-94).
import { systemIO } from './io.js';
import { run } from './run.js';

process.exitCode = await run(process.argv.slice(2), systemIO());
