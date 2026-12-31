import { NODES as CODE } from '@motionscript/code';
import { NODES as MATH } from '@motionscript/math';

import type { ProjectModule } from '@motionscript/server';

/** The node types beyond core's own, code and formulas: a document project can name them with nothing installed beside it. */
export const KIT_NODES: NonNullable<ProjectModule['nodes']> = [...CODE, ...MATH] as NonNullable<ProjectModule['nodes']>;

export const KIT_PACKAGES = ['@motionscript/code', '@motionscript/math'] as const;
