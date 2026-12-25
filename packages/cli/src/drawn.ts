import { renderIssueKey, type RenderIssue } from '@motionscript/core';
import type { Context } from './context.js';
import type { Outcome } from './output.js';
import type { EngineSession } from './session.js';

/** The exit code of a picture that was written but in which something is missing. */
export const INCOMPLETE = 3;
/** Told as text; `--json` has them all. */
const MOST_TOLD = 12;

type Session = Pick<EngineSession, 'issues' | 'messages'>;

/** Keeps an issue once: with the issues where the picture lacks something for it, else with the messages. */
export function keepIssue({ issues, messages }: Session, issue: RenderIssue): void {
    if (issue.lacks) {
        if (!issues.some((i) => renderIssueKey(i) === renderIssueKey(issue))) issues.push(issue);
        return;
    }
    const text = `[render issue] ${issue.kind}${issue.feature ? ` ${issue.feature}` : ''}${issue.nodeId ? ` on ${issue.nodeId}` : ''}: ${issue.message}`;
    if (!messages.some((m) => m.text === text)) messages.push({ type: 'warning', text });
}

/** What the picture lacks, in words; nothing where all is there. */
export function lackingText(issues: readonly RenderIssue[]): string[] {
    if (issues.length === 0) return [];
    const objects = issues.filter((i) => i.lacks === 'object');
    const nodes = new Set(objects.map((i) => i.nodeId ?? ''));
    const line = (i: RenderIssue) => `${i.lacks === 'object' ? '✗' : '!'} ${i.nodeId ? `${i.nodeId}: ` : ''}${i.message}`;
    const sorted = [...objects, ...issues.filter((i) => i.lacks !== 'object')];
    return [
        objects.length === 0 ? 'NOT COMPLETE: all objects are there, but not every detail:' : `NOT COMPLETE: ${nodes.size === 1 ? 'an object is' : `${nodes.size} objects are`} missing from the picture:`,
        ...sorted.slice(0, MOST_TOLD).map(line),
        ...(sorted.length > MOST_TOLD ? [`… and ${sorted.length - MOST_TOLD} more (--json lists them).`] : []),
    ];
}

/** What a command that draws answers: with what the picture lacks, and as a failure where that is a whole object. */
export function drawn(ctx: Context, session: Session, { json, text }: { json: object; text: string }): Outcome {
    const { issues, messages } = session;
    for (const m of messages) ctx.io.err(`${m.type}: ${m.text}`);
    return {
        json: { ...json, complete: issues.length === 0, ...(issues.length > 0 && { notDrawn: issues }), messages },
        text: [text, ...lackingText(issues)].join('\n'),
        ...(issues.some((i) => i.lacks === 'object') && { exitCode: INCOMPLETE }),
    };
}
