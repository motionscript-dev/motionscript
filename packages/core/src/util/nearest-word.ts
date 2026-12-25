/** Letters to change, leave out, add or swap with the next to make `b` out of `a`. */
function apart(a: string, b: string): number {
    let before: number[] = [], last = Array.from({ length: b.length + 1 }, (_, j) => j);
    for (let i = 1; i <= a.length; i++) {
        const row = [i];
        for (let j = 1; j <= b.length; j++) {
            row[j] = Math.min(last[j] + 1, row[j - 1] + 1, last[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
            if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) row[j] = Math.min(row[j], before[j - 2] + 1);
        }
        before = last;
        last = row;
    }
    return last[b.length];
}

/** The one of `words` that `word` is most likely a slip for; `undefined` where none is near. */
export function nearestWord(word: string, words: Iterable<string>): string | undefined {
    const slip = word.toLowerCase();
    let best: string | undefined, least = Math.max(1, Math.floor(word.length / 3)) + 1;
    for (const one of words) {
        if (Math.abs(one.length - word.length) >= least) continue;
        const d = apart(slip, one.toLowerCase());
        if (d < least) [best, least] = [one, d];
    }
    return best;
}

/** `did you mean …?` with the nearest of `words`, or `orElse`. */
export function didYouMean(word: string, words: Iterable<string>, orElse: string): string {
    const near = nearestWord(word, words);
    return near === undefined ? orElse : `did you mean \`${near}\`?`;
}
