/** A count in plain English: one thing in the singular, every other count (0 too) in the plural. */
export const counted = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
