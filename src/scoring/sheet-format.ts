/**
 * Stand-in for a scanned image. There is no optical mark recognition here:
 * the simulator writes the marked answers into a header and pads the file.
 */
const MAGIC = 'PHSHEET1\n';
export const QUESTIONS = 150;

export function makeSheet(shift: number, rollNo: string, answers: string, size = 200_000) {
  const head = Buffer.from(`${MAGIC}${JSON.stringify({ shift, rollNo, answers })}\n`);
  return Buffer.concat([head, Buffer.alloc(Math.max(0, size - head.length), rollNo)]);
}

export type Reading = { status: 'READ'; answers: string } | { status: 'REVIEW' } | { status: 'CORRUPT' };

/** A, B, C, D or - (blank). A ? marks a bubble the machine could not read. */
export function readSheet(image: Buffer, shift: number, rollNo: string): Reading {
  if (!image.subarray(0, MAGIC.length).equals(Buffer.from(MAGIC))) return { status: 'CORRUPT' };
  try {
    const line = image.subarray(MAGIC.length, image.indexOf('\n', MAGIC.length)).toString();
    const h = JSON.parse(line) as { shift: number; rollNo: string; answers: string };
    if (h.shift !== shift || h.rollNo !== rollNo || !/^[ABCD?-]{150}$/.test(h.answers))
      return { status: 'REVIEW' };
    return h.answers.includes('?') ? { status: 'REVIEW' } : { status: 'READ', answers: h.answers };
  } catch {
    return { status: 'CORRUPT' };
  }
}
