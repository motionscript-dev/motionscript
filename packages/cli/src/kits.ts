import { NODES as BIOLOGY } from '@motionscript/biology';
import { NODES as CHARTS } from '@motionscript/charts';
import { NODES as CODE } from '@motionscript/code';
import { NODES as GEOGRAPHY } from '@motionscript/geography';
import { NODES as MATH } from '@motionscript/math';

import type { ProjectModule } from '@motionscript/server';

/** Every kit's node types: a document project can name any of them with nothing installed beside it. */
export const KIT_NODES: NonNullable<ProjectModule['nodes']> = [...BIOLOGY, ...CHARTS, ...CODE, ...GEOGRAPHY, ...MATH] as NonNullable<ProjectModule['nodes']>;

export const KIT_PACKAGES = ['@motionscript/biology', '@motionscript/charts', '@motionscript/code', '@motionscript/geography', '@motionscript/math'] as const;
