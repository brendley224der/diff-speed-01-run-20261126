// Fast drop-in for makefun-diff 1.0.0.
//
// Returns exactly makefun-diff 1.0.0's patch of { old, new } for every input,
// following the rule the competition states (and the house baseline's index.js
// header states): lines cut after every "\n", common prefix then common suffix,
// then Myers's greedy search which keeps on each diagonal the path reaching
// furthest into the old text and, when a deletion and an insertion reach the
// same point, the deletion's, never moves past either text's end, prunes no edge
// diagonal, and follows every run of equal lines as far as it goes; the first
// path to reach both ends is the script. The patch format (header line, hunks
// with 3 kept lines of context, deletions before insertions, "%" after a line
// with no trailing newline) is reproduced exactly.
//
// Speed comes from removing the reference's per-step object allocation, not
// from a different algorithm: lines are interned to small integers once per
// case (a fresh table per case; nothing is shared between cases), the search
// runs on integer arrays, and it runs in two passes. Pass 1 finds the edit
// distance D with a small rolling V array and no stored history. Pass 2
// re-runs the same search, but only on the diagonals the final path can use:
// at depth d it must satisfy |k - (N - M)| <= D - d (each of the D - d edits
// left moves the diagonal by exactly one, and the path ends on diagonal
// N - M), a set closed under taking predecessors, so every V value pass 2
// computes inside it is the same as the full search's; the furthest-reached x
// of every diagonal of every depth is kept in one flat Int32Array so the exact
// same path can be backtracked. No dependencies, no I/O, no randomness, no
// clocks: the same input always gives the same output.

/** The patch's first word. */
const FORMAT = 'makefun-diff/1';

/** The kept lines a hunk shows before and after each change run. */
const CONTEXT = 3;

/** Run kinds. */
const KEEP = 0;
const DELETE = 1;
const INSERT = 2;

/**
 * One text's lines as interned integers, with the split parts beside them for
 * rendering. Two lines get the same integer exactly when they are the same
 * code units, newline or its absence included: the integer is (id << 1) |
 * hasNewline, where id names the line's text without its newline. `map` is
 * shared by both texts of one case so equal lines in old and new get equal
 * integers. A line's text is parts[i]; it ends with "\n" exactly when
 * i < parts.length - 1.
 */
function tokenize(text, map) {
  const parts = text.split('\n');
  const last = parts.length - 1;
  const hasLast = parts[last] !== '';
  const count = last + (hasLast ? 1 : 0);
  const ids = new Int32Array(count);
  for (let i = 0; i < last; i++) {
    const p = parts[i];
    let id = map.get(p);
    if (id === undefined) {
      id = map.size;
      map.set(p, id);
    }
    ids[i] = (id << 1) | 1;
  }
  if (hasLast) {
    const p = parts[last];
    let id = map.get(p);
    if (id === undefined) {
      id = map.size;
      map.set(p, id);
    }
    ids[last] = id << 1;
  }
  return { ids, parts };
}

/**
 * Pass 1: the edit distance of A into B, by the header's rule, with a rolling
 * V array (one slot per diagonal, updated in place: a slot of the wrong parity
 * for the current depth still holds the previous depth's value). Returns D.
 */
function findDistance(A, B) {
  const N = A.length;
  const M = B.length;
  const W = N + M;
  const V = new Int32Array(2 * W + 3);
  const off = W + 1;

  // Depth 0: the snake from (0, 0).
  let x = 0;
  let y = 0;
  while (x < N && y < M && A[x] === B[y]) {
    x++;
    y++;
  }
  V[off] = x;
  if (x >= N && y >= M) return 0;

  for (let d = 1; d <= W; d++) {
    // k = -d: insertion only, from diagonal -d + 1 (slot off - d + 1).
    let vUp = V[off - d + 1];
    if (vUp >= 0 && vUp - (-d + 1) < M) {
      let xv = vUp;
      let yv = xv + d;
      while (xv < N && yv < M && A[xv] === B[yv]) {
        xv++;
        yv++;
      }
      V[off - d] = xv;
      if (xv >= N && yv >= M) return d;
    } else {
      V[off - d] = -1;
    }
    // Middle diagonals: both candidates live, the deletion when both reach
    // the same point (vDown + 1 >= vUp).
    for (let k = -d + 2; k <= d - 2; k += 2) {
      const vDown = V[off + k - 1];
      const vUp2 = V[off + k + 1];
      const delX = vDown >= 0 && vDown < N ? vDown + 1 : -1;
      const insX = vUp2 >= 0 && vUp2 - (k + 1) < M ? vUp2 : -1;
      if (delX < 0 && insX < 0) {
        V[off + k] = -1;
        continue;
      }
      let xv = delX >= insX ? delX : insX;
      let yv = xv - k;
      while (xv < N && yv < M && A[xv] === B[yv]) {
        xv++;
        yv++;
      }
      V[off + k] = xv;
      if (xv >= N && yv >= M) return d;
    }
    // k = d: deletion only, from diagonal d - 1 (slot off + d - 1).
    const vDown = V[off + d - 1];
    if (vDown >= 0 && vDown < N) {
      let xv = vDown + 1;
      let yv = xv - d;
      while (xv < N && yv < M && A[xv] === B[yv]) {
        xv++;
        yv++;
      }
      V[off + d] = xv;
      if (xv >= N && yv >= M) return d;
    } else {
      V[off + d] = -1;
    }
  }
  throw new Error('makefun-diff: the search ended without reaching both ends');
}

