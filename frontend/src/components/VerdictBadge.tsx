import type { LLMStatus, Verdict } from "../lib/types";

interface VerdictBadgeProps {
  verdict: Verdict | null;
  llmStatus?: LLMStatus;
  /**
   * "plain" (default): Less relevant & Info render as plain quiet text (#717A8C), no box.
   * "detail": Less relevant & Info render as subtle monochrome #F0F2F5 chips (#3E4450).
   */
  variant?: "plain" | "detail";
}

export function VerdictBadge({
  verdict,
  llmStatus = "succeeded",
  variant = "plain",
}: VerdictBadgeProps) {
  if (llmStatus === "failed") {
    return (
      <span className="inline-flex items-center rounded-[6px] bg-[#111318] px-2 py-0.5 text-[11.5px] font-semibold leading-[1.35] text-white">
        Unanalyzed
      </span>
    );
  }

  if (llmStatus === "pending") {
    return (
      <span className="inline-flex items-center rounded-[6px] bg-[#F0F2F5] px-2 py-0.5 text-[11.5px] font-semibold leading-[1.35] text-[#525866]">
        Summarizing…
      </span>
    );
  }

  if (verdict === "priority") {
    return (
      <span className="inline-flex items-center rounded-[6px] bg-[#008A52] px-2 py-0.5 text-[11.5px] font-semibold leading-[1.35] text-white">
        Priority
      </span>
    );
  }

  const label = verdict === "low_relevance" ? "Less relevant" : "Info";

  if (variant === "detail") {
    return (
      <span className="inline-flex items-center rounded-[6px] bg-[#F0F2F5] px-2 py-0.5 text-[11.5px] font-semibold leading-[1.35] text-[#3E4450]">
        {label}
      </span>
    );
  }

  return (
    <span className="text-[12px] font-medium leading-[1.35] text-[#717A8C]">
      {label}
    </span>
  );
}
