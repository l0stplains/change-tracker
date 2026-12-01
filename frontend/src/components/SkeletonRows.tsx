interface SkeletonRowsProps {
  count?: number;
  label?: string;
  cards?: boolean;
}

export function SkeletonRows({
  count = 3,
  label = "Loading content",
  cards = false,
}: SkeletonRowsProps) {
  if (cards) {
    return (
      <div aria-label={label} role="status" className="space-y-3.5">
        {Array.from({ length: count }).map((_, idx) => (
          <div
            key={idx}
            className="rounded-2xl border border-[#E6E8EC] bg-white p-5 sm:p-6"
          >
            <div className="flex items-center gap-2.5">
              <div className="skeleton-bar h-5 w-16 rounded-[6px]" />
              <div className="skeleton-bar h-3.5 w-36" />
            </div>
            <div className="mt-3.5 skeleton-bar h-5 w-4/5 max-w-md" />
            <div className="mt-2.5 skeleton-bar h-3.5 w-full max-w-lg" />
          </div>
        ))}
      </div>
    );
  }

  return (
    <div aria-label={label} role="status" className="divide-y divide-[#E6E8EC]">
      {Array.from({ length: count }).map((_, idx) => (
        <div key={idx} className="py-5">
          <div className="flex items-center justify-between gap-4">
            <div className="skeleton-bar h-4 w-40" />
            <div className="skeleton-bar h-3.5 w-16" />
          </div>
          <div className="mt-2.5 skeleton-bar h-3.5 w-3/4 max-w-md" />
        </div>
      ))}
    </div>
  );
}