/**
 * Pass 2: the edit runs of A into B ([kind, count], in order), by the
 * header's rule. Re-runs the search with the distance D from pass 1, only on
 * the diagonals the final path can use, storing the furthest-reached x of
 * every diagonal of every depth in one flat trace (depth d starts at d*d,
 * diagonal k at offset k+d), then backtracks from the first (d, k) to reach
 * both ends. `TraceArray` is Uint16Array when every x fits in it (N < 65535)
 * — the trace then stays small enough for the two active regions to sit in
 * cache — else Int32Array; `SENT` marks a diagonal with no path.
 */
function traceRunsWith(A, B, D, TraceArray, SENT) {
  const N = A.length;
  const M = B.length;
  const kD = N - M;
  // D is known from pass 1, so the trace is allocated once at its exact
  // size: (D + 1) * (D + 1) entries, no growth and no copies.
  let trace = new TraceArray((D + 1) * (D + 1));

  // Depth 0: the snake from (0, 0).
  let x = 0;
  let y = 0;
  while (x < N && y < M && A[x] === B[y]) {
    x++;
    y++;
  }
  trace[0] = x;
  if (D === 0) return x > 0 ? [[KEEP, x]] : [];

  let kEnd = kD;
  let foundD = -1;
  outer:
  for (let d = 1; d <= D; d++) {
    const prevBase = (d - 1) * (d - 1);
    const curBase = d * d;
    let klo = Math.max(-d, kD - (D - d));
    if (((klo - d) % 2) !== 0) klo++;
    const hi = Math.min(d, kD + (D - d));
    let k = klo;
    // k = -d: insertion only.
    if (k === -d) {
      const vUp = trace[prevBase];
      if (vUp !== SENT && vUp - (-d + 1) < M) {
        let xv = vUp;
        let yv = xv + d;
        while (xv < N && yv < M && A[xv] === B[yv]) {
          xv++;
          yv++;
        }
        trace[curBase] = xv;
        if (xv >= N && yv >= M) {
          foundD = d;
          kEnd = k;
          break outer;
        }
      } else {
        trace[curBase] = SENT;
      }
      k += 2;
    }
    // Middle diagonals.
    const kMidEnd = Math.min(hi, d - 2);
    let di = prevBase + (k - 1) + (d - 1);
    let ui = prevBase + (k + 1) + (d - 1);
    let ci = curBase + k + d;
    for (; k <= kMidEnd; k += 2, di += 2, ui += 2, ci += 2) {
      const vDown = trace[di];
      const vUp = trace[ui];
      const delX = vDown !== SENT && vDown < N ? vDown + 1 : -1;
      const insX = vUp !== SENT && vUp - (k + 1) < M ? vUp : -1;
      if (delX < 0 && insX < 0) {
        trace[ci] = SENT;
        continue;
      }
      let xv = delX >= insX ? delX : insX;
      let yv = xv - k;
      while (xv < N && yv < M && A[xv] === B[yv]) {
        xv++;
        yv++;
      }
      trace[ci] = xv;
      if (xv >= N && yv >= M) {
        foundD = d;
        kEnd = k;
        break outer;
      }
    }
    // k = d: deletion only.
    if (k <= hi) {
      const vDown = trace[prevBase + 2 * d - 2];
      if (vDown !== SENT && vDown < N) {
        let xv = vDown + 1;
        let yv = xv - d;
        while (xv < N && yv < M && A[xv] === B[yv]) {
          xv++;
          yv++;
        }
        trace[curBase + 2 * d] = xv;
        if (xv >= N && yv >= M) {
          foundD = d;
          kEnd = k;
          break outer;
        }
      } else {
        trace[curBase + 2 * d] = SENT;
      }
    }
  }
  if (foundD < 0) throw new Error('makefun-diff: the search ended without reaching both ends');

  // Backtrack from (foundD, kEnd): undo each depth's snake, then its one edit.
  const ops = [];
  let k = kEnd;
  for (let d = foundD; d >= 1; d--) {
    const prevBase = (d - 1) * (d - 1);
    const curX = trace[d * d + k + d];
    let isDel;
    if (k === -d) isDel = false;
    else if (k === d) isDel = true;
    else {
      const vDown = trace[prevBase + (k - 1) + (d - 1)];
      const vUp = trace[prevBase + (k + 1) + (d - 1)];
      const canDel = vDown !== SENT && vDown < N;
      const canIns = vUp !== SENT && vUp - (k + 1) < M;
      if (!canDel) isDel = false;
      else if (!canIns) isDel = true;
      else isDel = vDown + 1 >= vUp;
    }
    let x0;
    if (isDel) {
      x0 = trace[prevBase + (k - 1) + (d - 1)] + 1;
      if (curX - x0 > 0) ops.push([KEEP, curX - x0]);
      ops.push([DELETE, 1]);
      k -= 1;
    } else {
      x0 = trace[prevBase + (k + 1) + (d - 1)];
      if (curX - x0 > 0) ops.push([KEEP, curX - x0]);
      ops.push([INSERT, 1]);
      k += 1;
    }
  }
  const x0 = trace[0];
  if (x0 > 0) ops.push([KEEP, x0]);
  ops.reverse();

  // Merge consecutive runs of one kind (the reference's paths merge them).
  const runs = [];
  for (const [kind, count] of ops) {
    const last = runs[runs.length - 1];
    if (last !== undefined && last[0] === kind) last[1] += count;
    else runs.push([kind, count]);
  }
  return runs;
}

