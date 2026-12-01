/** Placeholder rows shown while a list loads, sized like the real rows to avoid a layout jump. */
export function SkeletonList({ label }: { label: string }) {
  return (
    <div role="status" aria-label={label}>
      <ul aria-hidden="true" className="divide-y divide-line">
        {[0, 1, 2].map((row) => (
          <li key={row} className="flex items-center gap-3.5 px-5 py-4">
            <span className="h-9 w-9 shrink-0 rounded-lg bg-white/[0.05] motion-safe:animate-pulse" />
            <span className="min-w-0 flex-1 space-y-2">
              <span className="block h-3 w-2/5 rounded bg-white/[0.07] motion-safe:animate-pulse" />
              <span className="block h-2.5 w-3/5 rounded bg-white/[0.04] motion-safe:animate-pulse" />
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
