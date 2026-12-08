export function byteRange(header: string | undefined, size: number) {
    if (!header) return { start: 0, end: size - 1 };
    const m = /^bytes=(\d*)-(\d*)$/.exec(header);
    if (!m || (!m[1] && !m[2])) return;
    const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
    const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    if (Number.isSafeInteger(start) && Number.isSafeInteger(end) && start >= 0 && end >= start && start < size)
        return { start, end };
}