/** The edit runs of A into B: pass 1 finds D, pass 2 traces the path. */
function traceRuns(A, B, D) {
  if (A.length < 65535) return traceRunsWith(A, B, D, Uint16Array, 65535);
  return traceRunsWith(A, B, D, Int32Array, -1);
}

/** The edit runs of A into B, by the header's rule. */
function editRuns(A, B) {
  const N = A.length;
  const M = B.length;
  if (N === 0) return M === 0 ? [] : [[INSERT, M]];
  if (M === 0) return [[DELETE, N]];
  const D = findDistance(A, B);
  return traceRuns(A, B, D);
}

/**
 * A line as the patch writes it: its op, the line, a newline, and "%" on a
 * line of its own when it had none. Pushed as pieces so no line string is
 * ever built.
 */
function pushWritten(out, op, parts, i) {
  out.push(op, parts[i]);
  if (i < parts.length - 1) out.push('\n');
  else out.push('\n%\n');
}

/** make.fun's own patch of input.old into input.new, as makefun-diff 1.0.0 returns it. */
function diffPatch(oldText, newText) {
  const map = new Map();
  const { ids: aIds, parts: a } = tokenize(oldText, map);
  const { ids: bIds, parts: b } = tokenize(newText, map);
  const n = aIds.length;
  const m = bIds.length;

  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && aIds[prefix] === bIds[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && aIds[n - 1 - suffix] === bIds[m - 1 - suffix]) suffix++;

  const runs = [];
  if (prefix > 0) runs.push([KEEP, prefix]);
  runs.push(...editRuns(aIds.subarray(prefix, n - suffix), bIds.subarray(prefix, m - suffix)));
  if (suffix > 0) runs.push([KEEP, suffix]);

  // The change runs: each a stretch of deletions and insertions between two kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const [kind, count] of runs) {
    if (kind === KEEP) {
      o += count;
      p += count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (kind === DELETE) {
      c.dels += count;
      o += count;
      deleted += count;
    } else {
      c.ins += count;
      p += count;
      inserted += count;
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }
  const out = [`${FORMAT} old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) pushWritten(out, '=', a, at);
      for (let i = 0; i < c.dels; i++) pushWritten(out, '-', a, c.o + i);
      for (let i = 0; i < c.ins; i++) pushWritten(out, '+', b, c.p + i);
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) pushWritten(out, '=', a, at);
  }
  return out.join('');
}

/** makefun-diff 1.0.0's answer for one case's input. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  return diffPatch(input.old, input.new);
}
